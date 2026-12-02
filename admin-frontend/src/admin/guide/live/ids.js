// Which guide screens have a live demo ("role:screenId") — light enough for
// UserGuide.jsx to import directly; the demos themselves load lazily.
import { ADMIN_DEMOS } from './scripts/admin.js'
import { SETTER_DEMOS } from './scripts/setter.js'
import { HC_DEMOS } from './scripts/hc.js'

const keys = (role, demos) => Object.keys(demos || {}).map((id) => `${role}:${id}`)
export const LIVE_KEYS = new Set([...keys('admin', ADMIN_DEMOS), ...keys('setter', SETTER_DEMOS), ...keys('hc', HC_DEMOS)])
