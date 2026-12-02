// ============================================================
// Settings → Funnel Forms (the user's call, 2026-11-26).
//
// Every funnel has an ON / OFF switch. While a funnel is OFF, any lead (or any
// new registration visit) that still arrives in it — an old page left online,
// a shared link, a test copy — is MOVED to the funnel picked for it (an ON one),
// so the OFF funnel never shows new leads.
//
// The app tells funnels apart by the funnel column + the LANDING PAGE (tierSql in
// routes/admin.js, funnelInfo in Admin.jsx). A move therefore rewrites both to the
// target funnel's own values (UPLOAD_FUNNELS, the same map the lead upload uses),
// keeping the URL's ?utm query so the ad tags survive. The original landing page
// and funnel are kept (orig_landing_page_url / orig_funnel) with funnel_moved_from
// + funnel_moved_at, so every move can be traced and undone.
//
// Only leads / visits that arrived AFTER the funnel was switched off move; older
// history stays where it was. Settings row `funnel_switches`:
//   { funnels: { '<key>': { on, moveTo, offAt } }, at, by }
// A funnel missing from the row is ON.
// ============================================================
import { UPLOAD_FUNNELS } from './lead-sheet-import.js'

export const SWITCH_KEY = 'funnel_switches'
export const FUNNEL_KEYS = Object.keys(UPLOAD_FUNNELS)
export const DEFAULT_TARGET = '199'

let _cols = null
export function ensureFunnelMoveColumns(query) {
  if (!_cols) {
    _cols = (async () => {
      for (const t of ['leads', 'lead_arrivals']) {
        await query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS orig_landing_page_url TEXT`)
        await query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS orig_funnel TEXT`)
        await query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS funnel_moved_from TEXT`)
        await query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS funnel_moved_at TIMESTAMPTZ`)
      }
    })().catch((e) => { _cols = null; throw e })
  }
  return _cols
}

// The saved row, cleaned: every known funnel present, a valid ON target for each
// OFF funnel (falls back to 199 - MHS, or the first ON funnel).
export function cleanSwitches(raw) {
  const src = raw && typeof raw === 'object' && raw.funnels && typeof raw.funnels === 'object' ? raw.funnels : {}
  const funnels = {}
  for (const k of FUNNEL_KEYS) {
    const s = src[k] && typeof src[k] === 'object' ? src[k] : {}
    funnels[k] = { on: s.on !== false, moveTo: typeof s.moveTo === 'string' ? s.moveTo : null, offAt: s.offAt || null }
  }
  const onKeys = FUNNEL_KEYS.filter((k) => funnels[k].on)
  const fallback = onKeys.includes(DEFAULT_TARGET) ? DEFAULT_TARGET : onKeys[0] || null
  for (const k of FUNNEL_KEYS) {
    const f = funnels[k]
    if (f.on) { f.moveTo = null; f.offAt = null; continue }
    if (!f.moveTo || !funnels[f.moveTo]?.on) f.moveTo = fallback
  }
  return { funnels, at: raw?.at || null, by: raw?.by || null }
}

export async function readFunnelSwitches(getSettingRaw) {
  let j = null
  try { j = JSON.parse((await getSettingRaw(SWITCH_KEY)) || 'null') } catch { j = null }
  return cleanSwitches(j)
}

// A save: keeps an OFF funnel's original offAt (so leads in between still move),
// stamps offAt = now for a funnel switched off in this save. Throws a friendly
// message when every funnel would be OFF.
export function mergeSwitches(prev, incoming, by) {
  const now = new Date().toISOString()
  const raw = { funnels: {} }
  for (const k of FUNNEL_KEYS) {
    const want = incoming?.[k] || {}
    const was = prev.funnels[k]
    const on = want.on !== false
    raw.funnels[k] = on ? { on: true } : { on: false, moveTo: want.moveTo || was.moveTo || null, offAt: was.on ? now : (was.offAt || now) }
  }
  if (!FUNNEL_KEYS.some((k) => raw.funnels[k].on)) throw new Error('Keep at least one funnel ON — moved leads need somewhere to go.')
  const clean = cleanSwitches({ ...raw, at: now, by })
  return clean
}

