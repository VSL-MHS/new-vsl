// ============================================================
// Every Tata (Smartflo) call — outgoing AND incoming, dialled from the app or
// not — kept as one row per call, so the Sales Board's Call talk time cards
// count what Tata actually connected (the user's call, 2026-11-16).
//
// Two ways in, both idempotent (one row per Tata call, matched on any shared id):
//   1. the live hang-up webhook (webhook.js) — the moment a call ends;
//   2. the 'tata-calls' job — Tata's call-records API every 10 minutes (catches
//      anything the webhook missed, and fills the last 31 days once).
//
// Tata's exact field names have never been seen outside the live server's log,
// so the raw payload is kept and every number is READ from it here. When the
// reading rules change, PARSER_V goes up and the job re-reads the stored rows.
// The setter on a call comes from their Tata IDs in All Users (sf_ext / sf_agent
// / sf_caller, or their own phone as Tata's follow-me number).
// ============================================================
import { query } from '../../db.js'
import { config } from '../../config.js'
import { getSettings, setSetting } from '../settings.js'
import { fetchSmartfloRecords } from './records.smartflo.js'

export const PARSER_V = 1
export const RAW_KEEP_DAYS = 90 // raw payloads are dropped after this; the numbers stay
const MERGE_SECS = 5            // a webhook row and a records row with no shared id: same customer, start within 5 s

const digits = (v) => String(v ?? '').replace(/\D/g, '')
const last10 = (v) => digits(v).slice(-10)
const pick = (p, ...names) => {
  for (const n of names) { const v = p[n]; if (v != null && String(v).trim() !== '') return v }
  return null
}

// Every plain value inside a field that may be a string, a number, an object
// ({ name, number }), a list of those, or the same as a JSON string.
function flat(v, out = []) {
  if (v == null || v === '') return out
  if (Array.isArray(v)) { for (const x of v) flat(x, out); return out }
  if (typeof v === 'object') { for (const x of Object.values(v)) flat(x, out); return out }
  const s = String(v).trim()
  if (s.startsWith('[') || s.startsWith('{')) { try { return flat(JSON.parse(s), out) } catch { /* plain text */ } }
  if (s) out.push(s)
  return out
}

// Tata's clock: epoch seconds or ms, "YYYY-MM-DD HH:MM:SS" / "DD-MM-YYYY HH:MM:SS"
// in IST, or ISO with its own zone. "0" (not answered) and durations → null.
export function tataTime(v) {
  if (v == null || v === '') return null
  const s = String(v).trim()
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s)
    if (n < 1e9) return null
    return new Date(n > 1e12 ? n : n * 1000)
  }
  let m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s)
  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}+05:30`)
  m = /^(\d{2})[-/](\d{2})[-/](\d{4})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s)
  if (m) return new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6] || '00'}+05:30`)
  const t = Date.parse(s)
  return Number.isNaN(t) ? null : new Date(t)
}

// Seconds from 75 · "75" · "00:01:15" · "1:15". Anything else → null.
export function tataSecs(v) {
  if (v == null || v === '') return null
  const s = String(v).trim()
  const hms = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(s)
  if (hms) return hms[3] != null ? Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]) : Number(hms[1]) * 60 + Number(hms[2])
  const n = Number(s)
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null
}

// users rows → { agent: Map(key → user id), did: Map(last10 → user id) }.
// A key two people share is ambiguous (null) and never used to link a call.
export function buildUserIndex(users) {
  const agent = new Map(); const did = new Map()
  const put = (m, k, id) => {
    if (!k || k.length < 6) return
    if (m.has(k) && m.get(k) !== id) m.set(k, null)
    else m.set(k, id)
  }
  for (const u of users || []) {
    for (const v of [u.sf_ext, u.sf_agent, u.sf_caller]) { const d = digits(v); put(agent, d, u.id); put(agent, d.slice(-10), u.id) }
    put(did, last10(u.sf_caller), u.id)
  }
  // Their own phone (Tata's follow-me number) last, so it never shadows a Tata ID.
  for (const u of users || []) { const k = last10(u.phone); if (k.length === 10 && !agent.has(k)) agent.set(k, u.id) }
  return { agent, did }
}

