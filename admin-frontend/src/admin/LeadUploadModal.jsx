import Select from './Select.jsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { adminApi } from './adminApi.js'
import Loader from './Loader.jsx'

// Sales → Leads → Upload. A large card: Download template + Upload in the
// header's top-right, and the history of every leads file uploaded so far.
// Files are stored and logged by the backend (/lead-uploads); the row-by-row
// import of leads + their histories is added once the template is fixed.
const STATUS = {
  received: { label: 'Received · awaiting import', tone: 'amber' },
  processing: { label: 'Importing…', tone: 'blue' },
  imported: { label: 'Imported', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
}
// Served as a static file (admin-frontend/public/templates/…) rather than
// through the API — it never changes per request, so there's no reason to
// round-trip it through the backend.
const TEMPLATE_URL = '/templates/Leads_Upload_Template.xlsx'
const downloadTemplate = () => {
  const a = document.createElement('a')
  a.href = TEMPLATE_URL
  a.download = 'Leads_Upload_Template.xlsx'
  document.body.appendChild(a)
  a.click()
  a.remove()
}
// The funnels an upload can be filed under — same keys/labels as
// UPLOAD_FUNNELS in admin-backend/src/lib/lead-sheet-import.js. After every
// upload the admin picks one; every lead in that file is added as a lead of
// that funnel (a phone already in the system keeps its own funnel).
const FUNNEL_CHOICES = [
  ['199', '199 - MHS'], ['199-mnj', '199 - TFS'], ['spl-webinar', 'SPL Webinar'], ['50', '50 - MHS'],
  ['50-organic', '50 - Organic'], ['pennovate', 'Pennovate'], ['incoming', 'Incoming'], ['mdc-camp', 'MDC Camp'], ['retargeting', 'Retargeting'],
]
// + funnels an admin added on Settings → Funnel Forms → "Add funnel" (2026-11-27):
// upload-only, loaded when the dialog opens and listed after the built-in ones.
const fmtSize = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)
const fmtWhen = (iso) => new Date(iso).toLocaleString('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
})

