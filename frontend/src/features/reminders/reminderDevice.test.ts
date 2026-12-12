import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import { REMINDER_DEVICE_KEY } from '../../shared/storage/deviceMarks'
import type { SessionScope } from '../../shared/types/account'
import { base64url, fakePushBrowser, keyBytes } from '../../test/fakePushBrowser'
import contract from './contract.fixture.json'
import { reminderSyncSettled, SETTLE_LIMIT_MS } from './deviceQueue'
import {
  disableThisDevice,
  enableReminders,
  findThisDevice,
  forgetThisDevice,
  readReminderDevice,
} from './reminderDevice'
import type { RemindersRead } from './remindersApi'

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const ID = '7b0c8c0e-3c59-4d0e-9a55-0d8a4f5f2a11'

// `0xfb` e `0xff` exigem `-` e `_` no base64url.
const NEW_KEY = base64url(keyBytes(0xfb))
const OLD_KEY_BYTES = keyBytes(0xff)

let browser: ReturnType<typeof fakePushBrowser>
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>

function sentEndpoints(): unknown[] {
  return fetcher.mock.calls.map(
    ([, init]) => (JSON.parse(String(init?.body)) as { endpoint?: unknown }).endpoint,
  )
}
function refusal(status: number, code: string) {
  return Response.json({ detail: 'x', code }, { status })
}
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

beforeEach(() => {
  browser = fakePushBrowser()
  fetcher = vi.fn<typeof fetch>(async () => Response.json({ id: ID }))
  vi.stubGlobal('fetch', fetcher)
  setSessionContext({ scope, csrfToken: 'csrf' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setSessionContext({ scope: null, csrfToken: null })
})

describe('enableReminders', () => {
  it('inscreve o navegador, ativa na API e guarda o registro com o dia de São Paulo', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-12T01:30:00Z'), toFake: ['Date'] })
    await expect(enableReminders(scope, NEW_KEY)).resolves.toBe('enabled')

    expect(browser.subscribe).toHaveBeenCalledExactlyOnceWith({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(0xfb),
    })
    const [url, init] = fetcher.mock.calls[0]
    expect(url).toBe('/api/me/reminders/devices')
    expect(JSON.parse(String(init?.body))).toEqual({
      endpoint: 'https://push.test/1',
      p256dh: 'p256dh',
      auth: 'auth',
      platform: 'android',
    })
    expect(readReminderDevice()).toEqual({
      accountId: scope.accountId,
      deviceId: ID,
      sessionId: scope.sessionId,
      endpoint: 'https://push.test/1',
      renewedOn: '2026-12-11',
    })
  })

  it('pede a permissão ainda dentro do toque, antes de qualquer espera', async () => {
    const pending = enableReminders(scope, NEW_KEY)
    expect(browser.requestPermission).toHaveBeenCalledOnce()
    expect(browser.getRegistration).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
    await pending
  })

  it('com a chave do servidor ilegível, falha sem pedir permissão', async () => {
    await expect(enableReminders(scope, 'não é base64')).rejects.toThrow()
    expect(browser.requestPermission).not.toHaveBeenCalled()
  })

  it.each(['denied', 'default'] as const)('com a permissão %s não inscreve', async (permission) => {
    browser.requestPermission.mockResolvedValue(permission)
    await expect(enableReminders(scope, NEW_KEY)).resolves.toBe('denied')
    expect(browser.subscribe).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('sem service worker ativo não há suporte', async () => {
    browser.registration.active = null
    await expect(enableReminders(scope, NEW_KEY)).resolves.toBe('unsupported')
    browser.getRegistration.mockResolvedValue(undefined)
    await expect(enableReminders(scope, NEW_KEY)).resolves.toBe('unsupported')
    expect(browser.subscribe).not.toHaveBeenCalled()
  })

  it.each([
    ['mudou', OLD_KEY_BYTES.buffer],
    ['tem outro tamanho', new Uint8Array(3).buffer],
    ['não é conhecida', null],
  ])('refaz a inscrição quando a chave do servidor %s', async (_name, key) => {
    browser.subscribedWith(key)
    await enableReminders(scope, NEW_KEY)
    expect(browser.unsubscribe).toHaveBeenCalledOnce()
    expect(browser.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ userVisibleOnly: true }),
    )
    expect(sentEndpoints()).toEqual(['https://push.test/2'])
  })

  it.each([
    [401, 'authentication_required'],
    [409, 'session_changed'],
    [422, 'invalid'],
    [429, 'auth_rate_limited'],
  ])('com a recusa %i cancela a inscrição e não guarda nada', async (status, code) => {
    saveDevice()
    fetcher.mockResolvedValue(refusal(status, code))
    await expect(enableReminders(scope, NEW_KEY)).rejects.toMatchObject({ status })
    expect(browser.subscribed).toBe(false)
    expect(readReminderDevice()).toBeNull()
  })

  it.each([
    ['a rede cai', () => Promise.reject(new TypeError('offline'))],
    ['o servidor responde 503', async () => refusal(503, 'push_unavailable')],
    ['o corpo chega ilegível', async () => new Response('<html>')],
    ['o corpo chega sem id', async () => Response.json({})],
  ])(
    'quando %s, mantém a inscrição e o registro anterior, e repete com o mesmo endpoint',
    async (_name, lost) => {
      const before = saveDevice({ deviceId: 'anterior', endpoint: 'https://push.test/0' })
      fetcher.mockImplementationOnce(lost)
      await expect(enableReminders(scope, NEW_KEY)).rejects.toThrow()
      expect(browser.subscribed).toBe(true)
      expect(readReminderDevice()).toEqual(before)

      await expect(enableReminders(scope, NEW_KEY)).resolves.toBe('enabled')
      expect(sentEndpoints()).toEqual(['https://push.test/1', 'https://push.test/1'])
      expect(browser.unsubscribe).not.toHaveBeenCalled()
      expect(readReminderDevice()).toMatchObject({ deviceId: ID, endpoint: 'https://push.test/1' })
    },
  )

  it('sem onde guardar o registro, cancela a inscrição em vez de ficar ligado sem controle', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('cheio', 'QuotaExceededError')
    })
    await expect(enableReminders(scope, NEW_KEY)).rejects.toThrow('cheio')
    expect(browser.subscribed).toBe(false)
  })
})