const STATUS_NO = /missed|no.?answer|unanswered|fail|cancel|reject|busy|not.?connected|abandon/
const STATUS_YES = /answered|connected|complete|success/

// One Tata payload (webhook or call record) → the row we keep. Pure: the only
// outside input is the users index. fallbackAt = when to date a call that has
// no time at all (the webhook passes "now": the call just ended).
export function readTataCall(raw, idx = { agent: new Map(), did: new Map() }, { fallbackAt = null } = {}) {
  const p = raw && typeof raw === 'object' ? raw : {}

  // Every id Tata gave this call (plain `id` only when long enough to be a call id).
  const keys = [...new Set(
    ['uuid', 'call_uuid', 'call_id', 'callId', 'ref_id', 'reference_id', 'unique_id', 'id']
      .map((k) => (p[k] == null ? '' : String(p[k]).trim()))
      .filter((v, i, a) => v.length >= (a.length - 1 === i ? 16 : 8)),
  )]

  const dirRaw = String(pick(p, 'direction', 'call_direction', 'call_type', 'service', 'type') || '').toLowerCase()
  let direction = /inbound|incoming|ivr|^in$/.test(dirRaw) ? 'in'
    : /out|click|c2c|dial|api|broadcast|campaign|manual/.test(dirRaw) ? 'out' : ''

  const callerNum = last10(pick(p, 'caller_id_number', 'caller_id_num', 'caller_number', 'from_number', 'caller'))
  const toNum = last10(pick(p, 'call_to_number', 'destination_number', 'destination', 'called_number', 'to_number'))
  const clientNum = last10(pick(p, 'customer_no_with_prefix', 'client_number', 'customer_number', 'customer_no'))
  const didNum = last10(pick(p, 'did_number', 'did', 'virtual_number'))
  // No direction field: the setter's own number (their caller ID) tells it.
  if (!direction) {
    if (callerNum && idx.did.get(callerNum)) direction = 'out'
    else if (toNum && idx.did.get(toNum)) direction = 'in'
  }
  const customer = clientNum || (direction === 'in' ? callerNum : toNum) || ''
  const did = didNum || (direction === 'in' ? toNum : direction === 'out' ? callerNum : '') || ''

  // Who was on the call: the answering agent first, then any agent field, then
  // the agents a missed call rang; their caller ID (DID) only as a last resort.
  const agentIds = [...new Set(flat([
    p.answered_agent_number, p.answered_agent, p.answered_agent_id, p.agent_number, p.agent_number_with_prefix,
    p.agent_id, p.agent_phone, p.agent, p.agent_extension, p.extension, p.missed_agent,
  ]).map(digits).filter((d) => d.length >= 6))]
  let userId = null
  for (const a of agentIds) { userId = idx.agent.get(a) ?? idx.agent.get(a.slice(-10)) ?? null; if (userId) break }
  if (!userId && did) userId = idx.did.get(did) ?? null
  const agentName = String(pick(p, 'answered_agent_name', 'agent_name')
    || flat(p.answered_agent).find((s) => !/\d{6,}/.test(s)) || '').slice(0, 80)

  // When. Call records may split it into date + time.
  const dateTime = p.date && p.time ? `${p.date} ${p.time}` : null
  const startedAt = tataTime(pick(p, 'start_stamp', 'start_time', 'call_start_time', 'started_at', 'initiated_at', 'date_time', 'call_date_time'))
    || tataTime(dateTime)
  const custAnsAt = tataTime(p.customer_answer_stamp)
  const ansAt = tataTime(pick(p, 'answer_stamp', 'answer_time', 'answered_at'))
  const endedAt = tataTime(pick(p, 'end_stamp', 'end_time', 'call_end_time', 'hangup_time', 'ended_at'))

  // Connected = the other side picked up (out: the customer; in: the setter).
  // Tata's status is the authority; a status without letters (an HTTP code) isn't one.
  let st = String(pick(p, 'call_status', 'status', 'call_result', 'disposition') || '').toLowerCase().trim()
  if (!/[a-z]/.test(st)) st = ''
  const connFlag = String(pick(p, 'call_connected') ?? '').toLowerCase()
  const connected = st ? (STATUS_YES.test(st) && !STATUS_NO.test(st))
    : connFlag ? /^(1|true|yes)$/.test(connFlag)
      : !!custAnsAt

  // Talk = the two people actually talking: from the customer's answer to the
  // hang-up when Tata gives that stamp, else Tata's own talk/bill seconds.
  const total = tataSecs(pick(p, 'duration', 'call_duration', 'total_duration'))
  const billsec = tataSecs(pick(p, 'billsec', 'bill_sec'))
  const answered = tataSecs(pick(p, 'answered_seconds', 'talk_time', 'talk_duration', 'conversation_duration', 'answered_duration'))
  const outSec = tataSecs(p.outbound_sec)
  let talk = 0; let talkFrom = connected ? '' : 'not connected'
  if (connected) {
    if (custAnsAt && endedAt && endedAt > custAnsAt) { talk = (endedAt - custAnsAt) / 1000; talkFrom = 'customer_answer_stamp' }
    else if (answered != null) { talk = answered; talkFrom = 'answered_seconds' }
    else if (direction !== 'in' && outSec != null) { talk = outSec; talkFrom = 'outbound_sec' }
    else if (billsec != null) { talk = billsec; talkFrom = 'billsec' }
    else if (ansAt && endedAt && endedAt > ansAt) { talk = (endedAt - ansAt) / 1000; talkFrom = 'answer_stamp' }
    else if (total != null) { talk = total; talkFrom = 'duration' }
    else talkFrom = 'no time given'
  }
  talk = Math.max(0, Math.min(Math.round(talk), 6 * 3600))

  const callAt = startedAt || ansAt || custAnsAt || endedAt
    || (fallbackAt ? new Date(new Date(fallbackAt).getTime() - (total || 0) * 1000) : null)

  return {
    keys, direction, connected, userId, customer, did, agentIds: agentIds.slice(0, 8), agentName,
    status: st.slice(0, 40), callAt, answeredAt: custAnsAt || ansAt, endedAt,
    durationSecs: total, talkSecs: talk, talkFrom,
    recordingUrl: pick(p, 'recording_url', 'recording', 'call_recording', 'recording_url_v1', 'recording_file') || null,
  }
}

