// Marketing → WhatsApp Retargeting (the user's call, 2026-11-27): the flow boards and the DoubleTick sender.
//
// BOARDS are kept in a JSON file (data/wa-retarget/boards.json), NOT the database, for now: the local
// backend reads the LIVE database through the tunnel, and nothing here may write to it before the user
// says so. A board = { id, name, cards, links, view, updatedAt }; a start card = { kind:'start', status,
// template }, see admin-frontend/src/admin/afnative/WhatsAppRetargetingPage.jsx.
//
// SENDING: when a setter saves DNP / Call back / Appointment fixed / Rescheduled / Cancelled, or a coach
// marks No show, onLeadStatus() finds the board that starts from that status and sends its template to
// the lead through DoubleTick — at once. It only really sends when WA_RETARGET_SEND is literally "true";
// otherwise every would-be send is written to the log as a dry run. Every attempt (sent, dry run,
// skipped, failed) goes to data/wa-retarget/sends.log, one JSON line each.
//
// DELAYS (2026-11-27): each start / message card has a "Send" interval (Immediately, after 1 h … 7 days).
// A delayed send waits in data/wa-retarget/queue.json; tickQueue() (every minute, index.js) sends what is
// due. A waiting send is dropped when the same lead gets another status first, or when the lead's call
// state has changed by the time it is due (the lead moved on), or when its start card is gone.
//
// REPLIES (2026-11-27): DoubleTick posts each incoming message to /api/webhooks/doubletick (index.js →
// routes/wa-retarget.js). For a quick-reply BUTTON tap on one of our templates, handleButtonTap() follows
// that button's wires: a Message card → its template (now or after its interval, via the same queue); a
// Notify setter card → a desktop / phone push (lib/push.js) to the setter who has the lead. Like sending,
// the push only goes out where WA_RETARGET_SEND=true; elsewhere it is logged as a dry run.
//
// ON / OFF (2026-11-27): each board has a switch; status sends, replies and due sends for REAL leads use
// only boards switched ON. Test numbers use every board, ON or OFF. (WA_RETARGET_SEND stays the server-wide
// safety switch on top: without it, real-lead sends are dry runs.)
//
// TEST SENDS (2026-11-27): the board's Test button sends the start template to numbers typed on the page
// (name, phone, setter, coach) — a REAL send, whatever WA_RETARGET_SEND says, because a person asked for
// it. Those numbers are remembered for 7 days (data/wa-retarget/tests.json): a button tap from one follows
// the wires for real too, and "Notify setter" goes to the setter picked on that test row.
//
// Not built yet: DB storage (boards / queue / log are files until the user says).
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from '../config.js'
import { query } from '../db.js'
import { sendPush } from './push.js'
import { publish } from './realtime.js'

const DIR = process.env.WA_RETARGET_DIR
  || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/wa-retarget')
const BOARDS_FILE = path.join(DIR, 'boards.json')
const SENDS_FILE = path.join(DIR, 'sends.log')
const QUEUE_FILE = path.join(DIR, 'queue.json')
const TESTS_FILE = path.join(DIR, 'tests.json')
const TEST_DAYS = 7
const DT_BASE = 'https://public.doubletick.io'

// The coach's 1:1 outcome after "Showed up" (2026-11-28): hc_followup / hc_paid / hc_not_paid.
export const STATUSES = ['dnp', 'cancelled', 'callback', 'appt_fixed', 'rescheduled', 'no_show',
  'hc_followup', 'hc_paid', 'hc_not_paid']
// A start card's statuses (2026-11-28: several per card — the same flow for two or more statuses).
// Older cards only have `status`; `status` is still saved as the first one so they keep reading right.
export function startStatuses(c) {
  const list = Array.isArray(c?.statuses) && c.statuses.length ? c.statuses : (c?.status ? [c.status] : [])
  return [...new Set(list.filter((s) => STATUSES.includes(s)))]
}
// "Send" intervals in minutes — the same list as the page's dropdown. 0 = immediately.
export const DELAYS = [0, 60, 180, 300, 420, 720, 1440, 2880, 4320, 10080]

