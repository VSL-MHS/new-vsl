import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// FUNNEL 2 FRONTEND — dev server on 6004. Shares a SINGLE backend with funnel 1
// (funnel-backend on 8801); funnel 2 has no backend of its own. The backend is
// funnel-scoped via the ?funnel= param, so one service serves both funnels.
export default defineConfig(({ command }) => ({
  // PROD build is served at doctorfarmer.org/support → assets must resolve under
  // /support/. Dev server stays at the root of :6004 so local testing is unchanged.
  base: command === 'build' ? '/support/' : '/',
  plugins: [react()],
  server: {
    host: true,
    port: 6004,
    proxy: {
      '/api': 'http://localhost:8801',
      '/uploads': 'http://localhost:8801',
      '/media': 'http://localhost:8801',
    },
  },
}))
