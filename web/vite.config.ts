import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@styles': fileURLToPath(new URL('./src/styles', import.meta.url))
    }
  },
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          if (id.includes('/@codemirror/') || id.includes('/@lezer/') || id.includes('/codemirror/')) {
            return 'vendor-codemirror'
          }
          if (id.includes('/@xterm/')) {
            return 'vendor-xterm'
          }
          if (id.includes('/beautiful-mermaid/') || id.includes('/katex/')) {
            return 'vendor-viz'
          }
          if (id.includes('/highlight.js/') || id.includes('/markdown-it/') || id.includes('/entities/')) {
            return 'vendor-markdown'
          }
          if (
            id.includes('/@radix-ui/') ||
            id.includes('/cmdk/') ||
            id.includes('/sonner/') ||
            id.includes('/@remixicon/') ||
            id.includes('/clsx/') ||
            id.includes('/tailwind-merge/')
          ) {
            return 'vendor-ui'
          }
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/zustand/')) {
            return 'vendor-react'
          }
        }
      }
    }
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        ws: true
      }
    }
  }
})
