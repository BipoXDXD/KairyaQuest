import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readDevicePlatform, readReminderSupport } from './deviceSupport'

const WEBKIT = 'AppleWebKit/605.1.15 (KHTML, like Gecko)'
const IPHONE = `Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) ${WEBKIT} Version/18.5 Mobile/15E148 Safari/604.1`
const IPHONE_CHROME = `Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) ${WEBKIT} CriOS/140.0.0.0 Mobile/15E148 Safari/604.1`
const IPAD = `Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) ${WEBKIT} Version/18.5 Mobile/15E148 Safari/604.1`
const MAC = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${WEBKIT} Version/18.5 Safari/605.1.15`
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/140.0.0.0 Mobile Safari/537.36'
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Safari/537.36'
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0'
const CHROME_OS = 'Mozilla/5.0 (X11; CrOS x86_64 16181.0.0) Chrome/140.0.0.0 Safari/537.36'

const IPAD_AS_MAC = { userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 5 }
const REAL_MAC = { userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 0 }

function stubBrowser(
  navigator: object,
  {
    standalone = false,
    permission = 'default',
  }: { standalone?: boolean; permission?: NotificationPermission } = {},
) {
  vi.stubGlobal('navigator', { serviceWorker: {}, ...navigator })
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: standalone && query === '(display-mode: standalone)',
  }))
  vi.stubGlobal('Notification', { permission })
}

beforeEach(() => vi.stubGlobal('PushManager', class {}))
afterEach(() => vi.unstubAllGlobals())

describe('readReminderSupport', () => {
  it.each([
    ['iPhone no Safari', { userAgent: IPHONE }],
    ['iPhone no Chrome', { userAgent: IPHONE_CHROME }],
    ['iPad', { userAgent: IPAD }],
    ['iPad que se diz Mac', IPAD_AS_MAC],
  ])('%s fora da Tela de Início pede a instalação, mesmo sem PushManager', (_name, navigator) => {
    stubBrowser(navigator)
    Reflect.deleteProperty(globalThis, 'PushManager')
    expect(readReminderSupport()).toBe('ios-install')
  })

  it('iPhone aberto pela Tela de Início está pronto', () => {
    stubBrowser({ userAgent: IPHONE }, { standalone: true })
    expect(readReminderSupport()).toBe('ready')
    stubBrowser({ userAgent: IPHONE, standalone: true })
    expect(readReminderSupport()).toBe('ready')
  })

  it('Mac de verdade está pronto sem instalar', () => {
    stubBrowser(REAL_MAC)
    expect(readReminderSupport()).toBe('ready')
  })

  it.each(['PushManager', 'Notification'])('sem %s não há suporte', (name) => {
    stubBrowser({ userAgent: LINUX })
    Reflect.deleteProperty(globalThis, name)
    expect(readReminderSupport()).toBe('unsupported')
  })

  it('sem service worker não há suporte', () => {
    stubBrowser({ userAgent: LINUX })
    vi.stubGlobal('navigator', { userAgent: LINUX })
    expect(readReminderSupport()).toBe('unsupported')
  })

  it('permissão já negada', () => {
    stubBrowser({ userAgent: ANDROID }, { permission: 'denied' })
    expect(readReminderSupport()).toBe('denied')
  })
})

describe('readDevicePlatform', () => {
  it.each([
    ['ios', { userAgent: IPHONE }],
    ['ios', IPAD_AS_MAC],
    ['macos', REAL_MAC],
    ['android', { userAgent: ANDROID }],
    ['windows', { userAgent: WINDOWS }],
    ['linux', { userAgent: LINUX }],
    ['other', { userAgent: CHROME_OS }],
  ])('%s', (platform, navigator) => {
    stubBrowser(navigator)
    expect(readDevicePlatform()).toBe(platform)
  })
})
