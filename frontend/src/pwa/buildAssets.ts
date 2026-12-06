import type { BuildAsset, PrecacheManifest } from './types.ts'

export const PRECACHE_MANIFEST_PLACEHOLDER = '__KAIRYAQUEST_PRECACHE_MANIFEST__'

/** Arquivos públicos pequenos necessários ao shell; não inclui acervo, áudio ou modelos. */
export const PUBLIC_BUILD_ASSETS: readonly { readonly path: string; readonly mime: string }[] = [
  { path: '/manifest.webmanifest', mime: 'application/manifest+json' },
  { path: '/icons/lantern.svg', mime: 'image/svg+xml' },
  { path: '/icons/icon-192.png', mime: 'image/png' },
  { path: '/icons/icon-512.png', mime: 'image/png' },
  { path: '/icons/icon-maskable-512.png', mime: 'image/png' },
  { path: '/icons/apple-touch-icon.png', mime: 'image/png' },
  { path: '/fonts/alegreya-latin.woff2', mime: 'font/woff2' },
  { path: '/fonts/alegreya-latin-ext.woff2', mime: 'font/woff2' },
  { path: '/fonts/alegreya-sans-400-latin.woff2', mime: 'font/woff2' },
  { path: '/fonts/alegreya-sans-400-latin-ext.woff2', mime: 'font/woff2' },
  { path: '/fonts/alegreya-sans-700-latin.woff2', mime: 'font/woff2' },
  { path: '/fonts/alegreya-sans-700-latin-ext.woff2', mime: 'font/woff2' },
]

const SHELL = '/index.html'
const BUNDLED_ASSET = /^\/assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,}\.(js|css)$/

export function buildAssetMime(path: string): string | undefined {
  if (path === SHELL) return 'text/html'
  const publicAsset = PUBLIC_BUILD_ASSETS.find((asset) => asset.path === path)
  if (publicAsset) return publicAsset.mime
  const match = BUNDLED_ASSET.exec(path)
  // `$` também aceita uma quebra final; o caminho precisa casar por inteiro.
  if (!match || match[0] !== path) return undefined
  return match[1] === 'js' ? 'text/javascript' : 'text/css'
}

export function createPrecacheManifest(
  files: readonly BuildAsset[],
  buildId: string,
): PrecacheManifest {
  if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(buildId) || buildId.trim() !== buildId) {
    throw new Error('Identidade de build inválida.')
  }
  const paths = new Set<string>()
  for (const file of files) {
    const mime = buildAssetMime(file.path)
    if (
      !file.public ||
      mime === undefined ||
      file.mime !== mime ||
      !/^[a-f0-9]{64}$/.test(file.revision) ||
      file.revision.length !== 64 ||
      paths.has(file.path)
    ) {
      throw new Error('Asset de precache inválido.')
    }
    paths.add(file.path)
  }
  if (
    !paths.has(SHELL) ||
    !files.some((file) => file.mime === 'text/javascript') ||
    !files.some((file) => file.mime === 'text/css') ||
    PUBLIC_BUILD_ASSETS.some((asset) => !paths.has(asset.path))
  ) {
    throw new Error('Build incompleto para precache.')
  }
  const assets = files
    .map((file) => ({ ...file }))
    .sort((left, right) => (left.path < right.path ? -1 : 1))
  return { buildId, shell: SHELL, assets }
}

/** O bundle do worker contém um identificador livre, uma única vez. */
export function renderWorkerManifest(source: string, manifest: PrecacheManifest): string {
  const validated = createPrecacheManifest(manifest.assets, manifest.buildId)
  if (manifest.shell !== validated.shell) throw new Error('Shell de precache inválido.')
  if (source.split(PRECACHE_MANIFEST_PLACEHOLDER).length !== 2) {
    throw new Error('O worker deve conter exatamente um placeholder de precache.')
  }
  return source.replace(PRECACHE_MANIFEST_PLACEHOLDER, JSON.stringify(validated))
}
