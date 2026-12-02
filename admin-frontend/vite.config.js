import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// ADMIN FRONTEND — dev server on 6002, proxies API/media to the admin backend (8802).
export default defineConfig({
  plugins: [react()],
  // Two pages: the app, and guide-demo.html — the sandboxed frame the User
  // Guide's live demos play the real app in (sample data only).
  build: {
    rollupOptions: {
      input: { main: 'index.html', guideDemo: 'guide-demo.html' },
      // PDF.js's worker (chat PDF previews) ships as .mjs; emit it as .js so any
      // web server sends it as JavaScript — browsers refuse a module worker that
      // arrives as application/octet-stream.
      output: {
        assetFileNames: (a) => (/\.mjs$/.test(a.names?.[0] || a.name || '') ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]'),
      },
    },
  },
  server: {
    host: true,
    port: 6002,
    proxy: {
      // Ad Farmer's API, mounted in the admin backend at /af.
      '/af': 'http://localhost:8802',
      '/api': 'http://localhost:8802',
      '/uploads': 'http://localhost:8802',
      '/media': 'http://localhost:8802',
    },
  },
})
