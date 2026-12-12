import { act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import { REMINDER_DEVICE_KEY } from '../../shared/storage/deviceMarks'
import type { SessionScope } from '../../shared/types/account'
import { base64url, fakePushBrowser, keyBytes } from '../../test/fakePushBrowser'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { reminderSyncSettled } from './deviceQueue'
import { enableReminders, readReminderDevice } from './reminderDevice'
import { ReminderDeviceSync } from './ReminderDeviceSync'

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const ID = '7b0c8c0e-3c59-4d0e-9a55-0d8a4f5f2a11'
const KEY = keyBytes(0xfb)
const PATCH = `PATCH /api/me/reminders/devices/${ID}`
const DELETE = `DELETE /api/me/reminders/devices/${ID}`
const ACTIVATE = 'POST /api/me/reminders/devices'

let browser: ReturnType<typeof fakePushBrowser>
const noContent = () => new Response(null, { status: 204 })
const offline: Route = () => Promise.reject(new TypeError('offline'))

function saveDevice(change: object = {}) {
  const device = {
    accountId: scope.accountId,
    deviceId: ID,
    sessionId: scope.sessionId,
    endpoint: 'https://push.test/1',
    renewedOn: '2026-12-11',
    ...change,
  }
  localStorage.setItem(REMINDER_DEVICE_KEY, JSON.stringify(device))
  return device
}

async function open(strict = false) {
  const view = renderWithI18n(<ReminderDeviceSync scope={scope} />, { strict })
  await act(() => reminderSyncSettled())
  return view
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-11T15:00:00Z'), toFake: ['Date'] })
  browser = fakePushBrowser()
  setSessionContext({ scope, csrfToken: 'csrf' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setSessionContext({ scope: null, csrfToken: null })
})

describe('ReminderDeviceSync', () => {
  it('sem registro e sem inscrição, não chama nada nem desenha nada', async () => {
    const fetcher = routeFetch({})
    const { container } = await open()
    expect(fetcher).not.toHaveBeenCalled()
    expect(browser.unsubscribe).not.toHaveBeenCalled()
    expect(container).toBeEmptyDOMElement()
  })

  it('sem registro, mas com inscrição viva, cancela no navegador sem chamar a API', async () => {
    browser.subscribedWith(KEY.buffer)
    const fetcher = routeFetch({})
    await open()
    expect(browser.subscribed).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('não cancela a ativação em andamento nesta aba', async () => {
    let answer!: () => void
    routeFetch({
      [ACTIVATE]: () =>
        new Promise<Response>((resolve) => (answer = () => resolve(Response.json({ id: ID })))),
    })
    const enabling = enableReminders(scope, base64url(KEY))
    await vi.waitFor(() => expect(answer).toBeDefined())
    renderWithI18n(<ReminderDeviceSync scope={scope} />)
    // Tempo de sobra para uma sincronização apressada achar a inscrição sem registro.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(browser.subscribed).toBe(true)

    answer()
    await expect(enabling).resolves.toBe('enabled')
    await act(() => reminderSyncSettled())
    expect(browser.subscribed).toBe(true)
    expect(readReminderDevice()).toMatchObject({ deviceId: ID })
  })

  it('renovado hoje, na mesma sessão e inscrição, não chama nada', async () => {
    const device = saveDevice()
    browser.subscribedWith(KEY.buffer)
    const fetcher = routeFetch({})
    await open()
    expect(fetcher).not.toHaveBeenCalled()
    expect(browser.subscribed).toBe(true)
    expect(readReminderDevice()).toEqual(device)
  })

  it.each([
    ['em outro dia', { renewedOn: '2026-12-10' }],
    ['em outra sessão', { sessionId: 'sessao-antiga' }],
    ['com a inscrição trocada', { endpoint: 'https://push.test/0' }],
  ])('%s, renova uma vez e atualiza o registro', async (_name, change) => {
    saveDevice(change)
    browser.subscribedWith(KEY.buffer)
    const fetcher = routeFetch({ [PATCH]: noContent })
    await open()
    expect(requestsTo(fetcher, PATCH).map(jsonBody)).toEqual([
      { endpoint: 'https://push.test/1', p256dh: 'p256dh', auth: 'auth' },
    ])
    expect(readReminderDevice()).toEqual({
      accountId: scope.accountId,
      deviceId: ID,
      sessionId: scope.sessionId,
      endpoint: 'https://push.test/1',
      renewedOn: '2026-12-11',
    })
  })

  describe('ao voltar à aba', () => {
    async function returnTo(state: DocumentVisibilityState) {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
        await reminderSyncSettled()
      })
    }
    afterEach(() => vi.restoreAllMocks())

    it('em outro dia, renova uma vez; no mesmo dia ou ao sair da aba, não', async () => {
      saveDevice()
      browser.subscribedWith(KEY.buffer)
      const fetcher = routeFetch({ [PATCH]: noContent })
      await open()
      await returnTo('visible')
      expect(requestsTo(fetcher, PATCH)).toHaveLength(0)

      vi.setSystemTime(new Date('2026-12-14T15:00:00Z'))
      await returnTo('hidden')
      expect(requestsTo(fetcher, PATCH)).toHaveLength(0)
      await returnTo('visible')
      await returnTo('visible')
      expect(requestsTo(fetcher, PATCH)).toHaveLength(1)
      expect(readReminderDevice()).toMatchObject({ renewedOn: '2026-12-14' })
    })

    it('depois de desmontar, não faz nada', async () => {
      saveDevice()
      browser.subscribedWith(KEY.buffer)
      const fetcher = routeFetch({ [PATCH]: noContent })
      const view = await open()
      view.unmount()
      vi.setSystemTime(new Date('2026-12-14T15:00:00Z'))
      await returnTo('visible')
      expect(requestsTo(fetcher, PATCH)).toHaveLength(0)
    })
  })

  it('StrictMode não duplica a renovação, nem quando ela falha', async () => {
    saveDevice({ renewedOn: '2026-12-10' })
    browser.subscribedWith(KEY.buffer)
    const fetcher = routeFetch({ [PATCH]: offline })
    await open(true)
    expect(requestsTo(fetcher, PATCH)).toHaveLength(1)
  })

  it('404: cancela no navegador, limpa o registro e não ativa de novo', async () => {
    saveDevice({ renewedOn: '2026-12-10' })
    browser.subscribedWith(KEY.buffer)
    const fetcher = routeFetch({
      [PATCH]: () => Response.json({ detail: 'x', code: 'device_not_found' }, { status: 404 }),
    })
    await open()
    expect(browser.subscribed).toBe(false)
    expect(readReminderDevice()).toBeNull()
    expect(requestsTo(fetcher, ACTIVATE)).toHaveLength(0)
    expect(browser.requestPermission).not.toHaveBeenCalled()
  })

  it('inscrição sumiu do navegador: apaga na API e limpa o registro', async () => {
    saveDevice()
    const fetcher = routeFetch({ [DELETE]: noContent })
    await open()
    expect(requestsTo(fetcher, DELETE)).toHaveLength(1)
    expect(readReminderDevice()).toBeNull()
  })

  it('registro de outra conta: cancela no navegador e limpa, sem chamar a API', async () => {
    saveDevice({ accountId: 'outra-conta' })
    browser.subscribedWith(KEY.buffer)
    const fetcher = routeFetch({})
    await open()
    expect(browser.subscribed).toBe(false)
    expect(readReminderDevice()).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    ['sem rede', offline],
    ['com 503', () => new Response('', { status: 503 })],
  ])('%s, mantém tudo e tenta na próxima abertura', async (_name, failure) => {
    const device = saveDevice({ renewedOn: '2026-12-10' })
    browser.subscribedWith(KEY.buffer)
    const fetcher = routeFetch({
      [PATCH]: (init, call) => (call === 1 ? failure(init, call) : noContent()),
    })
    const view = await open()
    expect(browser.subscribed).toBe(true)
    expect(readReminderDevice()).toEqual(device)

    view.unmount()
    await open()
    expect(requestsTo(fetcher, PATCH)).toHaveLength(2)
    expect(readReminderDevice()).toMatchObject({ renewedOn: '2026-12-11' })
  })

  it('inscrição sumiu e o DELETE falhou: mantém o registro para tentar depois', async () => {
    const device = saveDevice()
    routeFetch({ [DELETE]: offline })
    await open()
    expect(readReminderDevice()).toEqual(device)
  })

  it('navegador sem service worker não quebra nem apaga o registro', async () => {
    const device = saveDevice()
    vi.stubGlobal('navigator', { language: 'pt-BR', onLine: true })
    const fetcher = routeFetch({})
    await open()
    expect(fetcher).not.toHaveBeenCalled()
    expect(readReminderDevice()).toEqual(device)
  })
})
