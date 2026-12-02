import crypto from 'node:crypto'
import { config } from '../config.js'

const { mode, keyId, keySecret, pricePaise, squeezeTestPricePaise, squeezeTestHosts, splWebinarPricePaise, splWebinarHosts } = config.razorpay

// The order amount for a request arriving on `host`. Normally PRICE_PAISE;
// the squeeze sites (mycare / myjourney) use SQUEEZE_TEST_PRICE_PAISE while it
// is set — a temporary ₹1 test price. The page text is not touched.
if (squeezeTestPricePaise > 0) {
  // eslint-disable-next-line no-console
  console.log(`[pricing] TEST price ₹${squeezeTestPricePaise / 100} ON for ${squeezeTestHosts.join(', ')} (others ₹${pricePaise / 100})`)
}
// eslint-disable-next-line no-console
console.log(`[pricing] SPL Webinar ₹${splWebinarPricePaise / 100} for ${splWebinarHosts.join(', ')}`)

export function orderPricePaise(host) {
  const h = String(host || '').split(':')[0].trim().toLowerCase()
  // SPL Webinar (1to1consult) — its own price, see config.splWebinarPricePaise.
  if (splWebinarHosts.includes(h)) return splWebinarPricePaise
  if (squeezeTestPricePaise > 0 && squeezeTestHosts.includes(h)) return squeezeTestPricePaise
  return pricePaise
}

// Create the order. In mock mode we fabricate an order so the whole funnel
// is testable with no real keys. In live mode we call Razorpay's Orders API.
export async function createOrder(phone, amountPaise = pricePaise) {
  if (mode === 'mock' || !keyId || !keySecret) {
    return {
      mock: true,
      orderId: `mock_${Date.now()}_${phone}`,
      amount: amountPaise,
      currency: 'INR',
      keyId: 'rzp_mock',
    }
  }

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
  const res = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: amountPaise,
      currency: 'INR',
      // funnel tag → the webhook routes on this, not on amount, so a ₹1 test
      // order is still recognised as ours (see razorpayWebhook ownership gate).
      notes: { phone, funnel: '199' },
    }),
  })
  if (!res.ok) {
    let detail = ''
    try {
      const j = await res.json()
      detail = j?.error?.description || JSON.stringify(j)
    } catch {
      /* ignore */
    }
    throw new Error(`Razorpay order failed (${res.status}): ${detail}`)
  }
  const order = await res.json()
  return {
    mock: false,
    orderId: order.id,
    amount: order.amount,
    currency: order.currency,
    keyId,
  }
}

// Capture an authorized payment (account is on manual capture). Returns true
// if it's captured (or already was). Live keys only.
export async function capturePayment(paymentId, amountPaise, currency = 'INR') {
  if (isMock() || !paymentId) return false
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
  const res = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}/capture`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: amountPaise, currency }),
  })
  if (res.ok) return true
  // A payment whose order is already settled returns one of these — the money
  // IS captured, so treat it as success (lets the caller confirm the booking).
  const t = await res.text().catch(() => '')
  if (/already been captured|order is already paid/i.test(t)) return true
  // eslint-disable-next-line no-console
  console.error(`[payment] capture failed for ${paymentId} (${res.status}): ${t.slice(0, 120)}`)
  return false
}

// Server-side source of truth: ask Razorpay whether an order has a captured
// payment. Heals payments whose browser callback / webhook never arrived
// (e.g. UPI QR scanned on a phone while the page was closed).
//
// Returns the captured payment's DETAILS (truthy) or null. It used to return a
// bare boolean, which silently broke the whole confirm path: without a payment
// id, confirmPaidLead() skips its `payments` insert, so `newPayment` stays
// false and the Meta Purchase event, the WhatsApp confirmation and the Google
// Sheet sync are ALL skipped even though the lead is marked paid.
export async function orderHasCapturedPayment(orderId) {
  if (isMock() || !orderId || String(orderId).startsWith('mock_')) return null
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
  const res = await fetch(`https://api.razorpay.com/v1/orders/${orderId}/payments`, {
    headers: { Authorization: `Basic ${auth}` },
  })
  if (!res.ok) return null
  const j = await res.json()
  const items = j.items || []
  const detail = (p) => ({
    paymentId: p.id,
    contact: p.contact || null,
    amountPaise: p.amount ?? null,
    email: p.email || null,
  })
  const captured = items.find((p) => p.status === 'captured')
  if (captured) return detail(captured)

  // Money taken but stuck at 'authorized' (payment capture set to manual in
  // the Razorpay dashboard) — capture it now, otherwise Razorpay auto-refunds
  // it after a few days and the customer's booking silently dies.
  const authorized = items.find((p) => p.status === 'authorized')
  if (authorized) {
    const cap = await fetch(`https://api.razorpay.com/v1/payments/${authorized.id}/capture`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: authorized.amount, currency: authorized.currency }),
    })
    if (cap.ok) return detail(authorized)
    // Raced with another capture (webhook / a second poll) — the money IS taken,
    // so treat it as success rather than losing the booking.
    const t = await cap.text().catch(() => '')
    if (/already been captured|order is already paid/i.test(t)) return detail(authorized)
    // eslint-disable-next-line no-console
    console.error(`[payment] capture failed for ${authorized.id} (${cap.status})`)
  }
  return null
}

