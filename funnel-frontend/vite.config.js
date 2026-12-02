import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// FUNNEL FRONTEND — dev server on 6001, proxies API/media to the funnel backend (8801).
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 6001,
    proxy: {
      '/api': 'http://localhost:8801',
      '/uploads': 'http://localhost:8801',
      '/media': 'http://localhost:8801',
    },
  },
})
