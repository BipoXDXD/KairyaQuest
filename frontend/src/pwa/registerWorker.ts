export type WorkerRegistrationResult =
  | { readonly status: 'registered'; readonly registration: ServiceWorkerRegistration }
  | { readonly status: 'unsupported' }
  | { readonly status: 'failed' }

/** Registro progressivo: a falha não impede usar o site nem provoca recarga. */
export async function registerWorker(): Promise<WorkerRegistrationResult> {
  if (!('serviceWorker' in navigator)) return { status: 'unsupported' }
  try {
    const registration = await navigator.serviceWorker.register('/sw.js', {
      scope: '/',
      type: 'module',
      updateViaCache: 'none',
    })
    return { status: 'registered', registration }
  } catch {
    return { status: 'failed' }
  }
}

/** Portas mínimas; objetos nativos do navegador satisfazem estes contratos. */
export interface UpdateWorkerPort extends EventTarget {
  readonly state: ServiceWorkerState
  postMessage(message: unknown, transfer: Transferable[]): void
}
export interface UpdateRegistrationPort extends EventTarget {
  readonly waiting: UpdateWorkerPort | null
  readonly installing: UpdateWorkerPort | null
}
export interface UpdateContainerPort extends EventTarget {
  readonly controller: UpdateWorkerPort | null
}

/** Descoberta passiva, sem GET_BUILD, ativação ou reload; o consumidor decide quando agir. */
export function observeWaitingWorker(
  registration: UpdateRegistrationPort,
  notify: (worker: UpdateWorkerPort | null) => void,
): () => void {
  let previous: UpdateWorkerPort | null = null
  const workers = new Set<UpdateWorkerPort>()
  const refresh = () => {
    const current = new Set(
      [registration.installing, registration.waiting].filter(
        (worker): worker is UpdateWorkerPort => worker !== null,
      ),
    )
    for (const worker of workers)
      if (!current.has(worker)) {
        worker.removeEventListener('statechange', refresh)
        workers.delete(worker)
      }
    for (const worker of current)
      if (!workers.has(worker)) {
        worker.addEventListener('statechange', refresh)
        workers.add(worker)
      }
    const next = registration.waiting?.state === 'installed' ? registration.waiting : null
    if (next === previous) return
    previous = next
    notify(next)
  }
  registration.addEventListener('updatefound', refresh)
  refresh()
  return () => {
    registration.removeEventListener('updatefound', refresh)
    for (const worker of workers) worker.removeEventListener('statechange', refresh)
    workers.clear()
  }
}
