import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react()],
  build: {
    // Electron packages the map directly from public via extraResources.
    // Browser builds still need the map alongside the generated page.
    copyPublicDir: mode !== 'desktop',
  },
}))
