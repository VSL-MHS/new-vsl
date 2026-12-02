import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// ₹199 FUNNEL FRONTEND — dev server on 6003, proxies API/media to the ₹199 funnel backend (8803).
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 6003,
    proxy: {
      '/api': 'http://localhost:8803',
      '/uploads': 'http://localhost:8803',
      '/media': 'http://localhost:8803',
    },
  },
})
