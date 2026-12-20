import '../lib/locale.js'
import { createRoot } from 'react-dom/client'
import { ScreenshotOverlay } from './ScreenshotOverlay.js'
import '../index.css'

createRoot(document.getElementById('root')!).render(<ScreenshotOverlay />)
