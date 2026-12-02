// The words of the user manual. screens: admin.json / setter.json / hc.json (one entry per screen, with its demo steps).
// simple.json: the daily routine, the three safety rules, and which screens each account's manual shows.
// Edit the JSON to change the text; nothing here needs to change.
import admin from './admin.json'
import setter from './setter.json'
import hc from './hc.json'
import simple from './simple.json'
// Extra admin screens (sub-pages), one file per batch so they can be written side by side.
import adminC from './more/admin-c.json'
import adminD from './more/admin-d.json'
import adminE from './more/admin-e.json'

const build = (base, extra) => ({
  ...base,
  ...extra,
  screens: (extra.keep || []).map((id) => (base.screens || []).find((s) => s.id === id)).filter(Boolean),
})

export default {
  admin: build({ ...admin, screens: [...admin.screens, ...adminC, ...adminD, ...adminE] }, simple.admin),
  setter: build(setter, simple.setter),
  hc: build(hc, simple.hc),
}
