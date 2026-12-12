import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { registerWorker } from './pwa/registerWorker'
import { KairyaPresenceProvider } from './features/kairya'
import { AudioProvider } from './shared/audio/AudioProvider'
import { I18nProvider } from './shared/i18n/I18nProvider'
import { RootErrorBoundary } from './shared/ui'

const workerRegistration = registerWorker()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RootErrorBoundary>
      <I18nProvider>
        <AudioProvider>
          <KairyaPresenceProvider>
            <App workerRegistration={workerRegistration} />
          </KairyaPresenceProvider>
        </AudioProvider>
      </I18nProvider>
    </RootErrorBoundary>
  </StrictMode>,
)
