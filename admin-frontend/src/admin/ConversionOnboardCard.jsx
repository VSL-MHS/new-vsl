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
export function onboardDefaults({ phone, age, profession, sugar } = {}) {
  const a = String(age || '')
  return {
    altPhone: '', email: '', age: /^\d{1,3}$/.test(a) ? a : '', studentType: '', studentCategory: '',
    profession: String(profession || '').trim(), sugarLevel: sugarBand(sugar), kitDelivery: 'Need to Dispatch', kitStatus: 'Pending', conversionMode: '',
    appAccessNo: String(phone || '').replace(/\D/g, '').slice(-10),
    language: '', tag: 'VSL', address: '', medicalHistory: '',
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

export function onboardProblem(v, required = false) {
  const val = (k) => String(v?.[k] ?? '').trim()
  const digits = (k) => val(k).replace(/\D/g, '')
  for (const fd of ONBOARD_FIELDS) {
    const x = val(fd.k)
    if (!x) { if (required && !fd.optional) return { k: fd.k, msg: `${fd.label} is required` }; continue }
    if ((fd.k === 'altPhone' || fd.k === 'appAccessNo') && digits(fd.k).length < 10) return { k: fd.k, msg: `${fd.label}: enter a 10-digit number` }
    if (fd.k === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)) return { k: fd.k, msg: 'Enter a valid email' }
    if (fd.k === 'age' && !(Number(x) > 0 && Number(x) < 120)) return { k: fd.k, msg: 'Enter an age in years' }
  }
  return null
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
    altPhone: ob.altPhone || '',
    email: ob.email ?? realEmail(row?.email),
    age: ob.age || (/^\d{1,3}$/.test(age) ? age : ''),
    studentType: STUDENT_LEVEL[ob.studentType] ? ob.studentType : levelShort(row?.hc_data?.level),
    studentCategory: ob.studentCategory || '',
    profession: ob.profession || String(row?.setter_note?.professional || ''),   // the setter's answer when blank
    sugarLevel: ob.sugarLevel ?? sugarBand(row?.setter_note?.sugar_level),
    kitDelivery: ob.kitDelivery || 'Need to Dispatch',
    kitStatus: ob.kitStatus || 'Pending',
    conversionMode: ob.conversionMode || '',
    appAccessNo: ob.appAccessNo ?? String(row?.phone || '').replace(/\D/g, '').slice(-10),
    language: ob.language || '',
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
  const set = (k) => (e) => { const v = e.target.value; setF((s) => ({ ...s, [k]: v })); setErrs((x) => ({ ...x, [k]: '' })) }

  const check = () => {
    const e = {}
    // Every field is optional (the user's call, 2026-11-22) — only a value that IS
    // typed must look right.
    const digits = (v) => String(v || '').replace(/\D/g, '')
    if (f.altPhone && digits(f.altPhone).length < 10) e.altPhone = 'Enter a 10-digit number'
    if (f.appAccessNo && digits(f.appAccessNo).length < 10) e.appAccessNo = 'Enter a 10-digit number'
    if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) e.email = 'Enter a valid email'
    if (f.age && !(Number(f.age) > 0 && Number(f.age) < 120)) e.age = 'Enter an age in years'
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
                <input type={fd.type || 'text'} inputMode={fd.type === 'tel' || fd.type === 'number' ? 'numeric' : undefined} value={f[fd.k]} onChange={set(fd.k)} />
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
