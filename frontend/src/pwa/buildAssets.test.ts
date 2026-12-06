import { describe, expect, it } from 'vitest'
import { readSource, readSourceBytes } from '../test/readSource'
import {
  buildAssetMime,
  createPrecacheManifest,
  PUBLIC_BUILD_ASSETS,
  renderWorkerManifest,
} from './buildAssets'
import type { BuildAsset, PrecacheManifest } from './types'

const REVISION = 'a'.repeat(64)
const STATIC_FILES = [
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

function completeBuild(): BuildAsset[] {
  return [
    { path: '/index.html', mime: 'text/html', revision: REVISION, public: true },
    {
      path: '/assets/index-12345678.js',
      mime: 'text/javascript',
      revision: REVISION,
      public: true,
    },
    { path: '/assets/index-87654321.css', mime: 'text/css', revision: REVISION, public: true },
    ...STATIC_FILES.map(([path, mime]) => ({ path, mime, revision: REVISION, public: true })),
  ]
}

describe('createPrecacheManifest', () => {
  it('produz shell e assets ordenados sem alterar nem reter objetos do chamador', () => {
    const files = completeBuild()
    const before = structuredClone(files)
    const manifest = createPrecacheManifest(files, 'build-1')
    expect(manifest.buildId).toBe('build-1')
    expect(manifest.shell).toBe('/index.html')
    expect(manifest.assets.map(({ path }) => path)).toEqual([
      '/assets/index-12345678.js',
      '/assets/index-87654321.css',
      '/fonts/alegreya-latin-ext.woff2',
      '/fonts/alegreya-latin.woff2',
      '/fonts/alegreya-sans-400-latin-ext.woff2',
      '/fonts/alegreya-sans-400-latin.woff2',
      '/fonts/alegreya-sans-700-latin-ext.woff2',
      '/fonts/alegreya-sans-700-latin.woff2',
      '/icons/apple-touch-icon.png',
      '/icons/icon-192.png',
      '/icons/icon-512.png',
      '/icons/icon-maskable-512.png',
      '/icons/lantern.svg',
      '/index.html',
      '/manifest.webmanifest',
    ])
    expect(files).toEqual(before)
    expect(createPrecacheManifest([...files].reverse(), 'build-1')).toEqual(manifest)
    expect(manifest.assets.find(({ path }) => path === '/index.html')).not.toBe(files[0])
    expect(manifest.assets).toEqual(expect.arrayContaining(before))
  })

  it('ordena por código de caractere, sem collation dependente do runtime', () => {
    const files = [
      ...completeBuild(),
      {
        path: '/assets/a_name-12345678.js',
        mime: 'text/javascript',
        revision: REVISION,
        public: true,
      },
      {
        path: '/assets/a-name-12345678.js',
        mime: 'text/javascript',
        revision: REVISION,
        public: true,
      },
    ]
    expect(
      createPrecacheManifest(files, 'build-1')
        .assets.slice(0, 2)
        .map(({ path }) => path),
    ).toEqual(['/assets/a-name-12345678.js', '/assets/a_name-12345678.js'])
  })

  it.each(['', ' ', '../build', 'build?token=x', 'BUILD', 'build-1\n', 'x'.repeat(129)])(
    'recusa identidade de build inválida %j',
    (buildId) => expect(() => createPrecacheManifest(completeBuild(), buildId)).toThrow(),
  )

  it.each([
    '/api/me',
    '/api/account/sessions',
    '/account/login',
    '/private/deck.json',
    '/art/kairya/portrait.webp',
    '/audio/pt/greeting.mp3',
    '/model.glb',
    '/sw.js',
    '/precache-manifest.json',
    '/assets/private.js',
    '/assets/index-12345678.js.map',
    'https://example.com/assets/index-12345678.js',
    '//example.com/index.html',
    '/index.html?token=x',
    '/index.html#secret',
    '/assets/../index.html',
    '/assets/%2e%2e/index.html',
    '/assets//index-12345678.js',
    '/assets\\index-12345678.js',
    'index.html',
    '/INDEX.HTML',
    '/assets/index-12345678.js\n',
  ])('recusa caminho fora da allowlist %j', (path) => {
    expect(() =>
      createPrecacheManifest(
        [
          ...completeBuild(),
          {
            path,
            mime: 'text/javascript',
            revision: REVISION,
            public: true,
          },
        ],
        'build-1',
      ),
    ).toThrow()
  })

  it.each([
    { public: false },
    { mime: 'text/plain' },
    { mime: 'text/html; charset=utf-8' },
    { revision: '' },
    { revision: 'a'.repeat(63) },
    { revision: 'A'.repeat(64) },
    { revision: 'z'.repeat(64) },
    { revision: `${'a'.repeat(64)}\n` },
  ])('recusa metadados privados ou incompletos %j', (invalid) => {
    const files = completeBuild()
    files[0] = { ...files[0]!, ...invalid }
    expect(() => createPrecacheManifest(files, 'build-1')).toThrow()
  })

  it('recusa caminho duplicado mesmo com revisão igual', () => {
    const files = completeBuild()
    expect(() => createPrecacheManifest([...files, files[0]!], 'build-1')).toThrow()
  })

  it.each([
    '/index.html',
    '/assets/index-12345678.js',
    '/assets/index-87654321.css',
    ...STATIC_FILES.map(([path]) => path),
  ])('recusa instalação incompleta sem %s', (missing) => {
    expect(() =>
      createPrecacheManifest(
        completeBuild().filter(({ path }) => path !== missing),
        'build-1',
      ),
    ).toThrow()
  })

  it('recusa conjunto vazio', () => {
    expect(() => createPrecacheManifest([], 'build-1')).toThrow()
  })
})

describe('buildAssetMime', () => {
  it.each([
    ['/index.html', 'text/html'],
    ['/assets/chunk_name-AB_cd-12.js', 'text/javascript'],
    ['/assets/index-87654321.css', 'text/css'],
    ...STATIC_FILES,
  ] as const)('classifica apenas o asset público %s', (path, mime) =>
    expect(buildAssetMime(path)).toBe(mime),
  )

  it.each([
    '/api/me',
    '/sw.js',
    '/icons/unknown.png',
    '/fonts/unknown.woff2',
    '/assets/private.js',
    '/assets/index-12345678.js?x',
    '/assets/index-12345678.js\n',
  ])('não classifica caminho desconhecido %s', (path) =>
    expect(buildAssetMime(path)).toBeUndefined(),
  )
})

describe('renderWorkerManifest', () => {
  it('substitui um único placeholder por dados executáveis sem executar o worker', () => {
    const manifest = createPrecacheManifest(completeBuild(), 'build-1')
    const rendered = renderWorkerManifest(
      'const manifest = __KAIRYAQUEST_PRECACHE_MANIFEST__; manifest',
      manifest,
    )
    expect(rendered).not.toContain('__KAIRYAQUEST_PRECACHE_MANIFEST__')
    expect(JSON.parse(rendered.slice('const manifest = '.length, -'; manifest'.length))).toEqual(
      manifest,
    )
  })

  it.each([
    '',
    'const manifest = {}',
    '__KAIRYAQUEST_PRECACHE_MANIFEST__; __KAIRYAQUEST_PRECACHE_MANIFEST__',
  ])('recusa placeholder ausente ou repetido', (source) => {
    expect(() =>
      renderWorkerManifest(source, createPrecacheManifest(completeBuild(), 'build-1')),
    ).toThrow()
  })

  it.each([
    { buildId: 'bad?token=x', shell: '/index.html', assets: completeBuild() },
    { buildId: 'build-1', shell: '/account/login', assets: completeBuild() },
    { buildId: 'build-1', shell: '/index.html', assets: [] },
  ] satisfies PrecacheManifest[])(
    'revalida o manifest recebido na fronteira de injeção',
    (manifest) => {
      expect(() => renderWorkerManifest('__KAIRYAQUEST_PRECACHE_MANIFEST__', manifest)).toThrow()
    },
  )
})

describe('arquivos reais de instalação', () => {
  it('liga a página a um manifest estável, local e sem credenciais', () => {
    const html = new DOMParser().parseFromString(readSource('index.html'), 'text/html')
    expect(html.querySelector('link[rel="manifest"]')?.getAttribute('href')).toBe(
      '/manifest.webmanifest',
    )
    expect(html.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href')).toBe(
      '/icons/apple-touch-icon.png',
    )
    const manifest = JSON.parse(readSource('public/manifest.webmanifest'))
    expect(manifest).toMatchObject({
      id: '/',
      name: 'KairyaQuest',
      short_name: 'KairyaQuest',
      start_url: '/headquarters',
      scope: '/',
      display: 'standalone',
      lang: 'pt-BR',
      background_color: '#0d1520',
      theme_color: '#0d1520',
    })
    expect(manifest.icons).toEqual([
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      {
        src: '/icons/icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ])
  })

  it.each([
    ['icon-192.png', 192],
    ['icon-512.png', 512],
    ['icon-maskable-512.png', 512],
    ['apple-touch-icon.png', 180],
  ] as const)(
    'o PNG %s contém dimensões próprias de instalação e dados de imagem',
    (name, size) => {
      const bytes = readSourceBytes(`public/icons/${name}`)
      expect([...bytes.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      expect(view.getUint32(16)).toBe(size)
      expect(view.getUint32(20)).toBe(size)
      expect(new TextDecoder().decode(bytes)).toContain('IDAT')
      expect(new TextDecoder().decode(bytes.slice(-8, -4))).toBe('IEND')
    },
  )

  it('o export técnico usa as cores dos tokens atuais', () => {
    const tokens = readSource('src/styles/tokens.css')
    for (const color of ['#0d1520', '#1c2b3d', '#697b91', '#f2b950']) {
      expect(tokens).toContain(color)
      expect(readSource('public/icons/lantern.svg')).toContain(color)
    }
  })

  it('cada arquivo público essencial existe e seu tipo é reconhecido', () => {
    expect(PUBLIC_BUILD_ASSETS).toHaveLength(12)
    for (const { path, mime } of PUBLIC_BUILD_ASSETS) {
      expect(readSourceBytes(`public${path}`).byteLength).toBeGreaterThan(0)
      expect(buildAssetMime(path)).toBe(mime)
    }
  })
})
