// ============================================================
// Telecaller auto-call engine — a small state machine driven by SERVER-SENT
// EVENTS (never by the dial HTTP response, which only confirms the call queued).
// The agent leg rings first; the post-call form opens as soon as the call is
// placed (dial), and stays open until the caller saves it.
// Refresh-safe: the authoritative snapshot (/caller/state) re-syncs pause + any
// in-flight form window on every (re)connect, and the form deadline is an
// absolute epoch so a reload resumes the right countdown.
// ============================================================
import { useReducer, useEffect, useRef, useCallback } from 'react'
import { adminApi } from './adminApi.js'

const AGENT_CAP = 15 // agent-miss cap → auto-pause (mirrors backend default)

const INIT = {
  connected: false,
  paused: false,
  pauseReason: null,
  // idle | ext_check | dialing | agent_ringing | customer_ringing | form_window
  // | customer_missed | agent_missed | auto_paused
  phase: 'idle',
  callId: null,
  lead: null,          // { phone, name }
  callStatus: null,    // live leg status from Tata events (shown on the form)
  formDeadlineMs: null, // absolute epoch (ms)
  agentMisses: 0,
  serverOffset: 0,      // serverNow - Date.now()
}

function reducer(s, a) {
  switch (a.type) {
    case 'connected': return { ...s, connected: a.value }
    case 'sync': {
      const paused = !!a.paused
      const base = { ...s, paused, pauseReason: a.autoPauseReason || null,
        serverOffset: (a.serverNow || Date.now()) - Date.now() }
      if (paused) return { ...base, phase: 'auto_paused' }
      const ac = a.activeCall
      if (ac && ac.status === 'customer_answered' && ac.form_deadline_ms) {
        // carry the status too, so a refreshed form knows the customer attended
        // (drives the DNP/Recall visibility)
        return { ...base, phase: 'form_window', callId: ac.id, callStatus: 'customer_answered',
          lead: s.lead && s.lead.phone === ac.lead_phone ? s.lead : { phone: ac.lead_phone },
          formDeadlineMs: Number(ac.form_deadline_ms) }
      }
      // no active call → idle only if we weren't mid-dial locally
      if (s.phase === 'auto_paused') return { ...base, phase: 'idle' }
      return base
    }
    case 'ext_check': return { ...s, phase: 'ext_check', lead: a.lead }
    case 'dialing': return { ...s, phase: 'dialing', callStatus: 'dialing', callId: a.callId ?? s.callId, lead: a.lead || s.lead, formDeadlineMs: null }
    case 'status': return s.phase === 'idle' ? s : { ...s, callStatus: a.value }
    // Ignore leg events once we're back to idle (no active call): a late ringing/
    // hangup/miss from the call we just filed must NOT re-leave 'idle', or it
    // strands the auto-call queue (phase != idle blocks the next-lead card, yet
    // lead is null so no overlay shows → the setter is stuck on the bare list).
    case 'phase': return (s.phase === 'form_window' || s.phase === 'idle') ? s : { ...s, phase: a.phase }
    case 'form_open': return { ...s, phase: 'form_window', formDeadlineMs: a.deadline || s.formDeadlineMs, callId: a.callId ?? s.callId }
    // Form opens on dial now, so a later miss must NOT replace it with a reason card.
    case 'agent_miss': return (s.phase === 'form_window' || s.phase === 'idle') ? s : { ...s, phase: 'agent_missed', agentMisses: s.agentMisses + 1 }
    case 'customer_miss': return (s.phase === 'form_window' || s.phase === 'idle') ? s : { ...s, phase: 'customer_missed' }
    case 'paused': return { ...s, phase: 'auto_paused', paused: true, pauseReason: a.reason || 'paused' }
    case 'resumed': return { ...INIT, connected: s.connected, serverOffset: s.serverOffset }
    case 'reset': return { ...s, phase: 'idle', callId: null, lead: null, callStatus: null, formDeadlineMs: null, agentMisses: 0 }
    default: return s
  }
}

