import { APP_PATHS, parseAppRoute, type AppRoute } from './routes'

const listeners = new Set<() => void>()
let snapshotPath: string | undefined
let snapshot: AppRoute = { kind: 'not-found' }

/** Mesmo objeto enquanto o pathname não muda; não altera histórico no render. */
export function getAppRouteSnapshot(): AppRoute {
  const pathname = window.location.pathname
  if (pathname !== snapshotPath) {
    snapshotPath = pathname
    snapshot = parseAppRoute(pathname)
  }
  return snapshot
}

function notify(): void {
  for (const listener of listeners) listener()
}

/** Um único popstate para todos os consumidores, liberado ao sair o último. */
export function subscribeAppRoute(onChange: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('popstate', notify)
  listeners.add(onChange)

  if (window.location.pathname === '/') {
    window.history.replaceState(window.history.state, '', APP_PATHS.headquarters)
    notify()
  }

  return () => {
    if (listeners.delete(onChange) && listeners.size === 0) {
      window.removeEventListener('popstate', notify)
    }
  }
}

/** Navega sem reload. Destino inválido falha antes de mudar URL ou histórico. */
export function navigate(path: string, options?: { replace?: boolean }): void {
  if (/[?#]/u.test(path) || parseAppRoute(path).kind === 'not-found') {
    throw new Error('Destino interno de navegação inválido.')
  }

  const destination = path === '/' ? APP_PATHS.headquarters : path
  if (options?.replace) {
    window.history.replaceState(null, '', destination)
  } else {
    window.history.pushState(null, '', destination)
  }
  notify()
}
