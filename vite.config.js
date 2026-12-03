import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Em desenvolvimento, as chamadas /api vão para o back-end (pasta server)
    proxy: {
      '/api': 'http://localhost:3333',
    },
  },
})
