import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import quotaFixture from '../../shared/ai/quota.fixture.json'
import { setSessionContext } from '../../shared/api/sessionContext'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { listOperations } from '../../shared/storage/pendingOperations'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import { ActivityCoordinator } from '../../pwa/activityCoordinator'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { controlledStream, sseFrame, streamResponse } from '../../test/sse'
import { stubViewport } from '../../test/viewport'
import { TutorPanel } from './TutorPanel'

const STATUS = 'GET /api/tutoring/status'
const HISTORY = 'GET /api/tutoring/messages'
const SEND = 'POST /api/tutoring/messages'
const QUEUE = 'POST /api/ai/queue'
const QUOTA = 'GET /api/ai/quota'
const TEXT = 'Como reviso função quadrática?'
const LEFT = 'Você saiu da fila. Sua pergunta ficou guardada.'
const BUSY = 'A Kairya está muito ocupada agora. Sua pergunta ficou guardada.'

const scope: SessionScope = {
  accountId: 'a',
  sessionId: 'sa',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const shortLimit = () =>
  Response.json({ code: 'ai_limit_exceeded' }, { status: 429, headers: { 'Retry-After': '20' } })

const base = {
  error_code: null,
  fallback_model: null,
  created_at: '2026-12-12T12:00:00Z',
  status: 'completa',
  actions: [],
}

/** A resposta inteira para o pedido recebido, com o id que ele mandou. */
const answered: Route = (init) => {
  const body = jsonBody(init!) as { client_message_id: string; content: string }
  return streamResponse([
    sseFrame('user_message', {
      ...base,
      id: 1,
      role: 'user',
      content: body.content,
      client_message_id: body.client_message_id,
      reply_to_id: null,
    }),
    sseFrame('done', {
      ...base,
      id: 2,
      role: 'tutor',
      content: 'Comece pelo vértice.',
      client_message_id: null,
      reply_to_id: 1,
    }),
  ])
}
const limitedThenAnswered: Route = (init, call) =>
  call === 1 ? shortLimit() : answered(init, call)

let database: LocalDatabase

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  database = await openLocalDatabase()
  await database.activateSession(scope)
  setSessionContext({ scope, csrfToken: 'csrf' })
  stubViewport('desktop')
})

