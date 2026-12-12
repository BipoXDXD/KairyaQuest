// @vitest-environment node
import { webcrypto } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { installWorker, type ServiceWorkerEvents, type ServiceWorkerPort } from './serviceWorker'
import type { PrecacheManifest } from './types'

const origin = 'https://study.test'
const revision = 'efa1f375d76194fa51a3556a97e641e61685f914d446979da50a551a4333ffd7'
const files = [
  ['/index.html', 'text/html'],
  ['/assets/index-12345678.js', 'text/javascript'],
  ['/assets/index-87654321.css', 'text/css'],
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
] as const
const manifest: PrecacheManifest = {
  buildId: 'build-1',
  shell: '/index.html',
  assets: files.map(([path, mime]) => ({ path, mime, revision, public: true })),
}
const client = {
  type: 'window',
  id: 'client-1',
  url: origin + '/flashcards/42',
  focus: async () => undefined,
}
function response(request: Request, body = 'public', mime?: string): Response {
  const result = new Response(body, {
    headers: { 'Content-Type': mime ?? files.find(([path]) => request.url === origin + path)![1] },
  })
  Object.defineProperty(result, 'url', { value: request.url })
  return result
}
function harness(shared = new Map<string, Map<string, Response>>(), attempt = 1) {
  const handlers: Partial<{
    [K in keyof ServiceWorkerEvents]: (event: ServiceWorkerEvents[K]) => void
  }> = {}
  const requests: Request[] = []
  let fetchResponse: (request: Request) => Promise<Response> = async (request) => response(request)
  let putError = false
  let skipped = 0
  let claimed = 0
  let windows = [client]
  const windowQueries: unknown[] = []
  const notices: string[] = []
  const opened: string[] = []
  const port: ServiceWorkerPort = {
    location: { origin },
    navigator: { language: 'pt-BR' },
    registration: {
      scope: origin + '/',
      showNotification: async (_title, { body }) => {
        notices.push(body)
      },
    },
    crypto: {
      subtle: webcrypto.subtle as unknown as SubtleCrypto,
      randomUUID: () => `00000000-0000-4000-8000-${String(attempt).padStart(12, '0')}`,
    },
    caches: {
      keys: async () => [...shared.keys()],
      delete: async (name) => shared.delete(name),
      open: async (name) => {
        if (!shared.has(name)) shared.set(name, new Map())
        const entries = shared.get(name)!
        return {
          match: async (key) => entries.get(String(key))?.clone(),
          put: async (key, value) => {
            if (putError) throw new Error('quota')
            entries.set(String(key), value.clone())
          },
        }
      },
    },
    fetch: async (request) => {
      requests.push(request)
      return fetchResponse(request)
    },
    skipWaiting: async () => {
      skipped++
    },
    clients: {
      claim: async () => {
        claimed++
      },
      matchAll: async (options) => {
        windowQueries.push(options)
        return windows
      },
      openWindow: async (path) => {
        opened.push(path)
      },
    },
    addEventListener: (type, listener) => {
      Object.assign(handlers, { [type]: listener })
    },
  }
  async function lifetime(type: 'install' | 'activate') {
    const pending: Promise<unknown>[] = []
    handlers[type]!({
      waitUntil: (promise) => {
        pending.push(promise)
      },
    })
    await Promise.all(pending)
  }
  async function fetchEvent(request: Request) {
    let result: Promise<Response> | undefined
    handlers.fetch!({
      request,
      respondWith: (promise) => {
        result = promise
      },
    })
    return result
  }
  async function message(data: unknown, options: Partial<ServiceWorkerEvents['message']> = {}) {
    const pending: Promise<unknown>[] = []
    handlers.message!({
      data,
      origin,
      source: client,
      ports: [],
      waitUntil: (promise) => {
        pending.push(promise)
      },
      ...options,
    })
    await Promise.all(pending)
  }
  async function push(text: string) {
    const pending: Promise<unknown>[] = []
    handlers.push!({ data: { text: () => text }, waitUntil: (promise) => pending.push(promise) })
    await Promise.all(pending)
  }
  async function click(target: string) {
    const pending: Promise<unknown>[] = []
    handlers.notificationclick!({
      notification: { data: { target }, close: () => {} },
      waitUntil: (promise) => pending.push(promise),
    })
    await Promise.all(pending)
  }
  return {
    port,
    push,
    click,
    notices,
    opened,
    shared,
    requests,
    lifetime,
    fetchEvent,
    message,
    setFetch: (value: typeof fetchResponse) => {
      fetchResponse = value
    },
    failPuts: () => {
      putError = true
    },
    windowQueries,
    setWindows: (value: typeof windows) => {
      windows = value
    },
    get skipped() {
      return skipped
    },
    get claimed() {
      return claimed
    },
  }
}
function navigate(path: string): Request {
  const request = new Request(origin + path)
  Object.defineProperty(request, 'mode', { value: 'navigate' })
  return request
}