// ---- boards ---------------------------------------------------------------------------------------
export async function readBoards() {
  try {
    const j = JSON.parse(await fs.readFile(BOARDS_FILE, 'utf8'))
    return Array.isArray(j?.boards) ? j.boards : []
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
}

// Light shape check: the page owns the layout, the server only needs the fields it acts on.
function cleanBoards(input) {
  if (!Array.isArray(input)) throw new Error('boards must be a list')
  if (input.length > 200) throw new Error('too many boards')
  const str = (v, n) => String(v ?? '').slice(0, n)
  const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0)
  return input.map((b) => {
    const cards = (Array.isArray(b?.cards) ? b.cards : []).slice(0, 300).map((c) => ({
      id: str(c.id, 40),
      kind: ['start', 'msg', 'notify'].includes(c.kind) ? c.kind : 'msg',
      ...(c.kind === 'start' ? (() => { const st = startStatuses(c).length ? startStatuses(c) : ['dnp']; return { status: st[0], statuses: st } })() : {}),
      ...(c.kind === 'notify' ? { who: 'lead_setter' } : {}),
      template: c.template ? str(c.template, 200) : null,
      ...(c.kind !== 'notify' ? { delay: DELAYS.includes(Number(c.delay)) ? Number(c.delay) : 0 } : {}),
      x: num(c.x),
      y: num(c.y),
    }))
    const ids = new Set(cards.map((c) => c.id))
    const links = (Array.isArray(b?.links) ? b.links : []).slice(0, 1000)
      .filter((l) => ids.has(l?.from) && ids.has(l?.to))
      .map((l) => ({ from: str(l.from, 40), btn: Math.max(0, Math.min(9, num(l.btn))), to: str(l.to, 40) }))
    const v = b?.view || {}
    return {
      id: str(b?.id, 40),
      name: str(b?.name, 60).trim() || 'Untitled board',
      enabled: b?.enabled === true, // ON = works for real leads; Test leads work either way
      cards,
      links,
      view: { x: Number(v.x) || 0, y: Number(v.y) || 0, z: Math.min(1.6, Math.max(0.35, Number(v.z) || 1)) },
      updatedAt: num(b?.updatedAt) || Date.now(),
    }
  }).filter((b) => b.id)
}

async function writeJson(file, data) {
  await fs.mkdir(DIR, { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 1))
  await fs.rename(tmp, file) // atomic: a crash mid-write never leaves half a file
}

export async function saveBoards(input) {
  const boards = cleanBoards(input)
  await writeJson(BOARDS_FILE, { boards })
  return boards
}

// ---- DoubleTick templates (cached 5 min) -----------------------------------------------------------
let tplCache = { at: 0, list: null }

export const doubletickReady = () => Boolean(config.doubletick.apiKey)

async function dt(pathname, init = {}) {
  const res = await fetch(`${DT_BASE}${pathname}`, {
    ...init,
    headers: { Authorization: config.doubletick.apiKey, 'Content-Type': 'application/json', ...init.headers },
    signal: AbortSignal.timeout(15000),
  })
  const text = await res.text()
  let body = null
  try { body = text ? JSON.parse(text) : null } catch { body = { raw: text.slice(0, 300) } }
  if (!res.ok) {
    const msg = body?.message || body?.error || body?.raw || `HTTP ${res.status}`
    throw new Error(`DoubleTick ${res.status}: ${String(msg).slice(0, 200)}`)
  }
  return body
}

// DoubleTick → { name, language, category, body, buttons: [quick-reply texts] }.
function normTemplate(t) {
  const comps = Array.isArray(t?.components) ? t.components : []
  const body = comps.find((c) => String(c?.type).toUpperCase() === 'BODY')?.text || ''
  const btnComp = comps.find((c) => String(c?.type).toUpperCase() === 'BUTTONS' || String(c?.type).toUpperCase() === 'BUTTON')
  const buttons = (Array.isArray(btnComp?.buttons) ? btnComp.buttons : [])
    .filter((b) => String(b?.type).toUpperCase() === 'QUICK_REPLY')
    .map((b) => String(b.text || ''))
  // The business number the template belongs to (DoubleTick gives it as digits, e.g. 91XXXXXXXXXX).
  const waba = String(t?.wabaPhoneNumber || '').replace(/\D/g, '')
  return { name: String(t?.name || ''), language: String(t?.language || 'en'), category: String(t?.category || ''), body, buttons, wabaNumber: waba ? `+${waba}` : '' }
}