afterEach(() => {
  database.close()
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mount(routes: Record<string, Route>, activity?: ActivityPort) {
  const fetchMock = routeFetch({
    [STATUS]: () => Response.json({ available: true }),
    [HISTORY]: () => Response.json([]),
    ...routes,
  })
  return { fetchMock, ...renderWithI18n(<TutorPanel scope={scope} activity={activity} />) }
}

const field = () => screen.getByTestId<HTMLTextAreaElement>('tutor-input')
const bodies = (fetchMock: ReturnType<typeof routeFetch>) =>
  requestsTo(fetchMock, SEND).map(jsonBody)

async function ask(text = TEXT) {
  await waitFor(() => expect(field()).toBeEnabled())
  await waitFor(() => expect(field()).not.toHaveAttribute('readonly'))
  fireEvent.change(field(), { target: { value: text } })
  await waitFor(() => expect(screen.getByTestId('tutor-send')).toBeEnabled())
  fireEvent.click(screen.getByTestId('tutor-send'))
}

describe('a fila na conversa', () => {
  it('429 curto: mostra a posição, espera a vez e responde com o mesmo id', async () => {
    const queue = controlledStream()
    const { fetchMock, container } = mount({
      [SEND]: limitedThenAnswered,
      [QUEUE]: () => queue.response,
    })
    await ask()
    await waitFor(() => expect(requestsTo(fetchMock, QUEUE)).toHaveLength(1))
    act(() => queue.push(sseFrame('queued', { ahead: 1 })))
    const notice = await screen.findByTestId('ai-queue')
    expect(notice).toHaveTextContent('1 pessoa na sua frente.')
    expect(field()).toHaveValue(TEXT)
    expect(screen.getByTestId('tutor-send')).toBeDisabled()
    // A fila tem a sua região viva: a da conversa não fala por cima.
    expect(screen.getByTestId('tutor-live')).toBeEmptyDOMElement()
    expect((await axe.run(container)).violations).toEqual([])

    act(() => queue.push(': ping\n\n' + sseFrame('queued', { ahead: 0 })))
    await waitFor(() => expect(notice).toHaveTextContent('Você é o próximo.'))
    screen.getByRole('button', { name: 'Cancelar' }).focus()
    act(() => queue.push(sseFrame('ready', {})))
    expect(await screen.findByText('Comece pelo vértice.')).toBeVisible()
    expect(screen.queryByTestId('ai-queue')).toBeNull()
    expect(field()).toHaveValue('')
    expect(field()).toHaveFocus()
    const [first, second] = bodies(fetchMock)
    expect(second).toEqual(first)
  })

  it('cancelar: fecha o stream, guarda o texto no campo com o foco, e anuncia', async () => {
    const queue = controlledStream()
    let signal: AbortSignal | null | undefined
    const { fetchMock } = mount({
      [SEND]: limitedThenAnswered,
      [QUEUE]: (init) => {
        signal = init?.signal
        return queue.response
      },
    })
    await ask()
    await waitFor(() => expect(signal).toBeDefined())
    act(() => queue.push(sseFrame('queued', { ahead: 1 })))
    const cancel = await screen.findByRole('button', { name: 'Cancelar' })
    cancel.focus()
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      return new DOMRect(0, this.getAttribute('role') === 'region' ? 100 : 900, 0, 0)
    })
    fireEvent.click(cancel)
    const left = await screen.findByTestId('tutor-failure')
    expect(left).toHaveTextContent(LEFT)
    expect(left).toHaveAttribute('role', 'alert')
    // Numa conversa longa o aviso nasce abaixo da vista: a região rola até ele.
    expect(left.closest('[role="region"]')).toHaveProperty('scrollTop', 800)
    expect(signal?.aborted).toBe(true)
    expect(field()).toHaveValue(TEXT)
    expect(field()).toHaveFocus()
    expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
    // O rascunho já guarda a pergunta: reabrir não pode mostrar resultado desconhecido.
    expect(await listOperations(scope)).toEqual([])

    fireEvent.click(screen.getByTestId('tutor-retry'))
    expect(await screen.findByText('Comece pelo vértice.')).toBeVisible()
    const [first, second] = bodies(fetchMock)
    expect(second).toEqual(first)
  })

  it.each(['timeout', 'full'])('%s: a pergunta fica, com Tentar de novo', async (event) => {
    const { fetchMock } = mount({
      [SEND]: limitedThenAnswered,
      [QUEUE]: () => streamResponse([sseFrame(event, {})]),
    })
    await ask()
    expect(await screen.findByTestId('tutor-failure')).toHaveTextContent(BUSY)
    expect(field()).toHaveValue(TEXT)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Comece pelo vértice.')).toBeVisible()
    const [first, second] = bodies(fetchMock)
    expect(second).toEqual(first)
  })

  it.each([
    ['o dia acabou na espera', [sseFrame('refused', {})], 'Os pedidos à Kairya acabaram por hoje.'],
    ['a conexão caiu na espera', [], 'A conexão caiu na espera pela vez.'],
  ])('%s: diz a causa, e a pergunta fica', async (_name, chunks, cause) => {
    mount({ [SEND]: shortLimit, [QUEUE]: () => streamResponse(chunks) })
    await ask()
    const failure = await screen.findByTestId('tutor-failure')
    expect(failure).toHaveTextContent(cause)
    expect(failure).toHaveTextContent('Sua pergunta ficou guardada.')
    expect(failure).not.toHaveTextContent('ocupada')
    expect(field()).toHaveValue(TEXT)
  })

  it('sessão encerrada na fila: ao voltar, a pergunta está no campo, com o mesmo id', async () => {
    const view = mount({
      [SEND]: shortLimit,
      [QUEUE]: () => Response.json({ code: 'authentication_required' }, { status: 401 }),
    })
    await ask()
    expect(await screen.findByTestId('tutor-failure')).not.toHaveTextContent('ocupada')
    expect(field()).toHaveValue(TEXT)
    view.unmount()

    const again = mount({ [SEND]: answered })
    await waitFor(() => expect(field()).toHaveValue(TEXT))
    fireEvent.click(await screen.findByTestId('tutor-retry'))
    expect(await screen.findByText('Comece pelo vértice.')).toBeVisible()
    expect(bodies(again.fetchMock)).toEqual([bodies(view.fetchMock)[0]])
  })

  it('quem escreveu outra coisa na espera não perde nenhuma das duas, nem recarregando', async () => {
    const queue = controlledStream()
    const view = mount({ [SEND]: limitedThenAnswered, [QUEUE]: () => queue.response })
    await ask()
    await waitFor(() => expect(requestsTo(view.fetchMock, QUEUE)).toHaveLength(1))
    act(() => queue.push(sseFrame('queued', { ahead: 1 })))
    await screen.findByTestId('ai-queue')
    fireEvent.change(field(), { target: { value: 'Outra dúvida' } })
    act(() => queue.push(sseFrame('timeout', {})))
    expect(await screen.findByTestId('tutor-failure')).toHaveTextContent(BUSY)
    expect(screen.getByTestId('tutor-waiting-question')).toHaveTextContent(TEXT)
    expect(field()).toHaveValue('Outra dúvida')
    expect(await listOperations(scope)).toHaveLength(1)
    view.unmount()

    const again = mount({ [SEND]: answered })
    await waitFor(() => expect(field()).toHaveValue('Outra dúvida'))
    fireEvent.click(await screen.findByTestId('tutor-retry'))
    expect(await screen.findByText('Comece pelo vértice.')).toBeVisible()
    expect(bodies(again.fetchMock)).toEqual([bodies(view.fetchMock)[0]])
  })

  it('cancelar um reenvio traz a pergunta de volta ao campo vazio', async () => {
    const pending = { ...base, id: 5, role: 'user', reply_to_id: null }
    const queue = controlledStream()
    const { fetchMock } = mount({
      [HISTORY]: () => Response.json([{ ...pending, content: TEXT, client_message_id: 'velha' }]),
      [SEND]: limitedThenAnswered,
      [QUEUE]: () => queue.response,
    })
    await waitFor(() => expect(field()).toBeEnabled())
    await waitFor(() => expect(field()).not.toHaveAttribute('readonly'))
    fireEvent.click(await screen.findByTestId('tutor-retry'))
    await waitFor(() => expect(requestsTo(fetchMock, QUEUE)).toHaveLength(1))
    act(() => queue.push(sseFrame('queued', { ahead: 0 })))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }))
    await screen.findByTestId('tutor-failure')
    expect(field()).toHaveValue(TEXT)
  })

  it('recarregar no meio da espera: o stream fecha e a pergunta volta com o mesmo id', async () => {
    const queue = controlledStream()
    let signal: AbortSignal | null | undefined
    const view = mount({
      [SEND]: shortLimit,
      [QUEUE]: (init) => {
        signal = init?.signal
        return queue.response
      },
    })
    await ask()
    await waitFor(() => expect(signal).toBeDefined())
    act(() => queue.push(sseFrame('queued', { ahead: 1 })))
    await screen.findByTestId('ai-queue')
    view.unmount()
    await waitFor(() => expect(signal?.aborted).toBe(true))

    const again = mount({ [SEND]: answered })
    await waitFor(() => expect(field()).toHaveValue(TEXT))
    expect(requestsTo(again.fetchMock, SEND)).toHaveLength(0)
    fireEvent.click(await screen.findByTestId('tutor-retry'))
    expect(await screen.findByText('Comece pelo vértice.')).toBeVisible()
    expect(bodies(again.fetchMock)).toEqual([bodies(view.fetchMock)[0]])
  })
})

