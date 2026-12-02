// SPL Webinar /admin + public availability — small client of its own so the
// lead/payment client (api.js) stays untouched. Backend: routes/splAdmin.js.
const BASE = import.meta.env.VITE_API_URL || ''
const TOKEN_KEY = 'spl_admin_token'

export const getToken = () => { try { return sessionStorage.getItem(TOKEN_KEY) || '' } catch { return '' } }
export const setToken = (t) => { try { t ? sessionStorage.setItem(TOKEN_KEY, t) : sessionStorage.removeItem(TOKEN_KEY) } catch { /* ignore */ } }

async function call(path, { method = 'GET', body, auth = false } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (auth) headers.Authorization = `Bearer ${getToken()}`
  const res = await fetch(`${BASE}/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
  let data = null
  try { data = await res.json() } catch { /* empty */ }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`)
    err.status = res.status
    throw err
  }
  return data
}

export const splLogin = (password) => call('/spl-admin/login', { method: 'POST', body: { password } })
// Appointments box — manual only: admin types "remaining", Update shows it live.
export const getBox = () => call('/spl-admin/box', { auth: true })
export const saveBox = (body) => call('/spl-admin/box', { method: 'PUT', body, auth: true })
export const getAdminStats = () => call('/spl-admin/stats', { auth: true })
// v = anonymous visitor id, sent only while the tab is visible (live counter).
export const getPublicAvailability = (v) => call(`/spl/availability${v ? `?v=${encodeURIComponent(v)}` : ''}`)

// Random id per browser (no personal data) so one person in 3 tabs counts once.
export function visitorId() {
  try {
    let id = localStorage.getItem('spl_vid')
    if (!id) { id = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('spl_vid', id) }
    return id
  } catch { return '' }
}