export async function listTemplates({ fresh = false } = {}) {
  if (!doubletickReady()) throw new Error('DOUBLETICK_API_KEY is not set')
  if (!fresh && tplCache.list && Date.now() - tplCache.at < 5 * 60 * 1000) return tplCache.list
  const j = await dt('/v2/templates') // approved templates only (DoubleTick's default)
  const raw = Array.isArray(j) ? j : (j?.templates || j?.data || [])
  const list = raw.map(normTemplate).filter((t) => t.name).sort((a, b) => a.name.localeCompare(b.name))
  tplCache = { at: Date.now(), list }
  return list
}

// ---- send log ---------------------------------------------------------------------------------------
async function logSend(entry) {
  try {
    await fs.mkdir(DIR, { recursive: true })
    await fs.appendFile(SENDS_FILE, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
  } catch (e) {
    console.error('[wa-retarget] could not write the send log:', e.message)
  }
  return entry
}

export async function recentSends(limit = 100) {
  try {
    const lines = (await fs.readFile(SENDS_FILE, 'utf8')).trim().split('\n').filter(Boolean)
    return lines.slice(-limit).reverse().map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
}

// ---- the trigger -------------------------------------------------------------------------------------
// Lead phone → E.164. Leads are stored as 10-digit Indian numbers (sometimes with 91); test leads carry a
// letter suffix, so anything that isn't plain digits is not a real number and is skipped.
function e164(phone) {
  const d = String(phone || '').replace(/^\+/, '')
  if (!/^\d{10,15}$/.test(d)) return null
  return d.length === 10 ? `+91${d}` : `+${d}`
}

// Body placeholders in order. Only the lead's name can be filled today; a template that needs anything else
// is skipped (and logged) rather than sent with a blank.
function placeholders(body, lead) {
  // DoubleTick wants ONE OBJECT PER VARIABLE, keyed by the variable's own name — [{ "1": "Hari" }] for
  // {{1}}, [{ "name": "Hari" }] for {{name}} — and no newlines, tabs or 4+ spaces in a value.
  const clean = (v) => String(v).replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim()
  const first = clean(String(lead.name || '').trim().split(/\s+/)[0] || '') || 'there'
  const vals = []
  const seen = new Set()
  for (const m of String(body).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) {
    const key = m[1]
    if (seen.has(key)) continue // {{1}} twice in a body is still one value
    seen.add(key)
    const k = key.toLowerCase()
    if (k === 'name' || k === '1' || k === 'first_name') vals.push({ [key]: first })
    else return { missing: key }
  }
  return { vals }
}

// ---- queue of delayed sends --------------------------------------------------------------------------
// One process owns the file; every read-modify-write goes through this chain so a status saved while the
// minute job runs can't lose an entry.
let queueLock = Promise.resolve()
function withQueue(fn) {
  const run = queueLock.then(async () => {
    let q = []
    try { q = JSON.parse(await fs.readFile(QUEUE_FILE, 'utf8')) } catch (e) { if (e.code !== 'ENOENT') throw e }
    if (!Array.isArray(q)) q = []
    const { queue, result } = await fn(q)
    if (queue.length !== q.length || queue.some((x, i) => x !== q[i])) await writeJson(QUEUE_FILE, queue) // only when it changed
    return result
  })
  queueLock = run.catch(() => {})
  return run
}

export async function queuedSends() {
  try { const q = JSON.parse(await fs.readFile(QUEUE_FILE, 'utf8')); return Array.isArray(q) ? q : [] } catch { return [] }
}

// The lead's call state when a send is scheduled; if it differs when the send is due, the lead moved on
// (booked, called again, coach took it …) and the old message would be wrong.
async function leadState(phone) {
  // + the coach's 1:1 status, so a delayed coach message drops when the coach changes the outcome.
  const { rows: [r] } = await query(`SELECT last_note_outcome, appt_at, hc_data->>'status' AS hc FROM leads WHERE phone = $1`, [phone])
  return r ? `${r.last_note_outcome || ''}|${r.appt_at ? new Date(r.appt_at).toISOString() : ''}|${r.hc || ''}` : null
}
// A send queued before the coach part was added has a 2-part state — compare only those parts.
function sameState(saved, now) {
  if (saved === now) return true
  const a = String(saved ?? '').split('|'), b = String(now ?? '').split('|')
  return a.length === 2 && b.length === 3 && a[0] === b[0] && a[1] === b[1]
}

// Send one template to one lead now (or log a dry run when sending is off). `opts.lead` = { name } for a
// test number (not in the leads table); `opts.force` = a test send, which always really sends.
async function sendNow(base, templateName, phone, opts = {}) {
  const to = e164(phone)
  if (!to) return logSend({ ...base, result: 'skipped', why: 'not a real phone number (test lead?)' })
  if (!doubletickReady()) return logSend({ ...base, result: 'skipped', why: 'DOUBLETICK_API_KEY not set' })
  const tpl = (await listTemplates()).find((t) => t.name === templateName)
  if (!tpl) return logSend({ ...base, result: 'skipped', why: 'template not found / not approved in DoubleTick' })
  // From: DOUBLETICK_WABA_NUMBER if set, else the business number the template belongs to.
  const from = config.doubletick.wabaNumber || tpl.wabaNumber
  if (!from) return logSend({ ...base, result: 'skipped', why: 'no business number (set DOUBLETICK_WABA_NUMBER)' })
  const lead = opts.lead || (await query('SELECT name FROM leads WHERE phone = $1', [phone])).rows[0]
  if (!lead) return logSend({ ...base, result: 'skipped', why: 'lead not found' })
  const ph = placeholders(tpl.body, lead)
  if (ph.missing) return logSend({ ...base, result: 'skipped', why: `template needs {{${ph.missing}}}, which the sender can't fill yet` })

  const message = {
    from,
    to,
    content: {
      templateName: tpl.name,
      language: tpl.language,
      ...(ph.vals.length ? { templateData: { body: { placeholders: ph.vals } } } : {}),
    },
  }
  // The local backend reads the LIVE database: unless sending is switched on, only log what would go.
  if (!config.doubletick.send && !opts.force) return logSend({ ...base, result: 'dry_run', why: 'WA_RETARGET_SEND is not "true"' })
  const r = await dt('/v2/whatsapp/message/template', { method: 'POST', body: JSON.stringify({ messages: [message] }) })
  const m = Array.isArray(r?.messages) ? r.messages[0] : null
  const ok = m && String(m.status).toUpperCase() !== 'FAILED'
  return logSend({ ...base, result: ok ? 'sent' : 'failed', messageId: m?.messageId || null, why: ok ? undefined : (m?.errorMessage || 'no message in the reply') })
}

/**
 * A lead's status just changed — send the template of the board that starts from it, now or after the
 * card's interval. Fire-and-forget: never throws, never blocks the save that called it.
 * @param {{ phone: string, status: string, by?: number|string }} e
 */
export async function onLeadStatus({ phone, status, by = null }) {
  try {
    if (!STATUSES.includes(status)) return
    // Any message still waiting for this lead belonged to its old status — drop it.
    const dropped = await withQueue((q) => {
      const keep = q.filter((x) => x.phone !== phone)
      return { queue: keep, result: q.filter((x) => x.phone === phone) }
    })
    for (const x of dropped) await logSend({ phone, status: x.status, by: x.by, board: x.board, template: x.template, result: 'cancelled', why: `lead got a new status (${status}) before it was due` })

    // Real leads: only boards switched ON (the board's ON / OFF switch on the page).
    const boards = (await readBoards()).filter((b) => b.enabled)
    const starts = boards.flatMap((b) => b.cards.filter((c) => c.kind === 'start' && startStatuses(c).includes(status)).map((c) => ({ b, c })))
    if (!starts.length) return // no board that is ON starts from this status
    const base = { phone, status, by }
    // The page warns before a status starts two boards; if it happened anyway, the most recently edited wins.
    const { b: board, c: card } = starts.sort((x, y) => (y.b.updatedAt || 0) - (x.b.updatedAt || 0))[0]
    Object.assign(base, { board: board.name, template: card.template, ...(starts.length > 1 ? { clash: starts.length } : {}) })
    if (!card.template) return logSend({ ...base, result: 'skipped', why: 'the start card has no template' })
    if (!e164(phone)) return logSend({ ...base, result: 'skipped', why: 'not a real phone number (test lead?)' })

    const delay = Number(card.delay) || 0
    if (delay > 0) {
      const dueAt = new Date(Date.now() + delay * 60 * 1000).toISOString()
      const state = await leadState(phone)
      await withQueue((q) => ({ queue: [...q, { ...base, boardId: board.id, cardId: card.id, dueAt, state }], result: null }))
      return logSend({ ...base, result: 'scheduled', dueAt })
    }
    return await sendNow(base, card.template, phone)
  } catch (e) {
    return logSend({ phone, status, by, result: 'failed', why: String(e.message || e).slice(0, 300) })
  }
}

// Every minute (index.js): send what is due, skip what no longer fits.
export async function tickQueue() {
  const now = Date.now()
  const due = await withQueue((q) => ({
    queue: q.filter((x) => new Date(x.dueAt).getTime() > now),
    result: q.filter((x) => new Date(x.dueAt).getTime() <= now),
  }))
  if (!due.length) return { note: 'nothing due', counts: { Due: 0 } }
  const boards = await readBoards()
  let sent = 0
  for (const x of due) {
    const base = { phone: x.phone, status: x.status, by: x.by, board: x.board, template: x.template, scheduledFor: x.dueAt, ...(x.button ? { button: x.button } : {}) }
    try {
      const board = boards.find((b) => b.id === x.boardId)
      if (board && !board.enabled && !x.test) {
        await logSend({ ...base, result: 'skipped', why: 'the board was switched OFF before it was due' })
        continue
      }
      const card = board?.cards.find((c) => c.id === x.cardId)
      const fits = x.kind === 'reply'
        ? card && card.kind === 'msg' && card.template
        : card && card.kind === 'start' && startStatuses(card).includes(x.status) && card.template
      if (!fits) {
        await logSend({ ...base, result: 'skipped', why: 'the board or its start card changed before it was due' })
        continue
      }
      const test = x.test ? await testContact(x.phone) : null
      if (x.test && !test) {
        await logSend({ ...base, test: true, result: 'skipped', why: 'test number expired' })
        continue
      }
      if (!test && !sameState(x.state, await leadState(x.phone))) {
        await logSend({ ...base, result: 'skipped', why: 'the lead moved on (its call state changed) before it was due' })
        continue
      }
      await sendNow({ ...base, template: card.template, ...(test ? { test: true } : {}) }, card.template, x.phone,
        test ? { lead: { name: test.name }, force: true } : {})
      sent += 1
    } catch (e) {
      await logSend({ ...base, result: 'failed', why: String(e.message || e).slice(0, 300) })
    }
  }
  return { note: `${due.length} due · ${sent} handed to the sender`, counts: { Due: due.length, Handed: sent } }
}

// ---- replies: a lead tapped a quick-reply button ----------------------------------------------------
// DoubleTick's MESSAGE_RECEIVED body, read defensively (field placement differs a little between event
// versions). Returns null for anything that is not a button tap on a template.
export function readButtonTap(body) {
  const b = body && typeof body === 'object' ? body : {}
  const d = b.data && typeof b.data === 'object' ? b.data : {}
  const msg = (b.message && typeof b.message === 'object' ? b.message : d.message) || {}
  const event = String(b.event || b.eventType || b.type || d.event || '').toUpperCase()
  if (event && event !== 'MESSAGE_RECEIVED') return null
  if (String(msg.type || '').toUpperCase() !== 'BUTTON') return null
  const text = String(msg.text ?? msg.button?.text ?? '').trim()
  const template = String(b.dtPairedTemplateName || d.dtPairedTemplateName || msg.dtPairedTemplateName || '').trim()
  const from = String(b.from || d.from || msg.from || '').replace(/\D/g, '')
  if (!text || !template || from.length < 10) return null
  return { text, template, from }
}

// The lead a WhatsApp number belongs to (leads are stored as 10 digits; some with 91 in front).
async function leadByWhatsApp(digits) {
  const last10 = digits.slice(-10)
  const { rows: [lead] } = await query(
    `SELECT phone, name, assigned_user_id FROM leads WHERE phone = ANY($1::text[]) ORDER BY registered_at DESC NULLS LAST LIMIT 1`,
    [[last10, `91${last10}`, digits]],
  )
  return lead || null
}

// Notify the setter who has this lead — a desktop / phone push plus a live event for an open page.
async function notifySetter(base, lead, tap, force = false) {
  if (!lead.assigned_user_id) return logSend({ ...base, result: 'skipped', why: 'the lead has no setter' })
  if (!config.doubletick.send && !force) return logSend({ ...base, result: 'dry_run', why: `would notify setter #${lead.assigned_user_id} (WA_RETARGET_SEND is not "true")` })
  const who = String(lead.name || lead.phone).slice(0, 60)
  sendPush([lead.assigned_user_id], { title: `${base.test ? 'TEST · ' : ''}WhatsApp reply — ${who}`, body: `Tapped “${tap.text}” on ${tap.template}. Call them now.`, open: `lead:${lead.phone}`, tag: `wa-${lead.phone}` })
  publish(lead.assigned_user_id, 'wa.reply', { phone: lead.phone, name: lead.name, button: tap.text, template: tap.template })
  return logSend({ ...base, result: 'notified', setterId: Number(lead.assigned_user_id), name: String(lead.name || '').slice(0, 60), why: `setter #${lead.assigned_user_id}` })
}

// A setter's own WhatsApp reply alerts (their bell list), newest first — last 3 days, at most 50. The log
// is re-read only when it changed, since every open setter page asks every 30 s.
let notifiedCache = { mtime: 0, list: [] }
export async function myReplies(userId) {
  const uid = Number(userId)
  if (!uid) return []
  let st
  try { st = await fs.stat(SENDS_FILE) } catch (e) { if (e.code === 'ENOENT') return []; throw e }
  if (st.mtimeMs !== notifiedCache.mtime) {
    const lines = (await fs.readFile(SENDS_FILE, 'utf8')).trim().split('\n').slice(-5000)
    const list = []
    for (const l of lines) {
      if (!l.includes('"notified"')) continue
      try {
        const j = JSON.parse(l)
        const sid = Number(j.setterId) || Number(String(j.why || '').match(/setter #(\d+)/)?.[1]) || 0
        if (j.result === 'notified' && sid) list.push({ at: j.at, phone: j.phone, name: j.name || '', button: j.button || '', template: j.template || '', test: Boolean(j.test), sid })
      } catch { /* a broken line is skipped */ }
    }
    notifiedCache = { mtime: st.mtimeMs, list }
  }
  const since = Date.now() - 3 * 24 * 60 * 60 * 1000
  return notifiedCache.list
    .filter((r) => r.sid === uid && new Date(r.at).getTime() > since)
    .slice(-50).reverse()
    .map(({ sid, ...r }) => r) // eslint-disable-line no-unused-vars
}

// Retries of the same webhook body are ignored for a day.
const seenTaps = new Map()
function firstTime(key) {
  const now = Date.now()
  for (const [k, t] of seenTaps) if (now - t > 24 * 60 * 60 * 1000) seenTaps.delete(k)
  if (seenTaps.has(key)) return false
  seenTaps.set(key, now)
  return true
}

/**
 * A lead tapped a button on one of our templates — follow that button's wires. Never throws.
 * @param {object} body the webhook body; @param {string} key a hash of it, for retries
 */
export async function handleButtonTap(body, key) {
  const tap = readButtonTap(body)
  if (!tap) return
  if (key && !firstTime(key)) return
  const base0 = { phone: tap.from.slice(-10), status: 'reply', button: tap.text, template: tap.template }
  try {
    // A number typed into the board's Test box wins over the leads table for its 7 days.
    const test = await testContact(tap.from)
    const lead = test
      ? { phone: test.phone, name: test.name, assigned_user_id: test.setterId || null }
      : await leadByWhatsApp(tap.from)
    if (!lead) return logSend({ ...base0, result: 'skipped', why: 'no lead with this WhatsApp number' })
    const base = { ...base0, phone: lead.phone, ...(test ? { test: true } : {}) }
    const force = Boolean(test)
    const tpl = (await listTemplates()).find((t) => t.name === tap.template)
    const btn = tpl ? tpl.buttons.findIndex((x) => x.trim().toLowerCase() === tap.text.toLowerCase()) : -1
    if (btn < 0) return logSend({ ...base, result: 'skipped', why: 'that button is not on the template (template changed?)' })

    // Every card that sent this template; the wires from this button, newest board first.
    // Real leads follow only boards switched ON; a Test number follows every board.
    const boards = (await readBoards()).filter((b) => test || b.enabled).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    const wires = boards.flatMap((b) => {
      const byId = new Map(b.cards.map((c) => [c.id, c]))
      return b.links
        .filter((l) => l.btn === btn && byId.get(l.from)?.template === tap.template && byId.get(l.from)?.kind !== 'notify')
        .map((l) => ({ b, to: byId.get(l.to) }))
        .filter((w) => w.to)
    })
    if (!wires.length) return logSend({ ...base, result: 'skipped', why: test ? 'this button is not wired on any board' : 'this button is not wired on any board that is ON' })

    // Next message: one, even if two boards wire it (the page warns about that clash) — the newest board wins.
    const next = wires.find((w) => w.to.kind === 'msg' && w.to.template)
    if (next) {
      const nb = { ...base, board: next.b.name, template: next.to.template }
      const delay = Number(next.to.delay) || 0
      if (delay > 0) {
        const dueAt = new Date(Date.now() + delay * 60 * 1000).toISOString()
        const state = await leadState(lead.phone)
        await withQueue((q) => ({
          // nb carries test: true for a test number, so the minute job sends it for real too.
          queue: [...q.filter((x) => x.phone !== lead.phone), { ...nb, kind: 'reply', boardId: next.b.id, cardId: next.to.id, dueAt, state }],
          result: null,
        }))
        await logSend({ ...nb, result: 'scheduled', dueAt })
      } else {
        await sendNow(nb, next.to.template, lead.phone, test ? { lead: { name: test.name }, force } : {})
      }
    }
    // Notify setter: once, however many boards wire it.
    const notify = wires.find((w) => w.to.kind === 'notify')
    if (notify) await notifySetter({ ...base, board: notify.b.name, template: tap.template }, lead, tap, force)
  } catch (e) {
    await logSend({ ...base0, result: 'failed', why: String(e.message || e).slice(0, 300) })
  }
}

// ---- test sends ---------------------------------------------------------------------------------------
async function readTests() {
  try {
    const list = JSON.parse(await fs.readFile(TESTS_FILE, 'utf8'))
    const cutoff = Date.now() - TEST_DAYS * 24 * 60 * 60 * 1000
    return Array.isArray(list) ? list.filter((t) => new Date(t.at).getTime() > cutoff) : []
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
}
// The test row a WhatsApp number belongs to (matched on its last 10 digits), or null.
async function testContact(digits) {
  const last10 = String(digits || '').replace(/\D/g, '').slice(-10)
  if (last10.length < 10) return null
  return (await readTests()).find((t) => t.phone === last10) || null
}

/**
 * Board → Test: send the chosen start card's template to each typed person, now and for real.
 * @param {{ boardId: string, cardId: string, people: Array<{name, phone, setterId?, setterName?, hcId?, hcName?}>, by }} p
 * @returns {Promise<object[]>} one log entry per person
 */
export async function testSend({ boardId, cardId, people, by = null }) {
  const board = (await readBoards()).find((b) => b.id === boardId)
  const card = board?.cards.find((c) => c.id === cardId && c.kind === 'start')
  if (!card) throw new Error('pick a start card on this board first')
  if (!card.template) throw new Error('that start card has no template yet')
  const rows = (Array.isArray(people) ? people : []).slice(0, 10).map((p) => ({
    name: String(p?.name || '').trim().slice(0, 60),
    phone: String(p?.phone || '').replace(/\D/g, '').slice(-10),
    setterId: Number(p?.setterId) || null,
    setterName: String(p?.setterName || '').slice(0, 60),
    hcId: Number(p?.hcId) || null,
    hcName: String(p?.hcName || '').slice(0, 60),
  }))
  if (!rows.length) throw new Error('add at least one person')
  const bad = rows.find((r) => !r.name || !/^[6-9]\d{9}$/.test(r.phone))
  if (bad) throw new Error(`check the name and the 10-digit mobile number${bad.name ? ` of ${bad.name}` : ''}`)
  // Remember them first, so a fast tap on the phone already finds its setter.
  const now = new Date().toISOString()
  const keep = (await readTests()).filter((t) => !rows.some((r) => r.phone === t.phone))
  await writeJson(TESTS_FILE, [...keep, ...rows.map((r) => ({ ...r, boardId, at: now, by }))])
  const out = []
  for (const r of rows) {
    const base = { phone: r.phone, status: startStatuses(card)[0] || card.status, by, board: board.name, template: card.template, test: true }
    out.push(await sendNow(base, card.template, r.phone, { lead: { name: r.name }, force: true }))
  }
  return out
}

// Setters and coaches for the Test box's pickers (switched-off users left out).
export async function testPeople() {
  const { rows } = await query(
    `SELECT id, name, role FROM users WHERE role IN ('telecaller', 'health_coach') AND enabled IS NOT FALSE ORDER BY name`)
  return {
    setters: rows.filter((u) => u.role === 'telecaller').map((u) => ({ id: u.id, name: u.name })),
    coaches: rows.filter((u) => u.role === 'health_coach').map((u) => ({ id: u.id, name: u.name })),
  }
}
