import '@fontsource-variable/manrope/index.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import './trellis.css'
import './goals.css'
import './responsive.css'
import './features.css'
import './design.css'
import './dashboard.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
