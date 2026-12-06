import { installWorker, type ServiceWorkerPort } from './serviceWorker'
import type { PrecacheManifest } from './types'

declare const __KAIRYAQUEST_PRECACHE_MANIFEST__: PrecacheManifest

installWorker(globalThis as unknown as ServiceWorkerPort, __KAIRYAQUEST_PRECACHE_MANIFEST__)
