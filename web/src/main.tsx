import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/farhaven.css'
import { useThemeStore } from './lib/theme/themeStore'
import { App } from './App'

// Apply FarHaven theme CSS variables & .dark class synchronously before first paint
useThemeStore.getState().initialize()

const rootEl = document.getElementById('root')
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}
