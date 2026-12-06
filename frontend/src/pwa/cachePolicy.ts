import { parseAppRoute } from '../app/routes'
import { buildAssetMime } from './buildAssets'
import type { PrecacheManifest } from './types'

/** Só URLs públicas exatas; o navegador mantém a semântica de rede do restante. */
export function classifyRequest(
  request: Request,
  manifest: PrecacheManifest,
  origin: string,
): 'network' | 'shell' | 'asset' {
  const url = new URL(request.url)
  if (
    request.method !== 'GET' ||
    url.origin !== origin ||
    url.search !== '' ||
    url.hash !== '' ||
    request.headers.has('Authorization') ||
    request.headers.has('Range') ||
    request.headers.get('Accept')?.toLowerCase().includes('text/event-stream')
  ) {
    return 'network'
  }
  const asset = manifest.assets.find((entry) => entry.path === url.pathname)
  const mime = buildAssetMime(url.pathname)
  if (asset?.public && mime !== undefined && mime === asset.mime) {
    return asset.path === manifest.shell ? 'shell' : 'asset'
  }
  return request.mode === 'navigate' && parseAppRoute(url.pathname).kind !== 'not-found'
    ? 'shell'
    : 'network'
}