// The exact value strings lib/lead-sheet-import.js's STATUS_TO_PAYMENT /
// TAG_TO_OUTCOME / HC_STATUS_MAP look up — same words the upload template's
// own dropdowns use, so a lead added here reads identically to one imported
// from a sheet.
const STATUS_OPTS = [
  ['', 'Not set'], ['order_created', 'Order created'], ['payment_success', 'Payment success'],
  ['offline_paid', 'Offline paid'], ['payment_failed', 'Payment failed'], ['offline_booked', 'Offline booked'],
]
const TAG_OPTS = [
  ['', 'Not set'], ['appointment fixed', 'Appointment fixed'], ['call back', 'Call back'],
  ['not booked', 'Not booked'], ['not picked', 'Not picked'], ['incomplete', 'Incomplete'], ['junk', 'Junk'],
]
const HC_STATUS_OPTS = [
  ['', 'Not set'], ['no coach yet', 'No coach yet'], ['coach assigned', 'Coach assigned'],
  ['coach follow-up', 'Coach follow-up'], ['converted', 'Converted'], ['not converted', 'Not converted'],
]
const EMPTY_LEAD = {
  uploadFunnel: '', date: '', name: '', phone: '', payPhone: '', status: '', batch: '', assignedSetter: '', paymentMode: '',
  firstCall: '', tag: '', subTag: '', sugarLevel: '', age: '', gender: '', professional: '', location: '',
  apptAt: '', assignedHc: '', hcStatus: '', paymentAmount: '', paymentPlatform: '', convertedDate: '', recording: '',
  setterRemarks: '', hcRemarks: '',
}
// One field's worth of JSX — a plain input unless `type` says otherwise.
function Field({ label, value, onChange, type = 'text', opts, required, wide }) {
  const body = type === 'select' ? (
    <Select className="reg-input" value={value} onChange={(e) => onChange(e.target.value)}>
      {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </Select>
  ) : type === 'textarea' ? (
    <textarea className="reg-input" rows={2} value={value} onChange={(e) => onChange(e.target.value)} />
  ) : (
    <input className="reg-input" type={type} value={value} onChange={(e) => onChange(e.target.value)} />
  )
  return <label className={wide ? 'lu-add-field--wide' : undefined}>{label}{required ? ' *' : ''}{body}</label>
}

export default function LeadUploadModal({ onClose }) {
  const [uploads, setUploads] = useState(null) // null = loading
  const [loadErr, setLoadErr] = useState('')
  const [progress, setProgress] = useState(null) // null = idle, 0–100 while uploading
  const [msg, setMsg] = useState(null) // { ok, text }
  const [importingId, setImportingId] = useState(null)
  // The upload waiting for its funnel to be picked (opens the picker card).
  const [pickFor, setPickFor] = useState(null)
  // { upload, funnel, check } — numbers already in the CRM; asks Yes / No before importing
  const [askExisting, setAskExisting] = useState(null)
  const fileRef = useRef(null)

  // Add one lead by hand — opens its own full form, every field the Leads
  // Upload Template has, through the same import path server-side (see POST
  // /lead-uploads/manual) so a lead added here reads identically to one
  // brought in by a one-row sheet.
  const [adding, setAdding] = useState(false)
  const [newLead, setNewLead] = useState(EMPTY_LEAD)
  const [addErr, setAddErr] = useState('')
  const [addBusy, setAddBusy] = useState(false)
  const [customChoices, setCustomChoices] = useState([])
  useEffect(() => {
    let live = true
    adminApi.customFunnels().then((d) => { if (live) setCustomChoices((d?.funnels || []).map((f) => [f.value, f.label])) }).catch(() => {})
    return () => { live = false }
  }, [])
  const choices = [...FUNNEL_CHOICES, ...customChoices]
  const FUNNEL_FIELD_OPTS = [['', 'Pick a funnel'], ...choices]
  const setField = (key) => (v) => setNewLead((s) => ({ ...s, [key]: v }))

  const openAdd = () => { setNewLead(EMPTY_LEAD); setAddErr(''); setAdding(true) }
  const closeAdd = () => { setAdding(false); setAddErr('') }
  const saveLead = async () => {
    const name = newLead.name.trim()
    const phone = newLead.phone.replace(/\D/g, '')
    if (!name) return setAddErr('Name is required.')
    if (phone.length < 10) return setAddErr('A valid phone number is required.')
    if (!newLead.uploadFunnel) return setAddErr('Pick the funnel this lead goes into.')
    setAddBusy(true); setAddErr('')
    try {
      const d = await adminApi.addManualLead({ ...newLead, name, phone })
      if (d.imported > 0) {
        setMsg({ ok: true, text: `${name} added.` })
        setAdding(false)
      } else {
        setAddErr(d.errors?.[0] || 'Could not add that lead.')
      }
    } catch (err) {
      setAddErr(err.message || 'Could not add that lead.')
    } finally {
      setAddBusy(false)
    }
  }

  const load = useCallback(() => {
    setLoadErr('')
    adminApi.leadUploads()
      .then((d) => setUploads(Array.isArray(d?.uploads) ? d.uploads : []))
      .catch((e) => { setUploads([]); setLoadErr(e.message || 'Could not load the upload history.') })
  }, [])
  useEffect(() => { load() }, [load])

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || progress !== null) return
      if (askExisting) return setAskExisting(null)
      if (pickFor) return setPickFor(null)
      if (adding) return closeAdd()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, progress, adding, pickFor, askExisting])

  const onPick = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = '' // let the same file be picked again later
    if (!file) return
    setMsg(null); setProgress(0)
    try {
      const d = await adminApi.uploadLeadFile(file, setProgress)
      if (d?.upload) {
        setUploads((u) => [d.upload, ...(u || [])])
        // Ask straight away which funnel the file's leads go into.
        if (/\.xlsx$/i.test(d.upload.fileName)) setPickFor(d.upload)
      }
      setMsg({ ok: true, text: `“${file.name}” uploaded. Pick the funnel its leads go into.` })
    } catch (err) {
      setMsg({ ok: false, text: err.message || 'Upload failed.' })
    } finally {
      setProgress(null)
    }
  }

  // Every lead in the file is added under the funnel picked in the picker
  // card. A sheet row is one snapshot of a lead, not its call history: it can
  // carry only its LATEST tag/remarks/appointment, which becomes one call-log
  // entry (same as a setter's own saved call).
  // Funnel picked → first look for numbers already in the CRM (the user's call,
  // 2026-11-30). None → import straight away; some → ask (askExisting card).
  const onPickFunnel = async (u, funnel) => {
    setPickFor(null)
    setImportingId(u.id); setMsg(null)
    try {
      const c = await adminApi.checkLeadUpload(u.id)
      if (c?.existingCount > 0) { setImportingId(null); setAskExisting({ upload: u, funnel, check: c }); return }
    } catch (err) {
      setImportingId(null)
      setMsg({ ok: false, text: err.message || 'Could not read that file.' })
      return
    }
    await onImport(u, funnel)
  }

  const onImport = async (u, funnel, existing) => {
    setPickFor(null); setAskExisting(null)
    setImportingId(u.id); setMsg(null)
    try {
      const d = await adminApi.importLeadUpload(u.id, funnel, existing)
      const fLabel = d.funnel || choices.find(([k]) => k === funnel)?.[1] || funnel
      const keptText = (d.existing ? ` ${d.existing} ${d.existing === 1 ? 'was' : 'were'} already in the system and kept ${d.existing === 1 ? 'its' : 'their'} own funnel.` : '')
        + (d.reregistered ? ` ${d.reregistered} already in the CRM uploaded as re-registered: ${d.cleared} unassigned${d.leftAlone ? `, ${d.leftAlone} left as ${d.leftAlone === 1 ? 'it was' : 'they were'}` : ''}.` : '')
        + (d.skipped ? ` ${d.skipped} already in the CRM skipped.` : '')
      // Rows imported with an appointment DATE but no TIME — they'd show as
      // "Time not recorded", so the uploader is told which rows to fix.
      const warns = Array.isArray(d.warnings) ? d.warnings : []
      const warnText = warns.length
        ? ` ⚠ ${warns.length} appointment${warns.length === 1 ? ' has' : 's have'} a date but no time (shown as "Time not recorded"): ${warns.slice(0, 5).join(' ')}${warns.length > 5 ? ` …and ${warns.length - 5} more — see the row's note.` : ''}`
        : ''
      setUploads((list) => list.map((x) => (x.id === u.id
        ? { ...x, status: (d.imported + (d.reregistered || 0)) > 0 ? 'imported' : 'failed',
            totalRows: d.imported + d.failed + (d.reregistered || 0) + (d.skipped || 0), importedRows: d.imported + (d.reregistered || 0),
            funnel, funnelLabel: fLabel,
            note: (d.failed > 0 ? `${d.imported} imported, ${d.failed} failed.` : `${d.imported} imported.`)
              + (warns.length ? ` ${warns.length} without an appointment time.` : '') }
        : x)))
      const handled = d.imported + (d.reregistered || 0)
      setMsg({
        ok: handled > 0 || (d.skipped > 0 && !d.failed),
        warn: warns.length > 0,
        text: (d.failed > 0
          ? `${d.imported} of ${d.imported + d.failed} rows imported into ${fLabel}. ${d.errors.slice(0, 5).join(' ')}${d.errors.length > 5 ? ` …and ${d.errors.length - 5} more — see the row's note.` : ''}`
          : d.imported > 0 ? `${d.imported} new lead${d.imported === 1 ? '' : 's'} imported into ${fLabel}.`
            : (d.reregistered || d.skipped) ? 'No new leads in this file.' : 'Nothing was imported — see the row\'s note for why.') + keptText + warnText,
      })
    } catch (err) {
      setMsg({ ok: false, text: err.message || 'Import failed.' })
    } finally {
      setImportingId(null)
    }
  }

  const busy = progress !== null
  return createPortal((
    <div className="adm-overlay" onClick={() => !busy && onClose()}>
      <div className="mla lu" onClick={(e) => e.stopPropagation()}>
        <div className="mla-head lu-head">
          <div>
            <h3>Upload Leads</h3>
            <p>Upload leads with their full histories. Every upload is listed below.</p>
          </div>
          <div className="lu-actions">
            <button type="button" className="lu-btn lu-btn--ghost" onClick={downloadTemplate} title="Download the Leads upload template (.xlsx, with dropdowns)">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
              Download
            </button>
            <button type="button" className={`lu-btn lu-btn--ghost${adding ? ' is-on' : ''}`} disabled={busy}
              onClick={() => (adding ? closeAdd() : openAdd())} title="Add one lead by typing in their name and number">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
              Add lead
            </button>
            <button type="button" className="lu-btn lu-btn--solid" disabled={busy}
              onClick={() => fileRef.current?.click()} title="Upload an Excel (.xlsx / .xls) or CSV file — max 10 MB">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" y1="3" x2="12" y2="15" /></svg>
              {busy ? `Uploading ${progress}%` : 'Upload'}
            </button>
            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={onPick} />
            <button className="mla-x" onClick={onClose} disabled={busy} aria-label="Close">✕</button>
          </div>
        </div>

        <div className="mla-body lu-body">
          {busy && <div className="lu-progress"><span style={{ width: `${progress}%` }} /></div>}
          {msg && <div className={`lu-msg ${msg.ok ? (msg.warn ? 'is-warn' : 'is-ok') : 'is-err'}`}>{msg.text}</div>}

          <div className="lu-hist-head">
            <h4>Upload history</h4>
            {uploads && uploads.length > 0 && <span>{uploads.length} upload{uploads.length === 1 ? '' : 's'}</span>}
          </div>

          {uploads === null ? (
            <div className="lu-empty"><Loader inline /></div>
          ) : loadErr ? (
            <div className="lu-empty">{loadErr} <button type="button" className="lu-link" onClick={load}>Try again</button></div>
          ) : uploads.length === 0 ? (
            <div className="lu-empty">No uploads yet. Use <b>Upload</b> (top right) to add your first leads file.</div>
          ) : (
            <div className="lu-table-wrap">
              <table className="adm-table lu-table">
                <thead><tr>
                  <th>Uploaded</th><th>File</th><th>Uploaded by</th><th>Funnel</th><th>Rows</th><th>Status</th><th />
                </tr></thead>
                <tbody>
                  {uploads.map((u) => {
                    const st = STATUS[u.status] || { label: u.status, tone: 'amber' }
                    return (
                      <tr key={u.id}>
                        <td>{fmtWhen(u.createdAt)}</td>
                        <td className="lu-file"><b>{u.fileName}</b><span>{fmtSize(u.sizeBytes)}</span></td>
                        <td>{u.uploadedBy}</td>
                        <td>{u.funnelLabel || (u.status === 'imported' ? 'Incoming' : '—')}</td>
                        <td>{u.totalRows == null ? '—' : u.importedRows == null ? u.totalRows : `${u.importedRows} / ${u.totalRows}`}</td>
                        <td><span className={`lu-status lu-status--${st.tone}`} title={u.note || ''}>{st.label}</span></td>
                        <td className="lu-dl">
                          {u.status !== 'imported' && /\.xlsx$/i.test(u.fileName) && (
                            <button type="button" className="lu-btn lu-btn--row" disabled={importingId === u.id}
                              title="Pick a funnel, then read this sheet and create/update its leads"
                              onClick={() => setPickFor(u)}>
                              {importingId === u.id ? 'Importing…' : u.status === 'failed' ? 'Retry import' : 'Import'}
                            </button>
                          )}
                          <button type="button" className="lu-iconbtn" title="Download the original file"
                            onClick={() => adminApi.downloadLeadUpload(u.id, u.fileName).catch(() => setMsg({ ok: false, text: 'Could not download that file.' }))}>
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {pickFor && (
        <div className="adm-overlay lu-add-back" onClick={(e) => { e.stopPropagation(); setPickFor(null) }}>
          <div className="mla lu-pick" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Pick a funnel">
            <div className="mla-head lu-head">
              <div>
                <h3>Which funnel are these leads from?</h3>
                <p>Every lead in <b>{pickFor.fileName}</b> is added as a lead of the funnel you click.</p>
              </div>
              <button className="mla-x" onClick={() => setPickFor(null)} aria-label="Close">✕</button>
            </div>
            <div className="mla-body lu-pick-body">
              {choices.map(([k, label]) => (
                <button key={k} type="button" className="lu-pick-opt" onClick={() => onPickFunnel(pickFor, k)}>{label}</button>
              ))}
            </div>
            <p className="lu-pick-note">If a number is already in the CRM, you’ll be asked before anything is imported.</p>
          </div>
        </div>
      )}

      {askExisting && (() => {
        const { upload, funnel, check } = askExisting
        const list = check.existing || []
        const moving = list.filter((x) => x.action === 'cleared' || x.action === 'unassigned').length
        const staying = list.length - moving
        const newCount = Math.max(0, (check.numbers || 0) - check.existingCount)
        const what = (x) => (x.action === 'cleared' ? 'Unassigned · Re-registered'
          : x.action === 'unassigned' ? 'Waits in Unassigned · Re-registered'
            : x.action === 'coach' ? `Left with coach ${x.coach || ''} · coach alerted`
              : 'Left as it is · converted')
        return (
          <div className="adm-overlay lu-add-back" onClick={(e) => { e.stopPropagation(); setAskExisting(null) }}>
            <div className="mla lu-exist" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Already in the CRM">
              <div className="mla-head lu-head">
                <div>
                  <h3>{check.existingCount} {check.existingCount === 1 ? 'lead is' : 'leads are'} already in the CRM</h3>
                  <p>In <b>{upload.fileName}</b>: {newCount} new, {check.existingCount} already in the CRM. Upload {check.existingCount === 1 ? 'it' : 'them'} again as re-registered?</p>
                </div>
                <button className="mla-x" onClick={() => setAskExisting(null)} aria-label="Close">✕</button>
              </div>
              <div className="mla-body lu-exist-body">
                <table className="lu-exist-table">
                  <thead><tr><th>Lead</th><th>Now with</th><th>If you click Yes</th></tr></thead>
                  <tbody>
                    {list.map((x) => (
                      <tr key={x.phone} className={x.action === 'cleared' || x.action === 'unassigned' ? '' : 'lu-exist-stay'}>
                        <td><b>{x.name || '—'}</b><span>{x.phone}</span></td>
                        <td>{x.setter || 'No setter'}</td>
                        <td>{what(x)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {check.capped && <p className="lu-pick-note">Showing the first {list.length} of {check.existingCount}.</p>}
              </div>
              <p className="lu-exist-note">
                <b>Yes</b>: {moving} {moving === 1 ? 'is' : 'are'} marked re-registered and taken off {moving === 1 ? 'its' : 'their'} setter — the Setter Lead Logic Agent gives each one to a different setter.
                {staying > 0 && ` ${staying} converted or with a health coach ${staying === 1 ? 'stays' : 'stay'} as ${staying === 1 ? 'it is' : 'they are'}.`}
                {' '}Their rows in the file don’t change the lead’s details. <b>No</b>: they are left out; only the {newCount} new {newCount === 1 ? 'lead is' : 'leads are'} imported.
              </p>
              <div className="afdrawer-foot">
                <button type="button" className="adm-btn adm-btn-ghost" onClick={() => setAskExisting(null)}>Cancel</button>
                <button type="button" className="adm-btn adm-btn-ghost" onClick={() => onImport(upload, funnel, 'skip')}>No, skip them</button>
                <button type="button" className="adm-btn adm-btn-primary" onClick={() => onImport(upload, funnel, 'reregister')}>Yes, upload as re-registered</button>
              </div>
            </div>
          </div>
        )
      })()}

      {adding && (
        <div className="adm-overlay lu-add-back" onClick={(e) => { e.stopPropagation(); if (!addBusy) closeAdd() }}>
          <div className="mla lu-add-page" onClick={(e) => e.stopPropagation()}>
            <div className="mla-head lu-head">
              <div>
                <h3>Add a lead</h3>
                <p>Everything the Leads Upload Template can carry, for one lead typed in by hand.</p>
              </div>
              <button className="mla-x" onClick={closeAdd} disabled={addBusy} aria-label="Close">✕</button>
            </div>
            <div className="mla-body lu-add-body">
              <div className="lu-add-fields">
                <Field label="Funnel" required value={newLead.uploadFunnel} onChange={setField('uploadFunnel')} type="select" opts={FUNNEL_FIELD_OPTS} />
                <Field label="Name" required value={newLead.name} onChange={setField('name')} />
                <Field label="Phone number" required value={newLead.phone} onChange={setField('phone')} type="tel" />
                <Field label="Pay phone" value={newLead.payPhone} onChange={setField('payPhone')} type="tel" />
                <Field label="Date" value={newLead.date} onChange={setField('date')} type="date" />
                <Field label="First call" value={newLead.firstCall} onChange={setField('firstCall')} type="date" />
                <Field label="Status" value={newLead.status} onChange={setField('status')} type="select" opts={STATUS_OPTS} />
                <Field label="Batch" value={newLead.batch} onChange={setField('batch')} />
                <Field label="Assigned setter" value={newLead.assignedSetter} onChange={setField('assignedSetter')} />
                <Field label="Payment mode" value={newLead.paymentMode} onChange={setField('paymentMode')} />
                <Field label="Payment amount" value={newLead.paymentAmount} onChange={setField('paymentAmount')} />
                <Field label="Payment platform" value={newLead.paymentPlatform} onChange={setField('paymentPlatform')} />
                <Field label="Tag" value={newLead.tag} onChange={setField('tag')} type="select" opts={TAG_OPTS} />
                <Field label="Sub tag" value={newLead.subTag} onChange={setField('subTag')} />
                <Field label="Sugar level" value={newLead.sugarLevel} onChange={setField('sugarLevel')} />
                <Field label="Age" value={newLead.age} onChange={setField('age')} />
                <Field label="Gender" value={newLead.gender} onChange={setField('gender')} />
                <Field label="Professional" value={newLead.professional} onChange={setField('professional')} />
                <Field label="Location" value={newLead.location} onChange={setField('location')} />
                <Field label="Appt date & time" value={newLead.apptAt} onChange={setField('apptAt')} type="datetime-local" />
                <Field label="Assigned HC" value={newLead.assignedHc} onChange={setField('assignedHc')} />
                <Field label="HC status" value={newLead.hcStatus} onChange={setField('hcStatus')} type="select" opts={HC_STATUS_OPTS} />
                <Field label="Converted date" value={newLead.convertedDate} onChange={setField('convertedDate')} type="date" />
                <Field label="Recording" value={newLead.recording} onChange={setField('recording')} />
                <Field label="Setter remarks" value={newLead.setterRemarks} onChange={setField('setterRemarks')} type="textarea" wide />
                <Field label="HC remarks" value={newLead.hcRemarks} onChange={setField('hcRemarks')} type="textarea" wide />
              </div>
              {addErr && <p className="reg-error" style={{ margin: 0 }}>{addErr}</p>}
            </div>
            <div className="afdrawer-foot">
              <button type="button" className="adm-btn adm-btn-ghost" onClick={closeAdd} disabled={addBusy}>Cancel</button>
              <button type="button" className="adm-btn adm-btn-primary" onClick={saveLead} disabled={addBusy}>
                {addBusy ? 'Adding…' : 'Add lead'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  ), document.body)
}