describe('disableThisDevice', () => {
  beforeEach(() => {
    browser.subscribedWith(keyBytes(0xfb).buffer)
    fetcher.mockImplementation(async () => new Response(null, { status: 204 }))
  })

  it('desliga na API, no navegador e no registro local', async () => {
    saveDevice()
    await disableThisDevice(scope)
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `/api/me/reminders/devices/${ID}`,
      expect.objectContaining({ method: 'DELETE' }),
    )
    expect(browser.subscribed).toBe(false)
    expect(readReminderDevice()).toBeNull()
  })

  it('já desligado na API conta como sucesso', async () => {
    saveDevice()
    fetcher.mockResolvedValue(refusal(404, 'device_not_found'))
    await expect(disableThisDevice(scope)).resolves.toBeUndefined()
    expect(browser.subscribed).toBe(false)
    expect(readReminderDevice()).toBeNull()
  })

  it.each([
    ['sem rede', () => Promise.reject(new TypeError('offline'))],
    ['com 500', async () => refusal(500, 'x')],
  ])('%s, avisa a falha e mantém tudo ligado', async (_name, failure) => {
    const device = saveDevice()
    fetcher.mockImplementation(failure)
    await expect(disableThisDevice(scope)).rejects.toMatchObject({ name: 'ApiError' })
    expect(browser.subscribed).toBe(true)
    expect(readReminderDevice()).toEqual(device)
  })

  it('com o registro de outra conta, não chama a API', async () => {
    saveDevice({ accountId: '99999999-9999-4999-8999-999999999999' })
    await disableThisDevice(scope)
    expect(fetcher).not.toHaveBeenCalled()
    expect(browser.subscribed).toBe(false)
    expect(readReminderDevice()).toBeNull()
  })

  it('com o armazenamento bloqueado, ainda cancela no navegador', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('bloqueado', 'SecurityError')
    })
    await expect(disableThisDevice(scope)).resolves.toBeUndefined()
    expect(browser.subscribed).toBe(false)
  })
})

