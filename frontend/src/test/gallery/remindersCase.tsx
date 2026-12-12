import { useState } from 'react'
import { RemindersSection } from '../../features/reminders'
import { setSessionContext } from '../../shared/api/sessionContext'
import { REMINDER_DEVICE_KEY } from '../../shared/storage/deviceMarks'
import type { SessionScope } from '../../shared/types/account'

export type RemindersCaseState =
  | 'loading'
  | 'off'
  | 'active'
  | 'paused'
  | 'quiet-hours'
  | 'ios-install'
  | 'denied'
  | 'denied-ios'
  | 'unsupported'
  | 'load-failed'
  | 'offline'
  | 'enable-failed'

const SCOPE: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const THIS_ID = '7b0c8c0e-3c59-4d0e-9a55-0d8a4f5f2a11'
const KEY = Uint8Array.of(4, 1, 2)
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Safari/604.1'
const DAY_MS = 86_400_000

function define(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, { configurable: true, value })
}

/**
 * O navegador e a API de mentira do caso. O Chromium sem tela nega as
 * notificações e a galeria não tem service worker: sem isto, todo caso cairia
 * em "bloqueado". Só a API de lembretes é trocada; o resto do `fetch` segue.
 */
function install(state: RemindersCaseState): void {
  const active = state === 'active' || state === 'paused' || state === 'quiet-hours'
  const subscription = {
    endpoint: 'https://push.test/1',
    options: { applicationServerKey: KEY.buffer },
    toJSON: () => ({ keys: { p256dh: 'p256dh', auth: 'auth' } }),
    unsubscribe: async () => true,
  }
  const registration = {
    active: {},
    pushManager: {
      getSubscription: async () => (active ? subscription : null),
      subscribe: async () => subscription,
    },
  }
  define(navigator, 'serviceWorker', { getRegistration: async () => registration })
  define(window, 'Notification', {
    permission: state === 'denied' || state === 'denied-ios' ? 'denied' : 'default',
    requestPermission: async () => 'granted',
  })
  if (state === 'ios-install' || state === 'denied-ios') define(navigator, 'userAgent', IPHONE)
  if (state === 'denied-ios') define(navigator, 'standalone', true)
  if (state === 'unsupported') Reflect.deleteProperty(window, 'PushManager')
  if (active)
    window.localStorage.setItem(
      REMINDER_DEVICE_KEY,
      JSON.stringify({
        accountId: SCOPE.accountId,
        deviceId: THIS_ID,
        sessionId: SCOPE.sessionId,
        endpoint: 'https://push.test/1',
        renewedOn: '2026-12-11',
      }),
    )
  else window.localStorage.removeItem(REMINDER_DEVICE_KEY)

  const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString()
  const device = (id: string, platform: string, days: number) => ({
    id,
    platform,
    created_at: daysAgo(30),
    last_opened_at: daysAgo(days),
  })
  const reminders = {
    available: true,
    public_key: 'BAEC',
    reminder_hour: 19,
    blocked_by: { paused: 'paused', 'quiet-hours': 'quiet_hours' }[state as string] ?? null,
    show_offer: false,
    devices: active
      ? [device(THIS_ID, 'ios', 0), device('7b0c8c0e-3c59-4d0e-9a55-0d8a4f5f2a22', 'macos', 3)]
      : [],
  }
  const network = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    // Só o caso "erro ao ativar" toca no botão, e o servidor recusa.
    if (String(input).endsWith('/me/reminders/devices')) return new Response('', { status: 500 })
    if (!String(input).endsWith('/me/reminders')) return network(input, init)
    if (state === 'loading') return new Promise<Response>(() => undefined)
    if (state === 'offline') throw new TypeError('offline')
    return state === 'load-failed' ? new Response('', { status: 503 }) : Response.json(reminders)
  }
  setSessionContext({ scope: SCOPE, csrfToken: 'csrf-galeria' })
}

/** A seção de lembretes em cada estado. O `enable-failed` espera o toque do spec em `reminders-enable`. */
export function RemindersCase({ state }: { state: RemindersCaseState }) {
  // No inicializador: a seção lê o suporte do navegador já no primeiro desenho.
  useState(() => install(state))
  return <RemindersSection scope={SCOPE} />
}
