import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import { REMINDER_DEVICE_KEY } from '../../shared/storage/deviceMarks'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import { base64url, fakePushBrowser, keyBytes } from '../../test/fakePushBrowser'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { OPERATION_LIMIT_MS, SETTLE_LIMIT_MS } from './deviceQueue'
import type { ReminderDeviceRead, RemindersRead } from './remindersApi'
import { RemindersSection, type RemindersSectionProps } from './RemindersSection'

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const THIS_ID = '7b0c8c0e-3c59-4d0e-9a55-0d8a4f5f2a11'
const MAC_ID = '7b0c8c0e-3c59-4d0e-9a55-0d8a4f5f2a22'
const KEY = keyBytes(0xfb)
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Safari/604.1'

const thisDevice: ReminderDeviceRead = {
  id: THIS_ID,
  platform: 'android',
  created_at: '2026-12-01T12:00:00Z',
  last_opened_at: '2026-12-11T12:00:00Z',
}
const mac: ReminderDeviceRead = {
  id: MAC_ID,
  platform: 'macos',
  created_at: '2026-12-01T12:00:00Z',
  // 23h de 08/12 em São Paulo: 3 dias civis antes, e não 2.
  last_opened_at: '2026-12-09T02:00:00Z',
}

const HOUR_LABEL = 'Hora do aviso (horário de Brasília)'
const GET = 'GET /api/me/reminders'
const PATCH = 'PATCH /api/me/reminders'
const ACTIVATE = 'POST /api/me/reminders/devices'
const REMOVE_THIS = `DELETE /api/me/reminders/devices/${THIS_ID}`
const REMOVE_MAC = `DELETE /api/me/reminders/devices/${MAC_ID}`
const TEST = `POST /api/me/reminders/devices/${THIS_ID}/test`

let browser: ReturnType<typeof fakePushBrowser>
/** O que o servidor guarda; as rotas de escrita mudam isto, como a API faria. */
let server: RemindersRead

function refuse(status: number, code = 'x'): Route {
  return () => Response.json({ detail: 'x', code }, { status })
}
const offline: Route = () => Promise.reject(new TypeError('offline'))
const noContent = () => new Response(null, { status: 204 })

function routes(changes: Record<string, Route> = {}) {
  return routeFetch({
    [GET]: () => Response.json(server),
    [PATCH]: (init) => {
      server = { ...server, ...(jsonBody(init!) as Partial<RemindersRead>) }
      return Response.json(server)
    },
    [ACTIVATE]: () => {
      server = { ...server, devices: [thisDevice, ...server.devices] }
      return Response.json({ id: THIS_ID })
    },
    [REMOVE_THIS]: () => {
      server = { ...server, devices: server.devices.filter(({ id }) => id !== THIS_ID) }
      return noContent()
    },
    [REMOVE_MAC]: () => {
      server = { ...server, devices: server.devices.filter(({ id }) => id !== MAC_ID) }
      return noContent()
    },
    [TEST]: noContent,
    ...changes,
  })
}

/** Este aparelho já ativo no servidor, no navegador e no registro local. */
function alreadyActive(key: ArrayBuffer = KEY.buffer, devices = [thisDevice, mac]) {
  browser.subscribedWith(key)
  localStorage.setItem(
    REMINDER_DEVICE_KEY,
    JSON.stringify({
      accountId: scope.accountId,
      deviceId: THIS_ID,
      sessionId: scope.sessionId,
      endpoint: 'https://push.test/1',
      renewedOn: '2026-12-11',
    }),
  )
  server = { ...server, devices }
}

