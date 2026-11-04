import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import LunaInterface from './LunaInterface'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <LunaInterface />
  </StrictMode>,
)
