// Sales → Requests → Converted Leads: the onboarding details card (the user's call,
// 2026-11-22). Approving one conversion first asks for what the onboarding sheet
// needs and setters / coaches never collect; the same card adds or corrects them
// on an already-approved lead. Saved in hc_data.onboard on the server.
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from './adminApi.js'
import { useLeadForms, withExtra } from './leadForms.jsx'
import './conversion-onboard.css'

// Sugar Level in the onboarding team's bands; the setter's answer (SUGAR_LEVELS in
// Admin.jsx) is the starting value where it maps cleanly.
export const SUGAR_BANDS = ['250+', '200-250', '150-200', 'No Diabetes']
// The setter form's Profession choices (Admin.jsx uses this list too). Onboarding's
// Profession is a dropdown of the SAME choices, filled from the setter's answer
// (the user's call, 2026-11-27); an admin's extra options (Settings → Forms) join in.
export const PROFESSIONS = ['Private', 'Govt', 'Daily wages', 'Retired', 'House wife', 'Business', 'Others']
export const sugarBand = (v) => ({ '300 above': '250+', '250-300': '250+', '200-250': '200-250', '160-200': '150-200', 'no sugar': 'No Diabetes' }[String(v || '').trim().toLowerCase()] || '')
export const ONBOARD_FIELDS = [
  // Name first (the user's call, 2026-12-02): starts as the lead's name, the coach may
  // correct it, and it is the name Sales → Requests → Converted Leads (and Approved) show.
  { k: 'name', label: 'Name', wide: true, key: true },
  { k: 'altPhone', label: 'Alternate No.', type: 'tel' },
  { k: 'email', label: 'Email ID', type: 'email' },
  { k: 'age', label: 'Age', type: 'number' },
  // Course Joined = the programme level (2026-11-24 it replaced the coach form's Level
  // buttons; picking it saves hc_data.level too — STUDENT_LEVEL). The key stays
  // studentType so saved answers keep working; it was labelled "Students Type" until
  // the onboarding team's format (2026-11-25) used that name for New / Old / ….
  { k: 'studentType', label: 'Course Joined', options: ['L1', 'L2', 'L1&L2'], key: true },
  // The onboarding team's format (2026-11-25):
  { k: 'studentCategory', label: 'Students Type', options: ['New', 'Old', 'Renewal', 'Referral', 'Special'], key: true },
  { k: 'appAccessNo', label: 'App Access No.', type: 'tel', key: true },
  { k: 'language', label: 'Language', options: ['Tamil', 'English', 'Malayalam', 'Telugu', 'Kannada', 'Hindi', 'Other'], key: true },
  { k: 'tag', label: 'Tag', options: ['VSL'], fixed: true },   // VSL only, no blank choice (2026-11-24)
  { k: 'profession', label: 'Profession', options: PROFESSIONS, optionKey: 'professional', key: true },
  { k: 'address', label: 'Address', area: true, wide: true, key: true },
  { k: 'medicalHistory', label: 'Medical History', area: true, wide: true },
  // One choice each, picked already (the user's call, 2026-11-27) — like Tag.
  { k: 'kitDelivery', label: 'Kit Delivery Status', options: ['Need to Dispatch'], fixed: true, key: true },
  // Required too since 2026-11-27 (the user: every paid-lead field is mandatory).
  { k: 'sugarLevel', label: 'Sugar Level', options: SUGAR_BANDS },
  { k: 'kitStatus', label: 'Kit Status', options: ['Pending'], fixed: true },
  // last, after the onboarding details (the user's call, 2026-11-25)
  { k: 'conversionMode', label: 'Conversion Mode', options: ['Online', 'Offline'], key: true },
]

// The coach's 1:1 form asks ALL of these when the outcome is Paid (the user's call,
// 2026-11-23) — every one required. What a field starts as there: the lead's own
// number for App Access No., VSL for Tag, the setter's age; the rest blank.
export function onboardDefaults({ name, phone, age, profession, sugar } = {}) {
  const a = String(age || '')
  return {
    name: String(name || '').trim(),
    altPhone: '', email: '', age: /^\d{1,3}$/.test(a) ? a : '', studentType: '', studentCategory: '',
    profession: String(profession || '').trim(), sugarLevel: sugarBand(sugar), kitDelivery: 'Need to Dispatch', kitStatus: 'Pending', conversionMode: 'Online',   // Online / Tamil by default (2026-12-02)
    appAccessNo: String(phone || '').replace(/\D/g, '').slice(-10),
    language: 'Tamil', tag: 'VSL', address: '', medicalHistory: '',
  }
}
// Students Type ⇄ the lead's level (hc_data.level, which every dashboard counts by).
export const STUDENT_LEVEL = { L1: 'level 1', L2: 'level 2', 'L1&L2': 'level 1 & 2' }
// The first problem with a set of answers, as { k, msg } — or null when it's all good.
// `required` = every field must be filled (the coach form); otherwise only a typed
// value is checked (the admin's card).
// A field's choices, plus the value already saved when it is no longer one of them
// (Kit Delivery / Kit Status became one choice each on 2026-11-27) — so an older
// sale shows what it has instead of quietly switching to the first choice.
// `extra` = an admin's added options for the setter's same field (optionKey).
export function optionsFor(fd, value, extra = []) {
  const base = fd.optionKey ? withExtra(fd.options, extra) : fd.options
  const v = String(value ?? '').trim()
  return v && !base.includes(v) ? [...base, v] : base
}