describe('a cota na conversa', () => {
  const quota = (changes: object) => () => Response.json({ ...quotaFixture, ...changes })

  it('cota zero: o campo segue legível, e enviar fica desabilitado com o motivo', async () => {
    const { container, fetchMock } = mount({ [QUOTA]: quota({ remaining: 0 }) })
    const line = await screen.findByTestId('ai-quota')
    expect(line).toHaveTextContent(
      'Seus 6 pedidos de hoje acabaram. Voltam à meia-noite de Brasília.',
    )
    await waitFor(() => expect(field()).toBeEnabled())
    await waitFor(() => expect(field()).not.toHaveAttribute('readonly'))
    fireEvent.change(field(), { target: { value: TEXT } })
    expect(field()).toHaveValue(TEXT)
    const send = screen.getByTestId('tutor-send')
    expect(send).toBeDisabled()
    expect(send).toHaveAccessibleDescription(line.textContent)
    fireEvent.submit(send.closest('form')!)
    expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
    expect((await axe.run(container)).violations).toEqual([])
  })

  const asked = {
    ...base,
    id: 5,
    role: 'user',
    reply_to_id: null,
    content: TEXT,
    client_message_id: 'velha',
  }

  it('cota zero: a pergunta sem resposta conhecida ainda pode ser reenviada, sem fila', async () => {
    const { fetchMock } = mount({
      [QUOTA]: quota({ remaining: 0 }),
      [HISTORY]: () => Response.json([asked]),
      [SEND]: answered,
    })
    await screen.findByTestId('ai-quota')
    await waitFor(() => expect(field()).not.toHaveAttribute('readonly'))
    fireEvent.click(await screen.findByTestId('tutor-retry'))
    await waitFor(() => expect(requestsTo(fetchMock, SEND)).toHaveLength(1))
    expect(bodies(fetchMock)).toEqual([{ client_message_id: 'velha', content: TEXT }])
    expect(requestsTo(fetchMock, QUEUE)).toHaveLength(0)
  })

  it('cota zero segura a pergunta que o servidor já deu por falhada', async () => {
    mount({
      [QUOTA]: quota({ remaining: 0 }),
      [HISTORY]: () =>
        Response.json([
          asked,
          {
            ...base,
            id: 6,
            role: 'tutor',
            content: '',
            status: 'falhou',
            error_code: 'tempo_esgotado',
            client_message_id: null,
            reply_to_id: 5,
          },
        ]),
    })
    await screen.findByText(TEXT)
    await screen.findByTestId('ai-quota')
    expect(screen.queryByTestId('tutor-retry')).toBeNull()
  })

  it.each<[string, Route, boolean]>([
    ['se perdeu na rede', () => Promise.reject(new TypeError('rede')), true],
    [
      'ainda está sendo escrita',
      () => Response.json({ code: 'mensagem_em_andamento' }, { status: 409 }),
      true,
    ],
    ['foi recusada', () => Response.json({ code: 'ai_unavailable' }, { status: 503 }), false],
  ])('a resposta do último pedido %s', async (_name, first, released) => {
    const { fetchMock } = mount({
      [QUOTA]: (_init, call) => Response.json({ ...quotaFixture, remaining: call === 1 ? 1 : 0 }),
      [SEND]: (init, call) => (call === 1 ? first(init, call) : answered(init, call)),
    })
    await ask()
    await waitFor(() => expect(screen.getByTestId('ai-quota')).toHaveTextContent('acabaram'))
    expect(screen.getByTestId('tutor-send')).toBeDisabled()
    if (!released) {
      expect(screen.queryByTestId('tutor-retry')).toBeNull()
      return
    }
    fireEvent.click(screen.getByTestId('tutor-retry'))
    expect(await screen.findByText('Comece pelo vértice.')).toBeVisible()
    const [sent, again] = bodies(fetchMock)
    expect(again).toEqual(sent)
    expect(requestsTo(fetchMock, QUEUE)).toHaveLength(0)
  })

  it('cota não lida: nada na tela e enviar habilitado', async () => {
    mount({ [QUOTA]: () => Response.json({}, { status: 500 }), [SEND]: answered })
    await ask()
    expect(await screen.findByText('Comece pelo vértice.')).toBeVisible()
    expect(screen.queryByTestId('ai-quota')).toBeNull()
  })

  it.each<[string, Route]>([
    ['resposta', answered],
    ['falha', () => Response.json({ code: 'ai_unavailable' }, { status: 503 })],
    [
      'limite do dia',
      () =>
        Response.json(
          { code: 'ai_limit_exceeded' },
          { status: 429, headers: { 'Retry-After': '3600' } },
        ),
    ],
  ])('relê a cota depois de %s', async (_name, send) => {
    const { fetchMock } = mount({
      [SEND]: send,
      [QUOTA]: (_init, call) => Response.json({ ...quotaFixture, remaining: call === 1 ? 4 : 3 }),
    })
    await waitFor(() => expect(screen.getByTestId('ai-quota')).toHaveTextContent('Restam 4 de 6'))
    await ask()
    await waitFor(() => expect(screen.getByTestId('ai-quota')).toHaveTextContent('Restam 3 de 6'))
    expect(requestsTo(fetchMock, QUOTA)).toHaveLength(2)
  })
})

