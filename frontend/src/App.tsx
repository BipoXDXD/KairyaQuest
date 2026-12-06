import { AccountGate } from './app/AccountGate'
import type { SessionStore } from './features/auth'
import type { WorkerRegistrationResult } from './pwa/registerWorker'

export interface AppProps {
  store?: SessionStore
  workerRegistration?: Promise<WorkerRegistrationResult> | WorkerRegistrationResult | null
}

/**
 * Raiz da aplicação: delega acesso, rotas, isolamento por conta e shell PWA para `AccountGate`.
 */
function App({ store, workerRegistration = null }: AppProps = {}) {
  return <AccountGate store={store} workerRegistration={workerRegistration} />
}

export default App
