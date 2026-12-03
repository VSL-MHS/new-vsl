// Developer → Cron Jobs (2026-11-15).
//
// Every background job this server runs is DEFINED here at boot (index.js) —
// its name, what it does, how often, and whether it is switched on for THIS
// server — and each run goes through `tracked()`, which times it and keeps the
// outcome. Several jobs run on ONE server only (a local copy pointed at the live
// database must not race the live server), so a job can be listed as off here
// with the reason. The live numbers live in memory; nothing is written to the
// database.
//
// Run logs (the user's call, 2026-11-16): every run also leaves ONE log entry —
// when it started and ended, how long it took, ok or the error, the job's note,
// its counts, and the leads it touched (new / updated / added to a sheet /
// shared …). The runs of the last KEEP_DAYS days per job (the user's call, 2026-12-03 —
// was the last 300 runs, which meant 5 hours for an every-minute job and weeks for a
// rare one) are kept in memory and in a small
// file per job (logs/cron/<job>.runs.log, one JSON line per run), so a restart
// keeps the history. A job returns either its note (a string) or
// { note, counts, items } — items = [{ phone, name, what, detail }].

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const jobs = new Map()
const BOOTED_AT = Date.now()

const KEEP_DAYS = 7              // per job: runs older than this are dropped
const KEEP_MS = KEEP_DAYS * 24 * 60 * 60 * 1000
const MAX_RUNS = 20000           // safety cap (an every-minute job makes ~10,080 in 7 days)
const MAX_ITEMS = 2000           // leads listed in one run's log
const LOG_DIR = process.env.CRON_LOG_DIR
  || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../logs/cron')
const history = new Map()        // job id → runs, oldest first
const appendsSinceTrim = new Map()
const logFile = (id) => path.join(LOG_DIR, `${id.replace(/[^a-z0-9-]/gi, '')}.runs.log`)