it('a avaliação pedida por um cartão da Kairya também relê a cota', async () => {
  const action = {
    id: 3,
    kind: 'request_reward_evaluation',
    state: 'proposta',
    payload: { mission_id: 1, mission_instructions: 'Ler' },
    mission_id: null,
    plan_id: null,
    error_code: null,
  }
  mount({
    [HISTORY]: () =>
      Response.json([
        {
          ...base,
          id: 2,
          role: 'tutor',
          content: 'Posso avaliar?',
          client_message_id: null,
          reply_to_id: 1,
          actions: [action],
        },
      ]),
    [QUOTA]: (_init, call) => Response.json({ ...quotaFixture, remaining: call === 1 ? 4 : 3 }),
    'POST /api/tutoring/actions/3/confirm': () =>
      Response.json({ action: { ...action, state: 'executada' } }),
  })
  await waitFor(() => expect(screen.getByTestId('ai-quota')).toHaveTextContent('Restam 4 de 6'))
  fireEvent.click(await screen.findByTestId('proposal-confirm'))
  await waitFor(() => expect(screen.getByTestId('ai-quota')).toHaveTextContent('Restam 3 de 6'))
})

describe('evento inválido do chat', () => {
  const user = (init: RequestInit | undefined) => {
    const body = jsonBody(init!) as { client_message_id: string; content: string }
    return sseFrame('user_message', {
      ...base,
      id: 1,
      role: 'user',
      content: body.content,
      client_message_id: body.client_message_id,
      reply_to_id: null,
    })
  }
  const malformed = {
    ...base,
    id: 2,
    role: 'tutor',
    content: '',
    client_message_id: null,
    reply_to_id: 1,
    actions: [
      {
        id: 3,
        kind: 'create_mission',
        state: 'proposta',
        payload: { instructions: 'só isto' },
        mission_id: null,
        plan_id: null,
        error_code: null,
      },
    ],
  }
  it.each([
    ['delta sem texto', 'delta', {}],
    ['done sem mensagem', 'done', null],
    ['proposta malformada', 'done', malformed],
  ])('%s vira resultado desconhecido, e reenvia o mesmo id', async (_name, event, data) => {
    const { fetchMock } = mount({
      [SEND]: (init, call) =>
        call === 1 ? streamResponse([user(init), sseFrame(event, data)]) : answered(init, call),
    })
    await ask()
    expect(await screen.findByTestId('tutor-failure')).toHaveTextContent(
      'Não deu para saber se a resposta chegou inteira.',
    )
    fireEvent.click(screen.getByTestId('tutor-retry'))
    expect(await screen.findByText('Comece pelo vértice.')).toBeVisible()
    const [first, second] = bodies(fetchMock)
    expect(second).toEqual(first)
  })
})