// Field rules (the user's call, 2026-12-02) — admin-backend's cleanOnboard / onboardBad
// repeat them, so a form that slips past these is still refused on save.
// Alternate No. / App Access No. = an Indian mobile: exactly 10 digits starting 6–9;
// a +91 or 0 in front is dropped.
const PHONE_KEYS = new Set(['altPhone', 'appAccessNo'])
export const mobile10 = (v) => {
  const d = String(v ?? '').replace(/\D/g, '')
  return d.length === 12 && d.startsWith('91') ? d.slice(2) : d.length === 11 && d.startsWith('0') ? d.slice(1) : d
}
export const isMobile10 = (v) => /^[6-9]\d{9}$/.test(mobile10(v))
// name@domain.tld — ending 2–6 letters (.com, .in, .online …), no spaces / commas, no
// "..", no dot at either end of the name. The big mail providers must be spelled
// exactly, and gmail look-alikes (gamil.com, g.mail.com, gmail.comi — all seen in the
// leads, 2026-12-02) get a "did you mean" — this is the message, '' = fine.
const MAIL_HOSTS = { gmail: ['gmail.com'], yahoo: ['yahoo.com', 'yahoo.co.in', 'yahoo.in'], hotmail: ['hotmail.com'], outlook: ['outlook.com', 'outlook.in'],
  live: ['live.com', 'live.in'], rediffmail: ['rediffmail.com'], icloud: ['icloud.com'], ymail: ['ymail.com'] }
const GMAIL_TYPO = /^(gamil|gmial|gimal|gmal|gmai|gmil|gnail|gmaill|gmali|gmsil|gmail)$/
export function emailIssue(v) {
  const e = String(v ?? '').trim().toLowerCase()
  const bad = 'Enter a valid email, like name@gmail.com'
  if (!/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,6}$/.test(e) || e.includes('..') || /^\.|\.@/.test(e)) {
    return /@g\.?m[a-z]*\.?[a-z]*$/.test(e) ? 'Check the email — did you mean @gmail.com?' : bad
  }
  const host = e.split('@')[1]
  const first = host.split('.')[0]
  if (MAIL_HOSTS[first] && !MAIL_HOSTS[first].includes(host)) return `Check the email — did you mean @${MAIL_HOSTS[first][0]}?`
  if (host !== 'gmail.com' && (GMAIL_TYPO.test(first) || /gmail/.test(host.replace(/\./g, '')))) return 'Check the email — did you mean @gmail.com?'
  return ''
}
export const emailOk = (v) => !emailIssue(v)
// What a box lets through while typing: phones and age take digits only (a pasted
// "+91 98765 43210" becomes 9876543210), email takes no spaces.
export function typedOnboard(k, raw) {
  const s = String(raw ?? '')
  if (PHONE_KEYS.has(k)) {
    let d = s.replace(/\D/g, '')
    if (d.length > 10 && d.startsWith('91')) d = d.slice(2)
    else if (d.length > 10 && d.startsWith('0')) d = d.slice(1)
    return d.slice(0, 10)
  }
  if (k === 'age') return s.replace(/\D/g, '').slice(0, 3)
  if (k === 'email') return s.replace(/\s/g, '')
  return s
}
// Every problem, as { [k]: msg } — `required` = every field must be filled (the coach
// form); otherwise only a typed value is checked (the admin's card).
export function onboardErrors(v, required = false) {
  const out = {}
  for (const fd of ONBOARD_FIELDS) {
    const x = String(v?.[fd.k] ?? '').trim()
    if (!x) { if (required && !fd.optional) out[fd.k] = `${fd.label} is required`; continue }
    if (PHONE_KEYS.has(fd.k) && !isMobile10(x)) out[fd.k] = `${fd.label}: enter a 10-digit mobile number`
    else if (fd.k === 'email' && emailIssue(x)) out[fd.k] = emailIssue(x)
    else if (fd.k === 'age' && !(/^\d{1,3}$/.test(x) && Number(x) >= 1 && Number(x) <= 119)) out[fd.k] = 'Enter an age in years (1–119)'
  }
  return out
}
export function onboardProblem(v, required = false) {
  const [k, msg] = Object.entries(onboardErrors(v, required))[0] || []
  return k ? { k, msg } : null
}

