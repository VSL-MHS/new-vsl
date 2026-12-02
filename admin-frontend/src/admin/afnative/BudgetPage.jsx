import React, { useCallback, useEffect, useRef, useState } from 'react'
import { afApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import { useRegister } from './register.js'
// Ad Farmer's own screen, imported (not copied) — adfarmer/views/Planner.jsx, fed the
// server's answer instead of every lead and spend row.
import Planner from '../adfarmer/views/Planner.jsx'
import './afnative.css'
import './af-shared.css'

/* Ad Farmer → Budget, as a native admin page (rebuild phase 3, 2026-11-26).
   The month's budget plan, phase by phase, as before. The sets' recent days and their scores
   come from the server (GET /af/api/figures/planner → adfarmer/lib/figures.js plannerFigures);
   what is typed (budgets, phases, locks, the sheet) is saved into the register's budgetPlan
   through useRegister, one change at a time. */

export default function BudgetPage() {
  const [tick, setTick] = useState(0)
  const later = useRef(null)
  const onSaved = useCallback(() => { clearTimeout(later.current); later.current = setTimeout(() => setTick((n) => n + 1), 600) }, [])
  useEffect(() => () => clearTimeout(later.current), [])
  const { reg: data, err: regErr, update } = useRegister(onSaved)
  const [server, setServer] = useState(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let alive = true
    afApi.figures('planner').then((r) => { if (alive) { setServer(r); setErr('') } }).catch((e) => alive && setErr(e.message || 'Could not read the sets'))
    return () => { alive = false }
  }, [tick])

  const problem = err || regErr
  if (!data || !server) return <div className="afn">{problem ? <p className="afn-err">{problem}</p> : <Loader />}</div>
  return (
    <div className="afn">
      {problem && <p className="afn-err">{problem}</p>}
      <Planner data={data} update={update} leadRows={[]} spendRows={[]} server={server} />
    </div>
  )
}
