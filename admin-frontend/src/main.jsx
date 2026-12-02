import React from 'react'
import ReactDOM from 'react-dom/client'
import Admin from './admin/Admin.jsx'
import './styles.css'

// ADMIN FRONTEND — the admin panel only, served as its own app.
ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode><Admin /></React.StrictMode>,
)
