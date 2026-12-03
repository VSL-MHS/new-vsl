// A card's leads in a large panel that slides in from the right (the user's
// call, 2026-11-15) — Caller insights / HC insights → click a card.
//
//   load(offset) → Promise<{ rows, total }>  pages of up to 200 leads
//   canMove      → tick leads (or Select all) and Move them: opens the same Move
//                  Leads dialog as Sales → Leads (setter table, Open now, Assign
//                  counts, Auto Assign — the user's call, 2026-11-17), in its
//                  "keep" mode (/caller/move-keep): only the owner changes — the
//                  tag, call-back time and call history stay; a lead with a booked
//                  1:1 is never moved.
//   self         → a setter's / coach's OWN dashboard (2026-12-02): no owner picker,
//                  the owner column says "You", and the admin-only setter list isn't asked for.
//   coachCol     → setter cards about the 1:1 (Show Up / Not Show Up / Converted): adds a
//                  Health Coach column (row.coach_name, from /caller/queue) — 2026-12-02.
//   onlyUnassigned → (the Unassigned card) Move leaves alone any lead someone else
//                  gave out meanwhile; repeat leads show "Repeat · was with …"
//                  (Repeat Lead Agent, 2026-11-19).
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from './adminApi.js'
import Loader from './Loader.jsx'
import Select from './Select.jsx'
import { MoveLeadsModal, RepeatTag } from './Admin.jsx'
import Pager from './Pager.jsx'

const PAGE = 200
const fmtDT = (v) => {
  if (!v) return '—'
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return String(v).slice(0, 16)
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })
}
const OUTCOME = {
  not_picked: 'Not picked', auto_paused: 'Not picked', follow_up: 'Call back', completed: 'Completed',
  not_interested: 'Not interested', incomplete: 'Incomplete', junk: 'Junk',
}
const APPT = { rescheduled: 'Rescheduled', no_show: 'Not showed up', showed: 'Showed up', fixed: 'Appointment fixed' }
const statusOf = (r) => APPT[r.appt_label] || OUTCOME[r.last_note_outcome] || (r.last_note_at ? r.last_note_outcome || 'Called' : 'Untouched')

