// Accounts (the user's call, 2026-11-23): ONLY the payments the health coach
// entered — a full / EMI sale is one row, a partial sale is one row per payment
// (2nd, 3rd … too) — with one column on the right: Verified, from the payments the
// SMS CRM accounts team verified. Nothing else on this page.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { adminApi } from '../adminApi.js'
import Loader from '../Loader.jsx'
import TimeRangePicker from '../TimeRangePicker.jsx'
import { dDate, inr, levelLabel } from './tmShared.jsx'
import Pager from '../Pager.jsx'

const RANGE_CHIPS = ['today', 'last7', 'thismonth', 'lastmonth']
const ORD = ['', '1st', '2nd', '3rd']

function modeText(r) {
  if (r.partial) return r.of > 1 ? `Partial · ${ORD[r.no] || `${r.no}th`} payment` : 'Partial'
  if (r.mode === 'emi') return r.emi ? `EMI · ${r.emi}` : 'EMI'
  if (r.mode.startsWith('full')) return 'Full'
  return r.mode || '—'
}

export default function AccountsPage() {
  const [dates, setDates] = useState(null)
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  // Numbered pages of 100 (Pager, the user's call, 2026-12-02 — was "Show more").
  const ACC_PER = 100
  const [page, setPage] = useState(1)

  const load = useCallback(() => {
    if (!dates) return
    adminApi.accountPayments(dates).then((d) => { setData(d); setErr('') }).catch((e) => setErr(e.message))
  }, [dates])
  useEffect(() => { load() }, [load])

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase(); const digits = s.replace(/\D/g, '')
    return (data?.rows || []).filter((r) => !s || String(r.name || '').toLowerCase().includes(s)
      || String(r.coach || '').toLowerCase().includes(s) || (digits.length >= 3 && String(r.phone || '').includes(digits)))
  }, [data, q])
  useEffect(() => { setPage(1) }, [data, q])   // a new search / new dates start on page 1

  return (
    <section className="adm-panel adm-panel--bare tmp-page">
      <div className="tmp-head">
        <div>
          <h1 className="adm-h1">Accounts</h1>
          <div className="tmp-sub">Every payment the health coach entered, and whether the SMS CRM has verified it.</div>
        </div>
        <div className="tmp-tools">
          <input type="search" className="tmp-input" placeholder="Search name, phone, coach" value={q} onChange={(e) => setQ(e.target.value)} />
          <TimeRangePicker from={dates?.from || ''} to={dates?.to || ''} defaultPreset="thismonth" persist={false} quickIds={RANGE_CHIPS}
            onChange={(f, t) => { setDates({ from: f || '', to: t || '' }); setPage(1) }} />
        </div>
      </div>

      {err && <p className="tmp-err" role="alert">{err}</p>}
      {!data ? (!err && <Loader />) : (
        <div className="tmp-card">
          <div className="tmp-tw">
            <table className="tmp-table">
              <thead><tr>
                <th>Paid on</th><th>Lead</th><th>Health coach</th><th>Level</th><th>Payment</th>
                <th className="tmp-num">Amount</th><th>Verified</th>
              </tr></thead>
              <tbody>
                {shown.slice((page - 1) * ACC_PER, page * ACC_PER).map((r) => (
                  <tr key={r.key}>
                    <td>{dDate(r.day)}</td>
                    <td><div className="tmp-name">{r.name || '—'}</div><div className="tmp-phone">{r.phone}</div></td>
                    <td>{r.coach || '—'}</td>
                    <td><span className="tmp-chip">{levelLabel(r.level)}</span></td>
                    <td>{modeText(r)}</td>
                    <td className="tmp-num">{inr(r.amount)}</td>
                    <td>{r.verified
                      ? <span className="tmp-pill tmp-pill--ok" title={[r.verified.mode, r.verified.utr && `UTR ${r.verified.utr}`, r.verified.by && `by ${r.verified.by}`].filter(Boolean).join(' · ')}>
                          ✓ {inr(r.verified.amount)} · {dDate(r.verified.day)}</span>
                      : <span className="tmp-pill tmp-pill--grey">Not verified</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!shown.length && <div className="tmp-empty">No payments in these dates.</div>}
          </div>
          <Pager page={page} pages={Math.ceil(shown.length / ACC_PER)} onPage={setPage}
            info={shown.length > ACC_PER ? <>{((page - 1) * ACC_PER + 1).toLocaleString('en-IN')}–{Math.min(page * ACC_PER, shown.length).toLocaleString('en-IN')} of {shown.length.toLocaleString('en-IN')}</> : null} />
        </div>
      )}
    </section>
  )
}
