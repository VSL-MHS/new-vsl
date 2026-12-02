// Pay Support (the user's call, 2026-11-17).
//   PayHelperChat   — the phone-shaped "Payment Helper" chat. The coach gets it beside
//                     the 1:1 form after "Send for verification"; the Pay Support team
//                     gets the same chat on the right of Sales → Pay Support, with
//                     EMI Approved / Denied on top (each sends a preset message).
//   PaySupportPage  — Sales → Pay Support: every verification request, LIVE while the
//                     coach still has the form open, and its chat on the right.
// Server: routes/paysupport.js. Messages, files and voice notes reuse the Query
// chat's thread + typing bar (QueryChat.jsx).
import { useCallback, useEffect, useRef, useState } from 'react'
import { adminApi } from './adminApi.js'
import { ChatThread, Composer, fmtWhen } from './QueryChat.jsx'
import { TalkButton } from './TeamChat.jsx'

const THREAD_MS = 3000   // the chat refreshes this often while open
const LIST_MS = 4000     // …and the Pay Support list

function usePoll(fn, ms) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) ref.current() }, ms)
    return () => clearInterval(t)
  }, [ms])
}

const STATUS = { pending: 'Pending', approved: 'EMI approved', denied: 'Denied' }

// side: 'coach' | 'team'.  onClose (optional) shows an ✕ (phones / the team panel).
export function PayHelperChat({ requestId, side, onClose, onMinimize, onChanged, bump = 0 }) {
  const [data, setData] = useState(null)   // { request, messages }
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState('')
  const load = useCallback(() => adminApi.paySupportThread(requestId)
    .then((d) => { setData(d); setErr('') })
    .catch((e) => setErr(e.message || 'Could not load the chat')), [requestId])
  useEffect(() => { setData(null); load() }, [load])
  useEffect(() => { if (bump) load() }, [bump]) // eslint-disable-line react-hooks/exhaustive-deps
  usePoll(load, THREAD_MS)
  const r = data?.request
  const send = async (body, files) => {
    const res = await adminApi.paySupportMsg(requestId, body, files)
    setData((d) => (d ? { ...d, messages: [...d.messages, res.message] } : d))
    onChanged && onChanged()
  }
  // Approved / Denied under ONE verification card (2026-11-18): that card keeps its own
  // status; the request follows its latest card. Tapping its current status does nothing.
  const decide = async (card, decision) => {
    if (card.v_status === decision) return
    setBusy(`${card.id}:${decision}`)
    try {
      const res = await adminApi.paySupportDecide(card.id, decision)
      setData((d) => (d ? {
        request: res.request,
        messages: [...d.messages.map((m) => (String(m.id) === String(card.id) ? { ...m, ...res.card } : m)), ...(res.message ? [res.message] : [])],
      } : d))
      onChanged && onChanged()
    } catch (e) { setErr(e.message || 'Could not send') } finally { setBusy('') }
  }
  // Inside a verification bubble: its status badge (both sides) + the team's buttons.
  const cardExtra = (m) => {
    if (m.kind !== 'verify') return null
    const st = m.v_status || 'pending'
    return (
      <div className="pays-card">
        <span className={`pays-st pays-st--${st}`}>{STATUS[st] || st}</span>
        {side === 'team' && (
          <div className="pays-card-acts">
            <button type="button" className={`pays-act pays-act--ok${st === 'approved' ? ' is-on' : ''}`} disabled={!!busy} onClick={() => decide(m, 'approved')}>
              {busy === `${m.id}:approved` ? 'Sending…' : '✓ Approved'}
            </button>
            <button type="button" className={`pays-act pays-act--no${st === 'denied' ? ' is-on' : ''}`} disabled={!!busy} onClick={() => decide(m, 'denied')}>
              {busy === `${m.id}:denied` ? 'Sending…' : '✕ Denied'}
            </button>
          </div>
        )}
      </div>
    )
  }
  // Who the mic calls: the coach calls the team member handling it (else the super
  // admin, person 0); the team calls the coach.
  const peer = !r ? null : side === 'coach' ? (r.handler_id != null ? Number(r.handler_id) : 0) : Number(r.coach_id)
  const peerName = !r ? '' : side === 'coach' ? (r.handler_name || 'Pay Support') : (r.coach_name || 'Coach')
  return (
    <aside className={`pays-chat pays-chat--${side}`} aria-label="Payment Helper chat" onMouseDown={(e) => e.stopPropagation()}>
      <header className="pays-chat-head">
        <div className="pays-chat-title">
          <b>Payment Helper</b>
          {r && <span>{side === 'team' ? `${r.coach_name} · ${r.lead_name || r.lead_phone}` : (r.status === 'pending' ? 'Waiting for verification' : STATUS[r.status])}</span>}
        </div>
        {peer != null && <TalkButton peer={peer} name={peerName} />}
        {/* Minimize (2026-11-24): folds the card into a "Pay Support" button by the form's ✕ */}
        {onMinimize && (
          <button type="button" className="pays-chat-min" onClick={onMinimize} aria-label="Minimize the chat" title="Minimize">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 12h12" /></svg>
          </button>
        )}
        {onClose && <button type="button" className="pays-chat-x" onClick={onClose} aria-label="Close the chat">✕</button>}
      </header>
      {err && <div className="pays-chat-err">{err}</div>}
      <ChatThread messages={data?.messages || []} mineSide={side} empty={data ? 'No messages yet.' : 'Loading…'}
        load={adminApi.paySupportFile} ns="ps" renderExtra={cardExtra} />
      <Composer onSend={send} disabled={!data} placeholder="Type a message" imagesOnly />
    </aside>
  )
}