function loadHistory(id) {
  let runs = []
  try {
    runs = fs.readFileSync(logFile(id), 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  } catch { /* no file yet */ }
  history.set(id, prune(runs))
}
// Only the runs that started in the last KEEP_DAYS days (and at most MAX_RUNS). Runs are
// oldest first, so the old ones are a block at the front.
function prune(runs) {
  const cut = Date.now() - KEEP_MS
  let i = 0
  while (i < runs.length && !(Number(runs[i]?.startAt) >= cut)) i += 1
  if (runs.length - i > MAX_RUNS) i = runs.length - MAX_RUNS
  return i ? runs.slice(i) : runs
}

// Keep the run, and append it to the job's file. Every 50 runs the file is
// rewritten with only the kept runs (the last KEEP_DAYS days), so it never holds much more.
// A file problem never stops a job.
function keepRun(id, run) {
  const runs = prune([...(history.get(id) || []), run])
  history.set(id, runs)
  const n = (appendsSinceTrim.get(id) || 0) + 1
  appendsSinceTrim.set(id, n)
  fs.promises.mkdir(LOG_DIR, { recursive: true })
    .then(() => (n >= 50
      ? (appendsSinceTrim.set(id, 0), fs.promises.writeFile(logFile(id), runs.map((r) => JSON.stringify(r)).join('\n') + '\n'))
      : fs.promises.appendFile(logFile(id), JSON.stringify(run) + '\n')))
    .catch((e) => console.error(`[cron-log] ${id}:`, e.message)) // eslint-disable-line no-console
}

// GET /cron-jobs/:id/runs — newest first, without the lead lists (just how many).
// `changed` = only runs that touched a lead or failed — worked out over ALL kept runs,
// so it reaches back the whole 7 days, not just the newest page. `total` = how many match.
export function cronJobRuns(id, { limit = 100, changed = false } = {}) {
  const job = jobs.get(id)
  if (!job) return null
  const all = prune(history.get(id) || [])
  const pick = changed ? all.filter((r) => (r.items && r.items.length) || r.ok === false) : all
  const runs = pick.slice(-limit).reverse()
    .map(({ items, ...r }) => ({ ...r, itemCount: items ? items.length : 0 }))
  return { id, name: job.name, keepDays: KEEP_DAYS, total: pick.length, all: all.length, runs }
}
// GET /cron-jobs/:id/runs/:n — one run with every lead it touched.
export function cronJobRun(id, n) {
  if (!jobs.has(id)) return null
  return (history.get(id) || []).find((r) => r.n === Number(n)) || null
}

export function defineJob(def) {
  const job = {
    group: 'This server', enabled: true, offReason: '', firstDelayMs: 0,
    ...def,
    runs: 0, failures: 0, active: 0,
    lastStartAt: null, lastEndAt: null, lastMs: null, lastOk: null, lastError: null, lastNote: '',
    nextAt: null,
  }
  // A switched-on job's first run: at boot (or after its start-up delay).
  if (job.enabled) job.nextAt = BOOTED_AT + (job.firstDelayMs || 0)
  jobs.set(job.id, job)
  loadHistory(job.id)
  const h = history.get(job.id)
  job.seq = h.length ? h[h.length - 1].n : 0   // run numbers carry on after a restart
  return job
}

// Wrap a job's work. Times every run and records success, the job's own short
// note (a string it returns) or the error. Never throws — a timer callback that
// throws would only surface as an unhandled rejection — but logs failures under
// the job's id, as the jobs always did.
export function tracked(id, fn) {
  return async (...args) => {
    const job = jobs.get(id)
    if (!job) return fn(...args)
    job.active += 1
    const startAt = Date.now()
    job.lastStartAt = startAt
    if (job.everyMs) job.nextAt = job.lastStartAt + job.everyMs
    job.seq += 1
    const run = { n: job.seq, startAt, ok: null, note: '', error: null }
    try {
      const out = await fn(...args)
      const rich = out && typeof out === 'object'
      const note = rich ? String(out.note || '') : typeof out === 'string' ? out : ''
      job.lastOk = true
      job.lastError = null
      job.lastNote = note
      run.ok = true
      run.note = note
      if (rich && out.counts) run.counts = out.counts
      if (rich && Array.isArray(out.items) && out.items.length) {
        run.items = out.items.slice(0, MAX_ITEMS)
        if (out.items.length > MAX_ITEMS) run.itemsCut = out.items.length - MAX_ITEMS
      }
      return note
    } catch (e) {
      job.lastOk = false
      job.failures += 1
      // One line for the page (Google's errors arrive as indented JSON).
      job.lastError = String(e?.message || e).replace(/\s+/g, ' ').trim().slice(0, 300)
      run.ok = false
      run.error = String(e?.message || e).slice(0, 2000)
      // eslint-disable-next-line no-console
      console.error(`[${id}] failed:`, job.lastError)
      return undefined
    } finally {
      job.active -= 1
      job.runs += 1
      job.lastEndAt = Date.now()
      job.lastMs = job.lastEndAt - job.lastStartAt
      run.endAt = job.lastEndAt
      run.ms = run.endAt - startAt
      keepRun(id, run)
    }
  }
}

// Jobs that run inside the OTHER VSL servers (their own processes), so this
// server can describe them but not see their runs.
const OTHER_SERVERS = [
  {
    id: 'slot-hold-sweeper', name: 'Slot hold sweeper', everyMs: 60_000,
    where: '₹199 consult, funnel and funnel 2 servers',
    description: 'Frees appointment slots whose payment hold ran out without a payment, and sends that person the WhatsApp rescue message (only if still unpaid).',
  },
]

export function cronJobsReport() {
  const now = Date.now()
  return {
    now,
    server: { bootedAt: BOOTED_AT, uptimeSec: Math.round((now - BOOTED_AT) / 1000), env: process.env.NODE_ENV || 'development' },
    jobs: [...jobs.values()].map(({ active, seq, ...j }) => ({ ...j, running: active > 0, logged: (history.get(j.id) || []).length })),
    otherServers: OTHER_SERVERS,
  }
}

// Run log (Developer → Cron Jobs, 2026-11-16): what one upsert really did to a
// lead — compare the row before the run with what the upsert RETURNED.
const LOG_FIELDS = [['name', 'name'], ['email', 'email'], ['paid', 'paid'], ['payment_status', 'payment'], ['converted', 'converted'], ['funnel', 'funnel']]
const shown = (v) => (v === true ? 'yes' : v === false ? 'no' : v == null || v === '' ? 'empty' : String(v))
export function leadLogItem(phone, before, after) {
  if (!after) return null
  if (after.inserted) {
    const bits = [after.paid ? 'paid' : after.payment_status || 'not paid', after.converted ? 'converted' : ''].filter(Boolean)
    return { phone, name: after.name || '', what: 'New lead', detail: bits.join(' · ') }
  }
  const changes = LOG_FIELDS.filter(([k]) => before && k in after && shown(before[k]) !== shown(after[k]))
    .map(([k, label]) => `${label}: ${shown(before[k])} → ${shown(after[k])}`)
  return changes.length ? { phone, name: after.name || before?.name || '', what: 'Updated', detail: changes.join(' · ') } : null
}
