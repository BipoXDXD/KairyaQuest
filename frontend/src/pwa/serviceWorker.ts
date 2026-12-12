import { createPrecacheManifest } from './buildAssets'
import { classifyRequest } from './cachePolicy'
import { installPushNotifications, type PushEvents, type PushPort } from './pushNotifications'
import type { BuildAsset, PrecacheManifest } from './types'

interface LifetimeEvent {
  waitUntil(promise: Promise<unknown>): void
}
export interface ServiceWorkerEvents extends PushEvents {
  install: LifetimeEvent
  activate: LifetimeEvent
  fetch: { readonly request: Request; respondWith(response: Promise<Response>): void }
  message: LifetimeEvent & {
    readonly data: unknown
    readonly origin: string
    readonly source: { readonly type: string; readonly id: string; readonly url: string } | null
    readonly ports: readonly Pick<MessagePort, 'postMessage'>[]
  }
}
/** A superfície efetivamente consumida do global worker, sem misturar DOM/Worker libs. */
export interface ServiceWorkerPort {
  readonly location: { readonly origin: string }
  readonly caches: {
    keys(): Promise<string[]>
    open(name: string): Promise<Pick<Cache, 'match' | 'put'>>
    delete(name: string): Promise<boolean>
  }
  readonly crypto: Pick<Crypto, 'subtle' | 'randomUUID'>
  readonly navigator: PushPort['navigator']
  readonly registration: PushPort['registration'] & { readonly scope: string }
  readonly clients: {
    claim(): Promise<unknown>
    matchAll(options: { type: 'window'; includeUncontrolled: boolean }): Promise<
      readonly {
        readonly type: string
        readonly id: string
        readonly url: string
        focus(): Promise<unknown>
      }[]
    >
    openWindow(path: string): Promise<unknown>
  }
  fetch(request: Request): Promise<Response>
  skipWaiting(): Promise<unknown>
  addEventListener<K extends keyof ServiceWorkerEvents>(
    type: K,
    listener: (event: ServiceWorkerEvents[K]) => void,
  ): void
}

const CACHE_PREFIX = 'kairyaquest-precache-v1:'
const OWNED_CACHE =
  /^kairyaquest-precache-v1:[a-z0-9][a-z0-9-]{0,127}:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
type InstalledCache = { readonly name: string; readonly cache: Pick<Cache, 'match' | 'put'> }