function show(props: Partial<RemindersSectionProps> = {}, locale: 'pt-BR' | 'en' = 'pt-BR') {
  return renderWithI18n(<RemindersSection scope={scope} {...props} />, { locale })
}
const enableButton = () => screen.findByRole('button', { name: 'Ativar neste aparelho' })
const activeLine = () => screen.findByText(/^Ativo neste aparelho/)
const hourSelect = () => screen.getByLabelText<HTMLSelectElement>(HOUR_LABEL)
const hourStatus = () => screen.getByTestId('reminders-hour-status')
const panelStatus = () => screen.getByTestId('reminders-status')
/** O meio-dia de 11/12 em São Paulo é o relógio padrão; estes testes escolhem outro. */
const clockAt = (iso: string) => vi.setSystemTime(new Date(iso))
async function chooseHour(value: string) {
  await act(async () => {
    fireEvent.change(hourSelect(), { target: { value } })
  })
}
async function click(button: HTMLElement) {
  await act(async () => {
    fireEvent.click(button)
  })
}
async function noViolations(container: HTMLElement) {
  expect((await axe.run(container)).violations).toEqual([])
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-11T15:00:00Z'), toFake: ['Date'] })
  browser = fakePushBrowser()
  server = {
    available: true,
    public_key: base64url(KEY),
    reminder_hour: 19,
    blocked_by: null,
    show_offer: true,
    devices: [],
  }
  setSessionContext({ scope, csrfToken: 'csrf' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setSessionContext({ scope: null, csrfToken: null })
})

describe('estados', () => {
  it('carregando anuncia a espera', async () => {
    routes({ [GET]: () => new Promise<Response>(() => undefined) })
    const { container } = show()
    expect(screen.getByRole('heading', { level: 2, name: 'Lembretes' })).toBeVisible()
    expect(screen.getByText('Carregando seus lembretes…')).toBeInTheDocument()
    await noViolations(container)
  })

  it('sem chaves no servidor, nada aparece', async () => {
    server = { ...server, available: false, public_key: null, show_offer: false }
    routes()
    show()
    await waitFor(() => expect(screen.queryByTestId('reminders-section')).toBeNull())
  })

  it('desligado mostra só o convite, sem pedir permissão', async () => {
    routes()
    const { container } = show()
    expect(await enableButton()).toBeEnabled()
    expect(
      screen.getByText('A Kairya avisa uma vez por dia, só se houver algo pendente.'),
    ).toBeVisible()
    expect(screen.queryByLabelText(HOUR_LABEL)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Enviar um teste' })).toBeNull()
    expect(browser.requestPermission).not.toHaveBeenCalled()
    await noViolations(container)
  })

  it('ativo mostra horário, aparelhos e teste', async () => {
    alreadyActive()
    routes()
    const { container } = show()
    expect(await activeLine()).toBeVisible()
    expect(hourSelect()).toHaveValue('19')
    expect(within(hourSelect()).getAllByRole('option')).toHaveLength(17)
    expect(within(hourSelect()).getAllByRole('option')[0]).toHaveTextContent('06:00')
    expect(hourSelect()).toHaveAccessibleDescription(
      'Na tela bloqueada aparece só o tipo de pendência e a quantidade, sem nomes.',
    )
    expect(
      within(screen.getByRole('list', { name: 'Aparelhos' }))
        .getAllByRole('listitem')
        .map((item) => item.firstElementChild?.textContent),
    ).toEqual(['Android, aberto hoje (este)', 'Mac, aberto há 3 dias'])
    expect(
      screen.getByRole('button', { name: 'Desligar Android, aberto hoje (este)' }),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Enviar um teste' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Ativar neste aparelho' })).toBeNull()
    await noViolations(container)
  })

  it('traduz para o inglês e escreve "ontem" por extenso', async () => {
    alreadyActive(KEY.buffer, [{ ...thisDevice, last_opened_at: '2026-12-10T12:00:00Z' }])
    routes()
    show({}, 'en')
    expect(await screen.findByText('On for this device.')).toBeVisible()
    expect(screen.getByText('Android, opened yesterday (this one)')).toBeVisible()
  })

  it('com o relógio do aparelho atrasado, ainda diz "hoje"', async () => {
    alreadyActive(KEY.buffer, [{ ...thisDevice, last_opened_at: '2026-12-13T12:00:00Z' }])
    routes()
    show()
    expect(await screen.findByText('Android, aberto hoje (este)')).toBeVisible()
  })

  it('só com outro aparelho ativo, mostra a lista e o convite, sem o teste', async () => {
    server = { ...server, devices: [mac] }
    routes()
    show()
    expect(await enableButton()).toBeVisible()
    expect(screen.getByText('Mac, aberto há 3 dias')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Enviar um teste' })).toBeNull()
  })

  it('inscrição com a chave antiga aparece como desligada', async () => {
    alreadyActive(keyBytes(1).buffer)
    routes()
    show()
    expect(await enableButton()).toBeVisible()
    expect(screen.queryByText(/\(este\)/)).toBeNull()
    expect(screen.getByText('Mac, aberto há 3 dias')).toBeVisible()
  })

  it('iPhone fora da Tela de Início mostra três passos no lugar do botão', async () => {
    browser = fakePushBrowser({ userAgent: IPHONE })
    routes()
    const { container } = show()
    const steps = await screen.findByTestId('reminders-ios-steps')
    expect(within(steps).getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText(/iOS 16\.4/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Ativar neste aparelho' })).toBeNull()
    await noViolations(container)
  })

  it('permissão negada explica onde liberar, e o botão volta quando o aluno libera', async () => {
    browser.notification.permission = 'denied'
    routes()
    const { container } = show()
    expect(await screen.findByText(/configurações do navegador/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Ativar neste aparelho' })).toBeNull()
    await noViolations(container)

    browser.notification.permission = 'granted'
    fireEvent.focus(window)
    expect(await enableButton()).toBeVisible()
  })

  it('no iPhone com o app instalado, a permissão negada aponta os Ajustes do sistema', async () => {
    browser = fakePushBrowser({ userAgent: IPHONE, standalone: true })
    browser.notification.permission = 'denied'
    routes()
    const { container } = show()
    const help = await screen.findByTestId('reminders-denied')
    expect(help).toHaveTextContent('Ajustes > Notificações > KairyaQuest')
    expect(help).not.toHaveTextContent(/navegador/)
    await noViolations(container)
  })

  it('desligado, diz antes de ativar a hora que vale na conta', async () => {
    server = { ...server, reminder_hour: 8 }
    routes()
    show()
    await enableButton()
    expect(screen.getByText('Chega às 08:00; você pode mudar depois.')).toBeVisible()
  })

  it('desligado, não promete a hora quando há bloqueio', async () => {
    server = { ...server, blocked_by: 'paused' }
    routes()
    show()
    await enableButton()
    expect(screen.queryByText(/^Chega às/)).toBeNull()
  })

  it.each([
    ['paused', 'Ativo neste aparelho, em pausa.'],
    ['quiet_hours', 'Ativo neste aparelho, em silêncio às 19:00.'],
  ] as const)('com bloqueio %s, a linha de ativo não promete envio', async (blocked_by, text) => {
    alreadyActive()
    server = { ...server, blocked_by }
    routes()
    show()
    expect(await activeLine()).toHaveTextContent(text)
  })

  it('com a permissão retirada, não diz que está ativo mesmo com a inscrição viva', async () => {
    alreadyActive()
    browser.notification.permission = 'denied'
    routes()
    show()
    expect(await screen.findByText(/configurações do navegador/)).toBeVisible()
    expect(screen.queryByText('Ativo neste aparelho.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Enviar um teste' })).toBeNull()
  })

  it('navegador sem suporte tem texto próprio', async () => {
    Reflect.deleteProperty(globalThis, 'PushManager')
    routes()
    show()
    expect(await screen.findByText(/Este navegador não recebe avisos/)).toBeVisible()
  })

  it.each([
    ['paused', /Lembretes em pausa: nada será enviado/],
    ['quiet_hours', /Nada será enviado: 19:00 cai na sua janela silenciosa/],
  ] as const)('bloqueio %s avisa que nada será enviado', async (blocked_by, text) => {
    alreadyActive()
    server = { ...server, blocked_by }
    routes()
    const { container } = show()
    expect(await screen.findByText(text)).toBeVisible()
    await noViolations(container)
  })

  it.each([
    [offline, /Sem conexão/],
    [refuse(500), /Não foi possível carregar/],
  ])('falha ao carregar explica e permite tentar de novo', async (failure, text) => {
    routes({ [GET]: (init, call) => (call === 1 ? failure(init, call) : Response.json(server)) })
    const { container } = show()
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    await noViolations(container)
    await click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await enableButton()).toBeVisible()
  })

  it('refreshSignal novo busca de novo, e a pausa aparece sem recarregar', async () => {
    alreadyActive()
    const fetcher = routes()
    const view = show({ refreshSignal: 0 })
    await activeLine()
    server = { ...server, blocked_by: 'paused' }
    view.rerender(<RemindersSection scope={scope} refreshSignal={1} />)
    expect(await screen.findByText(/Lembretes em pausa/)).toBeVisible()
    expect(requestsTo(fetcher, GET)).toHaveLength(2)
  })

  describe('bloqueio que surge ao salvar o formulário', () => {
    const blockNow = (blocked_by: RemindersRead['blocked_by']) => {
      server = { ...server, blocked_by }
    }
    const status = () => screen.getByTestId('reminders-status')
    /** Salva no formulário e espera a releitura chegar à tela. */
    async function saveForm(view: ReturnType<typeof show>, refreshSignal: number) {
      await act(async () => {
        view.rerender(<RemindersSection scope={scope} refreshSignal={refreshSignal} />)
      })
    }

    it.each([
      ['paused', 'Nada será enviado: os lembretes estão em pausa.'],
      ['quiet_hours', 'Nada será enviado: 19:00 cai na sua janela silenciosa.'],
    ] as const)('%s: anuncia, e o anúncio some quando o bloqueio acaba', async (block, text) => {
      alreadyActive()
      routes()
      const view = show({ refreshSignal: 0 })
      await activeLine()
      blockNow(block)
      await saveForm(view, 1)
      expect(status()).toHaveTextContent(text)
      blockNow(null)
      await saveForm(view, 2)
      expect(status()).toHaveTextContent(/^$/)
      expect(screen.queryByTestId('reminders-blocked')).toBeNull()
    })

    it('trocar um bloqueio por outro anuncia o novo', async () => {
      alreadyActive()
      blockNow('quiet_hours')
      routes()
      const view = show({ refreshSignal: 0 })
      await activeLine()
      blockNow('paused')
      await saveForm(view, 1)
      expect(status()).toHaveTextContent(/em pausa/)
    })

    it('não anuncia na primeira carga nem quando o bloqueio já era o mesmo', async () => {
      alreadyActive()
      blockNow('paused')
      routes()
      const view = show({ refreshSignal: 0 })
      expect(await screen.findByTestId('reminders-blocked')).toBeVisible()
      expect(status()).toHaveTextContent(/^$/)
      await saveForm(view, 1)
      expect(status()).toHaveTextContent(/^$/)
    })

    it('já avisado ao trocar o horário, não repete ao salvar o formulário', async () => {
      alreadyActive()
      routes({
        [PATCH]: () => {
          server = { ...server, reminder_hour: 22, blocked_by: 'quiet_hours' }
          return Response.json(server)
        },
      })
      const view = show({ refreshSignal: 0 })
      await activeLine()
      await act(async () => {
        fireEvent.change(hourSelect(), { target: { value: '22' } })
      })
      await saveForm(view, 1)
      expect(hourStatus()).toHaveTextContent(/^Horário salvo: 22:00\. Nada será enviado/)
      expect(status()).toHaveTextContent(/^$/)
    })

    it('sem aparelho ativo não há envio a bloquear, e nada é anunciado', async () => {
      routes()
      const view = show({ refreshSignal: 0 })
      await enableButton()
      blockNow('paused')
      await saveForm(view, 1)
      expect(status()).toHaveTextContent(/^$/)
    })
  })

  it('desmontar com a leitura em voo não quebra', async () => {
    let answer!: (response: Response) => void
    routes({ [GET]: () => new Promise<Response>((resolve) => (answer = resolve)) })
    const view = show()
    await waitFor(() => expect(answer).toBeDefined())
    view.unmount()
    await act(async () => answer(Response.json(server)))
    expect(screen.queryByTestId('reminders-section')).toBeNull()
  })
})

describe('ativar', () => {
  it('dois toques seguidos chamam a API uma vez, e o foco vai para o estado ativo', async () => {
    const fetcher = routes()
    show()
    const button = await enableButton()
    await act(async () => {
      fireEvent.click(button)
      fireEvent.click(button)
    })
    expect(await activeLine()).toHaveFocus()
    expect(requestsTo(fetcher, ACTIVATE)).toHaveLength(1)
    expect(browser.requestPermission).toHaveBeenCalledOnce()
  })

  it.each([
    ['às 18:59 ainda vale hoje', '2026-12-11T21:59:00Z', ''],
    ['às 19:00 em ponto já passou', '2026-12-11T22:00:00Z', 'Começa amanhã, às 19:00.'],
    // 00h30 de 12/12 em São Paulo: o dia já virou, embora em UTC ainda sejam 3h30.
    ['depois da meia-noite vale hoje de novo', '2026-12-12T03:30:00Z', ''],
  ])('%s', async (_name, now, text) => {
    clockAt(now)
    routes()
    show()
    await click(await enableButton())
    await activeLine()
    expect(panelStatus().textContent).toBe(text)
  })

  it('com outro aparelho já recebendo, o dia não muda no servidor, e nada é prometido', async () => {
    clockAt('2026-12-11T22:00:00Z')
    server = { ...server, devices: [mac] }
    routes()
    show()
    await click(await enableButton())
    await activeLine()
    expect(panelStatus()).toHaveTextContent(/^$/)
  })

  it('com pausa, não promete começar amanhã', async () => {
    clockAt('2026-12-11T23:00:00Z')
    server = { ...server, blocked_by: 'paused' }
    routes()
    show()
    await click(await enableButton())
    await activeLine()
    expect(panelStatus()).toHaveTextContent(/^$/)
  })

  it('sem internet nem pede a permissão', async () => {
    routes()
    show()
    const button = await enableButton()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await click(button)
    expect(
      screen.getByText('Sem conexão. Confira sua internet e toque em ativar de novo.'),
    ).toBeVisible()
    expect(browser.requestPermission).not.toHaveBeenCalled()
  })

  it.each([
    ['rede', offline, /Sem conexão/],
    ['429', refuse(429), /Muitas tentativas/],
    ['503', refuse(503, 'push_unavailable'), /servidor não pode enviar lembretes agora/],
    ['422', refuse(422), /Não foi possível ativar agora/],
  ])('falha %s tem texto próprio e mantém o botão', async (_name, failure, text) => {
    routes({ [ACTIVATE]: failure })
    show()
    await click(await enableButton())
    expect(await screen.findByText(text)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Ativar neste aparelho' })).toBeEnabled()
  })

  it('serviço de push do navegador indisponível cai no texto geral', async () => {
    browser.subscribe.mockRejectedValue(new DOMException('x', 'AbortError'))
    routes()
    show()
    await click(await enableButton())
    expect(await screen.findByText(/Não foi possível ativar agora/)).toBeVisible()
  })

  it('pedido fechado sem resposta convida a tentar de novo', async () => {
    browser.requestPermission.mockResolvedValue('default')
    routes()
    show()
    await click(await enableButton())
    expect(await screen.findByText(/escolha Permitir/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Ativar neste aparelho' })).toBeVisible()
  })

  it('pedido negado troca o botão pela explicação', async () => {
    browser.requestPermission.mockImplementation(async () => {
      browser.notification.permission = 'denied'
      return 'denied'
    })
    routes()
    show()
    await click(await enableButton())
    expect(await screen.findByText(/configurações do navegador/)).toBeVisible()
    expect(screen.queryByText(/escolha Permitir/)).toBeNull()
  })

  it('sem service worker ativo vira "sem suporte"', async () => {
    browser.registration.active = null
    routes()
    show()
    await click(await enableButton())
    expect(await screen.findByText(/Este navegador não recebe avisos/)).toBeVisible()
  })

  it('ativou mas a releitura falhou: oferece tentar de novo', async () => {
    routes({ [GET]: (init, call) => (call === 2 ? offline(init, call) : Response.json(server)) })
    show()
    await click(await enableButton())
    await click(await screen.findByRole('button', { name: 'Tentar novamente' }))
    expect(await activeLine()).toBeVisible()
  })
})

describe('horário', () => {
  it('a confirmação sai numa região que já existia junto ao seletor, e só nela', async () => {
    alreadyActive()
    routes()
    const { container } = show()
    await activeLine()
    const status = hourStatus()
    expect(status).toHaveAttribute('role', 'status')
    expect(status).toHaveTextContent(/^$/)
    await chooseHour('20')
    expect(hourStatus()).toBe(status)
    expect(status).toHaveTextContent('Horário salvo: 20:00.')
    expect(panelStatus()).toHaveTextContent(/^$/)
    expect(screen.getAllByText('Horário salvo: 20:00.')).toHaveLength(1)
    expect(
      hourSelect().compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      status.compareDocumentPosition(screen.getByRole('list', { name: 'Aparelhos' })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    await noViolations(container)

    // Outra ação limpa a confirmação daqui e fala no fim do painel.
    await click(screen.getByRole('button', { name: 'Enviar um teste' }))
    expect(status).toHaveTextContent(/^$/)
    expect(panelStatus()).toHaveTextContent('Teste enviado.')
  })

  it.each([
    ['a hora nova já passou', '2026-12-11T21:30:00Z', ['18'], '18:00. Começa amanhã.'],
    ['a hora nova é a de agora', '2026-12-11T15:00:00Z', ['12'], '12:00. Começa amanhã.'],
    ['a hora nova ainda vem', '2026-12-11T15:00:00Z', ['13'], '13:00.'],
    // O servidor já encerrou o dia às 19:00, e escolher uma hora mais tarde não o reabre.
    ['a hora anterior já passou', '2026-12-11T22:30:00Z', ['21'], '21:00. Começa amanhã.'],
    [
      'o dia foi encerrado numa troca anterior',
      '2026-12-11T15:00:00Z',
      ['12', '20'],
      '20:00. Começa amanhã.',
    ],
  ])('%s', async (_name, now, hours, text) => {
    clockAt(now)
    alreadyActive()
    routes()
    show()
    await activeLine()
    for (const hour of hours) await chooseHour(hour)
    expect(hourStatus()).toHaveTextContent(new RegExp(`^Horário salvo: ${text}$`))
  })

  it('o dia encerrado ontem não vale para hoje', async () => {
    alreadyActive()
    routes()
    show()
    await activeLine()
    await chooseHour('12')
    expect(hourStatus()).toHaveTextContent(/Começa amanhã/)
    clockAt('2026-12-12T11:00:00Z')
    await chooseHour('20')
    expect(hourStatus()).toHaveTextContent(/^Horário salvo: 20:00\.$/)
  })

  it('salva ao trocar e anuncia', async () => {
    alreadyActive()
    const fetcher = routes()
    show()
    await activeLine()
    await act(async () => {
      fireEvent.change(hourSelect(), { target: { value: '20' } })
    })
    expect(requestsTo(fetcher, PATCH).map(jsonBody)).toEqual([{ reminder_hour: 20 }])
    expect(screen.getByText('Horário salvo: 20:00.').closest('[role="status"]')).toBeVisible()
    expect(hourSelect()).toHaveValue('20')
  })

  it.each([
    ['quiet_hours', 'Horário salvo: 22:00. Nada será enviado: ele cai na sua janela silenciosa.'],
    ['paused', 'Horário salvo: 22:00. Nada será enviado: os lembretes estão em pausa.'],
  ] as const)('com bloqueio %s, anuncia também que nada será enviado', async (blocked_by, text) => {
    alreadyActive()
    routes({
      [PATCH]: () => {
        server = { ...server, reminder_hour: 22, blocked_by }
        return Response.json(server)
      },
    })
    show()
    await activeLine()
    await act(async () => {
      fireEvent.change(hourSelect(), { target: { value: '22' } })
    })
    expect(hourStatus()).toHaveTextContent(text)
    expect(screen.getByTestId('reminders-blocked')).toBeVisible()
  })

  it('resposta atrasada do horário não apaga a pausa lida depois dela', async () => {
    alreadyActive()
    let answerHour!: () => void
    const fetcher = routes({
      [PATCH]: () => {
        server = { ...server, reminder_hour: 20 }
        const old = Response.json(server)
        return new Promise<Response>((resolve) => (answerHour = () => resolve(old)))
      },
    })
    const view = show({ refreshSignal: 0 })
    await activeLine()
    await act(async () => {
      fireEvent.change(hourSelect(), { target: { value: '20' } })
    })
    server = { ...server, blocked_by: 'paused' }
    view.rerender(<RemindersSection scope={scope} refreshSignal={1} />)
    expect(await screen.findByTestId('reminders-blocked')).toBeVisible()

    await act(async () => answerHour())
    expect(await screen.findByText(/^Horário salvo: 20:00\. Nada será enviado/)).toBeVisible()
    expect(screen.getByTestId('reminders-blocked')).toHaveTextContent(/em pausa/)
    expect(hourSelect()).toHaveValue('20')
    expect(requestsTo(fetcher, GET)).toHaveLength(3)
  })

  it('releitura atrasada não devolve o horário antigo depois de salvar', async () => {
    alreadyActive()
    let answerRead!: () => void
    routes({
      [GET]: (_init, call) => {
        const now = Response.json(server)
        return call === 2
          ? new Promise<Response>((resolve) => (answerRead = () => resolve(now)))
          : now
      },
    })
    const view = show({ refreshSignal: 0 })
    await activeLine()
    view.rerender(<RemindersSection scope={scope} refreshSignal={1} />)
    await waitFor(() => expect(answerRead).toBeDefined())
    await act(async () => {
      fireEvent.change(hourSelect(), { target: { value: '20' } })
    })
    expect(await screen.findByText('Horário salvo: 20:00.')).toBeVisible()
    await act(async () => answerRead())
    expect(hourSelect()).toHaveValue('20')
  })

  it('horário escolhido durante a releitura também é salvo', async () => {
    alreadyActive()
    let answerHour!: () => void
    let answerRead!: () => void
    const fetcher = routes({
      [GET]: (_init, call) =>
        call === 3
          ? new Promise<Response>((resolve) => (answerRead = () => resolve(Response.json(server))))
          : Response.json(server),
      [PATCH]: (init, call) => {
        server = { ...server, ...(jsonBody(init!) as Partial<RemindersRead>) }
        return call === 1
          ? new Promise<Response>((resolve) => (answerHour = () => resolve(Response.json(server))))
          : Response.json(server)
      },
    })
    const view = show({ refreshSignal: 0 })
    await activeLine()
    await act(async () => {
      fireEvent.change(hourSelect(), { target: { value: '20' } })
    })
    view.rerender(<RemindersSection scope={scope} refreshSignal={1} />)
    await act(async () => answerHour())
    await waitFor(() => expect(answerRead).toBeDefined())
    await act(async () => {
      fireEvent.change(hourSelect(), { target: { value: '21' } })
    })
    await act(async () => answerRead())
    expect(await screen.findByText('Horário salvo: 21:00.')).toBeVisible()
    expect(requestsTo(fetcher, PATCH).map(jsonBody)).toEqual([
      { reminder_hour: 20 },
      { reminder_hour: 21 },
    ])
    expect(hourSelect()).toHaveValue('21')
  })

  it('horário salvo, mas a releitura falhou: a confirmação fica e o erro aparece', async () => {
    alreadyActive()
    let answerHour!: () => void
    routes({
      [GET]: (init, call) => (call === 1 ? Response.json(server) : offline(init, call)),
      [PATCH]: () => {
        server = { ...server, reminder_hour: 20 }
        return new Promise<Response>(
          (resolve) => (answerHour = () => resolve(Response.json(server))),
        )
      },
    })
    const view = show({ refreshSignal: 0 })
    await activeLine()
    await act(async () => {
      fireEvent.change(hourSelect(), { target: { value: '20' } })
    })
    view.rerender(<RemindersSection scope={scope} refreshSignal={1} />)
    await act(async () => answerHour())
    expect(await screen.findByText('Horário salvo: 20:00.')).toBeVisible()
    expect(screen.getByTestId('reminders-load-error')).toHaveTextContent(/Sem conexão/)
  })

  it.each([
    ['a rede caiu', offline],
    ['o servidor falhou', refuse(500)],
    ['o servidor recusou', refuse(422)],
  ])('não salvou (%s): volta ao horário que vale', async (_name, failure) => {
    alreadyActive()
    routes({ [PATCH]: failure })
    show()
    await activeLine()
    await act(async () => {
      fireEvent.change(hourSelect(), { target: { value: '20' } })
    })
    expect(
      await screen.findByText('Não foi possível salvar. O horário continua 19:00.'),
    ).toBeVisible()
    expect(hourSelect()).toHaveValue('19')
  })

  it.each([
    ['rede', offline],
    ['5xx', refuse(502)],
  ])('salvou, mas a resposta se perdeu (%s): mostra o valor real', async (_name, failure) => {
    alreadyActive()
    routes({
      [PATCH]: (init, call) => {
        server = { ...server, reminder_hour: 20 }
        return failure(init, call)
      },
    })
    show()
    await activeLine()
    await act(async () => {
      fireEvent.change(hourSelect(), { target: { value: '20' } })
    })
    expect(await screen.findByText('Horário salvo: 20:00.')).toBeVisible()
    expect(hourSelect()).toHaveValue('20')
  })

  it('resposta e releitura perdidas: não afirma qual horário vale', async () => {
    alreadyActive()
    routes({
      [GET]: (init, call) => (call === 2 ? offline(init, call) : Response.json(server)),
      [PATCH]: (init, call) => {
        server = { ...server, reminder_hour: 20 }
        return offline(init, call)
      },
    })
    show()
    await activeLine()
    hourSelect().focus()
    await act(async () => {
      fireEvent.change(hourSelect(), { target: { value: '20' } })
    })
    const status = screen.getByTestId('reminders-status')
    expect(status).toHaveTextContent(/^Não deu para confirmar se o novo horário foi salvo/)
    expect(status).not.toHaveTextContent(/\d\d:00/)
    expect(screen.queryByLabelText(HOUR_LABEL)).toBeNull()
    expect(screen.getByRole('heading', { name: 'Lembretes' })).toHaveFocus()
    await click(screen.getByRole('button', { name: 'Tentar novamente' }))
    await activeLine()
    expect(hourSelect()).toHaveValue('20')
    // O texto mandava tocar num botão que já não existe.
    expect(status).toHaveTextContent(/^$/)
  })

  it('sem confirmação, não tira o foco de quem já foi para outro lugar', async () => {
    alreadyActive()
    let drop!: () => void
    routes({
      [GET]: (init, call) => (call === 2 ? offline(init, call) : Response.json(server)),
      [PATCH]: () =>
        new Promise<Response>((_, reject) => (drop = () => reject(new TypeError('offline')))),
    })
    show()
    await activeLine()
    hourSelect().focus()
    await act(async () => {
      fireEvent.change(hourSelect(), { target: { value: '20' } })
    })
    const elsewhere = document.body.appendChild(document.createElement('button'))
    onTestFinished(() => elsewhere.remove())
    elsewhere.focus()
    await act(async () => drop())
    expect(await screen.findByTestId('reminders-load-error')).toBeVisible()
    expect(elsewhere).toHaveFocus()
  })

  it('a primeira resposta se perdeu, mas o último horário escolhido ainda é salvo', async () => {
    alreadyActive()
    let drop!: () => void
    const fetcher = routes({
      [PATCH]: (init, call) => {
        if (call === 1)
          return new Promise<Response>(
            (_, reject) => (drop = () => reject(new TypeError('offline'))),
          )
        server = { ...server, ...(jsonBody(init!) as Partial<RemindersRead>) }
        return Response.json(server)
      },
    })
    show()
    await activeLine()
    for (const value of ['20', '21'])
      await act(async () => {
        fireEvent.change(hourSelect(), { target: { value } })
      })
    await act(async () => drop())
    expect(await screen.findByText('Horário salvo: 21:00.')).toBeVisible()
    expect(hourSelect()).toHaveValue('21')
    expect(requestsTo(fetcher, PATCH)).toHaveLength(2)
  })

  it('trocas rápidas, como pelas setas do teclado, salvam só a última depois da primeira', async () => {
    alreadyActive()
    let answerFirst!: () => void
    const saved = (init: RequestInit | undefined) => {
      server = { ...server, ...(jsonBody(init!) as Partial<RemindersRead>) }
      return Response.json(server)
    }
    const fetcher = routes({
      [PATCH]: (init, call) =>
        call === 1
          ? new Promise<Response>((resolve) => (answerFirst = () => resolve(saved(init))))
          : saved(init),
    })
    show()
    await activeLine()
    for (const value of ['20', '21', '22'])
      await act(async () => {
        fireEvent.change(hourSelect(), { target: { value } })
      })
    expect(hourSelect()).toHaveValue('22')
    expect(hourSelect()).toBeEnabled()
    await act(async () => answerFirst())
    expect(await screen.findByText('Horário salvo: 22:00.')).toBeVisible()
    expect(requestsTo(fetcher, PATCH).map(jsonBody)).toEqual([
      { reminder_hour: 20 },
      { reminder_hour: 22 },
    ])
  })
})

describe('desligar', () => {
  const thisButton = () =>
    screen.getByRole('button', { name: 'Desligar Android, aberto hoje (este)' })
  const macButton = () => screen.getByRole('button', { name: 'Desligar Mac, aberto há 3 dias' })

  it('este aparelho: API e navegador, e o foco não se perde', async () => {
    alreadyActive()
    const fetcher = routes()
    show()
    await activeLine()
    await click(thisButton())
    expect(await enableButton()).toBeVisible()
    expect(screen.getByText('Lembretes desligados neste aparelho.')).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Lembretes' })).toHaveFocus()
    expect(requestsTo(fetcher, REMOVE_THIS)).toHaveLength(1)
    expect(browser.subscribed).toBe(false)
  })

  it.each([
    ['sem aviso', {}],
    ['já desligado em outro lugar', { [REMOVE_MAC]: refuse(404, 'device_not_found') }],
  ])('outro aparelho, %s: não mexe na inscrição deste navegador', async (_name, change) => {
    alreadyActive()
    routes({
      ...change,
      [GET]: (_init, call) =>
        Response.json(call === 1 ? server : { ...server, devices: [thisDevice] }),
    })
    show()
    await activeLine()
    await click(macButton())
    expect(
      await screen.findByText(
        'Lembretes desligados em Mac. Só dá para religar pelo próprio aparelho.',
      ),
    ).toBeVisible()
    expect(screen.queryByText('Mac, aberto há 3 dias')).toBeNull()
    expect(browser.unsubscribe).not.toHaveBeenCalled()
    expect(screen.getByText('Ativo neste aparelho.')).toBeVisible()
  })

  it.each([
    [offline, 'Sem conexão. Não deu para desligar: os lembretes continuam ativos neste aparelho.'],
    [
      refuse(500),
      'Não foi possível desligar agora: os lembretes continuam ativos neste aparelho. Tente de novo.',
    ],
  ])('falha neste aparelho diz que ele continua ativo', async (failure, text) => {
    alreadyActive()
    routes({ [REMOVE_THIS]: failure })
    show()
    await activeLine()
    await click(thisButton())
    expect(await screen.findByText(text)).toBeVisible()
    expect(screen.getByText('Ativo neste aparelho.')).toBeVisible()
    expect(browser.subscribed).toBe(true)
  })

  it.each([
    [offline, 'Sem conexão. Não deu para desligar: os lembretes continuam ativos em Mac.'],
    [
      refuse(500),
      'Não foi possível desligar agora: os lembretes continuam ativos em Mac. Tente de novo.',
    ],
  ])('falha em outro aparelho diz qual continua ativo', async (failure, text) => {
    alreadyActive()
    routes({ [REMOVE_MAC]: failure })
    show()
    await activeLine()
    await click(macButton())
    expect(await screen.findByText(text)).toBeVisible()
  })
})

describe('teste', () => {
  async function sendTest(route: Route) {
    alreadyActive()
    routes({ [TEST]: route })
    show()
    await activeLine()
    await click(screen.getByRole('button', { name: 'Enviar um teste' }))
  }

  it.each([
    ['sucesso', noContent, 'Teste enviado. Ele chega em instantes.'],
    ['429', refuse(429), /Muitos testes em pouco tempo/],
    ['502', refuse(502, 'push_failed'), /serviço de avisos do navegador não aceitou/],
    ['rede', offline, /Sem conexão\. Não deu para confirmar o envio/],
    ['500', refuse(500), /Não foi possível enviar o teste agora/],
  ])('%s tem texto próprio', async (_name, route, text) => {
    await sendTest(route)
    expect(await screen.findByText(text)).toBeVisible()
    expect(screen.getByText('Ativo neste aparelho.')).toBeVisible()
  })

  it.each([
    [410, 'device_expired'],
    [404, 'device_not_found'],
  ])('%i volta a "Ativar neste aparelho" e limpa este navegador', async (status, code) => {
    await sendTest((init, call) => {
      server = { ...server, devices: [mac] }
      return refuse(status, code)(init, call) as Response
    })
    expect(await enableButton()).toBeVisible()
    expect(screen.getByText(/Este aparelho não está mais inscrito/)).toBeVisible()
    expect(browser.subscribed).toBe(false)
    expect(localStorage.getItem(REMINDER_DEVICE_KEY)).toBeNull()
  })
})

describe('navegador que não responde', () => {
  const never = () => new Promise<never>(() => undefined)
  /** O relógio falso só entra depois da tela pronta: as esperas do Testing Library usam o real. */
  async function afterTheLimit() {
    await act(() => vi.advanceTimersByTimeAsync(OPERATION_LIMIT_MS))
    await act(() => vi.advanceTimersByTimeAsync(2 * SETTLE_LIMIT_MS))
  }
  const freezeClock = () => {
    vi.useRealTimers()
    vi.useFakeTimers({ now: new Date('2026-12-11T15:00:00Z') })
  }

  /** Cada teste deixa a fila presa de propósito: a seção vem de uma cópia nova do módulo. */
  async function freshSection() {
    vi.resetModules()
    const context = await import('../../shared/api/sessionContext')
    context.setSessionContext({ scope, csrfToken: 'csrf' })
    const { RemindersSection: Section } = await import('./RemindersSection')
    const { queueDeviceOperation } = await import('./deviceQueue')
    const { I18nProvider } = await import('../../shared/i18n/I18nProvider')
    const { render } = await import('@testing-library/react')
    return {
      queueDeviceOperation,
      open: () =>
        render(
          <I18nProvider initialLocale="pt-BR">
            <Section scope={scope} />
          </I18nProvider>,
        ),
    }
  }

  it('a sincronização presa não deixa a seção em "Carregando"', async () => {
    alreadyActive()
    routes()
    const { open, queueDeviceOperation } = await freshSection()
    freezeClock()
    void queueDeviceOperation(never).catch(() => undefined)
    open()
    expect(screen.getByTestId('reminders-loading')).toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS))
    expect(screen.queryByTestId('reminders-loading')).toBeNull()
    expect(screen.getByText('Ativo neste aparelho.')).toBeVisible()
  })

  it('ativar: explica, e o botão volta a servir', async () => {
    browser.subscribe.mockImplementation(never)
    routes()
    const { open } = await freshSection()
    freezeClock()
    open()
    await act(() => vi.advanceTimersByTimeAsync(0))
    await click(screen.getByRole('button', { name: 'Ativar neste aparelho' }))
    await afterTheLimit()
    expect(screen.getByTestId('reminders-status')).toHaveTextContent(/O navegador não respondeu/)
    expect(screen.getByRole('button', { name: 'Ativar neste aparelho' })).toBeEnabled()
  })

  it('desligar: não afirma que continua ativo, e relê o que o servidor sabe', async () => {
    alreadyActive()
    browser.unsubscribe.mockImplementation(never)
    routes()
    const { open } = await freshSection()
    freezeClock()
    open()
    await act(() => vi.advanceTimersByTimeAsync(0))
    await click(screen.getByRole('button', { name: 'Desligar Android, aberto hoje (este)' }))
    await afterTheLimit()
    expect(screen.getByTestId('reminders-status')).toHaveTextContent(
      'O navegador não respondeu. Confira abaixo',
    )
    expect(screen.queryByText(/continuam ativos/)).toBeNull()
    expect(screen.queryByText('Ativo neste aparelho.')).toBeNull()
  })

  it('teste com aparelho expirado: avisa mesmo sem conseguir limpar o navegador', async () => {
    alreadyActive()
    browser.unsubscribe.mockImplementation(never)
    routes({
      [TEST]: (init, call) => {
        server = { ...server, devices: [mac] }
        return refuse(410, 'device_expired')(init, call)
      },
    })
    const { open } = await freshSection()
    freezeClock()
    open()
    await act(() => vi.advanceTimersByTimeAsync(0))
    await click(screen.getByRole('button', { name: 'Enviar um teste' }))
    await afterTheLimit()
    expect(screen.getByTestId('reminders-status')).toHaveTextContent(/não está mais inscrito/)
  })
})

describe('atualização do app em andamento', () => {
  it.each([
    ['readOnly', { readOnly: true }],
    ['atividade congelada', { activity: activity({ revision: 1, busy: false, frozen: true }) }],
  ])('%s trava os controles', async (_name, props) => {
    alreadyActive()
    routes()
    show(props)
    await activeLine()
    expect(hourSelect()).toBeDisabled()
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled()
  })

  it('congelou entre o desenho e o toque: explica e não envia nada', async () => {
    alreadyActive()
    const fetcher = routes()
    show({ activity: activity({ revision: 0, busy: false, frozen: false }) })
    await activeLine()
    await click(screen.getByRole('button', { name: 'Enviar um teste' }))
    expect(screen.getByText(/atualização do app/)).toBeVisible()
    await act(async () => {
      fireEvent.change(hourSelect(), { target: { value: '20' } })
    })
    expect(hourSelect()).toHaveValue('19')
    expect(requestsTo(fetcher, TEST)).toHaveLength(0)
    expect(requestsTo(fetcher, PATCH)).toHaveLength(0)
  })
})

function activity(snapshot: ReturnType<ActivityPort['getSnapshot']>): ActivityPort {
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => undefined,
    tryStart: () => null,
    tryFreeze: () => null,
  }
}