describe('installWorker', () => {
  it('mostra o aviso e abre o destino sem tocar em cache nem na rede', async () => {
    const h = harness()
    installWorker(h.port, manifest)
    h.setWindows([])
    await h.push('{"body":"3 cartões para revisar hoje.","target":"flashcards"}')
    await h.click('flashcards')
    expect(h.notices).toEqual(['3 cartões para revisar hoje.'])
    expect(h.opened).toEqual(['/flashcards'])
    expect(h.shared.size).toBe(0)
    expect(h.requests).toEqual([])
  })
  it('instala somente allowlist pública com bytes reais, MIME e credenciais omitidas', async () => {
    const h = harness()
    installWorker(h.port, manifest)
    await h.lifetime('install')
    expect(h.requests).toHaveLength(15)
    expect(
      h.requests.map((request) => [request.credentials, request.redirect, request.cache]),
    ).toEqual(Array.from({ length: 15 }, () => ['omit', 'error', 'reload']))
    expect([...h.shared.values()][0].size).toBe(15)
    expect([...h.shared.values()][0].has(origin + '/index.html')).toBe(true)
    expect(h.skipped).toBe(0)
    expect(h.claimed).toBe(0)
  })
  it('reabre offline sem manifest remoto e serve shell genérico sem gravar URL privada', async () => {
    const h = harness()
    installWorker(h.port, manifest)
    await h.lifetime('install')
    const restarted = harness(h.shared, 2)
    restarted.setFetch(async () => {
      throw new Error('offline')
    })
    installWorker(restarted.port, manifest)
    expect(await (await restarted.fetchEvent(navigate('/flashcards/42')))!.text()).toBe('public')
    expect(
      await (await restarted.fetchEvent(new Request(origin + '/assets/index-12345678.js')))!.text(),
    ).toBe('public')
    expect(restarted.requests).toEqual([])
    expect([...restarted.shared.values()].flatMap((cache) => [...cache.keys()])).not.toContain(
      origin + '/flashcards/42',
    )
  })
  it('deixa API/auth/SSE/mutação/external na rede e nunca grava resposta privada 200', async () => {
    const h = harness()
    installWorker(h.port, manifest)
    await h.lifetime('install')
    const before = [...h.shared.values()].map((cache) => [...cache.keys()])
    const requests = [
      new Request(origin + '/api/me'),
      navigate('/api/auth/login'),
      new Request(origin + '/auth/login'),
      new Request(origin + '/index.html', { headers: { Accept: 'text/event-stream' } }),
      new Request(origin + '/index.html', { method: 'POST' }),
      new Request('https://other.test/index.html'),
    ]
    for (const request of requests) {
      expect(await h.fetchEvent(request)).toBeUndefined()
    }
    h.setFetch(
      async () =>
        new Response('private account data', {
          status: 200,
          headers: { 'Cache-Control': 'public, max-age=999999' },
        }),
    )
    expect(await (await h.port.fetch(requests[0])).text()).toBe('private account data')
    expect([...h.shared.values()].map((cache) => [...cache.keys()])).toEqual(before)
    expect(before.flat().filter((key) => key.includes('/api/'))).toEqual([])
  })
  it.each([
    'html',
    'status',
    'digest',
    'redirect',
    'external',
    'opaque',
    'missing-type',
    'stream',
    'opaqueredirect',
  ])('recusa %s e conserva cache ativa inclusive mesma build', async (fault) => {
    const active = harness()
    installWorker(active.port, manifest)
    await active.lifetime('install')
    const before = [...active.shared.keys()]
    const update = harness(active.shared, 2)
    update.setFetch(async (request) => {
      if (request.url !== origin + '/assets/index-12345678.js') return response(request)
      if (fault === 'status')
        return new Response('public', {
          status: 404,
          headers: { 'Content-Type': 'text/javascript' },
        })
      if (fault === 'stream')
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error('broken'))
            },
          }),
          { headers: { 'Content-Type': 'text/javascript' } },
        )
      const result = response(
        request,
        fault === 'digest' ? 'private' : 'public',
        fault === 'html' ? 'text/html' : fault === 'missing-type' ? '' : 'text/javascript',
      )
      if (fault === 'redirect') Object.defineProperty(result, 'redirected', { value: true })
      if (fault === 'external')
        Object.defineProperty(result, 'url', { value: 'https://other.test/asset.js' })
      if (fault === 'opaque' || fault === 'opaqueredirect')
        Object.defineProperty(result, 'type', { value: fault })
      return result
    })
    installWorker(update.port, manifest)
    await expect(update.lifetime('install')).rejects.toThrow()
    expect([...update.shared.keys()]).toEqual(before)
    expect(await (await active.fetchEvent(navigate('/headquarters')))!.text()).toBe('public')
  })
  it('reinstala mesma build em tentativa independente e reabre ignorando cópias parciais/corrompidas', async () => {
    const active = harness()
    installWorker(active.port, manifest)
    await active.lifetime('install')
    const update = harness(active.shared, 2)
    installWorker(update.port, manifest)
    await update.lifetime('install')
    expect(active.shared.size).toBe(2)
    const corrupted = new Map([...active.shared.values()][0])
    corrupted.set(
      origin + '/assets/index-12345678.js',
      new Response('private', { headers: { 'Content-Type': 'text/javascript' } }),
    )
    const attempts = new Map([
      [
        'kairyaquest-precache-v1:build-1:00000000-0000-4000-8000-000000000003',
        new Map<string, Response>(),
      ],
      ['kairyaquest-precache-v1:build-1:00000000-0000-4000-8000-000000000004', corrupted],
      ...active.shared,
    ])
    const restarted = harness(attempts, 5)
    restarted.setFetch(async () => {
      throw new Error('offline')
    })
    installWorker(restarted.port, manifest)
    expect(await (await restarted.fetchEvent(navigate('/flashcards/42')))!.text()).toBe('public')
    expect(restarted.requests).toEqual([])
    expect(attempts.size).toBe(4)
  })
  it('recusa metadados privados antes de tocar rede/cache', () => {
    const h = harness()
    expect(() =>
      installWorker(h.port, {
        ...manifest,
        assets: [
          ...manifest.assets,
          { path: '/api/me', mime: 'text/javascript', revision, public: true },
        ],
      }),
    ).toThrow()
    expect(h.requests).toEqual([])
    expect(h.shared.size).toBe(0)
  })
  it('recusa shell divergente antes de rede e Cache Storage', () => {
    const h = harness()
    expect(() => installWorker(h.port, { ...manifest, shell: '/api/me' })).toThrow(
      'Shell de precache inválido.',
    )
    expect(h.requests).toEqual([])
    expect(h.shared.size).toBe(0)
  })
  it('não apaga cache completa quando UUID colide, nem altera por erro de quota/rede', async () => {
    const active = harness()
    installWorker(active.port, manifest)
    await active.lifetime('install')
    const before = [...active.shared.keys()]
    const collision = harness(active.shared, 1)
    installWorker(collision.port, manifest)
    await expect(collision.lifetime('install')).rejects.toThrow()
    expect([...active.shared.keys()]).toEqual(before)
    for (const fault of ['quota', 'network']) {
      const update = harness(active.shared, 2)
      if (fault === 'quota') update.failPuts()
      else
        update.setFetch(async () => {
          throw new Error('offline')
        })
      installWorker(update.port, manifest)
      await expect(update.lifetime('install')).rejects.toThrow()
      expect([...active.shared.keys()]).toEqual(before)
    }
  })
  it('aceita alias JavaScript legítimo e parâmetros/caixa de MIME', async () => {
    const h = harness()
    h.setFetch(async (request) =>
      response(
        request,
        'public',
        request.url.endsWith('.js') ? 'Application/JavaScript; charset=utf-8' : undefined,
      ),
    )
    installWorker(h.port, manifest)
    await h.lifetime('install')
    expect(h.shared.size).toBe(1)
  })
  it('ativa e limpa somente caches próprias, preservando terceiros e a atual', async () => {
    const h = harness()
    installWorker(h.port, manifest)
    await h.lifetime('install')
    const current = [...h.shared.keys()][0]
    h.shared.set('third-party-v1', new Map())
    h.shared.set('kairyaquest-precache-v1:other:00000000-0000-4000-8000-000000000003', new Map())
    h.shared.set('kairyaquest-precache-v1:unrelated', new Map())
    await h.lifetime('activate')
    expect([...h.shared.keys()]).toEqual([
      current,
      'third-party-v1',
      'kairyaquest-precache-v1:unrelated',
    ])
    expect(h.claimed).toBe(1)
    expect(h.skipped).toBe(0)
  })
  it('preserva cache alheia com sufixo adicional ao limpar versões próprias', async () => {
    const h = harness()
    installWorker(h.port, manifest)
    await h.lifetime('install')
    const lookalike = 'kairyaquest-precache-v1:other:00000000-0000-4000-8000-000000000003\n'
    h.shared.set(lookalike, new Map())
    await h.lifetime('activate')
    expect(h.shared.has(lookalike)).toBe(true)
  })
  it('ignora cache parcial e não apaga nada se a versão atual não estiver íntegra', async () => {
    const h = harness()
    const incomplete = 'kairyaquest-precache-v1:build-1:00000000-0000-4000-8000-000000000003'
    h.shared.set(incomplete, new Map([[origin + '/index.html', new Response('public')]]))
    h.shared.set('third-party', new Map())
    installWorker(h.port, manifest)
    await expect(h.lifetime('activate')).rejects.toThrow()
    expect([...h.shared.keys()]).toEqual([incomplete, 'third-party'])
    expect(h.claimed).toBe(0)
    expect(await (await h.fetchEvent(navigate('/flashcards/42')))!.text()).toBe('public')
    expect(h.requests.map((request) => request.url)).toEqual([origin + '/index.html'])
  })
  it('recusa ativação com outra janela e responde busy sem perder a cache', async () => {
    const h = harness()
    installWorker(h.port, manifest)
    await h.lifetime('install')
    const names = [...h.shared.keys()]
    const replies: unknown[] = []
    h.setWindows([client, { ...client, id: 'client-2', url: origin + '/campaigns' }])
    await h.message(
      { type: 'KAIRYAQUEST_ACTIVATE_UPDATE', buildId: 'build-1' },
      { ports: [{ postMessage: (value) => replies.push(value) }] },
    )
    expect(replies).toEqual([
      { type: 'KAIRYAQUEST_UPDATE_RESULT', buildId: 'build-1', result: 'busy' },
    ])
    expect(h.skipped).toBe(0)
    expect(h.windowQueries).toEqual([{ type: 'window', includeUncontrolled: true }])
    expect([...h.shared.keys()]).toEqual(names)
    h.setWindows([])
    await h.message(
      { type: 'KAIRYAQUEST_ACTIVATE_UPDATE', buildId: 'build-1' },
      { ports: [{ postMessage: (value) => replies.push(value) }] },
    )
    expect(h.skipped).toBe(0)
  })
  it('consulta build e só aceita ativação explícita da fonte/origem/formato corretos', async () => {
    const h = harness()
    installWorker(h.port, manifest)
    const replies: unknown[] = []
    await h.message(
      { type: 'KAIRYAQUEST_GET_BUILD' },
      { ports: [{ postMessage: (data) => replies.push(data) }] },
    )
    expect(replies).toEqual([{ type: 'KAIRYAQUEST_BUILD', buildId: 'build-1' }])
    expect(h.skipped).toBe(0)
    const data = { type: 'KAIRYAQUEST_ACTIVATE_UPDATE', buildId: 'build-1' }
    for (const invalid of [
      null,
      [],
      {},
      'activate',
      { ...data, buildId: 'old' },
      { ...data, extra: true },
      { type: 'SKIP_WAITING' },
    ])
      await h.message(invalid, { ports: [{ postMessage: (value) => replies.push(value) }] })
    for (const options of [
      { origin: 'https://other.test' },
      { source: null },
      { source: { ...client, type: 'worker' } },
      { source: { ...client, id: '' } },
      { source: { ...client, url: 'https://other.test/' } },
      { source: { ...client, url: 'invalid' } },
    ])
      await h.message(data, {
        ports: [{ postMessage: (value) => replies.push(value) }],
        ...options,
      })
    await h.message({ type: 'KAIRYAQUEST_GET_BUILD' })
    expect(h.skipped).toBe(0)
    await h.message(data, { ports: [{ postMessage: (value) => replies.push(value) }] })
    expect(h.skipped).toBe(1)
    expect(replies.at(-1)).toEqual({
      type: 'KAIRYAQUEST_UPDATE_RESULT',
      buildId: 'build-1',
      result: 'activated',
    })
  })
})