// The landing page a moved row gets: the target funnel's own site, with the old
// URL's ?query kept (utm tags). Targets without a site (Pennovate, Incoming, MDC
// Camp) are told apart by the funnel column alone, so the landing page stays.
const NEW_LP = (lpCol, target) => {
  const site = UPLOAD_FUNNELS[target]?.landing
  if (!site) return lpCol
  const base = site.replace(/'/g, "''")
  return `('${base}' || COALESCE(substring(${lpCol} from '[?][^#]*'), ''))`
}

// One pass: move everything that arrived in an OFF funnel since it went off.
// tierSql comes from routes/admin.js (the app's own funnel rules).
// Test / preview rows (localhost, LAN IP, *.netlify.app, TEST batch) never move:
// a move gives them a real site's address and they would start counting as leads.
export async function runFunnelSwitch({ query, getSettingRaw, tierSql, notTestLp, limit = 500 }) {
  const cfg = await readFunnelSwitches(getSettingRaw)
  const off = FUNNEL_KEYS.filter((k) => !cfg.funnels[k].on && cfg.funnels[k].moveTo && cfg.funnels[k].offAt)
  if (!off.length) return { note: 'Every funnel is ON — nothing to move', counts: { Leads: 0, Visits: 0 } }
  await ensureFunnelMoveColumns(query)
  const items = []
  let leads = 0; let visits = 0
  for (const from of off) {
    const { moveTo: to, offAt } = cfg.funnels[from]
    const T = UPLOAD_FUNNELS[to]
    const tierL = tierSql(from, { col: 'funnel', lp: 'landing_page_url' })
    if (!tierL) continue
    const moved = await query(
      `UPDATE leads SET
          orig_landing_page_url = COALESCE(orig_landing_page_url, landing_page_url),
          orig_funnel = COALESCE(orig_funnel, funnel),
          landing_page_url = ${NEW_LP('landing_page_url', to)},
          funnel = $2, funnel_moved_from = $3, funnel_moved_at = now(), updated_at = now()
        WHERE phone IN (SELECT phone FROM leads WHERE (${tierL}) AND registered_at >= $1::timestamptz
                          AND COALESCE(batch_code,'') <> 'TEST' AND COALESCE(source,'') <> 'test' AND ${notTestLp('landing_page_url')}
                          LIMIT ${Number(limit) || 500})
        RETURNING phone, name`, [offAt, T.funnel, from])
    leads += moved.rowCount
    for (const r of moved.rows) {
      items.push({ phone: r.phone, name: r.name || '', what: 'Moved', detail: `${UPLOAD_FUNNELS[from].label} → ${T.label} (funnel switched off)` })
    }
    const tierA = tierSql(from, { col: 'a.funnel', lp: 'a.landing_page_url' })
    const movedA = await query(
      `UPDATE lead_arrivals a SET
          orig_landing_page_url = COALESCE(a.orig_landing_page_url, a.landing_page_url),
          orig_funnel = COALESCE(a.orig_funnel, a.funnel),
          landing_page_url = ${NEW_LP('a.landing_page_url', to)},
          funnel = $2, funnel_moved_from = $3, funnel_moved_at = now()
        WHERE a.id IN (SELECT a.id FROM lead_arrivals a WHERE (${tierA}) AND a.arrived_at >= $1::timestamptz
                         AND ${notTestLp('a.landing_page_url')} LIMIT ${Number(limit) || 500})`,
      [offAt, T.funnel, from])
    visits += movedA.rowCount
  }
  return {
    note: leads || visits ? `Moved ${leads} lead(s) and ${visits} visit(s) out of switched-off funnels` : 'Nothing new arrived in a switched-off funnel',
    counts: { Leads: leads, Visits: visits },
    items,
  }
}

// How many leads each funnel has handed over so far (for the page).
export async function movedCounts(query) {
  try {
    await ensureFunnelMoveColumns(query)
    const { rows } = await query(
      `SELECT funnel_moved_from k, COUNT(*)::int n, max(funnel_moved_at) last FROM leads WHERE funnel_moved_from IS NOT NULL GROUP BY 1`)
    return Object.fromEntries(rows.map((r) => [r.k, { n: r.n, last: r.last }]))
  } catch { return {} }
}
