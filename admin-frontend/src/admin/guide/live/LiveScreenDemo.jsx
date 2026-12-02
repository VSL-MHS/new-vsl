import LiveDemo from './LiveDemo.jsx'
import { ADMIN_DEMOS } from './scripts/admin.js'
import { SETTER_DEMOS } from './scripts/setter.js'
import { HC_DEMOS } from './scripts/hc.js'

// Live (real-page) demos, keyed "role:screenId" (roles: admin | setter | hc —
// the guide JSON's own `role`). Framed demos ({ script, chapters }) play the
// whole app on sample data in guide-demo.html.
const DEMOS = {
  ...prefixed('admin', ADMIN_DEMOS),
  ...prefixed('setter', SETTER_DEMOS),
  ...prefixed('hc', HC_DEMOS),
}
function prefixed(role, demos) {
  return Object.fromEntries(Object.entries(demos || {}).map(([id, d]) => [`${role}:${id}`, { ...d, frame: { role, screen: id } }]))
}
export const hasLiveDemo = (role, id) => Boolean(DEMOS[`${role}:${id}`])

export default function LiveScreenDemo({ role, id, title }) {
  const d = DEMOS[`${role}:${id}`]
  if (!d) return null
  return <LiveDemo render={d.render} frame={d.frame || null} script={d.script} title={title} />
}