// 'level 1' → L1, 'level 2' → L2, 'level 1 & 2' → L1&L2.
export const levelShort = (v) => ({ 'level 1': 'L1', 'level 2': 'L2', 'level 1 & 2': 'L1&L2' }[String(v || '').toLowerCase()] || (v || ''))
// Razorpay's placeholder address (no email given at payment) is not an email.
const realEmail = (e) => (e && !/^void@razorpay\.com$/i.test(String(e).trim()) ? String(e).trim() : '')
// What the card starts with: anything saved before, else what the app already knows.
function initialOf(row) {
  const ob = row?.hc_data?.onboard || {}
  const age = String(row?.setter_note?.age || '')
  return {
    // the lead's own name until the coach / admin corrects it (lead_name = the CRM name;
    // row.name from /conversions is already the onboarding name when one is saved)
    name: ob.name || row?.lead_name || row?.name || '',
    altPhone: ob.altPhone || '',
    email: ob.email ?? realEmail(row?.email),
    age: ob.age || (/^\d{1,3}$/.test(age) ? age : ''),
    studentType: STUDENT_LEVEL[ob.studentType] ? ob.studentType : levelShort(row?.hc_data?.level),
    studentCategory: ob.studentCategory || '',
    profession: ob.profession || String(row?.setter_note?.professional || ''),   // the setter's answer when blank
    sugarLevel: ob.sugarLevel ?? sugarBand(row?.setter_note?.sugar_level),
    kitDelivery: ob.kitDelivery || 'Need to Dispatch',
    kitStatus: ob.kitStatus || 'Pending',
    conversionMode: ob.conversionMode || 'Online',   // default Online / Tamil (the user's call, 2026-12-02)
    appAccessNo: ob.appAccessNo ?? String(row?.phone || '').replace(/\D/g, '').slice(-10),
    language: ob.language || 'Tamil',
    tag: 'VSL',
    address: ob.address || '',
    medicalHistory: ob.medicalHistory || '',
  }
}

export default function ConversionOnboardCard({ row, mode = 'approve', onClose, onDone }) {
  const [f, setF] = useState(() => initialOf(row))
  const leadForms = useLeadForms()
  const [errs, setErrs] = useState({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose, busy])
  const set = (k) => (e) => { const v = typedOnboard(k, e.target.value); setF((s) => ({ ...s, [k]: v })); setErrs((x) => ({ ...x, [k]: '' })) }

  const check = () => {
    // Every field is optional (the user's call, 2026-11-22) — only a value that IS
    // typed must look right (the same rules as the coach's form).
    const e = onboardErrors(f, false)
    setErrs(e)
    return !Object.keys(e).length
  }
  const submit = async () => {
    if (!check()) return
    setBusy(true); setFailed('')
    try {
      if (mode === 'approve') await adminApi.approveConversions([row.phone], { [row.phone]: f })
      else await adminApi.saveConversionDetails(row.phone, f)
      onDone?.()
    } catch (e) { setFailed(e.message || 'Could not save. Try again.') } finally { setBusy(false) }
  }
  const hd = row?.hc_data || {}
  return createPortal((
    <div className="adm-overlay cob-back" onClick={() => { if (!busy) onClose() }}>
      <div className="cob" role="dialog" aria-label="Onboarding details" onClick={(e) => e.stopPropagation()}>
        <header className="cob-head">
          <div>
            <h3>{mode === 'approve' ? 'Approve conversion' : 'Onboarding details'}</h3>
            <p><b>{row.name || row.phone}</b> · {row.phone} · {row.coach_name || 'No coach'}{hd.paid_amount ? ` · ₹${hd.paid_amount}` : ''}{hd.level ? ` · ${levelShort(hd.level)}` : ''}</p>
          </div>
          <button type="button" className="cob-x" aria-label="Close" onClick={onClose} disabled={busy}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </header>
        <p className="cob-note">{mode === 'approve'
          ? (hd.onboard ? 'Filled in by the coach — check, correct if needed, and approve.' : 'Optional — fill what the setter and coach did not collect, or approve now and add it later.')
          : 'Add or correct what onboarding needs for this lead.'}</p>
        <div className="cob-grid">
          {ONBOARD_FIELDS.map((fd) => (
            <label key={fd.k} className={`cob-field${fd.wide ? ' is-wide' : ''}${errs[fd.k] ? ' has-err' : ''}`}>
              <span className="cob-lab">{fd.label}</span>
              {fd.options ? (
                <select value={f[fd.k]} onChange={set(fd.k)}>
                  {!fd.fixed && <option value="">Select…</option>}
                  {optionsFor(fd, f[fd.k], leadForms?.setter?.options?.[fd.optionKey]).map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : fd.area ? (
                <textarea rows={2} value={f[fd.k]} onChange={set(fd.k)} />
              ) : (
                <input type={fd.type === 'email' ? 'email' : 'text'} inputMode={fd.type === 'tel' || fd.type === 'number' ? 'numeric' : fd.type === 'email' ? 'email' : undefined}
                  value={f[fd.k]} onChange={set(fd.k)} />
              )}
              {errs[fd.k] && <small className="cob-err">{errs[fd.k]}</small>}
            </label>
          ))}
        </div>
        {failed && <p className="cob-failed">{failed}</p>}
        <footer className="cob-foot">
          <button type="button" className="adm-btn adm-btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="adm-btn adm-btn-primary" onClick={submit} disabled={busy}>
            {busy ? 'Saving…' : mode === 'approve' ? 'Approve' : 'Save details'}
          </button>
        </footer>
      </div>
    </div>
  ), document.body)
}
