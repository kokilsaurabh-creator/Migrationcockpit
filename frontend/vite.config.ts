import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: true,
    // Local development: forward API calls to the FastAPI server (uvicorn server.main:app --port 8000)
    proxy: { '/api': process.env.API_URL || 'http://127.0.0.1:8000' },
  },
})