export function installWorker(port: ServiceWorkerPort, input: PrecacheManifest): void {
  const manifest = createPrecacheManifest(input.assets, input.buildId)
  if (input.shell !== manifest.shell) throw new Error('Shell de precache inválido.')
  const origin = port.location.origin
  const buildPrefix = `${CACHE_PREFIX}${manifest.buildId}:`
  let installed: Promise<InstalledCache | undefined> | undefined

  function publicRequest(path: string): Request {
    return new Request(new URL(path, origin), {
      credentials: 'omit',
      redirect: 'error',
      cache: 'reload',
    })
  }
  async function validateResponse(response: Response, asset: BuildAsset): Promise<void> {
    const mime = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase()
    if (
      response.status !== 200 ||
      response.type === 'opaque' ||
      response.type === 'opaqueredirect' ||
      response.redirected ||
      (response.url !== '' && response.url !== new URL(asset.path, origin).href) ||
      (mime !== asset.mime &&
        !(asset.mime === 'text/javascript' && mime === 'application/javascript'))
    ) {
      throw new Error('Resposta pública de precache inválida.')
    }
    const hash = await port.crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer())
    const revision = Array.from(new Uint8Array(hash), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('')
    if (revision !== asset.revision) throw new Error('Conteúdo público de precache inválido.')
  }
  async function findInstalled(): Promise<InstalledCache | undefined> {
    for (const name of await port.caches.keys()) {
      if (!name.startsWith(buildPrefix) || !OWNED_CACHE.test(name)) continue
      const cache = await port.caches.open(name)
      try {
        for (const asset of manifest.assets) {
          const response = await cache.match(new URL(asset.path, origin).href)
          if (!response) throw new Error('Precache incompleto.')
          await validateResponse(response, asset)
        }
        return { name, cache }
      } catch {
        // Uma tentativa interrompida/corrompida nunca substitui uma versão íntegra.
      }
    }
    return undefined
  }
  function currentCache(): Promise<InstalledCache | undefined> {
    installed ??= findInstalled()
    return installed
  }
  async function install(): Promise<void> {
    const name = `${buildPrefix}${port.crypto.randomUUID()}`
    if ((await port.caches.keys()).includes(name)) throw new Error('Precache já existente.')
    try {
      const cache = await port.caches.open(name)
      for (const asset of manifest.assets) {
        const response = await port.fetch(publicRequest(asset.path))
        await validateResponse(response, asset)
        await cache.put(new URL(asset.path, origin).href, response)
      }
      installed = Promise.resolve({ name, cache })
    } catch (error) {
      await port.caches.delete(name)
      throw error
    }
  }
  async function activate(): Promise<void> {
    const current = await currentCache()
    if (!current) throw new Error('Não há precache íntegro para ativar.')
    for (const name of await port.caches.keys()) {
      if (OWNED_CACHE.test(name) && name !== current.name) await port.caches.delete(name)
    }
    await port.clients.claim()
  }
  async function serve(path: string): Promise<Response> {
    const current = await currentCache()
    const response = await current?.cache.match(new URL(path, origin).href)
    if (response) return response
    const fresh = await port.fetch(publicRequest(path))
    await validateResponse(
      fresh,
      manifest.assets.find((asset) => asset.path === path)!,
    )
    return fresh
  }
  function trustedMessage(event: ServiceWorkerEvents['message']): boolean {
    if (event.origin !== origin || event.source?.type !== 'window' || !event.source.id) return false
    try {
      return new URL(event.source.url).origin === origin
    } catch {
      return false
    }
  }

  async function activateUpdate(
    sourceId: string,
    reply: Pick<MessagePort, 'postMessage'>,
  ): Promise<void> {
    const clients = (
      await port.clients.matchAll({ type: 'window', includeUncontrolled: true })
    ).filter((client) => client.url.startsWith(port.registration.scope))
    const canActivate = clients.length === 1 && clients[0].id === sourceId
    if (canActivate) await port.skipWaiting()
    reply.postMessage({
      type: 'KAIRYAQUEST_UPDATE_RESULT',
      buildId: manifest.buildId,
      result: canActivate ? 'activated' : 'busy',
    })
  }

  port.addEventListener('install', (event) => event.waitUntil(install()))
  port.addEventListener('activate', (event) => event.waitUntil(activate()))
  port.addEventListener('fetch', (event) => {
    const kind = classifyRequest(event.request, manifest, origin)
    if (kind === 'network') return
    event.respondWith(
      serve(kind === 'shell' ? manifest.shell : new URL(event.request.url).pathname),
    )
  })
  port.addEventListener('message', (event) => {
    if (
      !trustedMessage(event) ||
      event.data === null ||
      typeof event.data !== 'object' ||
      Array.isArray(event.data) ||
      event.ports.length !== 1
    )
      return
    const data = event.data as Record<string, unknown>
    const keys = Object.keys(data)
    if (data.type === 'KAIRYAQUEST_GET_BUILD' && keys.length === 1) {
      event.ports[0].postMessage({ type: 'KAIRYAQUEST_BUILD', buildId: manifest.buildId })
    } else if (
      data.type === 'KAIRYAQUEST_ACTIVATE_UPDATE' &&
      keys.length === 2 &&
      data.buildId === manifest.buildId
    ) {
      event.waitUntil(activateUpdate(event.source!.id, event.ports[0]))
    }
  })
  installPushNotifications(port)
}
