import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import contract from './contract.fixture.json'
import {
  activateDevice,
  fetchReminders,
  removeDevice,
  renewDevice,
  sendTestReminder,
  updateReminders,
} from './remindersApi'

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const ID = contract.devices[0].id
const keys = { endpoint: 'https://push.test/a', p256dh: 'p', auth: 'a' }

function answer(response: Response) {
  const fetcher = vi.fn().mockResolvedValue(response)
  vi.stubGlobal('fetch', fetcher)
  return () => {
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit]
    return { url, method: init.method, body: JSON.parse(String(init.body)) as unknown }
  }
}
const noContent = () => new Response(null, { status: 204 })

beforeEach(() => setSessionContext({ scope, csrfToken: 'csrf' }))
afterEach(() => {
  vi.unstubAllGlobals()
  setSessionContext({ scope: null, csrfToken: null })
})

describe('leitura', () => {
  it('decodifica o contrato congelado', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(contract)))
    await expect(fetchReminders(scope)).resolves.toEqual(contract)
    expect(fetch).toHaveBeenCalledWith('/api/me/reminders', expect.anything())
  })

  it('aceita o servidor sem chaves', async () => {
    const off = { ...contract, available: false, public_key: null, show_offer: false, devices: [] }
    answer(Response.json(off))
    await expect(fetchReminders(scope)).resolves.toEqual(off)
  })

  it.each(['paused', 'quiet_hours'])('aceita o bloqueio %s', async (blocked_by) => {
    answer(Response.json({ ...contract, blocked_by }))
    await expect(fetchReminders(scope)).resolves.toMatchObject({ blocked_by })
  })

  it.each<[string, unknown]>([
    ['corpo nulo', null],
    ['lista', []],
    ...Object.keys(contract).map((name): [string, unknown] => [
      `sem ${name}`,
      Object.fromEntries(Object.entries(contract).filter(([key]) => key !== name)),
    ]),
    ['available de texto', { ...contract, available: 'true' }],
    ['show_offer numérico', { ...contract, show_offer: 1 }],
    ['chave vazia', { ...contract, public_key: '' }],
    ['disponível sem chave', { ...contract, public_key: null }],
    ['indisponível com chave', { ...contract, available: false }],
    ['hora 5', { ...contract, reminder_hour: 5 }],
    ['hora 23', { ...contract, reminder_hour: 23 }],
    ['hora quebrada', { ...contract, reminder_hour: 19.5 }],
    ['bloqueio desconhecido', { ...contract, blocked_by: 'other' }],
    ['aparelho nulo', { ...contract, devices: [null] }],
    ['aparelho sem id', { ...contract, devices: [{ ...contract.devices[0], id: '' }] }],
    ['plataforma nova', { ...contract, devices: [{ ...contract.devices[0], platform: 'tv' }] }],
    ['data inválida', { ...contract, devices: [{ ...contract.devices[0], created_at: 'ontem' }] }],
    ['abertura nula', { ...contract, devices: [{ ...contract.devices[0], last_opened_at: null }] }],
  ])('recusa %s como erro de formato', async (_name, body) => {
    answer(Response.json(body))
    await expect(fetchReminders(scope)).rejects.toMatchObject({ name: 'ApiError', kind: 'format' })
  })
})

describe('mudanças', () => {
  it('muda o horário e devolve o estado novo', async () => {
    const sent = answer(Response.json({ ...contract, reminder_hour: 20 }))
    await expect(updateReminders(scope, { reminder_hour: 20 })).resolves.toMatchObject({
      reminder_hour: 20,
    })
    expect(sent()).toEqual({
      url: '/api/me/reminders',
      method: 'PATCH',
      body: { reminder_hour: 20 },
    })
  })

  it('ativa o aparelho e devolve o id', async () => {
    const sent = answer(Response.json({ id: ID }))
    await expect(activateDevice(scope, { ...keys, platform: 'ios' })).resolves.toBe(ID)
    expect(sent()).toEqual({
      url: '/api/me/reminders/devices',
      method: 'POST',
      body: { ...keys, platform: 'ios' },
    })
  })

  it.each([null, {}, { id: 7 }, { id: '' }])('recusa a ativação sem id: %j', async (body) => {
    answer(Response.json(body))
    await expect(activateDevice(scope, { ...keys, platform: 'ios' })).rejects.toMatchObject({
      kind: 'format',
    })
  })

  it('renova, desliga e testa pelo id, com resposta 204', async () => {
    let sent = answer(noContent())
    await expect(renewDevice(scope, ID, keys)).resolves.toBeUndefined()
    expect(sent()).toEqual({
      url: `/api/me/reminders/devices/${ID}`,
      method: 'PATCH',
      body: keys,
    })

    sent = answer(noContent())
    await expect(removeDevice(scope, ID)).resolves.toBeUndefined()
    expect(sent()).toMatchObject({ url: `/api/me/reminders/devices/${ID}`, method: 'DELETE' })

    sent = answer(noContent())
    await expect(sendTestReminder(scope, ID)).resolves.toBeUndefined()
    expect(sent()).toEqual({
      url: `/api/me/reminders/devices/${ID}/test`,
      method: 'POST',
      body: {},
    })
  })

  it('não envia nada se a sessão já é outra', async () => {
    vi.stubGlobal('fetch', vi.fn())
    const other = { ...scope, sessionId: '33333333-3333-4333-8333-333333333333' }
    for (const call of [
      () => fetchReminders(other),
      () => updateReminders(other, { offer_dismissed: true }),
      () => activateDevice(other, { ...keys, platform: 'ios' }),
      () => renewDevice(other, ID, keys),
      () => removeDevice(other, ID),
      () => sendTestReminder(other, ID),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'session_changed' })
    expect(fetch).not.toHaveBeenCalled()
  })
})