// ---- storage ----
let _ready = null
export function ensureTataCalls() {
  if (!_ready) {
    _ready = query(`CREATE TABLE IF NOT EXISTS tata_calls (
        id            BIGSERIAL PRIMARY KEY,
        call_key      TEXT NOT NULL UNIQUE,
        keys          TEXT[] NOT NULL DEFAULT '{}',
        call_at       TIMESTAMPTZ NOT NULL,
        direction     TEXT NOT NULL DEFAULT '',
        connected     BOOLEAN NOT NULL DEFAULT false,
        talk_secs     INT NOT NULL DEFAULT 0,
        duration_secs INT,
        user_id       INT,
        customer      TEXT NOT NULL DEFAULT '',
        did           TEXT NOT NULL DEFAULT '',
        agent_ids     TEXT[] NOT NULL DEFAULT '{}',
        agent_name    TEXT NOT NULL DEFAULT '',
        status        TEXT NOT NULL DEFAULT '',
        talk_from     TEXT NOT NULL DEFAULT '',
        answered_at   TIMESTAMPTZ,
        ended_at      TIMESTAMPTZ,
        recording_url TEXT,
        from_hook     BOOLEAN NOT NULL DEFAULT false,
        from_records  BOOLEAN NOT NULL DEFAULT false,
        raw_hook      JSONB,
        raw_records   JSONB,
        parser_v      INT NOT NULL DEFAULT 0,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at    TIMESTAMPTZ NOT NULL DEFAULT now() )`)
      .then(() => query(`CREATE INDEX IF NOT EXISTS tata_calls_user_at ON tata_calls (user_id, call_at)`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS tata_calls_at ON tata_calls (call_at)`))
      .then(() => query(`CREATE INDEX IF NOT EXISTS tata_calls_keys ON tata_calls USING gin (keys)`))
      // A lead's recordings (tataRecordingSql) — by number, then time.
      .then(() => query(`CREATE INDEX IF NOT EXISTS tata_calls_customer_at ON tata_calls (customer, call_at)`))
      .catch((e) => { _ready = null; throw e })
  }
  return _ready
}

// Read-only check for the cards: never creates the table (the local copy of the
// app points at the live database).
let _tableSeen = false // the table is never dropped, so once seen it stays
export async function tataCallsReady() {
  if (_tableSeen) return true
  const { rows } = await query(`SELECT to_regclass('public.tata_calls') IS NOT NULL AS ok`)
  _tableSeen = !!rows[0]?.ok
  return _tableSeen
}

// The call recording for a saved call note when the app has none — the setter
// dialled straight from the Tata softphone, so the note has no app call (the
// user's call, 2026-11-17: completed calls showed no recording). Tata's
// recording of the CONNECTED call to that number nearest the note: from 3 h
// before it to 10 min after (any time when there is no note). Returns SQL text
// for a SELECT list ('NULL' while the Tata call log doesn't exist yet — never
// creates it). phoneExpr / atExpr are the caller's own column expressions.
// sinceExpr (optional) = when the lead registered: a call made BEFORE that is never
// theirs (the user's call, 2026-12-03 — never-called new leads showed a setter's
// Sep / Nov call to the same number, because "any time" had no lower bound).
export async function tataRecordingSql(phoneExpr, atExpr, sinceExpr = null) {
  if (!(await tataCallsReady())) return 'NULL'
  return `(SELECT t.recording_url FROM tata_calls t
     WHERE t.customer = right(regexp_replace(${phoneExpr}, '[^0-9]', '', 'g'), 10)
       AND t.connected AND t.recording_url ~ '^https?://'
       AND (${atExpr} IS NULL OR t.call_at BETWEEN ${atExpr} - interval '3 hours' AND ${atExpr} + interval '10 minutes')
       ${sinceExpr ? `AND (${sinceExpr} IS NULL OR t.call_at >= ${sinceExpr} - interval '10 minutes')` : ''}
     ORDER BY abs(EXTRACT(EPOCH FROM t.call_at - COALESCE(${atExpr}, now()))) LIMIT 1)`
}

// The users index, cached for a minute (one lookup per call would be wasteful).
let _idx = null; let _idxAt = 0
export async function userIndex({ fresh = false } = {}) {
  if (!fresh && _idx && Date.now() - _idxAt < 60_000) return _idx
  const { rows } = await query(`SELECT id, phone, sf_ext, sf_agent, sf_caller FROM users`)
  _idx = buildUserIndex(rows); _idxAt = Date.now()
  return _idx
}

const COLS = (n) => [n.callAt, n.direction, n.connected, n.talkSecs, n.durationSecs, n.userId, n.customer, n.did,
  n.agentIds, n.agentName, n.status, n.talkFrom, n.answeredAt, n.endedAt, n.recordingUrl]

// Save one Tata payload. source: 'hook' (live webhook) | 'records' (call-records
// API). Merges into the row for the same call when one exists; returns
// { id, created } or null when the payload can't be dated or identified.
export async function saveTataCall(raw, { source = 'hook', idx = null, fallbackAt = null, _retry = false } = {}) {
  if (!raw || typeof raw !== 'object') return null
  await ensureTataCalls()
  idx = idx || await userIndex()
  const hook = source === 'hook'
  const n0 = readTataCall(raw, idx, { fallbackAt })
  if (!n0.callAt) return null

  // The same call already kept? By any shared id, else (other source only) by
  // the same customer within a few seconds.
  let cur = null
  if (n0.keys.length) cur = (await query(`SELECT * FROM tata_calls WHERE keys && $1::text[] LIMIT 1`, [n0.keys])).rows[0]
  if (!cur && n0.customer) {
    cur = (await query(
      `SELECT * FROM tata_calls
        WHERE customer = $1 AND call_at BETWEEN $2::timestamptz - make_interval(secs => $3) AND $2::timestamptz + make_interval(secs => $3)
          AND ${hook ? 'NOT from_hook' : 'NOT from_records'}
        ORDER BY abs(EXTRACT(EPOCH FROM call_at - $2::timestamptz)) LIMIT 1`,
      [n0.customer, n0.callAt, MERGE_SECS])).rows[0]
  }

  if (cur) {
    const rawHook = hook ? raw : cur.raw_hook
    const rawRec = hook ? cur.raw_records : raw
    // Read both together (the records API's fields win where both have one).
    const n = readTataCall({ ...(rawHook || {}), ...(rawRec || {}) }, idx, { fallbackAt: cur.call_at })
    const keys = [...new Set([...(cur.keys || []), ...n0.keys, ...n.keys])]
    await query(
      `UPDATE tata_calls SET
          call_at = COALESCE($2, call_at), direction = $3, connected = $4, talk_secs = $5, duration_secs = $6,
          user_id = $7, customer = $8, did = $9, agent_ids = $10, agent_name = $11, status = $12, talk_from = $13,
          answered_at = $14, ended_at = $15, recording_url = COALESCE($16, recording_url),
          keys = $17, ${hook ? 'raw_hook = $18, from_hook = true' : 'raw_records = $18, from_records = true'},
          parser_v = $19, updated_at = now()
        WHERE id = $1`,
      [cur.id, ...COLS(n), keys, JSON.stringify(raw), PARSER_V])
    return { id: Number(cur.id), created: false }
  }

  const callKey = n0.keys[0] || `${source}:${n0.customer}:${n0.agentIds[0] || n0.did}:${n0.callAt.getTime()}`
  const { rows } = await query(
    `INSERT INTO tata_calls (call_at, direction, connected, talk_secs, duration_secs, user_id, customer, did,
        agent_ids, agent_name, status, talk_from, answered_at, ended_at, recording_url,
        call_key, keys, ${hook ? 'raw_hook, from_hook' : 'raw_records, from_records'}, parser_v)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,true,$19)
     ON CONFLICT (call_key) DO NOTHING RETURNING id`,
    [...COLS(n0), callKey, n0.keys, JSON.stringify(raw), PARSER_V])
  if (rows[0]) return { id: Number(rows[0].id), created: true }
  // Lost a race with the other delivery of the same call → merge into it instead.
  return _retry ? null : saveTataCall(raw, { source, idx, fallbackAt, _retry: true })
}

// ---- upkeep (run by the 'tata-calls' job) ----
// 1. Rows read with older rules → read again from their raw payloads.
// 2. The Tata IDs in All Users changed → link the calls nobody had yet (only
//    unlinked ones: a caller ID handed to a new setter never rewrites the past).
// 3. Raw payloads older than RAW_KEEP_DAYS → dropped (the numbers stay).
let _idxSig = null
export async function tataUpkeep({ days = 35 } = {}) {
  await ensureTataCalls()
  const idx = await userIndex({ fresh: true })
  let reread = 0; let linked = 0
  for (;;) {
    const { rows } = await query(
      `SELECT id, call_at, raw_hook, raw_records FROM tata_calls
        WHERE parser_v < $1 AND (raw_hook IS NOT NULL OR raw_records IS NOT NULL)
        ORDER BY id LIMIT 1000`, [PARSER_V])
    if (!rows.length) break
    for (const r of rows) {
      const n = readTataCall({ ...(r.raw_hook || {}), ...(r.raw_records || {}) }, idx, { fallbackAt: r.call_at })
      await query(
        `UPDATE tata_calls SET call_at = COALESCE($2, call_at), direction = $3, connected = $4, talk_secs = $5, duration_secs = $6,
            user_id = $7, customer = $8, did = $9, agent_ids = $10, agent_name = $11, status = $12, talk_from = $13,
            answered_at = $14, ended_at = $15, recording_url = COALESCE($16, recording_url), parser_v = $17, updated_at = now()
          WHERE id = $1`, [r.id, ...COLS(n), PARSER_V])
      reread++
    }
  }
  const sig = JSON.stringify([[...idx.agent].sort(), [...idx.did].sort()])
  if (sig !== _idxSig) {
    const { rows } = await query(
      `SELECT id, agent_ids, did FROM tata_calls
        WHERE user_id IS NULL AND call_at > now() - make_interval(days => $1)`, [days])
    for (const r of rows) {
      let uid = null
      for (const a of r.agent_ids || []) { uid = idx.agent.get(a) ?? idx.agent.get(a.slice(-10)) ?? null; if (uid) break }
      if (!uid && r.did) uid = idx.did.get(r.did) ?? null
      if (uid) { await query(`UPDATE tata_calls SET user_id = $2, updated_at = now() WHERE id = $1 AND user_id IS NULL`, [r.id, uid]); linked++ }
    }
    _idxSig = sig
  }
  const { rowCount: trimmed } = await query(
    `UPDATE tata_calls SET raw_hook = NULL, raw_records = NULL
      WHERE call_at < now() - make_interval(days => $1) AND (raw_hook IS NOT NULL OR raw_records IS NOT NULL)`, [RAW_KEEP_DAYS])
  return { reread, linked, trimmed }
}

// ---- the 'tata-calls' job (every 10 minutes, live server only) ----
// Upkeep, then Tata's call-records API: the last 3 hours every run (the webhook
// already has nearly all of them; this catches the rest), and the history back
// to BACKFILL_FROM once, BACKFILL_PER_RUN days per run going back, so the cards
// have history from the first day. Without an API token only the webhook feeds
// the cards. History starts 1 Sep 2026 (the user's call, 2026-11-17);
// TATA_BACKFILL_FROM=YYYY-MM-DD moves it without a code change.
const BACKFILL_FROM = /^\d{4}-\d{2}-\d{2}$/.test(process.env.TATA_BACKFILL_FROM || '') ? process.env.TATA_BACKFILL_FROM : '2026-09-01'
const BACKFILL_PER_RUN = 7
const BACKFILL_KEY = 'tata_calls_backfilled_to' // the oldest IST day already pulled
const istDay = (d) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10)
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
const istStart = (day) => new Date(`${day}T00:00:00+05:30`)
// Upkeep links unlinked calls over the whole history, not just the last 35 days.
const historyDays = () => Math.max(35, Math.ceil((Date.now() - istStart(BACKFILL_FROM).getTime()) / 864e5) + 1)

let _busy = false
export async function tataCallsTick() {
  if (_busy) return 'Skipped — the last run is still going'
  _busy = true
  try { return await tick() } finally { _busy = false }
}
async function tick() {
  const up = await tataUpkeep({ days: historyDays() })
  const counts = { 'Re-read': up.reread, Linked: up.linked }
  const bits = []
  if (up.reread) bits.push(`${up.reread} re-read`)
  if (up.linked) bits.push(`${up.linked} linked to a setter`)
  if (!config.telephony.smartflo.apiToken) {
    return { note: ['No Tata API token here — calls come in only through the live webhook', ...bits].join(' · '), counts }
  }
  const idx = await userIndex({ fresh: true })
  const now = new Date()
  let got = 0; let added = 0
  const pull = async (from, to) => {
    const recs = await fetchSmartfloRecords({ from, to: to > now ? now : to, maxPages: 40, pageSize: 500 })
    for (const r of recs) {
      got++
      const sv = await saveTataCall(r.raw, { source: 'records', idx })
      if (sv?.created) added++
    }
  }
  await pull(new Date(now.getTime() - 3 * 3600e3), now)
  const done = (await getSettings([BACKFILL_KEY]))[BACKFILL_KEY]
  const stop = BACKFILL_FROM
  let day = done ? addDays(done, -1) : istDay(now)
  for (let i = 0; i < BACKFILL_PER_RUN && day >= stop; i++, day = addDays(day, -1)) {
    await pull(istStart(day), istStart(addDays(day, 1)))
    await setSetting(BACKFILL_KEY, day)
  }
  const back = (await getSettings([BACKFILL_KEY]))[BACKFILL_KEY]
  counts['From Tata'] = got; counts['New calls'] = added
  return {
    note: [`${got} call record(s) from Tata, ${added} new`, back && back > stop ? `history pulled back to ${back}` : null, ...bits].filter(Boolean).join(' · '),
    counts,
  }
}
