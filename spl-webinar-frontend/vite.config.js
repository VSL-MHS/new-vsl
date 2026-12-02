import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// SPL WEBINAR FRONTEND (1to1consult.myhealthschool.in) — a copy of the ₹199
// consult funnel trimmed to a Name + Phone form. Dev server on 6005; API/media go
// to the ₹199 consult backend (8803), which prices this host separately
// (SPL_WEBINAR_PRICE_PAISE) and skips Meta CAPI for it.
// ⚠ The local 8803 backend writes to the PRODUCTION database.
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 6005,
    strictPort: true,
    proxy: {
      '/api': 'http://localhost:8803',
      '/uploads': 'http://localhost:8803',
      '/media': 'http://localhost:8803',
    },
  },
})
