// GUIDE DEMO FRAME — the admin app, playing on sample data inside the User
// Guide's live demos. The sandbox is installed first (in-memory storage, a
// sample-data API, no real network); only then is the app loaded.
import './admin/guide/live/sandbox.js'
import './styles.css'

Promise.all([import('react'), import('react-dom/client'), import('./admin/Admin.jsx')]).then(([React, ReactDOM, mod]) => {
  const Admin = mod.default
  document.documentElement.classList.add('guide-demo-frame')
  ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Admin))
})