export function useCallEngine({ onNoteSaved } = {}) {
  const [state, dispatch] = useReducer(reducer, INIT)
  const ref = useRef(state); ref.current = state
  const savedCb = useRef(onNoteSaved); savedCb.current = onNoteSaved

  const syncState = useCallback(async () => {
    try { dispatch({ type: 'sync', ...(await adminApi.callerState()) }) } catch { /* ignore */ }
  }, [])

  // SSE — we manage reconnect ourselves (fresh single-use ticket each time) and
  // re-sync authoritative state on every connect, so a lost socket never desyncs.
  useEffect(() => {
    let closed = false; let es = null; let retry = null
    async function connect() {
      if (closed) return
      try {
        const { ticket } = await adminApi.rtTicket()
        if (closed) return
        es = new EventSource(adminApi.callerEventsUrl(ticket))
        const reconnect = () => {
          dispatch({ type: 'connected', value: false })
          try { es && es.close() } catch { /* noop */ }
          if (!closed) { clearTimeout(retry); retry = setTimeout(connect, 3000) }
        }
        es.addEventListener('hello', () => { dispatch({ type: 'connected', value: true }); syncState() })
        es.onerror = reconnect
        const on = (name, fn) => es.addEventListener(name, (e) => {
          let d = {}; try { d = JSON.parse(e.data) } catch { /* noop */ }; fn(d)
        })
        on('agent.ringing', () => { dispatch({ type: 'status', value: 'agent_ringing' }); dispatch({ type: 'phase', phase: 'agent_ringing' }) })
        on('agent.answered', () => { dispatch({ type: 'status', value: 'agent_answered' }); dispatch({ type: 'phase', phase: 'agent_ringing' }) })
        on('customer.ringing', () => { dispatch({ type: 'status', value: 'customer_ringing' }); dispatch({ type: 'phase', phase: 'customer_ringing' }) })
        on('customer.answered', (d) => { dispatch({ type: 'status', value: 'customer_answered' }); dispatch({ type: 'form_open', deadline: d.formDeadlineMs, callId: d.callId }) })
        on('customer.missed', () => { dispatch({ type: 'status', value: 'customer_missed' }); dispatch({ type: 'customer_miss' }) })
        on('agent.missed', () => { dispatch({ type: 'status', value: 'agent_missed' }); dispatch({ type: 'agent_miss' }) })
        on('call.hangup', () => { dispatch({ type: 'status', value: 'ended' }); if (ref.current.phase !== 'form_window') dispatch({ type: 'phase', phase: 'idle' }) })
        on('lead.note_saved', () => { dispatch({ type: 'reset' }); savedCb.current && savedCb.current() })
        on('caller.paused', (d) => dispatch({ type: 'paused', reason: d.reason }))
        on('caller.resumed', () => dispatch({ type: 'resumed' }))
      } catch (err) {
        // rt-ticket failed. A 403 (this session is not a caller) or 401 (not signed
        // in) is PERMANENT for this session — the role won't change by retrying, so
        // looping every 3s can NEVER succeed; it just floods the brute-force limiter
        // with 4xx (skipSuccessfulRequests counts them) until the whole office is
        // locked out of the admin API (2026-10-01 incident: a non-staff session
        // mounting this engine 403-stormed rt-ticket ~20×/min and tripped the shared
        // admin-token bucket). Give up on a permanent error; only retry transient
        // ones (network / 5xx), and on a 429 honour the server's back-off instead of
        // hammering the same limiter a second later.
        if (closed) return
        const code = err?.status || err?.code
        if (code === 401 || code === 403) return // permanent for this session — stop
        const wait = code === 429 ? (err?.retryAfterMs || 30000) : 3000
        clearTimeout(retry); retry = setTimeout(connect, wait)
      }
    }
    connect()
    return () => { closed = true; clearTimeout(retry); try { es && es.close() } catch { /* noop */ } }
  }, [syncState])

  // Agent-retry cap reached → persist outcome=auto_paused (backend pauses atomically).
  useEffect(() => {
    if (state.phase === 'agent_missed' && state.agentMisses >= AGENT_CAP && state.callId && state.lead) {
      adminApi.saveCallNote(state.lead.phone, {
        callId: state.callId, outcome: 'auto_paused', pauseReason: 'agent_retry_cap',
      }).catch(() => {})
    }
  }, [state.phase, state.agentMisses, state.callId, state.lead])

  const dial = useCallback(async (lead) => {
    if (ref.current.paused) return
    if (!localStorage.getItem('vsl_ext_ok')) { dispatch({ type: 'ext_check', lead }); return }
    dispatch({ type: 'dialing', callId: null, lead })
    try {
      const r = await adminApi.dial(lead.phone)
      // Product choice: open the post-call form the instant the call is placed
      // (not on customer-answer). No countdown — the caller saves when done.
      dispatch({ type: 'form_open', callId: r.callId })
    } catch (e) { dispatch({ type: 'reset' }); throw e }
  }, [])

  const confirmExt = useCallback((lead) => { localStorage.setItem('vsl_ext_ok', '1'); dial(lead) }, [dial])
  const reset = useCallback(() => dispatch({ type: 'reset' }), [])
  const serverNow = useCallback(() => Date.now() + ref.current.serverOffset, [])

  return { ...state, dial, confirmExt, reset, serverNow, syncState }
}