it('trocar de conta na espera fecha o stream da fila e não leva a pergunta junto', async () => {
  const queue = controlledStream()
  let signal: AbortSignal | null | undefined
  const view = mount({
    [SEND]: shortLimit,
    [QUEUE]: (init) => {
      signal = init?.signal
      return queue.response
    },
  })
  await ask()
  await waitFor(() => expect(signal).toBeDefined())
  act(() => queue.push(sseFrame('queued', { ahead: 1 })))
  await screen.findByTestId('ai-queue')
  const other: SessionScope = { ...scope, accountId: 'b', sessionId: 'sb', epoch: 2 }
  await database.activateSession(other)
  setSessionContext({ scope: other, csrfToken: 'csrf-b' })
  view.rerender(<TutorPanel scope={other} />)
  await waitFor(() => expect(signal?.aborted).toBe(true))
  expect(screen.queryByTestId('ai-queue')).toBeNull()
  expect(field()).toHaveValue('')
  expect(screen.queryByText(TEXT)).toBeNull()
})

describe('a espera do cartão de avaliação com a folha do celular fechada', () => {
  const CONFIRM = 'POST /api/tutoring/actions/3/confirm'
  const action = {
    id: 3,
    kind: 'request_reward_evaluation',
    state: 'proposta',
    payload: { mission_id: 1, mission_instructions: 'Ler' },
    mission_id: null,
    plan_id: null,
    error_code: null,
  }
  const history: Route = () =>
    Response.json([
      {
        ...base,
        id: 2,
        role: 'tutor',
        content: 'Posso avaliar?',
        client_message_id: null,
        reply_to_id: 1,
        actions: [action],
      },
    ])
  const open = () => fireEvent.click(screen.getByTestId('tutor-sheet-open'))
  const close = () => fireEvent.click(screen.getByTestId('tutor-sheet-close'))

  async function waitAndClose() {
    stubViewport('mobile')
    const queue = controlledStream()
    const signals: (AbortSignal | null | undefined)[] = []
    const activity = new ActivityCoordinator()
    const view = mount(
      {
        [HISTORY]: history,
        [CONFIRM]: (_init, call) =>
          call === 1
            ? shortLimit()
            : Response.json({
                action: { ...action, state: 'executada' },
                evaluation: {
                  state: 'concluida',
                  verdict: 'atende',
                  feedback: 'Muito bem.',
                  error_code: null,
                  model: 'm',
                  finished_at: '2026-12-12T12:00:00Z',
                },
                reward: null,
              }),
        [QUEUE]: (init) => {
          signals.push(init?.signal)
          return queue.response
        },
      },
      activity,
    )
    open()
    fireEvent.click(await screen.findByTestId('proposal-confirm'))
    await waitFor(() => expect(signals).toHaveLength(1))
    act(() => queue.push(sseFrame('queued', { ahead: 2 })))
    await screen.findByTestId('ai-queue')
    close()
    expect(screen.queryByTestId('ai-queue')).toBeNull()
    expect(signals[0]?.aborted).toBe(false)
    return { queue, signals, activity, ...view }
  }

  it('reabrir mostra a fila onde ela está, e a vez confirma com a mesma chave', async () => {
    const { queue, fetchMock } = await waitAndClose()
    act(() => queue.push(sseFrame('queued', { ahead: 1 })))
    open()
    expect(await screen.findByTestId('ai-queue')).toHaveTextContent('1 pessoa na sua frente.')
    screen.getByRole('button', { name: 'Cancelar' }).focus()
    act(() => queue.push(sseFrame('ready', {})))
    expect(await screen.findByTestId('proposal-evaluation-done')).toHaveFocus()
    expect(screen.getByTestId('proposal-evaluation-verdict')).toBeVisible()
    const [first, second] = requestsTo(fetchMock, CONFIRM).map(jsonBody)
    expect(second).toEqual(first)
  })

  it('a vez chega com a folha fechada: reabrir mostra o veredito', async () => {
    const { queue, fetchMock } = await waitAndClose()
    act(() => queue.push(sseFrame('ready', {})))
    await waitFor(() => expect(requestsTo(fetchMock, CONFIRM)).toHaveLength(2))
    await waitFor(() => {
      open()
      expect(screen.getByTestId('proposal-evaluation-verdict')).toBeVisible()
    })
  })

  it('a fila acaba com a folha fechada: reabrir diz o motivo uma vez', async () => {
    const { queue, signals } = await waitAndClose()
    act(() => queue.push(sseFrame('full', {})))
    await waitFor(() => expect(signals[0]?.aborted).toBe(true))
    open()
    expect(await screen.findByTestId('proposal-failure')).toHaveTextContent('muito ocupada')
    close()
    open()
    expect(await screen.findByTestId('proposal-confirm')).toBeEnabled()
    expect(screen.queryByTestId('proposal-failure')).toBeNull()
  })

  it('cancelar depois de reabrir sai da fila', async () => {
    const { signals } = await waitAndClose()
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }))
    expect(await screen.findByTestId('proposal-failure')).toHaveTextContent('Você saiu da fila.')
    expect(signals[0]?.aborted).toBe(true)
  })

  describe('a atividade que segura o Atualizar o app', () => {
    const busy = (activity: ActivityPort) => activity.getSnapshot().busy

    it('vale com a folha fechada e depois de reabrir, e acaba no veredito', async () => {
      const { queue, activity } = await waitAndClose()
      expect(busy(activity)).toBe(true)
      expect(activity.tryFreeze(activity.getSnapshot().revision)).toBeNull()
      open()
      expect(busy(activity)).toBe(true)
      act(() => queue.push(sseFrame('ready', {})))
      await screen.findByTestId('proposal-evaluation-verdict')
      await waitFor(() => expect(busy(activity)).toBe(false))
    })

    it('acaba no veredito que chega com a folha ainda fechada', async () => {
      const { queue, activity, fetchMock } = await waitAndClose()
      expect(busy(activity)).toBe(true)
      act(() => queue.push(sseFrame('ready', {})))
      await waitFor(() => expect(requestsTo(fetchMock, CONFIRM)).toHaveLength(2))
      await waitFor(() => expect(busy(activity)).toBe(false))
      open()
      expect(await screen.findByTestId('proposal-evaluation-verdict')).toBeVisible()
    })

    it('acaba no cancelamento', async () => {
      const { activity } = await waitAndClose()
      open()
      expect(busy(activity)).toBe(true)
      fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }))
      await screen.findByTestId('proposal-failure')
      await waitFor(() => expect(busy(activity)).toBe(false))
    })

    it('acaba na desmontagem do painel', async () => {
      const { activity, unmount } = await waitAndClose()
      expect(busy(activity)).toBe(true)
      unmount()
      expect(busy(activity)).toBe(false)
    })

    it('acaba na troca de conta', async () => {
      const { activity, rerender } = await waitAndClose()
      expect(busy(activity)).toBe(true)
      const other: SessionScope = { ...scope, accountId: 'b', sessionId: 'sb', epoch: 2 }
      await database.activateSession(other)
      setSessionContext({ scope: other, csrfToken: 'csrf-b' })
      rerender(<TutorPanel scope={other} activity={activity} />)
      expect(busy(activity)).toBe(false)
    })
  })

  it('sair da tela ou trocar de conta larga a fila mesmo com a folha fechada', async () => {
    const left = await waitAndClose()
    left.unmount()
    await waitFor(() => expect(left.signals[0]?.aborted).toBe(true))

    const { signals, rerender } = await waitAndClose()
    const other: SessionScope = { ...scope, accountId: 'b', sessionId: 'sb', epoch: 2 }
    await database.activateSession(other)
    setSessionContext({ scope: other, csrfToken: 'csrf-b' })
    rerender(<TutorPanel scope={other} />)
    await waitFor(() => expect(signals[0]?.aborted).toBe(true))
  })
})
