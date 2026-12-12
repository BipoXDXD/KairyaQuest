// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServiceWorkerEvents } from './serviceWorker'
afterEach(() => vi.unstubAllGlobals())
describe('sw-entry', () => {
  it('conecta eventos reais do global worker ao protocolo sem ativação automática', async () => {
    vi.resetModules()
    const handlers: Partial<{
      [K in keyof ServiceWorkerEvents]: (event: ServiceWorkerEvents[K]) => void
    }> = {}
    let skipped = 0
    vi.stubGlobal('location', { origin: 'https://study.test' })
    vi.stubGlobal('addEventListener', (type: string, listener: unknown) =>
      Object.assign(handlers, { [type]: listener }),
    )
    vi.stubGlobal('registration', { scope: 'https://study.test/' })
    vi.stubGlobal('clients', {
      matchAll: async () => [
        { type: 'window', id: 'client-1', url: 'https://study.test/headquarters' },
      ],
    })
    vi.stubGlobal('skipWaiting', async () => {
      skipped++
    })
    const staticFiles = [
      ['/manifest.webmanifest', 'application/manifest+json'],
      ['/icons/lantern.svg', 'image/svg+xml'],
      ['/icons/icon-192.png', 'image/png'],
      ['/icons/icon-512.png', 'image/png'],
      ['/icons/icon-maskable-512.png', 'image/png'],
      ['/icons/apple-touch-icon.png', 'image/png'],
      ['/fonts/alegreya-latin.woff2', 'font/woff2'],
      ['/fonts/alegreya-latin-ext.woff2', 'font/woff2'],
      ['/fonts/alegreya-sans-400-latin.woff2', 'font/woff2'],
      ['/fonts/alegreya-sans-400-latin-ext.woff2', 'font/woff2'],
      ['/fonts/alegreya-sans-700-latin.woff2', 'font/woff2'],
      ['/fonts/alegreya-sans-700-latin-ext.woff2', 'font/woff2'],
    ]
    vi.stubGlobal('__KAIRYAQUEST_PRECACHE_MANIFEST__', {
      buildId: 'entry-build',
      shell: '/index.html',
      assets: [
        ['/index.html', 'text/html'],
        ['/assets/main-12345678.js', 'text/javascript'],
        ['/assets/main-12345678.css', 'text/css'],
        ...staticFiles,
      ].map(([path, mime]) => ({ path, mime, revision: 'a'.repeat(64), public: true })),
    })
    await import('./sw-entry')
    expect(Object.keys(handlers).sort()).toEqual([
      'activate',
      'fetch',
      'install',
      'message',
      'notificationclick',
      'push',
    ])
    expect(skipped).toBe(0)
    const pending: Promise<unknown>[] = []
    handlers.message!({
      data: { type: 'KAIRYAQUEST_ACTIVATE_UPDATE', buildId: 'entry-build' },
      origin: 'https://study.test',
      source: { type: 'window', id: 'client-1', url: 'https://study.test/headquarters' },
      ports: [{ postMessage: () => {} }],
      waitUntil: (promise) => {
        pending.push(promise)
      },
    })
    await Promise.all(pending)
    expect(skipped).toBe(1)
  })
})