// For a static hosted payment link there's no order id to reconcile against,
// so ask Razorpay for a recently-captured payment whose payer contact matches
// this lead's phone. Looks back `windowMins` (default 2h). Live keys only.
// Find a Razorpay payment made by this phone for the CURRENT booking attempt.
// `sinceEpoch` (seconds) anchors the search to when the payer clicked pay, so a
// payment from an earlier session/test can never be mistaken for this one.
// `minAmountPaise` rejects a smaller payment (e.g. a leftover ₹1 test page)
// from confirming a ₹50 booking.
export async function recentCapturedPaymentForPhone(
  phone,
  { sinceEpoch = null, minAmountPaise = 0, windowMins = 20 } = {},
) {
  if (isMock() || !keyId || !keySecret) return null
  const last10 = String(phone).replace(/\D/g, '').slice(-10)
  if (last10.length !== 10) return null
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
  // Anchor to the attempt start when we have it; otherwise a short window.
  // A 5-min slack absorbs browser/Razorpay clock skew without re-admitting
  // hour-old payments.
  const windowFrom = Math.floor(Date.now() / 1000) - windowMins * 60
  const from = sinceEpoch ? Math.max(sinceEpoch - 300, windowFrom) : windowFrom
  const res = await fetch(`https://api.razorpay.com/v1/payments?count=100&from=${from}`, {
    headers: { Authorization: `Basic ${auth}` },
  })
  if (!res.ok) return null
  const j = await res.json()
  const match = (j.items || []).find(
    (p) =>
      (p.status === 'captured' || p.status === 'authorized') &&
      String(p.contact || '').replace(/\D/g, '').slice(-10) === last10 &&
      (p.created_at || 0) >= from && // belongs to this attempt, not an old one
      (p.amount || 0) >= minAmountPaise, // and is at least the expected price
  )
  if (!match) return null
  // capture it if it's only authorized (manual-capture accounts)
  if (match.status === 'authorized') {
    await fetch(`https://api.razorpay.com/v1/payments/${match.id}/capture`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: match.amount, currency: match.currency }),
    }).catch(() => {})
  }
  return { paymentId: match.id, amount: match.amount, contact: match.contact || null }
}

// Contact the customer typed during payment — looked up by payment id.
// Used to backfill the admin "Pay phone" column for older payments.
export async function paymentContact(paymentId) {
  if (isMock() || !paymentId) return null
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
  const res = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}`, {
    headers: { Authorization: `Basic ${auth}` },
  })
  if (!res.ok) return null
  const p = await res.json().catch(() => null)
  return p?.contact || null
}

// Same, but via the order (when we stored the order id but not the payment id).
export async function orderPaymentContact(orderId) {
  if (isMock() || !orderId || String(orderId).startsWith('mock_')) return null
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
  const res = await fetch(`https://api.razorpay.com/v1/orders/${orderId}/payments`, {
    headers: { Authorization: `Basic ${auth}` },
  })
  if (!res.ok) return null
  const j = await res.json().catch(() => ({}))
  const items = j.items || []
  const p = items.find((x) => x.status === 'captured') || items[0]
  return p?.contact || null
}

// Verify the payment signature from Razorpay checkout. Mock mode always passes.
export function verifyPayment({ orderId, paymentId, signature }) {
  if (mode === 'mock' || !keySecret) return true
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex')
  return expected === signature
}

export const isMock = () => mode === 'mock' || !keyId || !keySecret
