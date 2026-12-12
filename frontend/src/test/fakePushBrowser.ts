import { vi } from 'vitest'

/** 65 bytes, como a chave P-256 sem compressão. */
export function keyBytes(fill: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array(65).fill(fill).fill(4, 0, 1)
}

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

/**
 * Um navegador com Web Push: guarda no máximo uma inscrição e dá um `endpoint`
 * novo a cada uma. Troca os globais com `vi.stubGlobal`; quem usa chama
 * `vi.unstubAllGlobals()` no `afterEach`.
 */
export function fakePushBrowser(navigatorProps: object = { userAgent: 'Android' }) {
  let current: object | null = null
  let count = 0
  const unsubscribe = vi.fn(async () => {
    current = null
    return true
  })
  function subscribedWith(key: ArrayBuffer | null) {
    const endpoint = `https://push.test/${String(++count)}`
    current = {
      endpoint,
      options: { applicationServerKey: key },
      unsubscribe,
      toJSON: () => ({ endpoint, keys: { p256dh: 'p256dh', auth: 'auth' } }),
    }
    return current
  }
  const subscribe = vi.fn(async (options: { applicationServerKey: Uint8Array<ArrayBuffer> }) =>
    subscribedWith(options.applicationServerKey.slice().buffer),
  )
  const registration: { active: object | null; pushManager: object } = {
    active: {},
    pushManager: { subscribe, getSubscription: async () => current },
  }
  const getRegistration = vi.fn(async (): Promise<object | undefined> => registration)
  const notification = {
    permission: 'default' as NotificationPermission,
    requestPermission: vi.fn(async (): Promise<NotificationPermission> => {
      notification.permission = 'granted'
      return 'granted'
    }),
  }
  vi.stubGlobal('navigator', {
    language: 'pt-BR',
    onLine: true,
    serviceWorker: { getRegistration },
    ...navigatorProps,
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', notification)
  return {
    registration,
    getRegistration,
    notification,
    requestPermission: notification.requestPermission,
    subscribe,
    unsubscribe,
    subscribedWith,
    get subscribed() {
      return current !== null
    },
  }
}