// kind 'hc' = health-coach appointment rows (Coach · Appointment · HC status · Follow-up).
export default function CardLeadsDrawer({ title, theme = 'purple', load, canMove = false, onMoved, onClose, kind = 'setter', onlyUnassigned = false, self = false, coachCol = false, dateCol = null, callBackCol = true, hcStatusCols = true }) {
  // hcStatusCols (2026-12-03): false = kind 'hc' without HC status · Follow-up (HC insights → Appointments).
  // callBackCol (2026-12-02): the setter dashboard shows Call back only on its Call Back card.
  // dateCol (2026-12-02): { label, get(row) } — the card's own date (Converted date /
  // Show up date / Not show up date) in place of the Call back column.
  const [rows, setRows] = useState(null)
  const [total, setTotal] = useState(0)
  const [more, setMore] = useState(false)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [who, setWho] = useState('')   // setter (or coach) filter: '' = everyone, 'none' = unassigned
  const [sel, setSel] = useState(() => new Set())
  const [setters, setSetters] = useState([])
  // The phones handed to the Move Leads dialog (fixed when it opens); null = closed.
  const [movePhones, setMovePhones] = useState(null)

  const fetchPage = useCallback((offset) => load(offset).then((d) => ({ rows: d?.rows || [], total: Number(d?.total) || 0 })), [load])
  const reload = useCallback(() => {
    setRows(null); setErr(''); setSel(new Set())
    fetchPage(0).then((d) => { setRows(d.rows); setTotal(d.total) }).catch((e) => { setErr(e.message || 'Couldn’t load the leads.'); setRows([]) })
  }, [fetchPage])
  useEffect(() => { reload() }, [reload])
  useEffect(() => {
    if (self) return
    adminApi.setters().then((d) => setSetters([...(d?.setters || [])].sort((a, b) => String(a.name).localeCompare(String(b.name))))).catch(() => {})
  }, [self])
  useEffect(() => {
    // Esc closes the panel — not while the Move dialog is open over it.
    const k = (e) => { if (e.key === 'Escape' && !movePhones) onClose() }
    document.addEventListener('keydown', k)
    return () => document.removeEventListener('keydown', k)
  }, [onClose, movePhones])
  const loadMore = () => {
    setMore(true)
    fetchPage(rows.length).then((d) => setRows((r) => [...r, ...d.rows])).catch(() => {}).finally(() => setMore(false))
  }

  const nameOf = useMemo(() => Object.fromEntries(setters.map((u) => [String(u.id), u.name])), [setters])
  // Whose lead a row is, for the Setter (or, on coach cards, Coach) drop-down.
  const ownerKey = (r) => (kind === 'hc' ? (r.coach_name ? `c:${r.coach_name}` : 'none') : (r.assigned_user_id ? String(r.assigned_user_id) : 'none'))
  const ownerName = (k) => (k === 'none' ? 'Unassigned' : kind === 'hc' ? k.slice(2) : (nameOf[k] || `Removed / off user #${k}`))
  // Only the people who have leads in this card, A–Z with their counts; Unassigned last.
  const owners = useMemo(() => {
    const n = new Map()
    ;(rows || []).forEach((r) => { const k = ownerKey(r); n.set(k, (n.get(k) || 0) + 1) })
    return [...n.entries()].map(([k, c]) => ({ k, c, name: ownerName(k) }))
      .sort((a, b) => (a.k === 'none') - (b.k === 'none') || a.name.localeCompare(b.name))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, nameOf, kind])
  // A picked person may have leads not loaded yet — fetch the rest so the list is whole.
  useEffect(() => {
    if (who && rows && rows.length < total && !more) loadMore()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [who, rows, total, more])
  const query = q.trim().toLowerCase()
  const shown = useMemo(() => (rows || []).filter((r) => (!who || ownerKey(r) === who) && (!query
    || String(r.name || '').toLowerCase().includes(query) || String(r.phone || '').includes(query))),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [rows, query, who, kind])
  // Numbered pages of 50 on screen (Pager, the user's call, 2026-12-02 — was "Load more"):
  // the leads still load 200 at a time; a page past what's loaded fetches the next lot.
  // With a search / person picked, the pages run over the matches.
  const CLD_PER = 50
  const filtering = Boolean(query || who)
  const [page, setPage] = useState(1)
  useEffect(() => { setPage(1) }, [query, who, load])
  const count = filtering ? shown.length : total
  const pages = Math.max(1, Math.ceil(count / CLD_PER))
  const pageRows = shown.slice((page - 1) * CLD_PER, page * CLD_PER)
  useEffect(() => {
    if (!filtering && rows && rows.length < total && rows.length < page * CLD_PER && !more) loadMore()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, rows, total, more, filtering])
  const allOn = shown.length > 0 && shown.every((r) => sel.has(r.phone))
  const toggleAll = () => setSel((s) => {
    const n = new Set(s)
    if (allOn) shown.forEach((r) => n.delete(r.phone)); else shown.forEach((r) => n.add(r.phone))
    return n
  })
  const toggle = (p) => setSel((s) => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n })

  return createPortal(
    <>
    <div className="cld-back" onMouseDown={onClose}>
      <aside className={`cld cld--${theme}`} role="dialog" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <header className="cld-head">
          <div>
            <h2>{title}</h2>
            <span>{rows === null ? 'Loading…' : `${total} lead${total === 1 ? '' : 's'}`}</span>
          </div>
          <div className="cld-head-tools">
            {canMove && (
              <button type="button" className="adm-btn adm-btn-primary" disabled={!sel.size} onClick={() => setMovePhones([...sel])}>
                ⇄ Move{sel.size ? ` (${sel.size})` : ''}
              </button>
            )}
            <button type="button" className="cld-x" onClick={onClose} aria-label="Close">✕</button>
          </div>
        </header>


        <div className="cld-tools">
          <input type="search" className="cld-search" placeholder="Search name or phone…" value={q} onChange={(e) => setQ(e.target.value)} />
          {!self && (
            <Select className="cld-who" value={who} onChange={(e) => setWho(e.target.value)} aria-label={kind === 'hc' ? 'Coach' : 'Setter'}>
              <option value="">{kind === 'hc' ? 'All coaches' : 'All setters'}</option>
              {owners.map((o) => <option key={o.k} value={o.k}>{`${o.name} (${o.c})`}</option>)}
            </Select>
          )}
          {canMove && rows && rows.length > 0 && (
            <button type="button" className={`cld-selall${allOn ? ' is-on' : ''}`} onClick={toggleAll}>{allOn ? 'Clear selection' : `Select all${query || who ? ' shown' : ''}`}</button>
          )}
        </div>

        <div className="cld-body">
          {rows === null ? <div className="cld-empty"><Loader inline /></div>
            : err ? <div className="cld-empty">{err}</div>
            : shown.length === 0 ? <div className="cld-empty">{query ? 'No matches.' : 'No leads here.'}</div> : (
              <table className="cld-table">
                <thead>
                  <tr>
                    {canMove && <th className="cld-ck" />}
                    {kind === 'hc'
                      ? <><th>Name</th><th>Phone</th><th>Coach</th><th>Appointment</th>{hcStatusCols && <><th>HC status</th><th>Follow-up</th></>}</>
                      : <><th>Name</th><th>Phone</th><th>Setter</th>{coachCol && <th>Health Coach</th>}<th>Registered</th><th>Status</th>{(dateCol || callBackCol) && <th>{dateCol ? dateCol.label : 'Call back'}</th>}</>}
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((r) => {
                    const on = sel.has(r.phone)
                    return (
                      <tr key={r.phone} className={on ? 'is-on' : ''} onClick={canMove ? () => toggle(r.phone) : undefined}>
                        {canMove && <td className="cld-ck"><span className={`cld-box${on ? ' is-on' : ''}`}>{on ? '✓' : ''}</span></td>}
                        <td className="cld-name">
                          {r.name || '—'}
                          {r.repeat_kind === 'held'
                            ? <span className="rep-tag rep-tag--open" title={`Registered again — waiting for a manager to give it out`}>Re-registered{r.repeat_prev_setter ? ` · was with ${r.repeat_prev_setter}` : ''}</span>
                            : <RepeatTag r={r} />}
                        </td>
                        <td>{r.phone}</td>
                        {kind === 'hc' ? (<>
                          <td>{self ? 'You' : r.coach_name || <i>Unassigned</i>}</td>
                          <td>{r.appt_at ? fmtDT(r.appt_at) : r.slot_date ? `${String(r.slot_date).slice(0, 10)} ${r.slot_time || ''}` : '—'}</td>
                          {hcStatusCols && <td>{r.hc_data?.status || r.hc_status || '—'}</td>}
                          {hcStatusCols && <td>{r.hc_data?.followup_date ? fmtDT(r.hc_data.followup_date) : '—'}</td>}
                        </>) : (<>
                          <td>{self ? 'You' : r.assigned_user_id ? (nameOf[String(r.assigned_user_id)] || <i>Removed / off user #{r.assigned_user_id}</i>) : <i>Unassigned</i>}</td>
                          {coachCol && <td>{r.coach_name || '—'}</td>}
                          {/* A repeat lead waiting for a manager is listed by when it CAME BACK. */}
                          <td title={r.repeat_kind === 'held' && r.repeat_at ? `First registered ${fmtDT(r.registered_at)}` : undefined}>
                            {r.repeat_kind === 'held' && r.repeat_at ? `${fmtDT(r.repeat_at)} · came back` : fmtDT(r.registered_at)}
                          </td>
                          <td>{statusOf(r)}</td>
                          {(dateCol || callBackCol) && <td>{dateCol ? (dateCol.get(r) || '—') : r.follow_up_at ? fmtDT(r.follow_up_at) : '—'}</td>}
                        </>)}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          {rows && count > CLD_PER && (
            <Pager page={page} pages={pages} busy={more && pageRows.length === 0} onPage={setPage}
              info={<>{((page - 1) * CLD_PER + 1).toLocaleString('en-IN')}–{Math.min(page * CLD_PER, count).toLocaleString('en-IN')} of {count.toLocaleString('en-IN')}</>} />
          )}
        </div>
      </aside>
    </div>
      {/* Beside the panel, not inside it — a portal's clicks still bubble up the
          React tree, and the panel's backdrop would close on them. */}
      {movePhones && (
        <MoveLeadsModal keep onlyUnassigned={onlyUnassigned} phones={movePhones} setters={setters}
          onClose={() => setMovePhones(null)}
          onDone={() => { onMoved?.(); reload() }} />
      )}
    </>,
    document.body,
  )
}
