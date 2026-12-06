import { describe, expect, it } from 'vitest'
import { classifyRequest } from './cachePolicy'
import type { PrecacheManifest } from './types'

const origin = 'https://study.test'
const manifest: PrecacheManifest = {
  buildId: 'build-1',
  shell: '/index.html',
  assets: [
    { path: '/index.html', mime: 'text/html', revision: 'a'.repeat(64), public: true },
    {
      path: '/assets/index-12345678.js',
      mime: 'text/javascript',
      revision: 'a'.repeat(64),
      public: true,
    },
  ],
}
function navigation(path: string): Request {
  const request = new Request(new URL(path, origin))
  Object.defineProperty(request, 'mode', { value: 'navigate' })
  return request
}

describe('classifyRequest', () => {
  it.each([
    '/api/me',
    '/api/auth/login',
    '/auth/login',
    '/api/tutoring/messages',
    '/private/deck.json',
    '/sw.js',
    '/precache-manifest.json',
    '/unknown',
    '/index.html?token=secret',
    '/assets/index-12345678.js?x=1',
  ])('mantém %s na rede, inclusive navegação', (path) => {
    expect(classifyRequest(new Request(new URL(path, origin)), manifest, origin)).toBe('network')
    expect(classifyRequest(navigation(path), manifest, origin)).toBe('network')
  })
  it.each([
    '/',
    '/headquarters',
    '/campaigns',
    '/flashcards',
    '/flashcards/42',
    '/drafts',
    '/account/login',
    '/account/reset-password',
  ])('usa somente shell genérico para navegação %s', (path) => {
    expect(classifyRequest(navigation(path), manifest, origin)).toBe('shell')
  })
  it('não confunde GET comum de uma rota com navegação', () => {
    expect(classifyRequest(new Request(origin + '/flashcards/42'), manifest, origin)).toBe(
      'network',
    )
  })
  it('recusa origem externa, mutação, credencial explícita, SSE e Range', () => {
    for (const request of [
      new Request('https://other.test/index.html'),
      new Request(origin + '/index.html', { method: 'POST' }),
      new Request(origin + '/index.html', { headers: { Authorization: 'Bearer synthetic' } }),
      new Request(origin + '/index.html', { headers: { Accept: 'text/event-stream' } }),
      new Request(origin + '/index.html', { headers: { Range: 'bytes=0-10' } }),
    ]) {
      expect(classifyRequest(request, manifest, origin)).toBe('network')
    }
  })
  it('recusa caminho privado mesmo quando o metadado MIME não existe no runtime', () => {
    const forged = {
      ...manifest,
      assets: [{ path: '/api/me', mime: undefined, revision: 'a'.repeat(64), public: true }],
    } as unknown as PrecacheManifest
    expect(classifyRequest(new Request(origin + '/api/me'), forged, origin)).toBe('network')
  })
  it('serve somente entradas públicas da allowlist, sem confiar em metadado privado', () => {
    expect(classifyRequest(new Request(origin + '/index.html'), manifest, origin)).toBe('shell')
    expect(
      classifyRequest(new Request(origin + '/assets/index-12345678.js'), manifest, origin),
    ).toBe('asset')
    expect(
      classifyRequest(new Request(origin + '/assets/absent-12345678.js'), manifest, origin),
    ).toBe('network')
    const forged = {
      ...manifest,
      assets: [
        ...manifest.assets,
        { path: '/api/me', mime: 'text/javascript', revision: 'a'.repeat(64), public: true },
      ],
    }
    expect(classifyRequest(new Request(origin + '/api/me'), forged, origin)).toBe('network')
    expect(
      classifyRequest(
        new Request(origin + '/assets/index-12345678.js'),
        { ...manifest, assets: manifest.assets.map((asset) => ({ ...asset, public: false })) },
        origin,
      ),
    ).toBe('network')
  })
})