describe('readReminderDevice', () => {
  it('sem registro lê null', () => {
    expect(readReminderDevice()).toBeNull()
  })

  it.each(['{', 'null', '7', '[]', '{}'])('com o valor estragado %s lê null', (raw) => {
    localStorage.setItem(REMINDER_DEVICE_KEY, raw)
    expect(readReminderDevice()).toBeNull()
  })

  it.each(['accountId', 'deviceId', 'sessionId', 'endpoint', 'renewedOn'])(
    'com %s de outro tipo lê null',
    (name) => {
      saveDevice({ [name]: 7 })
      expect(readReminderDevice()).toBeNull()
    },
  )

  it('com o armazenamento bloqueado lê null', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('bloqueado', 'SecurityError')
    })
    expect(readReminderDevice()).toBeNull()
  })
})

describe('findThisDevice', () => {
  const reminders = { ...contract, public_key: NEW_KEY } as RemindersRead & { public_key: string }

  it('reconhece este aparelho quando registro, servidor e navegador concordam', async () => {
    saveDevice()
    browser.subscribedWith(keyBytes(0xfb).buffer)
    await expect(findThisDevice(scope, reminders)).resolves.toEqual({ id: ID, active: true })
  })

  it.each([
    ['sem inscrição no navegador', () => undefined],
    ['com a chave antiga', () => browser.subscribedWith(OLD_KEY_BYTES.buffer)],
    ['sem registro do service worker', () => browser.getRegistration.mockResolvedValue(undefined)],
    [
      'com o navegador recusando a leitura',
      () => browser.getRegistration.mockRejectedValue(new DOMException('x', 'SecurityError')),
    ],
  ])('%s, o aparelho existe mas não está ativo', async (_name, arrange) => {
    saveDevice()
    arrange()
    await expect(findThisDevice(scope, reminders)).resolves.toEqual({ id: ID, active: false })
  })

  it.each([
    ['sem registro local', () => undefined],
    ['com registro de outra conta', () => saveDevice({ accountId: 'outra' })],
    ['fora da lista do servidor', () => saveDevice({ deviceId: 'outro' })],
  ])('%s, não há este aparelho', async (_name, arrange) => {
    browser.subscribedWith(keyBytes(0xfb).buffer)
    arrange()
    await expect(findThisDevice(scope, reminders)).resolves.toBeNull()
  })
})

describe('forgetThisDevice', () => {
  it('cancela no navegador e limpa o registro, sem a API', async () => {
    saveDevice()
    browser.subscribedWith(keyBytes(0xfb).buffer)
    await forgetThisDevice(ID)
    expect(browser.subscribed).toBe(false)
    expect(readReminderDevice()).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('espera a vez e não desfaz uma ativação mais nova', async () => {
    let answer!: (response: Response) => void
    fetcher.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const enabling = enableReminders(scope, NEW_KEY)
    await vi.waitFor(() => expect(answer).toBeDefined())
    const forgetting = forgetThisDevice('aparelho-antigo')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(browser.unsubscribe).not.toHaveBeenCalled()
    answer(Response.json({ id: ID }))
    await Promise.all([enabling, forgetting])
    expect(browser.subscribed).toBe(true)
    expect(readReminderDevice()).toMatchObject({ deviceId: ID })
  })
})

it('findThisDevice não espera para sempre um navegador que não responde', async () => {
  vi.useFakeTimers()
  saveDevice()
  browser.getRegistration.mockReturnValue(new Promise(() => undefined))
  const found = findThisDevice(scope, {
    ...contract,
    public_key: NEW_KEY,
  } as RemindersRead & { public_key: string })
  await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS)
  await expect(found).resolves.toEqual({ id: ID, active: false })
})

it('reminderSyncSettled espera a operação em andamento, mesmo que ela falhe', async () => {
  let fail!: (error: Error) => void
  fetcher.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)))
  const enabling = enableReminders(scope, NEW_KEY).catch(() => undefined)
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
  let settled = false
  const waiting = reminderSyncSettled().then(() => (settled = true))
  await Promise.resolve()
  expect(settled).toBe(false)
  fail(new TypeError('offline'))
  await Promise.all([enabling, waiting])
  expect(settled).toBe(true)
})
