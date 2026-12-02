// Sample data for one batch of admin sub-page demos (see admin.js). Made-up data only.
//
// Screens: the Ad Farmer Creative, Playbook, Insights and Sheet tabs. They read the
// same made-up campaign as the parent `ad-farmer` demo (fixtures/admin-b.js: leads,
// spend and conversions come from there). This table only adds to the register
// (/af/api/data) what these tabs show and admin-b leaves blank — who made each video
// (editor / agency), and, for the Sheet, an older "legacy" campaign whose ad numbers
// were used before the app existed — plus a few made-up on-disk backups.
// It only answers while one of ITS screens is playing (the frame's ?screen=).
import B from './admin-b.js'

const MY_SCREENS = ['ad-farmer-creative', 'ad-farmer-playbook', 'ad-farmer-insights', 'ad-farmer-sheet']
const SCREEN = (() => { try { return new URLSearchParams(location.search).get('screen') || '' } catch { return '' } })()

// Who made each demo ad (invented people and studios).
const MADE_BY = {
  AD101: { creativeNo: 'CR-11', editor: 'Ravi Demo', agency: 'In-house', title: 'One question hook' },
  AD102: { creativeNo: 'CR-12', editor: 'Divya Demo', agency: 'Demo Studio', title: 'Myth in a minute' },
  AD103: { creativeNo: 'CR-13', editor: 'Ravi Demo', agency: 'In-house', title: 'Small daily habit' },
  AD104: { creativeNo: 'CR-14', editor: 'Sanjay Demo', agency: 'Demo Studio', title: 'Sample story' },
  AD105: { creativeNo: 'CR-15', editor: 'Divya Demo', agency: 'Demo Studio', title: 'Book a short call' },
}

// An older campaign, logged only as number ranges (no ad rows) — the Sheet greys these.
const LEGACY_CAMP = { id: 'demo_camp_c900', number: 'C900', name: 'C900_DEMO_Old_Prospect', type: 'Prospect', createdAt: null }
const LEGACY_SETS = [
  { id: 'demo_as_899', number: 'AS899', name: 'AS899_Demo_Old_Broad', campaignId: LEGACY_CAMP.id, type: 'Prospect', createdAt: null, historicalAdRange: { start: 'AD001', end: 'AD060' } },
  { id: 'demo_as_900', number: 'AS900', name: 'AS900_Demo_Old_Retarget', campaignId: LEGACY_CAMP.id, type: 'Retarget', createdAt: null, historicalAdRange: { start: 'AD061', end: 'AD094' } },
]

const baseRegister = () => {
  const r = B.find((x) => x.af && x.method === 'GET' && String(x.path) === String(/^\/af\/api\/data$/))
  const d = r ? (typeof r.data === 'function' ? r.data({}) : r.data) : null
  return d ? JSON.parse(JSON.stringify(d)) : null
}

function register() {
  const d = baseRegister()
  if (!d) return { campaigns: [], adsets: [], ads: [] }
  d.ads = (d.ads || []).map((a) => ({ ...a, ...(MADE_BY[a.number] || {}) }))
  d.editors = [{ name: 'Ravi Demo' }, { name: 'Divya Demo' }, { name: 'Sanjay Demo' }]
  d.agencies = [{ name: 'In-house' }, { name: 'Demo Studio' }]
  if (SCREEN === 'ad-farmer-sheet') {
    d.campaigns = [LEGACY_CAMP, ...(d.campaigns || [])]
    d.adsets = [...LEGACY_SETS, ...(d.adsets || [])]
  }
  return d
}

const DAY = 864e5
const ymd = (n) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10)
const BACKUPS = {
  backups: [
    { file: `library-${ymd(0)}`, size: 48213 },
    { file: `leads-${ymd(0)}`, size: 912340 },
    { file: `spend-${ymd(0)}`, size: 301772 },
    { file: `library-${ymd(1)}`, size: 47980 },
    { file: `leads-${ymd(1)}`, size: 905118 },
  ],
}

const ROUTES = [
  { method: 'GET', af: true, path: /^\/af\/api\/data$/, data: () => register() },
  { method: 'GET', af: true, path: /^\/af\/api\/backups$/, data: BACKUPS },
  // Never put a backup back, even in the demo.
  { method: 'POST', af: true, path: /^\/af\/api\/restore$/, data: { __status: 409, body: { error: 'Restore is switched off in the demo.' } } },
]

export default (SCREEN && MY_SCREENS.includes(SCREEN)) ? ROUTES : []
