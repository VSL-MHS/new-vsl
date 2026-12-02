// Sales Board → under the Leaderboard (the user's call, 2026-11-15): Caller
// insights for every setter, HC insights for every health coach, and Audience
// insights (setter options + Converted / Not Converted). The blocks are the
// same ones the old Sales → Setter / Health Coach pages had, fed with everyone at once and the
// board's own dates. Loaded lazily from Admin.jsx (it imports Admin.jsx through
// SetterInsights.jsx, so a plain import would be a loop).
import { useEffect, useMemo, useState } from 'react'
import { adminApi, viewAsApi } from './adminApi.js'
import Loader from './Loader.jsx'
import { CallerInsights, CallTalkTime, Demographics, BOARD_AUDIENCE } from './SetterInsights.jsx'
import { HcInsights } from './CoachInsights.jsx'
import './sales-setter.css'

const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''))

export default function SalesBoardInsights({ from = '', to = '', board = null }) {
  const [setters, setSetters] = useState(null)
  const [coaches, setCoaches] = useState(null)
  useEffect(() => {
    let live = true
    adminApi.setters().then((d) => d.setters || []).catch(() => [])
      .then((l) => { if (live) setSetters([...l].sort(byName)) })
    adminApi.healthCoaches().then((d) => d.coaches || []).catch(() => [])
      .then((l) => { if (live) setCoaches([...l].sort(byName)) })
    return () => { live = false }
  }, [])
  const setterIds = useMemo(() => (setters || []).map((u) => String(u.id)), [setters])
  const coachIds = useMemo(() => (coaches || []).map((u) => String(u.id)), [coaches])
  const setterApi = useMemo(() => viewAsApi(setterIds.join(',')), [setterIds])
  const coachApi = useMemo(() => viewAsApi(coachIds.join(',')), [coachIds])
  const nameById = useMemo(() => Object.fromEntries((setters || []).map((s) => [String(s.id), s.name])), [setters])

  if (setters === null || coaches === null) return <div className="ss-insights-empty"><Loader inline /></div>
  return (
    <div className="ss-page hcd-dash ss-dash sb-insights">
      <div className="hcd-wrap hcd-wrap--stack">
        {setterIds.length > 0 && (
          <div className="sb-sec" id="sb-sec-setter">
            <CallerInsights api={setterApi} ids={setterIds} nameById={nameById} from={from} to={to} viewKey="sb-caller-view" />
          </div>
        )}
        {setterIds.length > 0 && (
          <div className="sb-insights-gap sb-sec" id="sb-sec-talk">
            <CallTalkTime api={setterApi} ids={setterIds} nameById={nameById} from={from} to={to} />
          </div>
        )}
        {coachIds.length > 0 && (
          <div className="sb-insights-gap sb-sec" id="sb-sec-hc">
            <HcInsights api={coachApi} coaches={coaches} from={from} to={to} viewKey="sb-hc-view" board={board} />
          </div>
        )}
        {setterIds.length > 0 && (
          <div className="sb-insights-gap sb-sec" id="sb-sec-audience">
            <Demographics ids={setterIds} from={from} to={to} options={BOARD_AUDIENCE} storageKey="sb-audience" board={board} />
          </div>
        )}
      </div>
    </div>
  )
}
