// Team chat (the user's call, 2026-11-16) — the app's own WhatsApp-style chat,
// opened from the message icon in the top bar as a big card (like Attendance).
// Left: your chats (search, New chat, New group). Right: the open chat — day
// chips, bubbles with read ticks, files / photos / voice notes, and for a group
// its info panel (rename, add / remove people, admins, exit).
// Server: routes/chat.js. The typing bar and attachment views are shared with
// the Query chat (QueryChat.jsx).
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { adminApi } from './adminApi.js'
import { appConfirm } from './appConfirm.jsx'
import { Composer, Attachment, Ticks, fmtTime, fmtWhen, dayKey, dayLabel, roleLabel, initials } from './QueryChat.jsx'
import { MediaViewer } from './ChatMedia.jsx'
import { createVoice } from './voiceLink.js'
import './teamchat.css'

const ROOMS_MS = 6000
const THREAD_MS = 3000

// Same polling helper as the Query chat: runs while the tab is visible.
function usePoll(fn, ms) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') ref.current() }, ms)
    return () => clearInterval(t)
  }, [ms])
}

// Top-bar badge: total unread, refreshed every 20 s and whenever the chat reads.
export function useChatUnread(enabled = true) {
  const [n, setN] = useState(0)
  const load = useCallback(() => { if (enabled) adminApi.chatUnread().then((d) => setN(d?.unread || 0)).catch(() => {}) }, [enabled])
  useEffect(() => {
    load()
    const t = setInterval(load, 20000)
    window.addEventListener('team-chat-read', load)
    return () => { clearInterval(t); window.removeEventListener('team-chat-read', load) }
  }, [load])
  return n
}
const told = () => window.dispatchEvent(new Event('team-chat-read'))

// A person's / group's round picture: their photo, else initials on a colour
// picked from the name (so each person keeps one colour).
const TINTS = ['#7c3aed', '#db2777', '#0891b2', '#16a34a', '#ea580c', '#4f46e5', '#0d9488', '#c026d3']
const tintOf = (s) => TINTS[[...String(s || '')].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % TINTS.length]
function Avatar({ name, photo, group = false, size = 42 }) {
  const style = { width: size, height: size, flexBasis: size, fontSize: Math.round(size * 0.36) }
  const [broken, setBroken] = useState(false)   // a photo link that doesn't load → initials
  if (photo && !broken) return <img className="tc-av" src={photo} alt="" style={style} onError={() => setBroken(true)} />
  return (
    <span className={`tc-av${group ? ' tc-av--group' : ''}`} style={{ ...style, background: group ? undefined : tintOf(name) }} aria-hidden="true">
      {group ? <GroupIcon /> : initials(name)}
    </span>
  )
}
const GroupIcon = () => (
  <svg viewBox="0 0 24 24" width="55%" height="55%" fill="currentColor" aria-hidden="true"><path d="M16 11a3 3 0 1 0-3-3 3 3 0 0 0 3 3zm-8 0a3 3 0 1 0-3-3 3 3 0 0 0 3 3zm0 2c-2.3 0-7 1.2-7 3.5V19h14v-2.5C15 14.2 10.3 13 8 13zm8 0c-.3 0-.6 0-1 .1 1.2.9 2 2 2 3.4V19h6v-2.5c0-2.3-4.7-3.5-7-3.5z" /></svg>
)
// Today's tag after a person's name (routes/chat.js todayStatus): Available /
// Not available / On leave / Half day leave · 1st half / 2 hrs permission · 3–5 pm / Holiday.
// Refreshed every minute; the super admin (0) has none.
function useStatus(ids) {
  const key = [...new Set(ids.map(Number).filter((x) => x > 0))].sort((a, b) => a - b).join(',')
  const [st, setSt] = useState({})
  const load = useCallback(() => { if (key) adminApi.chatStatus(key.split(',')).then((d) => setSt(d?.status || {})).catch(() => {}) }, [key])
  useEffect(() => { load() }, [load])
  usePoll(load, 60000)
  return st
}
function StatusTag({ s }) {
  if (!s) return null
  return <span className={`tc-status tc-status--${s.kind}`} title={s.why || s.label}>{s.label}</span>
}

