import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import PaymentSuccess from './components/PaymentSuccess.jsx'
import AdminPage from './components/AdminPage.jsx'
import { isFreeFunnel } from './lib/funnel.js'
import { initTimeOnPage } from './lib/timeOnPage.js'
import './styles.css'

// FUNNEL FRONTEND — landing page only. The admin panel is now a separate app.
if (isFreeFunnel()) document.body.classList.add('is-free-funnel')

// /payment-success → the Razorpay redirect landing, everything else → funnel.
const path = window.location.pathname
// /admin → SPL Webinar settings (password checked on the server).
const isAdmin = path === '/admin' || path.startsWith('/admin/')

// Engagement signal — time on page (stored in our DB only, not sent to Meta).
// Not on /admin: staff visits are not visitor engagement.
if (!isAdmin) initTimeOnPage()
const route = isAdmin
  ? <AdminPage />
  : path.startsWith('/payment-success') ? <PaymentSuccess /> : <App />

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>{route}</React.StrictMode>,
)