const FILTERS = [['pending', 'Pending'], ['approved', 'Approved'], ['denied', 'Denied'], ['all', 'All']]

export function PaySupportPage() {
  const [status, setStatus] = useState('pending')
  const [list, setList] = useState(null)   // { requests, counts }
  const [err, setErr] = useState('')
  const [sel, setSel] = useState(null)
  const load = useCallback(() => adminApi.paySupportList(status)
    .then((d) => { setList(d); setErr('') })
    .catch((e) => setErr(e.message || 'Could not load the requests')), [status])
  useEffect(() => { setList(null); load() }, [load])
  usePoll(load, LIST_MS)
  const rows = list?.requests || []
  const c = list?.counts || {}
  return (
    <section className={`pays-page${sel ? ' has-sel' : ''}`}>
      <div className="pays-side">
        <div className="pays-top">
          <div className="pays-filters" role="tablist" aria-label="Request status">
            {FILTERS.map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={status === id} className={`pays-filter${status === id ? ' is-on' : ''}`}
                onClick={() => setStatus(id)}>{label}<span>{c[id] ?? 0}</span></button>
            ))}
          </div>
          {c.live > 0 && <span className="pays-livecount"><i />{c.live} live</span>}
        </div>
        {err && <div className="pays-err">{err}</div>}
        {list === null ? <div className="pays-empty">Loading…</div>
          : rows.length === 0 ? <div className="pays-empty">No {status === 'all' ? '' : `${FILTERS.find((f) => f[0] === status)?.[1].toLowerCase()} `}verification requests.</div>
            : (
              <div className="pays-list">
                {rows.map((r) => (
                  <button key={r.id} type="button" className={`pays-row${String(sel) === String(r.id) ? ' is-on' : ''}`} onClick={() => setSel(r.id)}>
                    <div className="pays-row-top">
                      <b>{r.lead_name || r.lead_phone}</b>
                      <span className="pays-row-tags">
                        {r.live && <span className="pays-live"><i />Live</span>}
                        <span className={`pays-st pays-st--${r.status}`}>{STATUS[r.status] || r.status}</span>
                      </span>
                    </div>
                    <div className="pays-row-meta">
                      {r.lead_phone} · {r.coach_name || 'Coach'} · EMI {r.emi_provider ? r.emi_provider.replace(/\b\w/g, (x) => x.toUpperCase()) : '—'}{r.paid_amount ? ` · ₹${r.paid_amount}` : ''}
                    </div>
                    <div className="pays-row-last">
                      <span>{r.last_body || ''}</span>
                      <time>{fmtWhen(r.last_msg_at)}</time>
                      {r.team_unread > 0 && <em>{r.team_unread}</em>}
                    </div>
                  </button>
                ))}
              </div>
            )}
      </div>
      {sel ? <PayHelperChat key={sel} requestId={sel} side="team" onClose={() => setSel(null)} onChanged={load} />
        : <div className="pays-pick">Pick a request to open its chat — approve or deny the EMI, or talk to the coach.</div>}
    </section>
  )
}