const Ico = {
  search: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>,
  chat: <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.9-.9L3 20.5l1.6-4.6A8.2 8.2 0 0 1 3 11.5 8.6 8.6 0 0 1 12 3a8.6 8.6 0 0 1 9 8.5z" /><path d="M12 8v7M8.5 11.5h7" /></svg>,
  group: <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2" /><path d="M3 19c.6-3 3-4.5 6-4.5s5.4 1.5 6 4.5" /><path d="M18 8v6M15 11h6" /></svg>,
  back: <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>,
  info: <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5h.01" /></svg>,
  x: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>,
  edit: <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z" /></svg>,
  exit: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" /></svg>,
  next: <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>,
}

// ---- people picker (New chat = one tap; New group / Add people = ticks) ----
function PeoplePicker({ people, multi = false, picked = [], onPick, exclude = [] }) {
  const [q, setQ] = useState('')
  const ex = useMemo(() => new Set(exclude.map(Number)), [exclude])
  const list = (people || []).filter((p) => !ex.has(Number(p.id)) && (!q.trim() || `${p.name} ${roleLabel(p.role)}`.toLowerCase().includes(q.trim().toLowerCase())))
  return (
    <div className="tc-picker">
      <label className="tc-search">{Ico.search}<input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people" /></label>
      <div className="tc-scroll">
        {people === null ? <p className="tc-muted">Loading…</p> : list.length === 0 ? <p className="tc-muted">No one matches.</p> : list.map((p) => {
          const on = picked.includes(p.id)
          return (
            <button type="button" key={p.id} className={`tc-person${on ? ' is-on' : ''}`} onClick={() => onPick(p)} aria-pressed={multi ? on : undefined}>
              <Avatar name={p.name} photo={p.photo} size={38} />
              <span className="tc-person-txt"><b>{p.name}</b><em>{roleLabel(p.role)}</em></span>
              {multi && <span className={`tc-tick${on ? ' is-on' : ''}`} aria-hidden="true" />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function TeamChat() {
  const [me, setMe] = useState(null)
  const [rooms, setRooms] = useState(null)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(null)          // open room id
  const [view, setView] = useState('list')      // left side: list | newchat | newgroup | groupname
  const [people, setPeople] = useState(null)
  const [picked, setPicked] = useState([])      // new-group picks
  const [gName, setGName] = useState('')
  const [busy, setBusy] = useState(false)

  const loadRooms = useCallback(() => adminApi.chatRooms()
    .then((d) => { setRooms(d.rooms || []); setMe(d.me); setErr('') })
    .catch((e) => setErr(e.message || 'Could not load your chats')), [])
  useEffect(() => { loadRooms() }, [loadRooms])
  usePoll(loadRooms, ROOMS_MS)
  const needPeople = () => { if (people === null) adminApi.chatPeople().then((d) => setPeople(d.people || [])).catch(() => setPeople([])) }

  const shown = (rooms || []).filter((r) => !q.trim() || r.name.toLowerCase().includes(q.trim().toLowerCase()))
  const cur = (rooms || []).find((r) => r.id === sel) || null

  const openDirect = async (p) => {
    setBusy(true)
    try { const d = await adminApi.chatDirect(p.id); await loadRooms(); setSel(d.roomId); setView('list') }
    catch (e) { setErr(e.message || 'Could not open the chat') } finally { setBusy(false) }
  }
  const createGroup = async () => {
    setBusy(true)
    try {
      const d = await adminApi.chatCreateGroup(gName.trim(), picked)
      await loadRooms(); setSel(d.roomId); setView('list'); setPicked([]); setGName('')
    } catch (e) { setErr(e.message || 'Could not create the group') } finally { setBusy(false) }
  }
  const pickedPeople = (people || []).filter((p) => picked.includes(p.id))

  return (
    <div className={`tc${sel ? ' has-sel' : ''}`}>
      <aside className="tc-side">
        {view === 'list' && (
          <>
            <div className="tc-side-head">
              <h3>Chats</h3>
              <span className="tc-gap" />
              <button type="button" className="tc-iconbtn" title="New chat" aria-label="New chat" onClick={() => { needPeople(); setView('newchat') }}>{Ico.chat}</button>
              <button type="button" className="tc-iconbtn" title="New group" aria-label="New group" onClick={() => { needPeople(); setPicked([]); setGName(''); setView('newgroup') }}>{Ico.group}</button>
            </div>
            <label className="tc-search">{Ico.search}<input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats" /></label>
            {err && <p className="tc-err">{err}</p>}
            <div className="tc-scroll">
              {rooms === null ? <p className="tc-muted">Loading…</p> : shown.length === 0 ? (
                <div className="tc-empty-list">
                  <b>{rooms.length ? 'No chat matches' : 'No chats yet'}</b>
                  {!rooms.length && <span>Start one with <i>New chat</i>, or make a <i>New group</i>.</span>}
                </div>
              ) : shown.map((r) => (
                <button type="button" key={r.id} className={`tc-room${r.id === sel ? ' is-sel' : ''}`} onClick={() => setSel(r.id)}>
                  <Avatar name={r.name} photo={r.photo} group={r.kind === 'group'} />
                  <span className="tc-room-txt">
                    <span className="tc-room-top"><b>{r.name}</b><time>{r.lastAt ? fmtWhen(r.lastAt) : ''}</time></span>
                    <span className="tc-room-bot">
                      <em>{!r.last ? (r.kind === 'group' ? `${r.members} people` : roleLabel(r.role))
                        : r.last.system ? r.last.text
                          : `${r.last.mine ? 'You: ' : r.kind === 'group' && r.last.sender ? `${r.last.sender.split(' ')[0]}: ` : ''}${r.last.text}`}</em>
                      {r.unread > 0 && <span className="tc-unread">{r.unread > 99 ? '99+' : r.unread}</span>}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
        {view === 'newchat' && (
          <>
            <div className="tc-side-head">
              <button type="button" className="tc-iconbtn" aria-label="Back" onClick={() => setView('list')}>{Ico.back}</button>
              <h3>New chat</h3>
            </div>
            <PeoplePicker people={people} onPick={(p) => !busy && openDirect(p)} />
          </>
        )}
        {view === 'newgroup' && (
          <>
            <div className="tc-side-head">
              <button type="button" className="tc-iconbtn" aria-label="Back" onClick={() => setView('list')}>{Ico.back}</button>
              <h3>New group</h3>
              <span className="tc-gap" />
              <span className="tc-count">{picked.length} picked</span>
            </div>
            {pickedPeople.length > 0 && (
              <div className="tc-chips">
                {pickedPeople.map((p) => (
                  <button type="button" key={p.id} className="tc-chip" onClick={() => setPicked((x) => x.filter((y) => y !== p.id))} aria-label={`Remove ${p.name}`}>
                    {p.name.split(' ')[0]} {Ico.x}
                  </button>
                ))}
              </div>
            )}
            <PeoplePicker people={people} multi picked={picked} onPick={(p) => setPicked((x) => (x.includes(p.id) ? x.filter((y) => y !== p.id) : [...x, p.id]))} />
            <div className="tc-side-foot">
              <button type="button" className="adm-btn adm-btn-primary" disabled={!picked.length} onClick={() => setView('groupname')}>Next {Ico.next}</button>
            </div>
          </>
        )}
        {view === 'groupname' && (
          <>
            <div className="tc-side-head">
              <button type="button" className="tc-iconbtn" aria-label="Back" onClick={() => setView('newgroup')}>{Ico.back}</button>
              <h3>Name the group</h3>
            </div>
            <div className="tc-namebox">
              <Avatar name={gName} group size={64} />
              <input className="tc-input" autoFocus maxLength={60} value={gName} onChange={(e) => setGName(e.target.value)}
                placeholder="Group name (e.g. Morning setters)" onKeyDown={(e) => { if (e.key === 'Enter' && gName.trim() && !busy) createGroup() }} />
              <p className="tc-muted">{picked.length} {picked.length === 1 ? 'person' : 'people'} + you. You will be the group admin.</p>
            </div>
            {err && <p className="tc-err">{err}</p>}
            <div className="tc-side-foot">
              <button type="button" className="adm-btn adm-btn-primary" disabled={!gName.trim() || busy} onClick={createGroup}>{busy ? 'Creating…' : 'Create group'}</button>
            </div>
          </>
        )}
      </aside>

      <section className="tc-main">
        {cur ? <Thread key={cur.id} room={cur} me={me} people={people} needPeople={needPeople}
          onBack={() => setSel(null)} onChanged={loadRooms} onLeft={() => { setSel(null); loadRooms() }} /> : (
          <div className="tc-idle">
            <span className="tc-idle-ico">{Ico.chat}</span>
            <b>Team chat</b>
            <span>Pick a chat on the left, or start a new chat or group.</span>
          </div>
        )}
      </section>
    </div>
  )
}

// Mic button at the top right of a one-to-one chat: ON = they hear you live,
// OFF = you only listen to them (the link stays open until either side Ends).
// Exported for the admin's Attendance card (2026-11-17): the same live-talk mic.
export function TalkButton({ peer, name }) {
  const [st, v] = useVoice()
  if (!v) return null
  const linked = st.peer === peer && st.status !== 'idle'
  const on = linked && st.micOn
  return (
    <span className="tcv-talk">
      {linked && <span className={`tcv-live${st.peerMic ? ' is-on' : ''}`}>{st.status === 'connecting' ? 'Connecting…' : st.peerMic ? `${name.split(' ')[0]} is talking` : 'Live'}</span>}
      <button type="button" className={`tc-iconbtn tcv-micbtn${on ? ' is-on' : ''}`} aria-pressed={on}
        title={on ? `Mic on — ${name} hears you. Tap to stop talking` : `Talk live to ${name}`}
        aria-label={on ? 'Turn the mic off' : `Talk live to ${name}`} onClick={() => v.setMic(peer, name, !on)}>
        <MicIco off={!on} />
      </button>
    </span>
  )
}

// ---- one open chat ----
function Thread({ room, me, people, needPeople, onBack, onChanged, onLeft }) {
  const [data, setData] = useState(null)       // { messages, readUpTo }
  const [err, setErr] = useState('')
  const [info, setInfo] = useState(false)      // group info panel
  const [zoom, setZoom] = useState(null)
  const bodyRef = useRef(null)
  const stick = useRef(true)                   // keep at the bottom while the reader is there
  const load = useCallback(() => adminApi.chatMessages(room.id)
    .then((d) => { setData(d); setErr(''); told() })
    .catch((e) => setErr(e.message || 'Could not load the messages')), [room.id])
  useEffect(() => { load() }, [load])
  usePoll(load, THREAD_MS)
  const msgs = data?.messages || []
  const lastId = msgs.length ? msgs[msgs.length - 1].id : 0
  useEffect(() => {
    const el = bodyRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [lastId])
  const onScroll = () => { const el = bodyRef.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }

  const send = async (body, files) => {
    const r = await adminApi.chatSend(room.id, body, files)
    stick.current = true
    setData((d) => (d ? { ...d, messages: [...d.messages, r.message] } : d))
    onChanged()
  }

  const group = room.kind === 'group'
  const status = useStatus(!group && room.otherId ? [room.otherId] : [])
  const items = []
  let prevDay = ''
  let prevSender = null
  for (const m of msgs) {
    const d = dayKey(m.created_at)
    if (d !== prevDay) { items.push(<div key={`d${m.id}`} className="tc-daychip">{dayLabel(m.created_at)}</div>); prevDay = d; prevSender = null }
    if (m.kind === 'system') { items.push(<div key={m.id} className="tc-syschip">{m.body}</div>); prevSender = null; continue }
    const first = prevSender !== m.senderId
    prevSender = m.senderId
    const read = m.mine && data.readUpTo >= m.id
    items.push(
      <div key={m.id} className={`tc-row${m.mine ? ' is-mine' : ''}${first ? ' is-first' : ''}`}>
        <div className="tc-bubble">
          {group && !m.mine && first && <div className="tc-bubble-name" style={{ color: tintOf(m.senderName) }}>{m.senderName}</div>}
          {m.attachments?.length > 0 && (
            <div className={`qry-atts${m.attachments.length > 1 ? ' is-many' : ''}`}>
              {m.attachments.map((a) => <Attachment key={a.id} att={a} load={adminApi.chatFile} ns="c" onZoom={setZoom} />)}
            </div>
          )}
          {m.body && <div className="tc-bubble-text">{m.body}</div>}
          <div className="tc-bubble-meta">{fmtTime(m.created_at)}{m.mine && <span className={`tc-ticks${read ? ' is-read' : ''}`} title={read ? 'Read' : 'Sent'}><Ticks /></span>}</div>
        </div>
      </div>,
    )
  }

  return (
    <div className="tc-thread">
      <header className="tc-thread-head">
        <button type="button" className="tc-iconbtn tc-back" aria-label="Back to chats" onClick={onBack}>{Ico.back}</button>
        <button type="button" className="tc-thread-who" onClick={() => group && setInfo(true)} disabled={!group}>
          <Avatar name={room.name} photo={room.photo} group={group} size={40} />
          <span>
            <span className="tc-namerow"><b>{room.name}</b>{!group && <StatusTag s={status[room.otherId]} />}</span>
            <em>{group ? `${room.members} people · tap for group info` : roleLabel(room.role)}</em>
          </span>
        </button>
        {group && <button type="button" className="tc-iconbtn" title="Group info" aria-label="Group info" onClick={() => setInfo((v) => !v)}>{Ico.info}</button>}
        {!group && room.otherId != null && <TalkButton peer={room.otherId} name={room.name} />}
      </header>
      <div className="tc-body" ref={bodyRef} onScroll={onScroll}>
        {data === null && !err ? <p className="tc-muted tc-center">Loading…</p> : msgs.length === 0
          ? <div className="tc-hello"><b>Say hello 👋</b><span>Type a message, paste a screenshot, add files with ＋ or record a voice note.</span></div>
          : items}
        {err && <p className="tc-err">{err}</p>}
      </div>
      <Composer key={room.id} onSend={send} disabled={data === null} />
      {info && group && <GroupInfo room={room} me={me} people={people} needPeople={needPeople} onClose={() => setInfo(false)}
        onChanged={() => { onChanged(); load() }} onLeft={onLeft} />}
      <MediaViewer item={zoom} onClose={() => setZoom(null)} />
    </div>
  )
}

// ---- group info: name, people, admins, add / remove, exit ----
function GroupInfo({ room, me, people, needPeople, onClose, onChanged, onLeft }) {
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(room.name)
  const [adding, setAdding] = useState(false)
  const [picked, setPicked] = useState([])
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => adminApi.chatRoom(room.id).then(setData).catch((e) => setErr(e.message || 'Could not load the group')), [room.id])
  useEffect(() => { load() }, [load])
  const amAdmin = Boolean(data?.room?.isAdmin)
  const run = async (fn) => {
    setBusy(true); setErr('')
    try { await fn(); await load(); onChanged() } catch (e) { setErr(e.message || 'That did not work') } finally { setBusy(false) }
  }
  const memberIds = (data?.members || []).map((m) => m.id)
  const status = useStatus(memberIds)
  return (
    <div className="tc-info" role="dialog" aria-label="Group info">
      <div className="tc-info-head">
        <b>Group info</b>
        <button type="button" className="tc-iconbtn" aria-label="Close group info" onClick={onClose}>{Ico.x}</button>
      </div>
      <div className="tc-info-scroll">
        <div className="tc-info-top">
          <Avatar name={room.name} group size={72} />
          {editing ? (
            <div className="tc-rename">
              <input className="tc-input" value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) run(async () => { await adminApi.chatRename(room.id, name.trim()); setEditing(false) }) }} />
              <button type="button" className="adm-btn adm-btn-primary" disabled={!name.trim() || busy}
                onClick={() => run(async () => { await adminApi.chatRename(room.id, name.trim()); setEditing(false) })}>Save</button>
            </div>
          ) : (
            <h4>{room.name}{amAdmin && <button type="button" className="tc-iconbtn tc-iconbtn--sm" aria-label="Rename the group" onClick={() => setEditing(true)}>{Ico.edit}</button>}</h4>
          )}
          <span className="tc-muted">Group · {memberIds.length} people</span>
        </div>
        {err && <p className="tc-err">{err}</p>}
        {amAdmin && !adding && (
          <button type="button" className="tc-addbtn" onClick={() => { needPeople(); setPicked([]); setAdding(true) }}><span>{Ico.group}</span>Add people</button>
        )}
        {adding && (
          <div className="tc-adding">
            <PeoplePicker people={people} multi picked={picked} exclude={memberIds}
              onPick={(p) => setPicked((x) => (x.includes(p.id) ? x.filter((y) => y !== p.id) : [...x, p.id]))} />
            <div className="tc-adding-foot">
              <button type="button" className="adm-btn adm-btn-ghost" onClick={() => setAdding(false)}>Cancel</button>
              <button type="button" className="adm-btn adm-btn-primary" disabled={!picked.length || busy}
                onClick={() => run(async () => { await adminApi.chatAddMembers(room.id, picked); setAdding(false) })}>Add {picked.length || ''}</button>
            </div>
          </div>
        )}
        <div className="tc-members">
          <h5>People</h5>
          {data === null ? <p className="tc-muted">Loading…</p> : data.members.map((m) => (
            <div className="tc-member" key={m.id}>
              <Avatar name={m.name} photo={m.photo} size={36} />
              <span className="tc-person-txt">
                <span className="tc-namerow"><b>{m.id === me ? 'You' : m.name}</b>{m.id !== me && <StatusTag s={status[m.id]} />}</span>
                <em>{roleLabel(m.role)}</em>
              </span>
              {m.isAdmin && <span className="tc-admin">Group admin</span>}
              {amAdmin && m.id !== me && (
                <span className="tc-member-acts">
                  <button type="button" className="tc-link" disabled={busy}
                    onClick={() => run(() => adminApi.chatSetAdmin(room.id, m.id, !m.isAdmin))}>{m.isAdmin ? 'Remove admin' : 'Make admin'}</button>
                  <button type="button" className="tc-link tc-link--red" disabled={busy}
                    onClick={async () => {
                      if (await appConfirm({ title: `Remove ${m.name}?`, message: `${m.name} will leave “${room.name}”.`, okLabel: 'Remove', tone: 'danger' })) {
                        run(() => adminApi.chatRemoveMember(room.id, m.id))
                      }
                    }}>Remove</button>
                </span>
              )}
            </div>
          ))}
        </div>
        <button type="button" className="tc-exit" disabled={busy}
          onClick={async () => {
            if (!(await appConfirm({ title: 'Exit this group?', message: `You will stop getting messages from “${room.name}”.`, okLabel: 'Exit group', tone: 'danger' }))) return
            setBusy(true)
            try { await adminApi.chatRemoveMember(room.id, me); onLeft() } catch (e) { setErr(e.message || 'Could not leave'); setBusy(false) }
          }}>{Ico.exit} Exit group</button>
      </div>
    </div>
  )
}

// ---------------- Live voice (walkie-talkie) ----------------
// One voice link for the whole page, shared by the chat header's mic button and
// the floating bar. VoiceHost (mounted once in the top bar) keeps the chat live
// channel open, so you hear someone even with the chat card closed.
const VOICE_BASE = import.meta.env.VITE_API_URL || ''
let VOICE_ME = 0
let voiceAudio = null
const VOICE = typeof window !== 'undefined' && typeof RTCPeerConnection !== 'undefined' ? makeVoice() : null
function makeVoice() {
  return createVoice({
      me: () => VOICE_ME,
      send: (peer, body) => adminApi.chatVoice(peer, body),
      getMic: () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        .then((s) => s.getAudioTracks()[0]),
      playStream: (stream) => {
        if (!voiceAudio) { voiceAudio = new Audio(); voiceAudio.autoplay = true }
        voiceAudio.srcObject = stream
        return voiceAudio.play()
      },
    })
}
const NOOP_SUB = () => () => {}
const IDLE_SNAP = { peer: null, status: 'idle', micOn: false, peerMic: false, needsTap: false, note: '' }
export function useVoice() {
  const v = VOICE
  const st = useSyncExternalStore(v ? v.subscribe : NOOP_SUB, v ? v.getState : () => IDLE_SNAP)
  return [st, v]
}
const MicIco = ({ off = false }) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" />{off && <path d="M4 4l16 16" />}
  </svg>
)

export function VoiceHost() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let es = null
    let dead = false
    let retry = null
    const open = async () => {
      try {
        const t = await adminApi.chatTicket()
        if (dead) return
        VOICE_ME = Number(t.me) || 0; setReady(true)
        es = new EventSource(`${VOICE_BASE}/api/admin/chat/events?ticket=${encodeURIComponent(t.ticket)}`)
        es.addEventListener('voice', (e) => { try { VOICE.onSignal(JSON.parse(e.data)) } catch { /* bad frame */ } })
        // A ticket works once, so a dropped stream re-opens with a fresh one.
        es.onerror = () => { es?.close(); es = null; if (!dead) retry = setTimeout(open, 5000) }
      } catch { if (!dead) retry = setTimeout(open, 15000) }
    }
    open()
    return () => { dead = true; clearTimeout(retry); es?.close() }
  }, [])
  const [st, v] = useVoice()
  if (!ready || !v) return null
  if (st.status === 'idle') return st.note ? <div className="tcv-bar tcv-bar--note" role="status">{st.note}</div> : null
  const line = st.status === 'connecting' ? 'Connecting…'
    : st.micOn && st.peerMic ? 'Both talking' : st.micOn ? 'You are talking' : st.peerMic ? `${st.peerName.split(' ')[0]} is talking` : 'Listening'
  return (
    <div className={`tcv-bar${st.micOn ? ' is-mic' : ''}`} role="status" aria-live="polite">
      <span className={`tcv-wave${st.peerMic ? ' is-on' : ''}`} aria-hidden="true"><i /><i /><i /></span>
      <span className="tcv-txt"><b>{st.peerName}</b><em>Live voice · {line}</em></span>
      {st.needsTap && <button type="button" className="tcv-btn tcv-btn--tap" onClick={() => v.replay()}>Tap to hear</button>}
      <button type="button" className={`tcv-btn tcv-mic${st.micOn ? ' is-on' : ''}`} onClick={() => v.setMic(st.peer, st.peerName, !st.micOn)}
        aria-pressed={st.micOn} title={st.micOn ? 'Mic on — they hear you. Tap to only listen' : 'Mic off — you only listen. Tap to talk'}>
        <MicIco off={!st.micOn} />
      </button>
      <button type="button" className="tcv-btn tcv-end" onClick={() => v.end()} title="End the voice link">End</button>
    </div>
  )
}
