import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import PaymentSuccess from './components/PaymentSuccess.jsx'
import { isFreeFunnel } from './lib/funnel.js'
import './styles.css'

// FUNNEL FRONTEND — landing page only. The admin panel is now a separate app.
if (isFreeFunnel()) document.body.classList.add('is-free-funnel')

// /payment-success → the Razorpay redirect landing, everything else → funnel.
// Match regardless of the base path (funnel 2 is served under /support/), so a
// redirect to /support/payment-success still resolves to the success view.
const path = window.location.pathname
const route = /(^|\/)payment-success\/?$/.test(path) ? <PaymentSuccess /> : <App />

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>{route}</React.StrictMode>,
)
