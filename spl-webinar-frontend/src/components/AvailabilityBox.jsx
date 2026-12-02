// The "appointments remaining" card — ONE component used by the SPL page and
// by /admin (so the admin preview is exactly what visitors see).
// `a` = { limit, booked, remaining, full, closed, msLeft? }

function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const p = (n) => String(n).padStart(2, '0')
  return h ? `${h}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}` : `${p(Math.floor(s / 60))}:${p(s % 60)}`
}

export default function AvailabilityBox({ a }) {
  const pct = a.limit ? Math.min(100, Math.round((a.booked / a.limit) * 100)) : 0
  return (
    <div className={`availability-panel${a.full ? ' status-full' : ''}`}>
      <div className="section-heading">
        <h2>Consultation availability</h2>
        {a.closed ? <span className="tag warn">CLOSED</span> : a.full ? <span className="tag warn">FULLY BOOKED</span> : null}
      </div>
      <div className="slot-line">
        <span className="slot-count">{a.remaining}</span>
        <span className="slot-desc">{a.remaining === 1 ? 'appointment' : 'appointments'}<br />remaining</span>
      </div>
      <p className="capacity-label">Out of {a.limit} appointments in this batch</p>
      <div className="progress" role="progressbar" aria-label="Appointments booked" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <div style={{ width: `${pct}%` }} />
      </div>
      <div className="booked-line"><span>{a.booked} booked</span><span>{pct}% filled</span></div>
      {a.msLeft != null && !a.closed && (
        <div className="deadline"><span>Booking window closes in</span><strong>{clock(a.msLeft)}</strong></div>
      )}
      <p className="urgency-copy">
        {a.closed ? 'Bookings for this batch are closed.' : a.full ? 'All appointments in this batch are booked.' : 'Book while consultation slots are available.'}
      </p>
    </div>
  )
}
