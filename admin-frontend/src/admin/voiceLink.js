// Live voice between two people of a one-to-one team chat (the user's call,
// 2026-11-16) — a walkie-talkie: mic ON sends your voice to them live; mic OFF
// stops sending but you keep hearing them. The audio flows browser to browser
// (WebRTC); the set-up messages go through the server (POST /chat/voice/:uid →
// the other person's chat live channel). One link at a time.
//
// createVoice() takes its outside world as arguments so it can be tested with a
// fake mic and an in-page "server":
//   send(peerId, { type, data, callId })   — deliver a set-up message
//   getMic()                               — resolves to an audio MediaStreamTrack
//   me                                     — my chat person id (0 = Super Admin), or a function returning it
//   playStream(stream) → Promise           — play the other person's audio
const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }]
const IDLE = { peer: null, peerName: '', status: 'idle', micOn: false, peerMic: false, needsTap: false, note: '' }

export function createVoice({ send, getMic, me, playStream }) {
  const myId = () => (typeof me === 'function' ? me() : me)
  let state = { ...IDLE }
  const subs = new Set()
  const set = (patch) => { state = { ...state, ...patch }; subs.forEach((f) => f(state)) }
  let pc = null
  let sender = null
  let micTrack = null
  let callId = ''
  let pendingIce = []
  let remote = null

  const tx = (type, data = null) => state.peer != null && send(state.peer, { type, data, callId }).catch(() => {})

  function newPc() {
    pc = new RTCPeerConnection({ iceServers: ICE })
    pc.onicecandidate = (e) => { if (e.candidate) tx('ice', e.candidate.toJSON()) }
    pc.ontrack = (e) => {
      remote = e.streams[0] || new MediaStream([e.track])
      Promise.resolve(playStream(remote)).then(() => set({ needsTap: false })).catch(() => set({ needsTap: true }))
    }
    pc.onconnectionstatechange = () => {
      if (!pc) return
      if (pc.connectionState === 'connected') set({ status: 'connected' })
      else if (pc.connectionState === 'failed') teardown('Voice link lost')
    }
  }
  async function flushIce() {
    const list = pendingIce; pendingIce = []
    for (const c of list) { try { await pc.addIceCandidate(c) } catch { /* stale */ } }
  }
  function teardown(note = '') {
    try { pc?.close() } catch { /* already closed */ }
    pc = null; sender = null; pendingIce = []; remote = null
    micTrack?.stop(); micTrack = null
    set({ ...IDLE, note })
    if (note) setTimeout(() => { if (state.status === 'idle') set({ note: '' }) }, 4000)
  }
  async function call(peerId, peerName) {
    callId = `${myId()}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    set({ peer: peerId, peerName, status: 'connecting', note: '' })
    newPc()
    sender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender
    await pc.setLocalDescription(await pc.createOffer())
    tx('offer', { type: pc.localDescription.type, sdp: pc.localDescription.sdp })
  }

  async function setMic(peerId, peerName, on) {
    if (on) {
      if (state.peer != null && state.peer !== peerId) end()
      let track
      try { track = await getMic() } catch { set({ note: 'Allow the microphone to talk' }); return }
      micTrack?.stop()
      micTrack = track
      if (!pc) await call(peerId, peerName)
      await sender.replaceTrack(micTrack)
      set({ micOn: true })
      tx('mic', { on: true })
    } else {
      if (sender) await sender.replaceTrack(null).catch(() => {})
      micTrack?.stop(); micTrack = null
      set({ micOn: false })
      tx('mic', { on: false })
    }
  }
  function end() { tx('end'); teardown('') }

  // Set-up messages are handled strictly one after another (an 'ice' arriving
  // while the offer is still being applied must wait for it).
  let chain = Promise.resolve()
  const onSignalQueued = (msg) => { chain = chain.then(() => onSignal(msg)).catch(() => {}); return chain }
  async function onSignal(msg) {
    const { from, fromName, type, data } = msg || {}
    if (type === 'offer') {
      // Already linked with someone else → tell the caller I'm busy.
      if (state.peer != null && state.peer !== from) { send(from, { type: 'end', data: { busy: true }, callId: msg.callId }).catch(() => {}); return }
      // Both pressed at once: the higher id keeps its own offer, the lower one gives way.
      if (pc && pc.signalingState === 'have-local-offer') {
        if (myId() > from) return
        try { pc.close() } catch { /* fine */ }
        pc = null; sender = null; pendingIce = []
      }
      if (pc) { try { pc.close() } catch { /* renegotiate fresh */ } pc = null }
      callId = msg.callId
      set({ peer: from, peerName: fromName || 'Someone', status: 'connecting', peerMic: true, note: '' })
      newPc()
      await pc.setRemoteDescription(data)
      const t = pc.getTransceivers()[0]
      t.direction = 'sendrecv'
      sender = t.sender
      if (micTrack) await sender.replaceTrack(micTrack)
      await pc.setLocalDescription(await pc.createAnswer())
      tx('answer', { type: pc.localDescription.type, sdp: pc.localDescription.sdp })
      await flushIce()
      return
    }
    if (from !== state.peer || msg.callId !== callId) return
    if (type === 'answer' && pc && pc.signalingState === 'have-local-offer') { await pc.setRemoteDescription(data); await flushIce() } else if (type === 'ice') {
      if (pc?.remoteDescription) { try { await pc.addIceCandidate(data) } catch { /* stale */ } } else pendingIce.push(data)
    } else if (type === 'mic') set({ peerMic: Boolean(data?.on) })
    else if (type === 'end') teardown(data?.busy ? `${state.peerName} is on another voice link` : `${state.peerName} ended the voice link`)
  }

  return {
    getState: () => state,
    subscribe: (f) => { subs.add(f); return () => subs.delete(f) },
    setMic, end, onSignal: onSignalQueued,
    replay: () => (remote ? Promise.resolve(playStream(remote)).then(() => set({ needsTap: false })).catch(() => {}) : null),
    _pc: () => pc,
  }
}
