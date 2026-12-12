import { act, renderHook, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityCoordinator } from '../../pwa/activityCoordinator'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { controlledStream, sseFrame, streamResponse } from '../../test/sse'
import type { ActionRead, MessageRead } from './types'
import { useTutorConversation } from './useTutorConversation'

const HISTORY = 'GET /api/tutoring/messages'
const SEND = 'POST /api/tutoring/messages'

const question = (id: number, content: string, cmid: string): MessageRead => ({
  id,
  role: 'user',
  content,
  status: 'completa',
  client_message_id: cmid,
  reply_to_id: null,
  error_code: null,
  fallback_model: null,
  created_at: '2026-09-22T12:00:00Z',
  actions: [],
})

const answer = (
  id: number,
  replyTo: number,
  content: string,
  status: MessageRead['status'] = 'completa',
): MessageRead => ({
  id,
  role: 'tutor',
  content,
  status,
  client_message_id: null,
  reply_to_id: replyTo,
  error_code: status === 'falhou' ? 'provedor_indisponivel' : null,
  fallback_model: null,
  created_at: '2026-09-22T12:00:01Z',
  actions: [],
})

/** Monta o hook com o historico dado e a rota de envio dada, e espera carregar. */
async function mountWith(history: MessageRead[] | Route, send: Route) {
  // Uma lista fixa, ou uma rota por chamada: a atualizacao silenciosa depois
  // de uma falha e a SEGUNDA chamada do historico, e devolve o que o servidor
  // gravou.
  const historyRoute: Route = Array.isArray(history) ? () => Response.json(history) : history
  const fetchMock = routeFetch({ [HISTORY]: historyRoute, [SEND]: send })
  const hook = renderHook(() => useTutorConversation())
  await waitFor(() => {
    expect(hook.result.current.history.status).toBe('loaded')
  })
  return { ...hook, fetchMock }
}

/** O `client_message_id` e o `content` do n-esimo envio (1, 2, ...). */
function sent(fetchMock: ReturnType<typeof routeFetch>, n: number) {
  return jsonBody(requestsTo(fetchMock, SEND)[n - 1] as RequestInit) as {
    client_message_id: string
    content: string
  }
}

beforeEach(() => {
  let n = 0
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => {
    n += 1
    return `00000000-0000-4000-8000-00000000000${String(n)}` as `${string}-${string}-${string}-${string}-${string}`
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Uma rota de envio que o teste nao espera ver chamada. */
const NO_SEND: Route = () => Promise.reject(new Error('envio inesperado no teste'))

const ID_1 = '00000000-0000-4000-8000-000000000001'
const ID_2 = '00000000-0000-4000-8000-000000000002'

const preStreamError =
  (status: number, code: string): Route =>
  () =>
    Response.json({ code }, { status })

/** Deixa as promessas pendentes (a atualizacao silenciosa, o fim abortado) andarem. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

/**
 * Esvazia a fila de microtarefas sem relogio: uma resposta ja resolvida a mao
 * atravessa o `json()` e o `.then` do hook. Nao espera tempo nenhum -- quem
 * prova que basta e o teste que reprova sem a guarda.
 */
async function flushPromises() {
  await act(async () => {
    for (let n = 0; n < 50; n += 1) {
      await Promise.resolve()
    }
  })
}

describe('useTutorConversation: historico', () => {
  it('carrega o historico e o expoe em messages', async () => {
    const q1 = question(1, 'Oi', 'c1')
    const a1 = answer(2, 1, 'Olá')
    const { result } = await mountWith([q1, a1], NO_SEND)

    expect(result.current.history).toEqual({ status: 'loaded', messages: [q1, a1] })
    expect(result.current.messages).toEqual([q1, a1])
    expect(result.current.send).toEqual({ status: 'idle', answer: null })
    expect(result.current.retryTarget).toBeNull()
  })

  it('o historico que falha vira erro, e reloadHistory recarrega', async () => {
    routeFetch({
      [HISTORY]: (_init, call) =>
        call === 1 ? Response.json({}, { status: 500 }) : Response.json([]),
    })
    const { result } = renderHook(() => useTutorConversation())
    expect(result.current.messages).toEqual([])
    await waitFor(() => {
      expect(result.current.history).toEqual({ status: 'error' })
    })

    act(() => {
      result.current.reloadHistory()
    })
    expect(result.current.history).toEqual({ status: 'loading' })
    await waitFor(() => {
      expect(result.current.history).toEqual({ status: 'loaded', messages: [] })
    })
  })

  it('desmontar durante o carregamento aborta sem escrever erro', async () => {
    let signal: AbortSignal | undefined
    routeFetch({
      [HISTORY]: (init) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init?.signal ?? undefined
          signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    })
    const { unmount } = renderHook(() => useTutorConversation())
    unmount()
    await waitFor(() => {
      expect(signal?.aborted).toBe(true)
    })
    // Que o abort nao vira `error` nao se ve aqui (o React descarta o setState
    // depois do `unmount`): quem diz NAO e o caso do StrictMode, abaixo.
  })

  it('ignora o cancelamento do historico descartado pelo StrictMode', async () => {
    // O StrictMode monta, limpa e remonta o efeito no MESMO componente. A
    // limpeza aborta o primeiro pedido, e a rejeicao do abort chega com o
    // componente vivo -- sem a guarda de `signal.aborted`, ela vira `error`.
    // O segundo pedido fica segurado para o `error` aparecer se escrito.
    let releaseSecond: ((response: Response) => void) | undefined
    routeFetch({
      [HISTORY]: (init, call) =>
        new Promise<Response>((resolve, reject) => {
          if (call === 1) {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'))
            })
          } else {
            releaseSecond = resolve
          }
        }),
    })
    const { result } = renderHook(() => useTutorConversation(), { wrapper: StrictMode })
    await waitFor(() => {
      expect(releaseSecond).toBeDefined()
    })
    await settle()
    expect(result.current.history).toEqual({ status: 'loading' })

    act(() => {
      releaseSecond?.(Response.json([]))
    })
    await waitFor(() => {
      expect(result.current.history).toEqual({ status: 'loaded', messages: [] })
    })
  })

  it('no StrictMode, o envio sai com o sinal vivo', async () => {
    // O efeito de montagem roda, limpa (abortando) e roda de novo: um
    // controlador criado UMA vez ficaria abortado, e todo envio sairia morto.
    const q10 = question(10, 'Oi', 'x')
    const a11 = answer(11, 10, 'Olá')
    let signal: AbortSignal | null | undefined
    routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: (init) => {
        signal = init?.signal
        return streamResponse([sseFrame('user_message', q10), sseFrame('done', a11)])
      },
    })
    const { result } = renderHook(() => useTutorConversation(), { wrapper: StrictMode })
    await waitFor(() => {
      expect(result.current.history.status).toBe('loaded')
    })

    act(() => {
      result.current.setDraft('Oi')
    })
    act(() => {
      result.current.submit()
    })
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal?.aborted).toBe(false)
    await waitFor(() => {
      expect(result.current.send).toEqual({
        status: 'idle',
        answer: expect.objectContaining({ role: 'tutor' }),
      })
    })
    expect(result.current.messages).toEqual([q10, a11])
  })

  it('com o historico em erro, nao envia', async () => {
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json({}, { status: 500 }),
      [SEND]: NO_SEND,
    })
    const { result } = renderHook(() => useTutorConversation())
    await waitFor(() => {
      expect(result.current.history).toEqual({ status: 'error' })
    })

    act(() => {
      result.current.setDraft('Oi, Kairya')
    })
    expect(result.current.canSubmit).toBe(false)
    act(() => {
      result.current.submit()
    })
    expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
    expect(result.current.send).toEqual({ status: 'idle', answer: null })
  })
})

describe('useTutorConversation: envio', () => {
  it('enviar manda o id novo e o texto sem espacos nas pontas, e mantem o rascunho', async () => {
    const stream = controlledStream()
    const { result, fetchMock } = await mountWith([], () => stream.response)

    act(() => {
      result.current.setDraft('  Oi, Kairya \n')
    })
    act(() => {
      result.current.submit()
    })

    expect(sent(fetchMock, 1)).toEqual({ client_message_id: ID_1, content: 'Oi, Kairya' })
    expect(result.current.send.status).toBe('sending')
    expect(result.current.draft).toBe('  Oi, Kairya \n')
  })

  it('o user_message limpa o campo e passa a escrevendo', async () => {
    const q1 = question(1, 'Antiga', 'c1')
    const a1 = answer(2, 1, 'Resposta antiga')
    const q10 = question(10, 'Oi, Kairya', 'x')
    const stream = controlledStream()
    const { result } = await mountWith([q1, a1], () => stream.response)

    act(() => {
      result.current.setDraft('Oi, Kairya')
    })
    act(() => {
      result.current.submit()
    })
    stream.push(sseFrame('user_message', q10))

    await waitFor(() => {
      expect(result.current.send.status).toBe('writing')
    })
    expect(result.current.send).toMatchObject({ status: 'writing', question: q10, partial: '' })
    expect(result.current.draft).toBe('')
    // A pergunta em voo aparece depois do historico, ainda fora dele.
    expect(result.current.messages).toEqual([q1, a1, q10])
    expect(result.current.history).toEqual({ status: 'loaded', messages: [q1, a1] })
  })

  it('o user_message nao apaga o que foi digitado depois do envio', async () => {
    const q10 = question(10, 'Oi, Kairya', 'x')
    const stream = controlledStream()
    const { result } = await mountWith([], () => stream.response)

    act(() => {
      result.current.setDraft('Oi, Kairya')
    })
    act(() => {
      result.current.submit()
    })
    act(() => {
      result.current.setDraft('outra pergunta')
    })
    stream.push(sseFrame('user_message', q10))

    await waitFor(() => {
      expect(result.current.send.status).toBe('writing')
    })
    expect(result.current.draft).toBe('outra pergunta')
  })

  it('os delta se acumulam no parcial', async () => {
    const q10 = question(10, 'Oi', 'x')
    const stream = controlledStream()
    const { result } = await mountWith([], () => stream.response)

    act(() => {
      result.current.setDraft('Oi')
    })
    act(() => {
      result.current.submit()
    })
    stream.push(sseFrame('user_message', q10))
    stream.push(sseFrame('delta', { text: 'Bora, ' }))
    stream.push(sseFrame('delta', { text: 'vamos!' }))

    await waitFor(() => {
      expect(result.current.send).toMatchObject({ status: 'writing', partial: 'Bora, vamos!' })
    })
  })

  it('o done volta a idle e poe pergunta e resposta na lista, uma vez cada', async () => {
    const q1 = question(1, 'Antiga', 'c1')
    const a1 = answer(2, 1, 'Resposta antiga')
    const q10 = question(10, 'Oi', 'x')
    const a11 = answer(11, 10, 'Olá!')
    const { result } = await mountWith([q1, a1], () =>
      streamResponse([sseFrame('user_message', q10), sseFrame('done', a11)]),
    )

    act(() => {
      result.current.setDraft('Oi')
    })
    act(() => {
      result.current.submit()
    })

    await waitFor(() => {
      expect(result.current.send).toEqual({ status: 'idle', answer: a11 })
    })
    expect(result.current.messages).toEqual([q1, a1, q10, a11])
    expect(result.current.messages.filter((m) => m.id === 10)).toHaveLength(1)
  })

  it('o done de pergunta ja respondida nao duplica nada', async () => {
    const q10 = question(10, 'Me explica recursão', 'x')
    const a11 = answer(11, 10, 'Inteira')
    const { result, fetchMock } = await mountWith(
      // O servidor tinha terminado a resposta: a recarga ja a traz.
      (_init, call) => Response.json(call === 1 ? [] : [q10, a11]),
      (_init, call) =>
        call === 1
          ? streamResponse([sseFrame('user_message', q10), sseFrame('delta', { text: 'Int' })])
          : // O backend devolve a resposta que JA existe, com o mesmo id.
            streamResponse([sseFrame('user_message', q10), sseFrame('done', a11)]),
    )

    act(() => {
      result.current.setDraft('Me explica recursão')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('unknown')
    })

    act(() => {
      result.current.reloadHistory()
    })
    await waitFor(() => {
      expect(result.current.history).toEqual({ status: 'loaded', messages: [q10, a11] })
    })

    act(() => {
      result.current.retry()
    })
    await waitFor(() => {
      expect(result.current.send).toEqual({
        status: 'idle',
        answer: expect.objectContaining({ role: 'tutor' }),
      })
    })
    expect(result.current.messages).toEqual([q10, a11])
    expect(sent(fetchMock, 2).client_message_id).toBe(sent(fetchMock, 1).client_message_id)
  })

  it('o error no meio mantem o parcial, traduz o code e reenvia com o mesmo id', async () => {
    const q10 = question(10, 'Me explica recursão', 'x')
    const gravada = answer(11, 10, 'Meio', 'falhou')
    const { result, fetchMock } = await mountWith(
      (_init, call) => Response.json(call === 1 ? [] : [q10, gravada]),
      (_init, call) =>
        call === 1
          ? streamResponse([
              sseFrame('user_message', q10),
              sseFrame('delta', { text: 'Meio' }),
              sseFrame('error', { code: 'provedor_indisponivel' }),
            ])
          : streamResponse([
              sseFrame('user_message', q10),
              sseFrame('done', answer(12, 10, 'Inteira')),
            ]),
    )

    act(() => {
      result.current.setDraft('Me explica recursão')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })
    // O parcial entrou na lista, marcado -- e a atualizacao silenciosa trocou a
    // resposta provisoria pela linha que o servidor gravou.
    await waitFor(() => {
      expect(result.current.messages.map((m) => m.id)).toEqual([10, 11])
    })
    expect(result.current.messages[1]).toMatchObject({ status: 'falhou', content: 'Meio' })
    const failed = result.current.send
    expect(failed).toMatchObject({ partial: 'Meio', failure: { action: 'retry' } })
    expect(result.current.retryTarget).toEqual({
      clientMessageId: ID_1,
      content: 'Me explica recursão',
    })

    act(() => {
      result.current.retry()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('idle')
    })
    expect(sent(fetchMock, 2)).toEqual(sent(fetchMock, 1))
    // A tentativa que falhou continua na lista, marcada; a nova vem depois.
    expect(result.current.messages.map((m) => [m.id, m.status])).toEqual([
      [10, 'completa'],
      [11, 'falhou'],
      [12, 'completa'],
    ])
  })

  it('um error com code desconhecido e falha, nao resultado desconhecido (pendencia 49)', async () => {
    const q10 = question(10, 'Me explica recursão', 'x')
    const { result } = await mountWith(
      () => Response.json([]),
      () =>
        streamResponse([sseFrame('user_message', q10), sseFrame('error', { code: 'code_novo' })]),
    )

    act(() => {
      result.current.setDraft('Me explica recursão')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })
    expect(result.current.send).toMatchObject({
      failure: {
        message: 'tutoring.messageFailure.unrecognizedFailure.message',
        action: 'retry',
      },
    })
    expect(result.current.retryTarget).toEqual({
      clientMessageId: ID_1,
      content: 'Me explica recursão',
    })
  })

  // O backend nunca emite `error` sem `code` (`ErrorRead.code` e obrigatorio),
  // mas o cliente nao confia nisso: um corpo sem `code` utilizavel e o mesmo
  // caso de um `code` desconhecido, nao um resultado desconhecido.
  it.each([
    ['um objeto sem code', {}],
    ['um code nulo', { code: null }],
    ['um code que nao e texto', { code: 5 }],
    ['um corpo nulo', null],
  ])('um error com %s e falha nao reconhecida, nao resultado desconhecido', async (_caso, body) => {
    const q10 = question(10, 'Me explica recursão', 'x')
    const { result } = await mountWith(
      () => Response.json([]),
      () => streamResponse([sseFrame('user_message', q10), sseFrame('error', body)]),
    )

    act(() => {
      result.current.setDraft('Me explica recursão')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })
    expect(result.current.send).toMatchObject({
      failure: {
        message: 'tutoring.messageFailure.unrecognizedFailure.message',
        action: 'retry',
      },
    })
    expect(result.current.retryTarget).toEqual({
      clientMessageId: ID_1,
      content: 'Me explica recursão',
    })
  })

  it('a recusa descarta o parcial: a resposta provisoria entra vazia (pendencia 120)', async () => {
    const q10 = question(10, 'Pergunta recusada', 'x')
    const { result } = await mountWith(
      // A atualizacao silenciosa nunca chega: so a resposta provisoria conta.
      (_init, call) => (call === 1 ? Response.json([]) : new Promise<Response>(() => undefined)),
      () =>
        streamResponse([
          sseFrame('user_message', q10),
          sseFrame('delta', { text: 'Comeco recusado' }),
          sseFrame('error', { code: 'resposta_recusada' }),
        ]),
    )

    act(() => {
      result.current.setDraft('Pergunta recusada')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })
    expect(result.current.messages.map((m) => [m.id, m.status, m.content])).toEqual([
      [10, 'completa', 'Pergunta recusada'],
      [-1, 'falhou', ''],
    ])
    expect(result.current.retryTarget).toEqual({
      clientMessageId: ID_1,
      content: 'Pergunta recusada',
    })
  })

  it('o stream que acaba sem final e resultado desconhecido', async () => {
    const q10 = question(10, 'Oi', 'x')
    const { result, fetchMock } = await mountWith(
      (_init, call) => (call === 1 ? Response.json([]) : Response.json({}, { status: 500 })),
      (_init, call) =>
        call === 1
          ? streamResponse([sseFrame('user_message', q10), sseFrame('delta', { text: 'x' })])
          : controlledStream().response,
    )

    act(() => {
      result.current.setDraft('Oi')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('unknown')
    })
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
    })
    await settle()
    expect(result.current.messages.at(-1)).toMatchObject({
      id: -1,
      role: 'tutor',
      status: 'interrompida',
      content: 'x',
      reply_to_id: 10,
    })

    act(() => {
      result.current.retry()
    })
    expect(sent(fetchMock, 2).client_message_id).toBe(ID_1)
  })

  it('a queda no meio depois do user_message e resultado desconhecido', async () => {
    const q10 = question(10, 'Oi', 'x')
    const stream = controlledStream()
    const { result } = await mountWith([], () => stream.response)

    act(() => {
      result.current.setDraft('Oi')
    })
    act(() => {
      result.current.submit()
    })
    stream.push(sseFrame('user_message', q10))
    await waitFor(() => {
      expect(result.current.send.status).toBe('writing')
    })
    stream.fail(new TypeError('network error'))

    await waitFor(() => {
      expect(result.current.send.status).toBe('unknown')
    })
    expect(result.current.send).toMatchObject({ question: q10 })
  })

  it('o 503 antes do stream mantem o texto e marca indisponivel', async () => {
    const { result } = await mountWith([], preStreamError(503, 'provedor_nao_configurado'))

    act(() => {
      result.current.setDraft('Oi, Kairya')
    })
    act(() => {
      result.current.submit()
    })

    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })
    expect(result.current.send).toMatchObject({ failure: { action: 'unavailable' } })
    expect(result.current.draft).toBe('Oi, Kairya')
    expect(result.current.retryTarget).toBeNull()
  })

  it('o 409 mensagem_em_andamento mantem o texto e reenvia com o mesmo id', async () => {
    const q10 = question(10, 'Oi, Kairya', 'x')
    const { result, fetchMock } = await mountWith([], (init, call) =>
      call === 1
        ? preStreamError(409, 'mensagem_em_andamento')(init, call)
        : streamResponse([sseFrame('user_message', q10), sseFrame('done', answer(11, 10, 'Olá'))]),
    )

    act(() => {
      result.current.setDraft('Oi, Kairya')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })
    expect(result.current.draft).toBe('Oi, Kairya')

    act(() => {
      result.current.retry()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('idle')
    })
    expect(sent(fetchMock, 2)).toEqual({ client_message_id: ID_1, content: 'Oi, Kairya' })
  })

  it('o 409 operacao_reutilizada reenvia com id novo e o mesmo texto', async () => {
    const stream = controlledStream()
    const { result, fetchMock } = await mountWith([], (init, call) =>
      call === 1 ? preStreamError(409, 'operacao_reutilizada')(init, call) : stream.response,
    )

    act(() => {
      result.current.setDraft('Oi, Kairya')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })

    act(() => {
      result.current.retry()
    })
    expect(sent(fetchMock, 2)).toEqual({ client_message_id: ID_2, content: 'Oi, Kairya' })
  })

  it('enviar de novo o mesmo texto depois de operacao_reutilizada ganha id novo', async () => {
    // O "mesmo texto, mesmo id" (S15) tem uma excecao: o id de uma
    // `operacao_reutilizada` pertence a outro conteudo e seria recusado sempre.
    const stream = controlledStream()
    const { result, fetchMock } = await mountWith([], (init, call) =>
      call === 1 ? preStreamError(409, 'operacao_reutilizada')(init, call) : stream.response,
    )

    act(() => {
      result.current.setDraft('Oi, Kairya')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })

    act(() => {
      result.current.submit()
    })
    expect(sent(fetchMock, 1)).toEqual({ client_message_id: ID_1, content: 'Oi, Kairya' })
    expect(sent(fetchMock, 2)).toEqual({ client_message_id: ID_2, content: 'Oi, Kairya' })
  })

  it('o 422 pede edicao: texto mantido e nada a reenviar', async () => {
    const { result } = await mountWith([], () => Response.json({ detail: [] }, { status: 422 }))

    act(() => {
      result.current.setDraft('Oi, Kairya')
    })
    act(() => {
      result.current.submit()
    })

    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })
    expect(result.current.send).toMatchObject({ failure: { action: 'edit' } })
    expect(result.current.retryTarget).toBeNull()
    expect(result.current.draft).toBe('Oi, Kairya')
  })

  it('a rede fora antes do stream e resultado desconhecido, com o texto mantido', async () => {
    const stream = controlledStream()
    const { result, fetchMock } = await mountWith([], (_init, call) =>
      call === 1 ? Promise.reject(new TypeError('Failed to fetch')) : stream.response,
    )

    act(() => {
      result.current.setDraft('Oi, Kairya')
    })
    act(() => {
      result.current.submit()
    })

    await waitFor(() => {
      expect(result.current.send.status).toBe('unknown')
    })
    expect(result.current.send).toMatchObject({ question: null })
    expect(result.current.draft).toBe('Oi, Kairya')

    act(() => {
      result.current.retry()
    })
    expect(sent(fetchMock, 2).client_message_id).toBe(ID_1)
  })

  it('enviar de novo o mesmo texto depois de falha reusa o id; texto editado ganha id novo', async () => {
    const { result, fetchMock } = await mountWith([], preStreamError(409, 'mensagem_em_andamento'))

    act(() => {
      result.current.setDraft('Oi, Kairya')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })

    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })

    act(() => {
      result.current.setDraft('outra')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })

    expect(sent(fetchMock, 2)).toEqual({ client_message_id: ID_1, content: 'Oi, Kairya' })
    expect(sent(fetchMock, 3)).toEqual({ client_message_id: ID_2, content: 'outra' })
  })

  it('nao envia vazio, so espacos, acima do limite, nem com envio em andamento', async () => {
    const stream = controlledStream()
    const { result, fetchMock } = await mountWith([], () => stream.response)

    for (const text of ['', '   ', 'a'.repeat(4001)]) {
      act(() => {
        result.current.setDraft(text)
      })
      expect(result.current.canSubmit).toBe(false)
      act(() => {
        result.current.submit()
      })
    }
    expect(requestsTo(fetchMock, SEND)).toHaveLength(0)

    act(() => {
      result.current.setDraft('ok')
    })
    expect(result.current.canSubmit).toBe(true)
    act(() => {
      result.current.submit()
    })
    expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
    expect(result.current.send.status).toBe('sending')
    expect(result.current.canSubmit).toBe(false)

    act(() => {
      result.current.submit()
    })
    expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
  })

  it('desmontar durante o stream aborta o pedido e nao muda o estado', async () => {
    const q10 = question(10, 'Oi', 'x')
    const stream = controlledStream()
    let signal: AbortSignal | undefined
    const { result, unmount, fetchMock } = await mountWith([], (init) => {
      signal = init?.signal ?? undefined
      // Como o navegador: abortar derruba a leitura do corpo.
      signal?.addEventListener('abort', () => {
        stream.fail(new DOMException('Aborted', 'AbortError'))
      })
      return stream.response
    })

    act(() => {
      result.current.setDraft('Oi')
    })
    act(() => {
      result.current.submit()
    })
    stream.push(sseFrame('user_message', q10))
    await waitFor(() => {
      expect(result.current.send.status).toBe('writing')
    })

    unmount()
    expect(signal?.aborted).toBe(true)
    await settle()
    // Abortar nao e falha: nada de resposta provisoria nem atualizacao
    // silenciosa do historico. (O `send` depois do `unmount` nao diz nada: o
    // React descarta o setState de um componente desmontado, e o
    // `result.current` fica no ultimo render de qualquer jeito. O que diz NAO
    // e a contagem do historico: sem o retorno `aborted`, a queda viraria
    // `unknown` e pediria a atualizacao silenciosa.)
    expect(requestsTo(fetchMock, HISTORY)).toHaveLength(1)
  })

  it('evento de nome desconhecido e ignorado', async () => {
    const q10 = question(10, 'Oi', 'x')
    const a11 = answer(11, 10, 'Olá')
    const { result } = await mountWith([], () =>
      streamResponse([
        sseFrame('user_message', q10),
        sseFrame('evento_novo', {}),
        sseFrame('done', a11),
      ]),
    )

    act(() => {
      result.current.setDraft('Oi')
    })
    act(() => {
      result.current.submit()
    })

    await waitFor(() => {
      expect(result.current.send).toEqual({
        status: 'idle',
        answer: expect.objectContaining({ role: 'tutor' }),
      })
    })
    expect(result.current.messages).toEqual([q10, a11])
  })

  it('delta antes do user_message (fora do contrato) ainda mostra o texto', async () => {
    const a11 = answer(11, 10, 'x')
    const stream = controlledStream()
    const { result } = await mountWith([], () => stream.response)

    act(() => {
      result.current.setDraft('Oi')
    })
    act(() => {
      result.current.submit()
    })
    stream.push(sseFrame('delta', { text: 'x' }))

    await waitFor(() => {
      expect(result.current.send).toMatchObject({ status: 'writing', question: null, partial: 'x' })
    })
    expect(result.current.messages).toEqual([])

    stream.push(sseFrame('done', a11))
    stream.close()
    await waitFor(() => {
      expect(result.current.send).toEqual({
        status: 'idle',
        answer: expect.objectContaining({ role: 'tutor' }),
      })
    })
    expect(result.current.messages).toEqual([a11])
  })

  it('depois de recarregar, a ultima pergunta sem resposta completa pode ser reenviada', async () => {
    const q10 = question(10, 'Me explica recursão', 'cmid-10')
    const stream = controlledStream()
    const { result, fetchMock } = await mountWith(
      [q10, answer(11, 10, 'meio', 'interrompida')],
      () => stream.response,
    )

    expect(result.current.retryTarget).toEqual({
      clientMessageId: 'cmid-10',
      content: 'Me explica recursão',
    })

    act(() => {
      result.current.retry()
    })
    expect(sent(fetchMock, 1)).toEqual({
      client_message_id: 'cmid-10',
      content: 'Me explica recursão',
    })
  })

  it('o done que chega com a conversa recarregando nao se perde nem quebra', async () => {
    const q10 = question(10, 'Oi', 'x')
    const a11 = answer(11, 10, 'Olá')
    const stream = controlledStream()
    let releaseHistory: ((response: Response) => void) | undefined
    const { result, fetchMock } = await mountWith(
      (_init, call) =>
        call === 1
          ? Response.json([])
          : new Promise<Response>((resolve) => {
              releaseHistory = resolve
            }),
      () => stream.response,
    )

    act(() => {
      result.current.setDraft('Oi')
    })
    act(() => {
      result.current.submit()
    })
    stream.push(sseFrame('user_message', q10))
    await waitFor(() => {
      expect(result.current.send.status).toBe('writing')
    })

    act(() => {
      result.current.reloadHistory()
    })
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
    })

    stream.push(sseFrame('done', a11))
    stream.close()
    await waitFor(() => {
      expect(result.current.send).toEqual({
        status: 'idle',
        answer: expect.objectContaining({ role: 'tutor' }),
      })
    })
    // A lista recarregada e a fonte: o `done` nao a inventa.
    expect(result.current.history).toEqual({ status: 'loading' })
    expect(result.current.messages).toEqual([])

    act(() => {
      releaseHistory?.(Response.json([q10, a11]))
    })
    await waitFor(() => {
      expect(result.current.messages).toEqual([q10, a11])
    })
  })

  it('segunda pergunta depois de uma falha mantem o parcial marcado', async () => {
    const q10 = question(10, 'Me explica recursão', 'x')
    const stream = controlledStream()
    const { result } = await mountWith(
      (_init, call) => Response.json(call === 1 ? [] : [q10, answer(11, 10, 'Meio', 'falhou')]),
      (_init, call) =>
        call === 1
          ? streamResponse([
              sseFrame('user_message', q10),
              sseFrame('delta', { text: 'Meio' }),
              sseFrame('error', { code: 'provedor_indisponivel' }),
            ])
          : stream.response,
    )

    act(() => {
      result.current.setDraft('Me explica recursão')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.messages.map((m) => m.id)).toEqual([10, 11])
    })

    act(() => {
      result.current.setDraft('outra')
    })
    act(() => {
      result.current.submit()
    })
    expect(result.current.send.status).toBe('sending')
    expect(result.current.messages.map((m) => [m.id, m.status, m.content])).toEqual([
      [10, 'completa', 'Me explica recursão'],
      [11, 'falhou', 'Meio'],
    ])
  })

  it('a atualizacao silenciosa que falha mantem a resposta provisoria marcada', async () => {
    const q10 = question(10, 'Me explica recursão', 'x')
    const { result, fetchMock } = await mountWith(
      (_init, call) => (call === 1 ? Response.json([]) : Response.json({}, { status: 500 })),
      () =>
        streamResponse([
          sseFrame('user_message', q10),
          sseFrame('delta', { text: 'Meio' }),
          sseFrame('error', { code: 'provedor_indisponivel' }),
        ]),
    )

    act(() => {
      result.current.setDraft('Me explica recursão')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
    })
    // O GET sai antes do commit que poe a resposta provisoria na lista (o React
    // o agenda no Scheduler): espera-se a PRESENCA dela e so depois se deixa a
    // atualizacao que falha chegar, para a afirmacao de que ela nao a apaga.
    await waitFor(() => {
      expect(result.current.messages).toHaveLength(2)
    })
    await settle()

    expect(result.current.messages).toEqual([
      q10,
      expect.objectContaining({ id: -1, status: 'falhou', content: 'Meio' }),
    ])
    expect(result.current.history.status).toBe('loaded')
  })

  it('falha antes do stream nao poe nada na lista nem atualiza o historico', async () => {
    const q1 = question(1, 'Antiga', 'c1')
    const a1 = answer(2, 1, 'Resposta antiga')
    const { result, fetchMock } = await mountWith(
      [q1, a1],
      preStreamError(409, 'mensagem_em_andamento'),
    )

    act(() => {
      result.current.setDraft('Oi')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })
    await settle()

    expect(result.current.messages).toEqual([q1, a1])
    expect(requestsTo(fetchMock, HISTORY)).toHaveLength(1)
  })

  it('updateAction troca a acao na lista carregada, e nao faz nada durante o carregamento', async () => {
    const acao5: ActionRead = {
      id: 5,
      kind: 'create_mission',
      state: 'proposta',
      payload: {
        instructions: 'Ler o capítulo 3',
        completion_criterion: 'Resumo entregue',
        difficulty: 2,
        estimated_minutes: 30,
        deadline: '2027-01-10T13:00:00Z',
      },
      mission_id: null,
      error_code: null,
    }
    const q1 = question(1, 'Me passa uma missão', 'c1')
    const a2 = { ...answer(2, 1, 'Proponho esta.'), actions: [acao5] }
    const executada: ActionRead = { ...acao5, state: 'executada', mission_id: 42 }
    const { result } = await mountWith(
      (_init, call) => (call === 1 ? Response.json([q1, a2]) : new Promise<Response>(() => {})),
      NO_SEND,
    )

    act(() => {
      result.current.updateAction(executada)
    })
    expect(result.current.messages[1]?.actions).toEqual([executada])

    act(() => {
      result.current.reloadHistory()
    })
    act(() => {
      result.current.updateAction({ ...acao5, state: 'recusada' })
    })
    expect(result.current.history).toEqual({ status: 'loading' })
  })

  it('o error que chega com a conversa recarregando nao inventa lista', async () => {
    const q10 = question(10, 'Me explica recursão', 'x')
    const gravada = answer(11, 10, 'Meio', 'falhou')
    const stream = controlledStream()
    let releaseReload: ((response: Response) => void) | undefined
    const { result, fetchMock } = await mountWith(
      (_init, call) => {
        if (call === 1) {
          return Response.json([])
        }
        if (call === 2) {
          // A recarga pedida pela pessoa: fica pendente.
          return new Promise<Response>((resolve) => {
            releaseReload = resolve
          })
        }
        // A atualizacao silenciosa: chega ANTES da recarga.
        return Response.json([q10, gravada])
      },
      () => stream.response,
    )

    act(() => {
      result.current.setDraft('Me explica recursão')
    })
    act(() => {
      result.current.submit()
    })
    stream.push(sseFrame('user_message', q10))
    await waitFor(() => {
      expect(result.current.send.status).toBe('writing')
    })

    act(() => {
      result.current.reloadHistory()
    })
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
    })

    stream.push(sseFrame('delta', { text: 'Meio' }))
    stream.push(sseFrame('error', { code: 'provedor_indisponivel' }))
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(3)
    })
    await settle()
    // Nem a resposta provisoria nem a atualizacao silenciosa escrevem por cima
    // da recarga em curso: a lista que ela trouxer e a fonte.
    expect(result.current.history).toEqual({ status: 'loading' })

    act(() => {
      releaseReload?.(Response.json([q10, gravada]))
    })
    await waitFor(() => {
      expect(result.current.messages).toEqual([q10, gravada])
    })
  })

  it('o historico lento que chega depois do done nao desfaz a resposta', async () => {
    // A atualizacao silenciosa da falha sai ANTES do reenvio; se ela chega
    // depois do `done`, traz a lista de antes dele e nao pode sobrescreve-la.
    const q10 = question(10, 'Me explica recursão', 'x')
    const gravada = answer(11, 10, 'Meio', 'falhou')
    const a12 = answer(12, 10, 'Inteira')
    let releaseSilent: ((response: Response) => void) | undefined
    const { result, fetchMock } = await mountWith(
      (_init, call) =>
        call === 1
          ? Response.json([])
          : new Promise<Response>((resolve) => {
              releaseSilent = resolve
            }),
      (_init, call) =>
        call === 1
          ? streamResponse([
              sseFrame('user_message', q10),
              sseFrame('delta', { text: 'Meio' }),
              sseFrame('error', { code: 'provedor_indisponivel' }),
            ])
          : streamResponse([sseFrame('user_message', q10), sseFrame('done', a12)]),
    )

    act(() => {
      result.current.setDraft('Me explica recursão')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(result.current.send.status).toBe('failed')
    })
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
    })

    act(() => {
      result.current.retry()
    })
    await waitFor(() => {
      expect(result.current.send).toEqual({
        status: 'idle',
        answer: expect.objectContaining({ role: 'tutor' }),
      })
    })
    expect(result.current.messages.map((m) => m.id)).toEqual([10, -1, 12])

    act(() => {
      releaseSilent?.(Response.json([q10, gravada]))
    })
    await settle()
    expect(result.current.messages.map((m) => m.id)).toEqual([10, -1, 12])
    expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
  })

  it('de duas atualizacoes silenciosas, a mais antiga que chega por ultimo nao desfaz a mais nova', async () => {
    // Duas falhas seguidas: cada uma dispara uma atualizacao silenciosa, e
    // nenhum `done` entre elas avanca a geracao. Se a da PRIMEIRA falha chega
    // depois da da segunda, traz a lista de antes do segundo turno e nao pode
    // sobrescrever a mais nova.
    const q10 = question(10, 'Me explica recursão', 'x')
    const a11 = answer(11, 10, 'Meio', 'falhou')
    const a13 = answer(13, 10, 'Outro meio', 'falhou')
    const silent: ((response: Response) => void)[] = []
    const failingTurn = (text: string) =>
      streamResponse([
        sseFrame('user_message', q10),
        sseFrame('delta', { text }),
        sseFrame('error', { code: 'provedor_indisponivel' }),
      ])
    const { result, fetchMock } = await mountWith(
      (_init, call) =>
        call === 1
          ? Response.json([])
          : new Promise<Response>((resolve) => {
              silent.push(resolve)
            }),
      (_init, call) => failingTurn(call === 1 ? 'Meio' : 'Outro meio'),
    )

    act(() => {
      result.current.setDraft('Me explica recursão')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
    })
    // O GET sai na hora e o `failed` so aparece no commit seguinte, que o React
    // agenda no Scheduler: `retry` le o estado do ultimo render, entao espera-se
    // o estado (o botao que a pessoa clicaria), nao a ordem dos dois.
    await waitFor(() => {
      expect(result.current.send).toMatchObject({ status: 'failed', partial: 'Meio' })
    })
    act(() => {
      result.current.retry()
    })
    // `failed` ja era o estado antes do `retry`: so o parcial do SEGUNDO turno
    // prova que o reenvio aconteceu e que a segunda falha foi desenhada (o GET
    // dela, `silent[1]`, sai no mesmo handler que a desenha).
    await waitFor(() => {
      expect(result.current.send).toMatchObject({ status: 'failed', partial: 'Outro meio' })
    })
    expect(requestsTo(fetchMock, HISTORY)).toHaveLength(3)

    // A mais nova chega primeiro e vale.
    act(() => {
      silent[1]?.(Response.json([q10, a11, a13]))
    })
    await waitFor(() => {
      expect(result.current.messages.map((m) => m.id)).toEqual([10, 11, 13])
    })

    // A mais antiga chega depois e e descartada.
    act(() => {
      silent[0]?.(Response.json([q10, a11]))
    })
    await flushPromises()
    expect(result.current.messages.map((m) => m.id)).toEqual([10, 11, 13])
  })

  it('o done com a recarga em voo pede o historico de novo', async () => {
    // A recarga saiu ANTES do `done`: a lista dela pode ter a resposta ainda
    // `gerando`, vazia. O `done` a descarta e pede outra, que ja traz o fim.
    const q10 = question(10, 'Oi', 'x')
    const a11 = answer(11, 10, 'Olá')
    const stream = controlledStream()
    let releaseStale: ((response: Response) => void) | undefined
    const { result, fetchMock } = await mountWith(
      (_init, call) => {
        if (call === 1) {
          return Response.json([])
        }
        if (call === 2) {
          return new Promise<Response>((resolve) => {
            releaseStale = resolve
          })
        }
        return Response.json([q10, a11])
      },
      () => stream.response,
    )

    act(() => {
      result.current.setDraft('Oi')
    })
    act(() => {
      result.current.submit()
    })
    stream.push(sseFrame('user_message', q10))
    await waitFor(() => {
      expect(result.current.send.status).toBe('writing')
    })
    act(() => {
      result.current.reloadHistory()
    })
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
    })

    stream.push(sseFrame('done', a11))
    stream.close()
    await waitFor(() => {
      expect(result.current.send).toEqual({
        status: 'idle',
        answer: expect.objectContaining({ role: 'tutor' }),
      })
    })
    await waitFor(() => {
      expect(result.current.history).toEqual({ status: 'loaded', messages: [q10, a11] })
    })
    expect(requestsTo(fetchMock, HISTORY)).toHaveLength(3)

    act(() => {
      releaseStale?.(Response.json([q10, answer(11, 10, '', 'gerando')]))
    })
    await settle()
    expect(result.current.history).toEqual({ status: 'loaded', messages: [q10, a11] })
  })

  it('retry sem nada a repetir nao envia', async () => {
    const { result, fetchMock } = await mountWith([], NO_SEND)

    expect(result.current.retryTarget).toBeNull()
    act(() => {
      result.current.retry()
    })
    expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
  })
})

/** GET deliberadamente atrasado: o teste controla a ordem sem relógio. */
function delayedHistory() {
  let release!: (response: Response) => void
  const promise = new Promise<Response>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

const proposedAction: ActionRead = {
  id: 5,
  kind: 'create_mission',
  state: 'proposta',
  payload: {
    instructions: 'Revisar transações',
    completion_criterion: 'Explicar uma transação',
    difficulty: 2,
    estimated_minutes: 30,
    deadline: '2027-01-10T13:00:00Z',
  },
  mission_id: null,
  error_code: null,
}
const decidedActions: ActionRead[] = [
  { ...proposedAction, state: 'executada', mission_id: 42 },
  { ...proposedAction, state: 'recusada' },
  { ...proposedAction, state: 'falhou', error_code: 'prazo_expirado' },
]

const proposalQuestion = question(1, 'Me passa uma missão', 'c1')
const proposalAnswer = { ...answer(2, 1, 'Proponho esta.'), actions: [proposedAction] }
const failedQuestion = question(10, 'Outra pergunta', ID_1)
const failedAnswer = answer(11, 10, 'Prefixo seguro', 'falhou')

function failedActionTurn() {
  return streamResponse([
    sseFrame('user_message', failedQuestion),
    sseFrame('delta', { text: 'Prefixo seguro' }),
    sseFrame('error', { code: 'provedor_indisponivel' }),
  ])
}

describe('useTutorConversation: decisões durante a leitura do histórico', () => {
  it.each(decidedActions)(
    'preserva $state quando o GET silencioso anterior chega por último',
    async (decided) => {
      // Sem reconciliar o callback posterior, a resposta antiga reabre a proposta.
      const delayed = delayedHistory()
      const otherAction = { ...proposedAction, id: 6 }
      const original = { ...proposalAnswer, actions: [proposedAction, otherAction] }
      const { result, fetchMock } = await mountWith(
        (_init, call) =>
          call === 1 ? Response.json([proposalQuestion, original]) : delayed.promise,
        failedActionTurn,
      )
      act(() => {
        result.current.setDraft('Outra pergunta')
      })
      act(() => {
        result.current.submit()
      })
      await waitFor(() => {
        expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
      })
      act(() => {
        result.current.updateAction(decided)
        result.current.setDraft('Próximo rascunho')
      })
      expect(result.current.messages[1]?.actions).toEqual([decided, otherAction])
      act(() => {
        delayed.release(Response.json([proposalQuestion, original, failedQuestion, failedAnswer]))
      })
      await flushPromises()
      expect(result.current.history).toEqual({
        status: 'loaded',
        messages: [
          proposalQuestion,
          { ...original, actions: [decided, otherAction] },
          failedQuestion,
          failedAnswer,
        ],
      })
      expect(result.current.messages.map((message) => message.id)).toEqual([1, 2, 10, 11])
      expect(result.current.draft).toBe('Próximo rascunho')
      expect(result.current.send.status).toBe('failed')
      expect(result.current.retryTarget).toEqual({
        clientMessageId: ID_1,
        content: 'Outra pergunta',
      })
      expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
    },
  )

  it('a recarga em voo termina loaded com todas as decisões posteriores e sem duplicar mensagens', async () => {
    const delayed = delayedHistory()
    const second = { ...proposedAction, id: 6 }
    const third = { ...proposedAction, id: 7 }
    const original = { ...proposalAnswer, actions: [proposedAction, second, third] }
    const { result } = await mountWith(
      (_init, call) => (call === 1 ? Response.json([proposalQuestion, original]) : delayed.promise),
      NO_SEND,
    )
    act(() => {
      result.current.setDraft('Rascunho preservado')
    })
    act(() => {
      result.current.reloadHistory()
    })
    expect(result.current.history).toEqual({ status: 'loading' })
    const executed = { ...proposedAction, state: 'executada' as const, mission_id: 42 }
    const rejected = { ...second, state: 'recusada' as const }
    act(() => {
      result.current.updateAction(proposedAction)
      result.current.updateAction(executed)
      result.current.updateAction(rejected)
    })
    expect(result.current.history).toEqual({ status: 'loading' })
    act(() => {
      delayed.release(Response.json([proposalQuestion, original, failedQuestion, failedAnswer]))
    })
    await flushPromises()
    expect(result.current.history).toEqual({
      status: 'loaded',
      messages: [
        proposalQuestion,
        { ...original, actions: [executed, rejected, third] },
        failedQuestion,
        failedAnswer,
      ],
    })
    expect(result.current.draft).toBe('Rascunho preservado')
    expect(result.current.canSubmit).toBe(true)
  })

  it('a decisão anterior à recarga permite que a leitura posterior atualize a ação normalmente', async () => {
    const delayed = delayedHistory()
    const executed = { ...proposedAction, state: 'executada' as const, mission_id: 42 }
    const authoritative = {
      ...executed,
      payload: { ...executed.payload, instructions: 'Dados posteriores' },
    }
    const { result } = await mountWith(
      (_init, call) =>
        call === 1 ? Response.json([proposalQuestion, proposalAnswer]) : delayed.promise,
      NO_SEND,
    )
    act(() => {
      result.current.updateAction(executed)
    })
    act(() => {
      result.current.reloadHistory()
    })
    act(() => {
      delayed.release(
        Response.json([proposalQuestion, { ...proposalAnswer, actions: [authoritative] }]),
      )
    })
    await flushPromises()
    expect(result.current.messages).toEqual([
      proposalQuestion,
      { ...proposalAnswer, actions: [authoritative] },
    ])
    expect(result.current.history.status).toBe('loaded')
  })

  it('o GET silencioso posterior é autoritativo e não mantém override da decisão indefinidamente', async () => {
    const first = delayedHistory()
    const second = delayedHistory()
    const decided = decidedActions[0]!
    const authoritative = {
      ...decided,
      payload: { ...decided.payload, instructions: 'Dados posteriores' },
    }
    const { result, fetchMock } = await mountWith(
      (_init, call) =>
        call === 1
          ? Response.json([proposalQuestion, proposalAnswer])
          : call === 2
            ? first.promise
            : second.promise,
      failedActionTurn,
    )
    act(() => {
      result.current.setDraft('Outra pergunta')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
    })
    act(() => {
      result.current.updateAction(decided)
    })
    act(() => {
      first.release(Response.json([proposalQuestion, proposalAnswer, failedQuestion, failedAnswer]))
    })
    await flushPromises()
    expect(result.current.messages[1]?.actions).toEqual([decided])
    act(() => {
      result.current.retry()
    })
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(3)
    })
    act(() => {
      second.release(
        Response.json([
          proposalQuestion,
          { ...proposalAnswer, actions: [authoritative] },
          failedQuestion,
          failedAnswer,
        ]),
      )
    })
    await flushPromises()
    expect(result.current.messages).toEqual([
      proposalQuestion,
      { ...proposalAnswer, actions: [authoritative] },
      failedQuestion,
      failedAnswer,
    ])
  })

  it('a falha do GET silencioso anterior conserva a decisão e o parcial marcado', async () => {
    const delayed = delayedHistory()
    const decided = decidedActions[2]!
    const { result, fetchMock } = await mountWith(
      (_init, call) =>
        call === 1 ? Response.json([proposalQuestion, proposalAnswer]) : delayed.promise,
      failedActionTurn,
    )
    act(() => {
      result.current.setDraft('Outra pergunta')
    })
    act(() => {
      result.current.submit()
    })
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
    })
    act(() => {
      result.current.updateAction(decided)
    })
    act(() => {
      delayed.release(Response.json({}, { status: 500 }))
    })
    await flushPromises()
    expect(result.current.history.status).toBe('loaded')
    expect(result.current.messages).toEqual([
      proposalQuestion,
      { ...proposalAnswer, actions: [decided] },
      failedQuestion,
      expect.objectContaining({ id: -1, status: 'falhou', content: 'Prefixo seguro' }),
    ])
  })

  it('a rejeição da recarga anterior ao done não apaga o histórico e a decisão já carregados', async () => {
    const delayed = delayedHistory()
    const stream = controlledStream()
    const complete = answer(11, 10, 'Resposta completa')
    const executed = decidedActions[0]!
    const { result, fetchMock } = await mountWith(
      (_init, call) =>
        call === 1
          ? Response.json([proposalQuestion, proposalAnswer])
          : call === 2
            ? delayed.promise
            : Response.json([
                proposalQuestion,
                { ...proposalAnswer, actions: [executed] },
                failedQuestion,
                complete,
              ]),
      () => stream.response,
    )
    act(() => {
      result.current.setDraft('Outra pergunta')
    })
    act(() => {
      result.current.submit()
    })
    stream.push(sseFrame('user_message', failedQuestion))
    await waitFor(() => {
      expect(result.current.send.status).toBe('writing')
    })
    act(() => {
      result.current.reloadHistory()
    })
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
    })
    act(() => {
      result.current.updateAction(executed)
    })
    stream.push(sseFrame('done', complete))
    stream.close()
    // O `done` pede outra recarga: o GET sai num efeito, depois do commit do
    // `loading`, e só então o histórico volta a `loaded`.
    await waitFor(() => {
      expect(requestsTo(fetchMock, HISTORY)).toHaveLength(3)
    })
    await waitFor(() => {
      expect(result.current.history.status).toBe('loaded')
    })
    act(() => {
      delayed.release(Response.json({}, { status: 500 }))
    })
    await flushPromises()
    expect(result.current.history).toEqual({
      status: 'loaded',
      messages: [
        proposalQuestion,
        { ...proposalAnswer, actions: [executed] },
        failedQuestion,
        complete,
      ],
    })
    expect(result.current.send).toEqual({ status: 'idle', answer: complete })
    expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
  })
})

it('libera decisões da leitura silenciosa superada por recarga sem abortar GET ou mascarar o próximo', async () => {
  const oldSilent = delayedHistory()
  const reload = delayedHistory()
  const nextSilent = delayedHistory()
  const executed = decidedActions[0]!
  const failed = decidedActions[2]!
  const authoritative = {
    ...executed,
    payload: { ...executed.payload, instructions: 'Versão posterior do servidor' },
  }
  const owners: Map<unknown, unknown>[] = []
  const nativeSet = Map.prototype.set
  // Observa os recursos reais que retêm estas duas decisões, sem expor refs
  // em produção nem substituir seu armazenamento. O oráculo é o conteúdo
  // retido/liberado, não o número de chamadas de clear/set.
  vi.spyOn(Map.prototype, 'set').mockImplementation(function (
    this: Map<unknown, unknown>,
    key: unknown,
    value: unknown,
  ) {
    if ((value === executed || value === failed) && !owners.includes(this)) {
      owners.push(this)
    }
    return nativeSet.call(this, key, value)
  })
  const { result, fetchMock } = await mountWith(
    (_init, call) =>
      call === 1
        ? Response.json([proposalQuestion, proposalAnswer])
        : call === 2
          ? oldSilent.promise
          : call === 3
            ? reload.promise
            : nextSilent.promise,
    failedActionTurn,
  )
  act(() => result.current.setDraft('Outra pergunta'))
  act(() => result.current.submit())
  await waitFor(() => expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2))
  act(() => result.current.updateAction(executed))
  const superseded = owners[0]!
  expect(superseded).toBeDefined()
  expect([...superseded.values()]).toEqual([executed])
  const silentSignal = requestsTo(fetchMock, HISTORY)[1]!.signal!

  act(() => result.current.reloadHistory())
  await waitFor(() => expect(requestsTo(fetchMock, HISTORY)).toHaveLength(3))
  // A promessa antiga continua pendente, mas seus dados já não têm utilidade.
  expect([...superseded.values()]).toEqual([])
  expect(silentSignal.aborted).toBe(false)
  act(() => {
    result.current.updateAction(failed)
    result.current.setDraft('Rascunho conservado')
  })
  expect([...superseded.values()]).toEqual([])
  expect(owners[1]).toBeDefined()
  expect([...owners[1]!.values()]).toEqual([failed])
  act(() =>
    reload.release(Response.json([proposalQuestion, proposalAnswer, failedQuestion, failedAnswer])),
  )
  await flushPromises()
  expect(result.current.history).toEqual({
    status: 'loaded',
    messages: [
      proposalQuestion,
      { ...proposalAnswer, actions: [failed] },
      failedQuestion,
      failedAnswer,
    ],
  })
  expect([...owners[1]!.values()]).toEqual([])
  expect(result.current.draft).toBe('Rascunho conservado')
  expect(result.current.canSubmit).toBe(true)

  act(() => result.current.retry())
  await waitFor(() => expect(requestsTo(fetchMock, HISTORY)).toHaveLength(4))
  const latest = [
    proposalQuestion,
    { ...proposalAnswer, actions: [authoritative] },
    failedQuestion,
    failedAnswer,
  ]
  act(() => nextSilent.release(Response.json(latest)))
  await flushPromises()
  expect(result.current.history).toEqual({ status: 'loaded', messages: latest })
  act(() => oldSilent.release(Response.json([proposalQuestion, proposalAnswer])))
  await flushPromises()
  expect(result.current.history).toEqual({ status: 'loaded', messages: latest })
  expect(silentSignal.aborted).toBe(false)
  expect(requestsTo(fetchMock, SEND)).toHaveLength(2)
})

describe('useTutorConversation: recuperação local por conta', () => {
  const scopeA = { accountId: 'a', sessionId: 'sa', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' }
  let database: import('../../shared/storage/localDatabase').LocalDatabase
  beforeEach(async () => {
    const { IDBFactory, IDBKeyRange } = await import('fake-indexeddb')
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const { openLocalDatabase } = await import('../../shared/storage/localDatabase')
    database = await openLocalDatabase()
    await database.activateSession(scopeA)
    const { setSessionContext } = await import('../../shared/api/sessionContext')
    setSessionContext({ scope: scopeA, csrfToken: 'test-csrf' })
  })
  afterEach(async () => {
    database.close()
    const { setSessionContext } = await import('../../shared/api/sessionContext')
    setSessionContext({ scope: null, csrfToken: null })
  })

  it('reload_unknown_turn_reuses_exact_message sem enviar ao reabrir', async () => {
    const saved = new Map<string, MessageRead>()
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([...saved.values()]),
      [SEND]: (init, call) => {
        const body = jsonBody(init!) as { client_message_id: string; content: string }
        const q = question(10, body.content, body.client_message_id)
        saved.set(body.client_message_id, q)
        return call === 1
          ? streamResponse([])
          : streamResponse([
              sseFrame('user_message', q),
              sseFrame('done', answer(11, 10, 'Resposta')),
            ])
      },
    })
    const first = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(first.result.current.canEdit).toBe(true))
    act(() => first.result.current.setDraft('  Como estudar?  '))
    await waitFor(() => expect(first.result.current.draftStatus.status).toBe('saved'))
    act(() => first.result.current.submit())
    await waitFor(() => expect(first.result.current.send.status).toBe('unknown'))
    first.unmount()
    const reopened = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
    expect(reopened.result.current.draft).toBe('  Como estudar?  ')
    expect(reopened.result.current.retryTarget).toEqual({
      clientMessageId: ID_1,
      content: 'Como estudar?',
    })
    expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
    act(() => reopened.result.current.retry())
    await waitFor(() => expect(reopened.result.current.send.status).toBe('idle'))
    expect(sent(fetchMock, 1)).toEqual({ client_message_id: ID_1, content: 'Como estudar?' })
    expect(sent(fetchMock, 2)).toEqual({ client_message_id: ID_1, content: 'Como estudar?' })
    expect(saved.size).toBe(1)
    expect(reopened.result.current.messages.map((m) => m.id)).toEqual([10, 11])
    const { listOperations } = await import('../../shared/storage/pendingOperations')
    await waitFor(async () => expect(await listOperations(scopeA)).toEqual([]))
  })

  it.each([
    [429, 'ai_limit_exceeded'],
    [503, 'ai_unavailable'],
  ])(
    'o %i %s encerra a operação, guarda o rascunho e repete com o mesmo id',
    async (status, code) => {
      const fetchMock = routeFetch({
        [HISTORY]: () => Response.json([]),
        [SEND]: (init, call) =>
          call === 1
            ? preStreamError(status, code)(init, call)
            : streamResponse([
                sseFrame('user_message', question(10, 'Como estudar?', ID_1)),
                sseFrame('done', answer(11, 10, 'Resposta')),
              ]),
      })
      const { listOperations } = await import('../../shared/storage/pendingOperations')
      const hook = renderHook(() => useTutorConversation(scopeA))
      await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
      act(() => hook.result.current.setDraft('Como estudar?'))
      act(() => hook.result.current.submit())
      await waitFor(() => expect(hook.result.current.send.status).toBe('failed'))
      expect(hook.result.current.draft).toBe('Como estudar?')
      // Nada foi gravado no servidor: reabrir não pode mostrar resultado desconhecido.
      expect(await listOperations(scopeA)).toEqual([])

      act(() => hook.result.current.retry())
      await waitFor(() => expect(hook.result.current.send.status).toBe('idle'))
      expect(sent(fetchMock, 2)).toEqual({ client_message_id: ID_1, content: 'Como estudar?' })
      expect(sent(fetchMock, 2)).toEqual(sent(fetchMock, 1))
      expect(hook.result.current.messages.map((m) => m.id)).toEqual([10, 11])
    },
  )

  it('failed_prepare_prevents_post e conserva o texto', async () => {
    const fetchMock = routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Minha pergunta'))
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('saved'))
    const operations = await import('../../shared/storage/pendingOperations')
    vi.spyOn(operations, 'prepareOperation').mockRejectedValueOnce(new Error('disco sem espaço'))
    act(() => hook.result.current.submit())
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('error'))
    expect(hook.result.current.draft).toBe('Minha pergunta')
    expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
  })

  it('typing_while_streaming_keeps_new_draft também ao reabrir', async () => {
    const stream = controlledStream()
    routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: () => stream.response })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Primeira pergunta'))
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('saved'))
    act(() => hook.result.current.submit())
    await waitFor(() => expect(hook.result.current.send.status).toBe('sending'))
    act(() => hook.result.current.setDraft('Texto novo'))
    act(() => stream.push(sseFrame('user_message', question(10, 'Primeira pergunta', ID_1))))
    act(() => stream.push(sseFrame('done', answer(11, 10, 'Resposta antiga'))))
    stream.close()
    await waitFor(() => expect(hook.result.current.send.status).toBe('idle'))
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('saved'))
    expect(hook.result.current.draft).toBe('Texto novo')
    hook.unmount()
    const reopened = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
    expect(reopened.result.current.draft).toBe('Texto novo')
  })

  async function seedDraft(content: string, revision = 1) {
    const { saveDraft } = await import('../../shared/storage/draftRepository')
    const { tutorDraftCodec } = await import('./tutorDraft')
    const now = Date.now()
    return saveDraft(
      scopeA,
      {
        kind: 'tutor-message',
        resourceKey: 'tutor:composer',
        payload: { content, revision },
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 86400000).toISOString(),
      },
      null,
      tutorDraftCodec,
    )
  }

  it('bloqueia edição e envio até ler o banco, sem substituir texto recuperado', async () => {
    const saved = await seedDraft('Texto recuperado', 7)
    const drafts = await import('../../shared/storage/draftRepository')
    let release!: (value: typeof saved) => void
    vi.spyOn(drafts, 'readDraft').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const fetchMock = routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
    const hook = renderHook(() => useTutorConversation(scopeA))
    expect(hook.result.current.canEdit).toBe(false)
    act(() => {
      hook.result.current.setDraft('Não pode sobrescrever')
      hook.result.current.submit()
      hook.result.current.retry()
    })
    expect(hook.result.current.canSubmit).toBe(false)
    await act(async () => release(saved))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    expect(hook.result.current.draft).toBe('Texto recuperado')
    expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
  })

  describe('offerDraft', () => {
    const PHRASE = 'Com base na minha semana, o que devo estudar agora?'

    /** Segura a leitura do rascunho salvo até o teste decidir o que o banco devolve. */
    async function holdDraftRead() {
      const drafts = await import('../../shared/storage/draftRepository')
      let resolve!: (saved: Awaited<ReturnType<typeof seedDraft>> | null) => void
      let reject!: (error: Error) => void
      vi.spyOn(drafts, 'readDraft').mockImplementationOnce(
        () =>
          new Promise((onResolve, onReject) => {
            resolve = onResolve as typeof resolve
            reject = onReject
          }),
      )
      return {
        resolve: (saved: Parameters<typeof resolve>[0]) => resolve(saved),
        reject: (error: Error) => reject(error),
      }
    }

    function mountScoped(send: Route = NO_SEND) {
      const fetchMock = routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: send })
      const hook = renderHook(({ scope }) => useTutorConversation(scope), {
        initialProps: { scope: scopeA },
      })
      return { ...hook, fetchMock }
    }

    async function storedContent() {
      const { readDraft } = await import('../../shared/storage/draftRepository')
      const { tutorDraftCodec } = await import('./tutorDraft')
      return (await readDraft(scopeA, 'tutor:composer', tutorDraftCodec))?.payload.content
    }

    it('espera o rascunho salvo e não o substitui', async () => {
      const saved = await seedDraft('minha dúvida sobre limites')
      const held = await holdDraftRead()
      const { result } = mountScoped()

      act(() => result.current.offerDraft(PHRASE))
      expect(result.current.draft).toBe('')
      await act(async () => held.resolve(saved))

      await waitFor(() => expect(result.current.canEdit).toBe(true))
      expect(result.current.draft).toBe('minha dúvida sobre limites')
      await act(() => result.current.flushDraftWrites())
      expect(await storedContent()).toBe('minha dúvida sobre limites')
    })

    it.each([
      ['sem rascunho salvo', null],
      ['com rascunho só de espaços', '  \n '],
    ])('%s, a frase entra depois da carga e vira rascunho, sem enviar', async (_case, content) => {
      const saved = content === null ? null : await seedDraft(content)
      const held = await holdDraftRead()
      const { result, fetchMock } = mountScoped()

      act(() => result.current.offerDraft(PHRASE))
      await act(async () => held.resolve(saved))

      await waitFor(() => expect(result.current.draft).toBe(PHRASE))
      await waitFor(() => expect(result.current.draftStatus.status).toBe('saved'))
      expect(await storedContent()).toBe(PHRASE)
      expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
    })

    it('com a atividade congelada quando a carga termina, o pedido pendente não é gravado', async () => {
      const coordinator = new ActivityCoordinator()
      const held = await holdDraftRead()
      routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
      const { result } = renderHook(() => useTutorConversation(scopeA, coordinator))
      act(() => result.current.offerDraft(PHRASE))

      const lease = coordinator.tryFreeze(coordinator.getSnapshot().revision)
      expect(lease).not.toBeNull()
      await act(async () => held.resolve(null))

      await waitFor(() => expect(result.current.canEdit).toBe(true))
      expect(result.current.draft).toBe('')
      await act(() => result.current.flushDraftWrites())
      expect(await storedContent()).toBeUndefined()
    })

    it('o pedido pendente entra como uma atividade, encerrada logo depois', async () => {
      const coordinator = new ActivityCoordinator()
      const tryStart = vi.spyOn(coordinator, 'tryStart')
      const held = await holdDraftRead()
      routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
      const { result } = renderHook(() => useTutorConversation(scopeA, coordinator))
      act(() => result.current.offerDraft(PHRASE))
      expect(tryStart).not.toHaveBeenCalled()

      await act(async () => held.resolve(null))

      await waitFor(() => expect(result.current.draft).toBe(PHRASE))
      expect(tryStart).toHaveBeenCalledOnce()
      expect(coordinator.getSnapshot().busy).toBe(false)
    })

    it('um pedido novo substitui o pendente', async () => {
      const held = await holdDraftRead()
      const { result } = mountScoped()

      act(() => result.current.offerDraft('Frase antiga'))
      act(() => result.current.offerDraft(PHRASE))
      await act(async () => held.resolve(null))

      await waitFor(() => expect(result.current.draft).toBe(PHRASE))
    })

    it('o pedido atendido não volta quando o campo é limpo e a conversa recarrega', async () => {
      const held = await holdDraftRead()
      const { result } = mountScoped()
      act(() => result.current.offerDraft(PHRASE))
      await act(async () => held.resolve(null))
      await waitFor(() => expect(result.current.draft).toBe(PHRASE))

      act(() => result.current.setDraft(''))
      act(() => result.current.reloadHistory())
      await waitFor(() => expect(result.current.history.status).toBe('loaded'))
      expect(result.current.draft).toBe('')
    })

    it('com o rascunho carregado, entra na hora; o clique duplo não duplica', async () => {
      const { result } = mountScoped()
      await waitFor(() => expect(result.current.canEdit).toBe(true))

      act(() => {
        result.current.offerDraft(PHRASE)
        result.current.offerDraft(PHRASE)
      })
      expect(result.current.draft).toBe(PHRASE)
    })

    it('não troca o que a pessoa já digitou', async () => {
      const { result } = mountScoped()
      await waitFor(() => expect(result.current.canEdit).toBe(true))
      act(() => result.current.setDraft('Texto meu'))

      act(() => result.current.offerDraft(PHRASE))
      expect(result.current.draft).toBe('Texto meu')
    })

    it('durante o envio não escreve, nem depois que ele termina', async () => {
      const stream = controlledStream()
      const { result } = mountScoped(() => stream.response)
      await waitFor(() => expect(result.current.canEdit).toBe(true))
      await waitFor(() => expect(result.current.history.status).toBe('loaded'))
      act(() => result.current.setDraft('Pergunta'))
      act(() => result.current.submit())
      stream.push(sseFrame('user_message', question(10, 'Pergunta', ID_1)))
      await waitFor(() => expect(result.current.send.status).toBe('writing'))
      expect(result.current.draft).toBe('')

      act(() => result.current.offerDraft(PHRASE))
      expect(result.current.draft).toBe('')
      stream.push(sseFrame('done', answer(11, 10, 'Resposta')))
      stream.close()
      await waitFor(() => expect(result.current.send.status).toBe('idle'))
      expect(result.current.draft).toBe('')
    })

    it('com falha ao ler o rascunho não escreve; lido depois, o rascunho salvo fica', async () => {
      await seedDraft('Texto salvo')
      const held = await holdDraftRead()
      const { result } = mountScoped()

      act(() => result.current.offerDraft(PHRASE))
      await act(async () => held.reject(new Error('armazenamento indisponível')))
      await waitFor(() => expect(result.current.draftStatus.status).toBe('error'))
      act(() => result.current.offerDraft(PHRASE))
      expect(result.current.draft).toBe('')
      expect(await storedContent()).toBe('Texto salvo')

      act(() => result.current.reloadHistory())
      await waitFor(() => expect(result.current.canEdit).toBe(true))
      expect(result.current.draft).toBe('Texto salvo')
    })

    it('a troca de conta descarta o pedido pendente e o callback antigo', async () => {
      const held = await holdDraftRead()
      const { result, rerender } = mountScoped()
      const oldOffer = result.current.offerDraft
      act(() => oldOffer('Frase de A'))

      const scopeB = { ...scopeA, accountId: 'b', sessionId: 'sb', epoch: 2 }
      await database.activateSession(scopeB)
      const { setSessionContext } = await import('../../shared/api/sessionContext')
      setSessionContext({ scope: scopeB, csrfToken: 'b-csrf' })
      rerender({ scope: scopeB })
      await waitFor(() => expect(result.current.canEdit).toBe(true))
      expect(result.current.draft).toBe('')

      await act(async () => {
        held.resolve(null)
        oldOffer('Frase tardia de A')
      })
      expect(result.current.draft).toBe('')
    })
  })

  it('uma hidratação de A atrasada não altera B, nem por callback antigo', async () => {
    const saved = await seedDraft('Texto de A')
    const drafts = await import('../../shared/storage/draftRepository')
    let release!: (value: typeof saved) => void
    vi.spyOn(drafts, 'readDraft').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
    const hook = renderHook(({ scope }) => useTutorConversation(scope), {
      initialProps: { scope: scopeA },
    })
    const oldEdit = hook.result.current.setDraft
    const scopeB = { ...scopeA, accountId: 'b', sessionId: 'sb', epoch: 2 }
    await database.activateSession(scopeB)
    const { setSessionContext } = await import('../../shared/api/sessionContext')
    setSessionContext({ scope: scopeB, csrfToken: 'b-csrf' })
    hook.rerender({ scope: scopeB })
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Texto de B'))
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('saved'))
    await act(async () => {
      release(saved)
      oldEdit('A tardio')
    })
    expect(hook.result.current.draft).toBe('Texto de B')
    expect(hook.result.current.messages).toEqual([])
  })

  it.each(['account', 'epoch', 'legacy'] as const)(
    'scope do gesto precede prepare pendente: %s',
    async (variant) => {
      const operations = await import('../../shared/storage/pendingOperations')
      const realPrepare = operations.prepareOperation
      let release!: () => void
      const paused = new Promise<void>((resolve) => {
        release = resolve
      })
      let prepared = false
      vi.spyOn(operations, 'prepareOperation').mockImplementationOnce(async (scope, operation) => {
        await realPrepare(scope, operation)
        prepared = true
        await paused
      })
      const fetchMock = routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
      const hook = renderHook(
        ({ scope }) => useTutorConversation(variant === 'legacy' ? undefined : scope),
        { initialProps: { scope: scopeA } },
      )
      await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
      act(() => hook.result.current.setDraft('Corpo privado de A'))
      act(() => hook.result.current.submit())
      await waitFor(() => expect(prepared).toBe(true))
      const oldSubmit = hook.result.current.submit
      const scopeB = {
        ...scopeA,
        accountId: variant === 'epoch' ? 'a' : 'b',
        sessionId: 'sb',
        epoch: 2,
      }
      await database.activateSession(scopeB)
      const { setSessionContext } = await import('../../shared/api/sessionContext')
      setSessionContext({ scope: scopeB, csrfToken: 'b-csrf' })
      hook.rerender({ scope: scopeB })
      await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
      act(() => hook.result.current.setDraft('Texto novo da sessão atual'))
      await act(async () => {
        release()
        oldSubmit()
      })
      await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('saved'))
      expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
      expect(hook.result.current.draft).toBe('Texto novo da sessão atual')
      expect(hook.result.current.messages).toEqual([])
    },
  )

  it('fechar durante o stream conserva operação antes do primeiro evento', async () => {
    const stream = controlledStream()
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () => stream.response,
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Pergunta antes de fechar'))
    act(() => hook.result.current.submit())
    await waitFor(() => expect(requestsTo(fetchMock, SEND)).toHaveLength(1))
    hook.unmount()
    const reopened = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
    expect(reopened.result.current.send.status).toBe('unknown')
    expect(reopened.result.current.retryTarget).toEqual({
      clientMessageId: ID_1,
      content: 'Pergunta antes de fechar',
    })
    expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
    expect(new Headers(requestsTo(fetchMock, SEND)[0]?.headers).get('X-Session-ID')).toBe('sa')
  })

  it('eventos e histórico de A que chegam após trocar conta não aparecem em B', async () => {
    const stream = controlledStream()
    let releaseHistory!: (response: Response) => void
    const fetchMock = routeFetch({
      [HISTORY]: (_init, call) =>
        call === 2
          ? new Promise((resolve) => {
              releaseHistory = resolve
            })
          : Response.json([]),
      [SEND]: () => stream.response,
    })
    const hook = renderHook(({ scope }) => useTutorConversation(scope), {
      initialProps: { scope: scopeA },
    })
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('A'))
    act(() => hook.result.current.submit())
    await waitFor(() => expect(requestsTo(fetchMock, SEND)).toHaveLength(1))
    act(() => hook.result.current.reloadHistory())
    const scopeB = { ...scopeA, accountId: 'b', sessionId: 'sb', epoch: 2 }
    await database.activateSession(scopeB)
    const { setSessionContext } = await import('../../shared/api/sessionContext')
    await act(async () => {
      setSessionContext({ scope: scopeB, csrfToken: 'b' })
      stream.push(
        sseFrame('user_message', question(10, 'A', ID_1)) +
          sseFrame('delta', { text: 'Privado' }) +
          sseFrame('done', answer(11, 10, 'Resposta de A')),
      )
      hook.rerender({ scope: scopeB })
      releaseHistory(Response.json([question(10, 'A', ID_1)]))
    })
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    expect(hook.result.current.send).toEqual({ status: 'idle', answer: null })
    expect(hook.result.current.messages).toEqual([])
    expect(hook.result.current.draft).toBe('')
  })

  it('uma resposta recuperada reconcilia apenas a operação correspondente e conserva o draft novo', async () => {
    const firstFetch = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () => streamResponse([]),
    })
    const first = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(first.result.current.canEdit).toBe(true))
    act(() => first.result.current.setDraft('Antiga'))
    act(() => first.result.current.submit())
    await waitFor(() => expect(first.result.current.send.status).toBe('unknown'))
    act(() => first.result.current.setDraft('Nova pergunta'))
    await waitFor(() => expect(first.result.current.draftStatus.status).toBe('saved'))
    first.unmount()
    expect(requestsTo(firstFetch, SEND)).toHaveLength(1)
    const fetchMock = routeFetch({
      [HISTORY]: () =>
        Response.json([question(10, 'Antiga', ID_1), answer(11, 10, 'Já respondida')]),
      [SEND]: NO_SEND,
    })
    const reopened = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
    await waitFor(() => expect(reopened.result.current.retryTarget).toBeNull())
    expect(reopened.result.current.draft).toBe('Nova pergunta')
    const { listOperations } = await import('../../shared/storage/pendingOperations')
    await waitFor(async () => expect(await listOperations(scopeA)).toEqual([]))
    expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
  })

  it('conflito CAS preserva o texto local e a revisão da outra aba sem POST', async () => {
    const drafts = await import('../../shared/storage/draftRepository')
    const { tutorDraftCodec } = await import('./tutorDraft')
    const fetchMock = routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    await seedDraft('Outra aba')
    act(() => hook.result.current.setDraft('Minha edição'))
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('error'))
    act(() => hook.result.current.submit())
    await waitFor(() => expect(hook.result.current.send.status).toBe('idle'))
    expect(hook.result.current.draft).toBe('Minha edição')
    expect(
      (await drafts.readDraft(scopeA, 'tutor:composer', tutorDraftCodec))?.payload.content,
    ).toBe('Outra aba')
    expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
  })

  it('user_message de outro envio e resposta de outra pergunta não reconciliam o campo', async () => {
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () =>
        streamResponse([
          sseFrame('user_message', question(12, 'Outra pergunta', 'outro-id')),
          sseFrame('done', answer(13, 12, 'Resposta alheia')),
        ]),
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Minha pergunta'))
    act(() => hook.result.current.submit())
    await waitFor(() => expect(hook.result.current.send.status).toBe('unknown'))
    expect(hook.result.current.draft).toBe('Minha pergunta')
    expect(hook.result.current.messages).toEqual([])
    expect(sent(fetchMock, 1).content).toBe('Minha pergunta')
  })

  async function seedOperation(
    body: unknown = { client_message_id: ID_1, content: 'Antiga' },
    extra: Partial<import('../../shared/storage/pendingOperations').PendingOperation> = {},
  ) {
    const { prepareOperation } = await import('../../shared/storage/pendingOperations')
    await prepareOperation(scopeA, {
      ownerId: 'a',
      kind: 'tutor-message',
      resourceKey: 'tutor:composer',
      operationId: ID_1,
      requestBody: body,
      fingerprint: JSON.stringify(body),
      state: 'unknown',
      createdAt: '2026-12-04T12:00:00Z',
      ...extra,
    })
  }

  it('deltas após user_message alheio não entram no parcial', async () => {
    routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () =>
        streamResponse([
          sseFrame('user_message', question(10, 'Alheia', ID_2)),
          sseFrame('delta', { text: 'Parcial de outra pergunta' }),
        ]),
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Minha pergunta'))
    act(() => hook.result.current.submit())
    await waitFor(() => expect(hook.result.current.send.status).toBe('unknown'))
    expect(hook.result.current.send).toMatchObject({ partial: '', question: null })
  })

  it.each([
    { client_message_id: ID_1, content: 1 },
    { client_message_id: 1, content: 'Antiga' },
    { client_message_id: ID_2, content: 'Antiga' },
    { client_message_id: ID_1, content: 'Antiga', extra: true },
  ])(
    'dados de operação incompatíveis bloqueiam hidratação sem sobrescrever o banco: %j',
    async (body) => {
      await seedOperation(body)
      const fetchMock = routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
      const hook = renderHook(() => useTutorConversation(scopeA))
      await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('error'))
      expect(hook.result.current.canEdit).toBe(false)
      act(() => {
        hook.result.current.setDraft('Outro texto')
        hook.result.current.submit()
      })
      const { listOperations } = await import('../../shared/storage/pendingOperations')
      expect((await listOperations(scopeA))[0]?.requestBody).toEqual(body)
      expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
    },
  )

  it('fingerprint divergente não autoriza reenvio do corpo corrompido', async () => {
    await seedOperation(undefined, { fingerprint: 'incompatível' })
    const fetchMock = routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('error'))
    expect(hook.result.current.canEdit).toBe(false)
    act(() => hook.result.current.retry())
    expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
  })

  it('não hidrata operação de outra feature ou recurso e permite recuperar falha de leitura explicitamente', async () => {
    await seedOperation(undefined, { kind: 'evidence' })
    await seedOperation(
      { client_message_id: ID_2, content: 'Outra' },
      { operationId: ID_2, resourceKey: 'outro' },
    )
    const drafts = await import('../../shared/storage/draftRepository')
    vi.spyOn(drafts, 'readDraft').mockRejectedValueOnce(
      new Error('armazenamento temporariamente indisponível'),
    )
    routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('error'))
    act(() => hook.result.current.reloadHistory())
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    expect(hook.result.current.retryTarget).toBeNull()
  })

  it('troca de contexto sem rerender durante await impede fetch do corpo capturado em A', async () => {
    const operations = await import('../../shared/storage/pendingOperations')
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let waiting = false
    vi.spyOn(operations, 'prepareOperation').mockImplementationOnce(async () => {
      waiting = true
      await gate
    })
    const fetchMock = routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
    const hook = renderHook(() => useTutorConversation())
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('A privada'))
    act(() => hook.result.current.submit())
    await waitFor(() => expect(waiting).toBe(true))
    const { setSessionContext } = await import('../../shared/api/sessionContext')
    setSessionContext({ scope: { ...scopeA, accountId: 'b', epoch: 2 }, csrfToken: 'b' })
    await act(async () => release())
    expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
    expect(hook.result.current.draft).toBe('A privada')
  })

  it('troca para estado sem identidade remove conteúdo e bloqueia callback antigo', async () => {
    routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
    const hook = renderHook(() => useTutorConversation())
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Texto de A'))
    const oldEdit = hook.result.current.setDraft
    const { setSessionContext } = await import('../../shared/api/sessionContext')
    setSessionContext({ scope: null, csrfToken: null })
    hook.rerender()
    expect(hook.result.current.draft).toBe('')
    expect(hook.result.current.canEdit).toBe(true)
    act(() => oldEdit('A não volta'))
    expect(hook.result.current.draft).toBe('')
  })

  it('dois gestos no mesmo tick preparam e enviam uma única operação', async () => {
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () => streamResponse([]),
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Pergunta única'))
    act(() => {
      const submit = hook.result.current.submit
      submit()
      submit()
    })
    await waitFor(() => expect(hook.result.current.send.status).toBe('unknown'))
    expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
  })

  it.each(['resolve', 'reject'] as const)(
    'gravação pendente de A não publica estado depois da troca: %s',
    async (result) => {
      const drafts = await import('../../shared/storage/draftRepository')
      const originalSave = drafts.saveDraft
      let release!: () => void
      let waiting = false
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      vi.spyOn(drafts, 'saveDraft').mockImplementationOnce(async (...args) => {
        const saved = await originalSave(...args)
        waiting = true
        await gate
        if (result === 'reject') throw new Error('Falha tardia do armazenamento')
        return saved
      })
      const fetchMock = routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
      const hook = renderHook(() => useTutorConversation(scopeA))
      await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
      act(() => {
        hook.result.current.setDraft('A')
        hook.result.current.setDraft('A mais recente')
      })
      act(() => hook.result.current.submit())
      await waitFor(() => expect(waiting).toBe(true))
      expect(hook.result.current.draftStatus.status).toBe('saving')
      const { setSessionContext } = await import('../../shared/api/sessionContext')
      setSessionContext({ scope: { ...scopeA, accountId: 'b', epoch: 2 }, csrfToken: 'b' })
      await act(async () => release())
      expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
      expect(hook.result.current.draftStatus.status).toBe('saving')
    },
  )

  it.each(['resolve', 'reject'] as const)(
    'hidratação encerrada não aplica conclusão tardia: %s',
    async (result) => {
      const saved = await seedDraft('Texto de A')
      const drafts = await import('../../shared/storage/draftRepository')
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      vi.spyOn(drafts, 'readDraft').mockImplementationOnce(async () => {
        await gate
        if (result === 'reject') throw new Error('Falha de leitura tardia')
        return saved
      })
      routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
      const hook = renderHook(() => useTutorConversation(scopeA))
      const { setSessionContext } = await import('../../shared/api/sessionContext')
      setSessionContext({ scope: { ...scopeA, accountId: 'b', epoch: 2 }, csrfToken: 'b' })
      await act(async () => release())
      expect(hook.result.current.canEdit).toBe(false)
      expect(hook.result.current.draftStatus.status).toBe('loading')
      expect(hook.result.current.draft).toBe('')
    },
  )

  it.each(['gerando', 'interrompida', 'falhou'] as const)(
    'histórico %s mantém decisão de retry coerente sem enviar automaticamente',
    async (status) => {
      await seedOperation()
      const q = question(10, 'Antiga', ID_1)
      const a = answer(11, 10, '', status)
      const fetchMock = routeFetch({ [HISTORY]: () => Response.json([q, a]), [SEND]: NO_SEND })
      const hook = renderHook(() => useTutorConversation(scopeA))
      await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
      const operations = await import('../../shared/storage/pendingOperations')
      // Uma falha histórica não identifica a tentativa unknown atual (I2).
      expect(await operations.listOperations(scopeA)).toHaveLength(1)
      expect(hook.result.current.retryTarget).toEqual({ clientMessageId: ID_1, content: 'Antiga' })
      expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
    },
  )

  it('falha ao encerrar operação conserva corpo e texto novo, e reabrir reconcilia sem POST', async () => {
    const operations = await import('../../shared/storage/pendingOperations')
    vi.spyOn(operations, 'settleOperation').mockRejectedValue(new Error('Falha local ao encerrar'))
    const stream = controlledStream()
    const q = question(10, 'Antiga', ID_1)
    const a = answer(11, 10, 'Persistida')
    let completed = false
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json(completed ? [q, a] : []),
      [SEND]: () => stream.response,
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Antiga'))
    act(() => hook.result.current.submit())
    await waitFor(() => expect(requestsTo(fetchMock, SEND)).toHaveLength(1))
    act(() => hook.result.current.setDraft('Nova pergunta'))
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('saved'))
    act(() => {
      stream.push(sseFrame('user_message', q) + sseFrame('done', a))
      completed = true
    })
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('error'))
    expect(hook.result.current.draft).toBe('Nova pergunta')
    expect((await operations.listOperations(scopeA))[0]?.requestBody).toEqual({
      client_message_id: ID_1,
      content: 'Antiga',
    })
    hook.unmount()
    vi.mocked(operations.settleOperation).mockRestore()
    const reopened = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
    await waitFor(() => expect(reopened.result.current.retryTarget).toBeNull())
    expect(reopened.result.current.draft).toBe('Nova pergunta')
    expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
  })

  it.each(['resolve', 'reject'] as const)(
    'reconciliação do histórico antiga não afeta sessão nova: %s',
    async (result) => {
      await seedOperation()
      const operations = await import('../../shared/storage/pendingOperations')
      let release!: () => void
      let waiting = false
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const realSettle = operations.settleOperation
      vi.spyOn(operations, 'settleOperation').mockImplementationOnce(async (...args) => {
        waiting = true
        await gate
        if (result === 'reject') throw new Error('Falha antiga')
        await realSettle(...args)
      })
      const q = question(10, 'Antiga', ID_1)
      routeFetch({
        [HISTORY]: (_init, call) => Response.json(call === 1 ? [q, answer(11, 10, 'Fim')] : []),
        [SEND]: NO_SEND,
      })
      const hook = renderHook(({ scope }) => useTutorConversation(scope), {
        initialProps: { scope: scopeA },
      })
      await waitFor(() => expect(waiting).toBe(true))
      // Mantém o mesmo contexto HTTP até o settle terminar, mas desmonta A:
      // o abort da montagem é uma guarda independente da identidade HTTP.
      hook.unmount()
      await act(async () => release())
      const reopened = renderHook(() => useTutorConversation(scopeA))
      await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
      expect(reopened.result.current.messages).toEqual([])
      expect(reopened.result.current.draftStatus.status).not.toBe('error')
    },
  )

  it('falha tardia ao encerrar envio de A não altera o editor de B', async () => {
    const operations = await import('../../shared/storage/pendingOperations')
    let reject!: (error: Error) => void
    let waiting = false
    vi.spyOn(operations, 'settleOperation').mockImplementationOnce(() => {
      waiting = true
      return new Promise((_resolve, no) => {
        reject = no
      })
    })
    const q = question(10, 'Antiga', ID_1)
    routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () =>
        streamResponse([sseFrame('user_message', q), sseFrame('done', answer(11, 10, 'Fim'))]),
    })
    const hook = renderHook(({ scope }) => useTutorConversation(scope), {
      initialProps: { scope: scopeA },
    })
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Antiga'))
    act(() => hook.result.current.submit())
    await waitFor(() => expect(waiting).toBe(true))
    const scopeB = { ...scopeA, accountId: 'b', sessionId: 'sb', epoch: 2 }
    await database.activateSession(scopeB)
    const { setSessionContext } = await import('../../shared/api/sessionContext')
    setSessionContext({ scope: scopeB, csrfToken: 'b' })
    hook.rerender({ scope: scopeB })
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Texto de B'))
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('saved'))
    await act(async () => reject(new Error('Falha antiga')))
    expect(hook.result.current.draftStatus.status).toBe('saved')
    expect(hook.result.current.draft).toBe('Texto de B')
    expect(hook.result.current.send).toEqual({ status: 'idle', answer: null })
  })

  it('unknown não expira com o rascunho e retry mantém o corpo exato', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-04T12:00:00Z'))
    await seedDraft('Antiga')
    await seedOperation()
    vi.mocked(Date.now).mockReturnValue(Date.parse('2027-02-04T12:00:00Z'))
    const q = question(10, 'Antiga', ID_1)
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () =>
        streamResponse([sseFrame('user_message', q), sseFrame('done', answer(11, 10, 'Fim'))]),
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    expect(hook.result.current.draft).toBe('')
    expect(hook.result.current.retryTarget).toEqual({ clientMessageId: ID_1, content: 'Antiga' })
    act(() => hook.result.current.retry())
    await waitFor(() => expect(hook.result.current.send.status).toBe('idle'))
    expect(sent(fetchMock, 1)).toEqual({ client_message_id: ID_1, content: 'Antiga' })
  })

  it('editar e voltar ao mesmo texto enquanto envia ainda conserva a nova revisão', async () => {
    const stream = controlledStream()
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () => stream.response,
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Pergunta'))
    act(() => hook.result.current.submit())
    await waitFor(() => expect(requestsTo(fetchMock, SEND)).toHaveLength(1))
    act(() => {
      hook.result.current.setDraft('Mudou')
      hook.result.current.setDraft('Pergunta')
    })
    act(() => stream.push(sseFrame('user_message', question(10, 'Pergunta', ID_1))))
    await waitFor(() => expect(hook.result.current.send.status).toBe('writing'))
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('saved'))
    expect(hook.result.current.draft).toBe('Pergunta')
    stream.close()
  })

  it('falha ao preparar retry conserva a operação desconhecida e o próximo retry usa o mesmo ID', async () => {
    await seedOperation()
    const operations = await import('../../shared/storage/pendingOperations')
    const q = question(10, 'Antiga', ID_1)
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () =>
        streamResponse([sseFrame('user_message', q), sseFrame('done', answer(11, 10, 'Fim'))]),
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    vi.spyOn(operations, 'prepareOperation').mockRejectedValueOnce(new Error('Falha local'))
    act(() => hook.result.current.retry())
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('error'))
    expect(hook.result.current.retryTarget).toEqual({ clientMessageId: ID_1, content: 'Antiga' })
    expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
    act(() => hook.result.current.retry())
    await waitFor(() => expect(hook.result.current.send.status).toBe('idle'))
    expect(sent(fetchMock, 1)).toEqual({ client_message_id: ID_1, content: 'Antiga' })
  })

  it('callbacks de decisão e reload da árvore antiga não mudam B', async () => {
    const proposal = decidedActions[0]!
    const message = { ...answer(11, 10, 'B'), actions: [proposal] }
    const fetchMock = routeFetch({
      [HISTORY]: (_init, call) => Response.json(call === 1 ? [] : [message]),
      [SEND]: NO_SEND,
    })
    const hook = renderHook(({ scope }) => useTutorConversation(scope), {
      initialProps: { scope: scopeA },
    })
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    const oldUpdate = hook.result.current.updateAction
    const oldReload = hook.result.current.reloadHistory
    const scopeB = { ...scopeA, accountId: 'b', sessionId: 'sb', epoch: 2 }
    await database.activateSession(scopeB)
    const { setSessionContext } = await import('../../shared/api/sessionContext')
    setSessionContext({ scope: scopeB, csrfToken: 'b' })
    hook.rerender({ scope: scopeB })
    await waitFor(() => expect(hook.result.current.messages).toEqual([message]))
    act(() => oldUpdate({ ...proposal, state: 'recusada' } as ActionRead))
    expect(hook.result.current.messages).toEqual([message])
    act(() => oldReload())
    await flushPromises()
    expect(hook.result.current.messages).toEqual([message])
    expect(requestsTo(fetchMock, HISTORY)).toHaveLength(2)
  })

  it('o corpo do retry é capturado antes do await e não acompanha mutação do alvo exposto', async () => {
    await seedOperation()
    const operations = await import('../../shared/storage/pendingOperations')
    const realPrepare = operations.prepareOperation
    let release!: () => void
    let waiting = false
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(operations, 'prepareOperation').mockImplementationOnce(async (...args) => {
      await realPrepare(...args)
      waiting = true
      await gate
    })
    const q = question(10, 'Antiga', ID_1)
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () =>
        streamResponse([sseFrame('user_message', q), sseFrame('done', answer(11, 10, 'Fim'))]),
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    const target = hook.result.current.retryTarget!
    act(() => hook.result.current.retry())
    await waitFor(() => expect(waiting).toBe(true))
    target.content = 'Mutação depois do gesto'
    await act(async () => release())
    await waitFor(() => expect(requestsTo(fetchMock, SEND)).toHaveLength(1))
    expect(sent(fetchMock, 1)).toEqual({ client_message_id: ID_1, content: 'Antiga' })
  })

  it('operações são recuperadas pela criação e não pela ordem aleatória dos IDs', async () => {
    await seedOperation(
      { client_message_id: ID_2, content: 'Mais antiga' },
      { operationId: ID_2, createdAt: '2026-12-04T01:00:00Z' },
    )
    await seedOperation()
    routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    expect(hook.result.current.retryTarget).toEqual({ clientMessageId: ID_1, content: 'Antiga' })
    const { listOperations } = await import('../../shared/storage/pendingOperations')
    expect(await listOperations(scopeA)).toHaveLength(2)
  })

  it('error sem confirmação da pergunta correspondente não encerra uma operação desconhecida', async () => {
    await seedOperation()
    routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () =>
        streamResponse([
          sseFrame('user_message', question(10, 'Outra', ID_2)),
          sseFrame('error', { code: 'provedor_indisponivel' }),
        ]),
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.retry())
    await waitFor(() => expect(hook.result.current.send.status).not.toBe('sending'))
    expect(hook.result.current.send.status).toBe('unknown')
    const { listOperations } = await import('../../shared/storage/pendingOperations')
    expect(await listOperations(scopeA)).toHaveLength(1)
  })

  it('error confirmado da pergunta correspondente encerra unknown sem apagar texto novo', async () => {
    await seedOperation()
    const q = question(10, 'Antiga', ID_1)
    routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () =>
        streamResponse([
          sseFrame('user_message', q),
          sseFrame('error', { code: 'provedor_indisponivel' }),
        ]),
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Texto novo'))
    act(() => hook.result.current.retry())
    await waitFor(() => expect(hook.result.current.send.status).toBe('failed'))
    const { listOperations } = await import('../../shared/storage/pendingOperations')
    await waitFor(async () => expect(await listOperations(scopeA)).toEqual([]))
    expect(hook.result.current.draft).toBe('Texto novo')
    expect(hook.result.current.retryTarget).toEqual({ clientMessageId: ID_1, content: 'Antiga' })
  })

  it('retry de prepared promove a operação a unknown antes do primeiro POST', async () => {
    await seedOperation(undefined, { state: 'prepared' })
    const stream = controlledStream()
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () => stream.response,
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.retry())
    await waitFor(() => expect(requestsTo(fetchMock, SEND)).toHaveLength(1))
    const { listOperations } = await import('../../shared/storage/pendingOperations')
    expect((await listOperations(scopeA))[0]?.state).toBe('unknown')
    stream.close()
  })

  it.each([
    [409, 'mensagem_em_andamento'],
    [503, 'provedor_nao_configurado'],
    [503, 'ai_unavailable'],
    [429, 'limite_diario_da_tutoria'],
    [422, null],
  ])(
    'I1: retry HTTP %i não resolve unknown anterior e reabertura conserva ID/corpo',
    async (status, code) => {
      await seedOperation()
      await seedDraft('Composer novo', 9)
      const operations = await import('../../shared/storage/pendingOperations')
      const original = (await operations.listOperations(scopeA))[0]!
      const realSettle = operations.settleOperation
      const settlements: Promise<void>[] = []
      vi.spyOn(operations, 'settleOperation').mockImplementation((...args) => {
        const work = realSettle(...args)
        settlements.push(work)
        return work
      })
      const other = question(20, 'Outra pergunta em voo', ID_2)
      const fetchMock = routeFetch({
        [HISTORY]: () => Response.json([other, answer(21, 20, '', 'gerando')]),
        [SEND]: () => Response.json({ code }, { status }),
      })
      const first = renderHook(() => useTutorConversation(scopeA))
      await waitFor(() => expect(first.result.current.canEdit).toBe(true))
      act(() => first.result.current.retry())
      await waitFor(() => expect(first.result.current.send.status).toBe('failed'))
      await act(async () => {
        await Promise.all(settlements)
      })
      first.unmount()
      const reopened = renderHook(() => useTutorConversation(scopeA))
      await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
      expect(await operations.listOperations(scopeA)).toEqual([original])
      expect(reopened.result.current.retryTarget).toEqual({
        clientMessageId: ID_1,
        content: 'Antiga',
      })
      expect(reopened.result.current.draft).toBe('Composer novo')
      expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
      expect(sent(fetchMock, 1)).toEqual({ client_message_id: ID_1, content: 'Antiga' })
    },
  )

  it.each([false, true])(
    'I2: final SSE aguarda settle antes do próximo retry; histórico falhado=%s',
    async (keepFailedHistory) => {
      await seedOperation()
      await seedDraft('Composer novo', 9)
      const operations = await import('../../shared/storage/pendingOperations')
      const realSettle = operations.settleOperation
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let settling = false
      vi.spyOn(operations, 'settleOperation').mockImplementation(async (...args) => {
        settling = true
        await gate
        await realSettle(...args)
      })
      const q = question(10, 'Antiga', ID_1)
      const failed = answer(11, 10, '', 'falhou')
      let posts = 0
      const fetchMock = routeFetch({
        [HISTORY]: () => Response.json(keepFailedHistory && posts > 0 ? [q, failed] : []),
        [SEND]: () => {
          posts += 1
          return posts === 1
            ? streamResponse([
                sseFrame('user_message', q),
                sseFrame('error', { code: 'provedor_indisponivel' }),
              ])
            : streamResponse([])
        },
      })
      const hook = renderHook(() => useTutorConversation(scopeA))
      await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
      act(() => hook.result.current.retry())
      await waitFor(() => expect(settling).toBe(true))
      try {
        act(() => hook.result.current.retry())
        await flushPromises()
        await act(async () => {
          await operations.listOperations(scopeA)
        })
        expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
      } finally {
        await act(async () => release())
      }
      await waitFor(() => expect(hook.result.current.send.status).toBe('failed'))
      act(() => hook.result.current.retry())
      await waitFor(() => expect(hook.result.current.send.status).toBe('unknown'))
      expect(await operations.listOperations(scopeA)).toMatchObject([
        { requestBody: { client_message_id: ID_1, content: 'Antiga' }, state: 'unknown' },
      ])
      hook.unmount()
      const reopened = renderHook(() => useTutorConversation(scopeA))
      await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
      await waitFor(() => expect(reopened.result.current.history.status).toBe('loaded'))
      expect(await operations.listOperations(scopeA)).toHaveLength(1)
      expect(reopened.result.current.retryTarget).toEqual({
        clientMessageId: ID_1,
        content: 'Antiga',
      })
      expect(reopened.result.current.draft).toBe('Composer novo')
      expect(requestsTo(fetchMock, SEND)).toHaveLength(2)
      expect(sent(fetchMock, 1)).toEqual(sent(fetchMock, 2))
    },
  )

  it('I2: settle do histórico é serializado com o prepare explícito e preserva a operação posterior', async () => {
    await seedOperation()
    await seedDraft('Composer novo', 9)
    const operations = await import('../../shared/storage/pendingOperations')
    const realSettle = operations.settleOperation
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let settling = false
    vi.spyOn(operations, 'settleOperation').mockImplementationOnce(async (...args) => {
      settling = true
      await gate
      await realSettle(...args)
    })
    const q = question(10, 'Antiga', ID_1)
    const fetchMock = routeFetch({
      [HISTORY]: (_init, call) =>
        Response.json(call === 1 ? [q, answer(11, 10, 'Já completa')] : []),
      [SEND]: () => streamResponse([]),
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(settling).toBe(true))
    try {
      act(() => hook.result.current.retry())
      await flushPromises()
      await act(async () => {
        await operations.listOperations(scopeA)
      })
      expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
    } finally {
      await act(async () => release())
    }
    await waitFor(() => expect(hook.result.current.send.status).toBe('unknown'))
    expect(await operations.listOperations(scopeA)).toHaveLength(1)
    hook.unmount()
    const reopened = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
    expect(await operations.listOperations(scopeA)).toHaveLength(1)
    expect(reopened.result.current.retryTarget).toEqual({
      clientMessageId: ID_1,
      content: 'Antiga',
    })
    expect(reopened.result.current.draft).toBe('Composer novo')
    expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
  })

  it('I2: reabrir antes do commit antigo conserva a fila e o retry posterior', async () => {
    await seedOperation()
    const operations = await import('../../shared/storage/pendingOperations')
    const realSettle = operations.settleOperation
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let settling = false
    vi.spyOn(operations, 'settleOperation').mockImplementationOnce(async (...args) => {
      settling = true
      await gate
      await realSettle(...args)
    })
    const q = question(10, 'Antiga', ID_1)
    let posts = 0
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () => {
        posts += 1
        return posts === 1
          ? streamResponse([
              sseFrame('user_message', q),
              sseFrame('error', { code: 'provedor_indisponivel' }),
            ])
          : streamResponse([])
      },
    })
    const first = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(first.result.current.canEdit).toBe(true))
    act(() => first.result.current.retry())
    await waitFor(() => expect(settling).toBe(true))
    first.unmount()
    const reopened = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
    try {
      act(() => reopened.result.current.retry())
      await flushPromises()
      await act(async () => {
        await operations.listOperations(scopeA)
      })
      expect(requestsTo(fetchMock, SEND)).toHaveLength(1)
    } finally {
      await act(async () => release())
    }
    await waitFor(() => expect(reopened.result.current.send.status).toBe('unknown'))
    expect(await operations.listOperations(scopeA)).toHaveLength(1)
    reopened.unmount()
    const again = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(again.result.current.canEdit).toBe(true))
    expect(await operations.listOperations(scopeA)).toHaveLength(1)
    expect(again.result.current.retryTarget).toEqual({ clientMessageId: ID_1, content: 'Antiga' })
    expect(requestsTo(fetchMock, SEND)).toHaveLength(2)
  })

  it('I2: resposta longa antiga não comprova finalização da tentativa unknown atual', async () => {
    await seedOperation()
    const q = question(10, 'Antiga', ID_1)
    const a = {
      ...answer(11, 10, 'Parcial', 'interrompida'),
      error_code: 'resposta_longa' as const,
    }
    const operations = await import('../../shared/storage/pendingOperations')
    const realSettle = operations.settleOperation
    const pending: Promise<void>[] = []
    vi.spyOn(operations, 'settleOperation').mockImplementation((...args) => {
      const work = realSettle(...args)
      pending.push(work)
      return work
    })
    routeFetch({ [HISTORY]: () => Response.json([q, a]), [SEND]: NO_SEND })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    await waitFor(() => expect(hook.result.current.history.status).toBe('loaded'))
    await act(async () => {
      await Promise.all(pending)
    })
    expect(await operations.listOperations(scopeA)).toHaveLength(1)
  })

  it('I2: abortar leitura antiga libera retry após reabrir sem aceitar eventos tardios', async () => {
    const stream = controlledStream()
    let posts = 0
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () => {
        posts += 1
        return posts === 1 ? stream.response : streamResponse([])
      },
    })
    const first = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(first.result.current.canEdit).toBe(true))
    act(() => first.result.current.setDraft('Antiga'))
    act(() => first.result.current.submit())
    await waitFor(() => expect(requestsTo(fetchMock, SEND)).toHaveLength(1))
    first.unmount()
    const reopened = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
    act(() => reopened.result.current.setDraft('Texto novo'))
    act(() => reopened.result.current.retry())
    try {
      await waitFor(() => expect(requestsTo(fetchMock, SEND)).toHaveLength(2))
      await waitFor(() => expect(reopened.result.current.send.status).toBe('unknown'))
    } finally {
      stream.push(
        sseFrame('user_message', question(10, 'Antiga', ID_1)) +
          sseFrame('done', answer(11, 10, 'Antiga tardia')),
      )
      stream.close()
    }
    await flushPromises()
    expect(reopened.result.current.send.status).toBe('unknown')
    expect(reopened.result.current.draft).toBe('Texto novo')
    expect(reopened.result.current.messages).toEqual([])
    const { listOperations } = await import('../../shared/storage/pendingOperations')
    expect(await listOperations(scopeA)).toHaveLength(1)
  })

  it.each([false, true])(
    'I2: reconciliações duplicadas não repetem delete; desmontar=%s',
    async (unmountBeforeCommit) => {
      await seedOperation()
      const operations = await import('../../shared/storage/pendingOperations')
      const realSettle = operations.settleOperation
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let deletes = 0
      vi.spyOn(operations, 'settleOperation').mockImplementation(async (...args) => {
        deletes += 1
        await gate
        await realSettle(...args)
      })
      const q = question(10, 'Antiga', ID_1)
      const fetchMock = routeFetch({
        [HISTORY]: () => Response.json([q, answer(11, 10, 'Completa')]),
        [SEND]: NO_SEND,
      })
      const hook = renderHook(() => useTutorConversation(scopeA))
      await waitFor(() => expect(deletes).toBe(1))
      try {
        act(() => hook.result.current.setDraft('Novo draft'))
        await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('saved'))
        if (unmountBeforeCommit) hook.unmount()
      } finally {
        await act(async () => release())
      }
      await waitFor(async () => expect(await operations.listOperations(scopeA)).toEqual([]))
      await flushPromises()
      expect(deletes).toBe(1)
      if (!unmountBeforeCommit) hook.unmount()
      const reopened = renderHook(() => useTutorConversation(scopeA))
      await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
      expect(reopened.result.current.draft).toBe('Novo draft')
      expect(reopened.result.current.retryTarget).toBeNull()
      expect(requestsTo(fetchMock, SEND)).toHaveLength(0)
    },
  )

  it('I2: falha no settle libera retry sem perder unknown diante de histórico falhado', async () => {
    await seedOperation()
    const operations = await import('../../shared/storage/pendingOperations')
    vi.spyOn(operations, 'settleOperation').mockRejectedValueOnce(
      new Error('commit local recusado'),
    )
    const q = question(10, 'Antiga', ID_1)
    let posts = 0
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json(posts > 0 ? [q, answer(11, 10, '', 'falhou')] : []),
      [SEND]: () => {
        posts += 1
        return posts === 1
          ? streamResponse([
              sseFrame('user_message', q),
              sseFrame('error', { code: 'provedor_indisponivel' }),
            ])
          : streamResponse([])
      },
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.retry())
    await waitFor(() => expect(hook.result.current.send.status).toBe('failed'))
    expect(hook.result.current.draftStatus.status).toBe('error')
    act(() => hook.result.current.retry())
    await waitFor(() => expect(hook.result.current.send.status).toBe('unknown'))
    expect(await operations.listOperations(scopeA)).toHaveLength(1)
    hook.unmount()
    const reopened = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
    expect(await operations.listOperations(scopeA)).toHaveLength(1)
    expect(requestsTo(fetchMock, SEND)).toHaveLength(2)
  })

  it('flushDraftWrites drena tail estável das edições sem aguardar o stream', async () => {
    const drafts = await import('../../shared/storage/draftRepository')
    const realSave = drafts.saveDraft
    let firstRelease!: () => void
    let secondRelease!: () => void
    const gates = [
      new Promise<void>((resolve) => {
        firstRelease = resolve
      }),
      new Promise<void>((resolve) => {
        secondRelease = resolve
      }),
    ]
    let saves = 0
    vi.spyOn(drafts, 'saveDraft').mockImplementation(async (...args) => {
      const number = saves
      saves += 1
      await gates[number]
      return realSave(...args)
    })
    const stream = controlledStream()
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: () => stream.response,
    })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    try {
      expect(hook.result.current.hasPendingDraftWrites()).toBe(false)
      act(() => hook.result.current.setDraft('Primeira'))
      await waitFor(() => expect(saves).toBe(1))
      let flushed = false
      const flushing = hook.result.current.flushDraftWrites().then(() => {
        flushed = true
      })
      expect(hook.result.current.hasPendingDraftWrites()).toBe(true)
      act(() => hook.result.current.setDraft('Segunda'))
      await act(async () => firstRelease())
      await waitFor(() => expect(saves).toBe(2))
      expect(flushed).toBe(false)
      await act(async () => {
        secondRelease()
        await flushing
      })
      expect(hook.result.current.hasPendingDraftWrites()).toBe(false)
      const { tutorDraftCodec } = await import('./tutorDraft')
      expect((await drafts.readDraft(scopeA, 'tutor:composer', tutorDraftCodec))?.payload).toEqual({
        content: 'Segunda',
        revision: 2,
      })
      act(() => hook.result.current.submit())
      await waitFor(() => expect(requestsTo(fetchMock, SEND)).toHaveLength(1))
      await expect(hook.result.current.flushDraftWrites()).resolves.toBeUndefined()
      expect(hook.result.current.hasPendingDraftWrites()).toBe(false)
      expect(hook.result.current.send.status).toBe('sending')
    } finally {
      firstRelease()
      secondRelease()
      stream.close()
    }
  })

  it('flushDraftWrites repropaga erro local e só confirma após recuperação persistida', async () => {
    const drafts = await import('../../shared/storage/draftRepository')
    const { LocalStorageError } = await import('../../shared/storage/types')
    const error = new LocalStorageError('quota_exceeded', 'Sem espaço para salvar')
    vi.spyOn(drafts, 'saveDraft').mockRejectedValueOnce(error)
    routeFetch({ [HISTORY]: () => Response.json([]), [SEND]: NO_SEND })
    const hook = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(hook.result.current.canEdit).toBe(true))
    act(() => hook.result.current.setDraft('Texto preservado'))
    await waitFor(() => expect(hook.result.current.draftStatus.status).toBe('error'))
    expect(hook.result.current.hasPendingDraftWrites()).toBe(true)
    await expect(hook.result.current.flushDraftWrites()).rejects.toBe(error)
    expect(hook.result.current.draft).toBe('Texto preservado')
    act(() => hook.result.current.setDraft('Texto recuperado'))
    await act(async () => {
      await hook.result.current.flushDraftWrites()
    })
    expect(hook.result.current.hasPendingDraftWrites()).toBe(false)
    const { tutorDraftCodec } = await import('./tutorDraft')
    expect(
      (await drafts.readDraft(scopeA, 'tutor:composer', tutorDraftCodec))?.payload.content,
    ).toBe('Texto recuperado')
  })

  it('corrida multiaba: settle atrasado de tentativa antiga da aba 1 não apaga retry ativo da aba 2', async () => {
    const operations = await import('../../shared/storage/pendingOperations')
    const tutorDraft = await import('./tutorDraft')
    // Abas reais nao compartilham a fila em memoria `withTutorOperation`; ambas
    // disputam apenas o registro duravel em IndexedDB.
    vi.spyOn(tutorDraft, 'withTutorOperation').mockImplementation((_scope, _key, work) => work())
    const realSettle = operations.settleOperation
    let releaseStaleSettle!: () => void
    const staleSettleGate = new Promise<void>((resolve) => {
      releaseStaleSettle = resolve
    })
    let settleStarted = false
    let settleDone!: () => void
    const settleFinished = new Promise<void>((resolve) => {
      settleDone = resolve
    })
    let settleCalls = 0
    vi.spyOn(operations, 'settleOperation').mockImplementation(async (...args) => {
      settleCalls += 1
      if (settleCalls === 1) {
        settleStarted = true
        await staleSettleGate
        await realSettle(...args)
        settleDone()
        return
      }
      await realSettle(...args)
    })

    let releaseSecond!: (response: Response) => void
    const secondPost = new Promise<Response>((resolve) => {
      releaseSecond = resolve
    })
    let posts = 0
    const fetchMock = routeFetch({
      [HISTORY]: () => Response.json([]),
      [SEND]: (init) => {
        posts += 1
        if (posts === 1) {
          const firstBody = jsonBody(init!) as { client_message_id: string }
          return streamResponse([
            sseFrame(
              'user_message',
              question(10, 'Pergunta multiaba', firstBody.client_message_id),
            ),
            sseFrame('error', { code: 'provedor_indisponivel' }),
          ])
        }
        return secondPost
      },
    })

    const tab1 = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(tab1.result.current.canEdit).toBe(true))
    act(() => tab1.result.current.setDraft('Pergunta multiaba'))
    act(() => tab1.result.current.submit())
    await waitFor(() => expect(requestsTo(fetchMock, SEND)).toHaveLength(1))
    const cmid = sent(fetchMock, 1).client_message_id
    await waitFor(() => expect(settleStarted).toBe(true))

    // Antes que o settle atrasado da aba 1 rode, aba 2 carrega `unknown` e reenvia com o mesmo ID.
    const tab2 = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(tab2.result.current.canEdit).toBe(true))
    expect(tab2.result.current.retryTarget).toEqual({
      clientMessageId: cmid,
      content: 'Pergunta multiaba',
    })

    act(() => tab2.result.current.retry())
    await waitFor(() => expect(requestsTo(fetchMock, SEND)).toHaveLength(2))
    expect(sent(fetchMock, 2)).toEqual({
      client_message_id: cmid,
      content: 'Pergunta multiaba',
    })

    // Agora o settle antigo da aba 1 finalmente executa com sua cerca antiga: NAO deve apagar o registro da aba 2.
    releaseStaleSettle()
    await act(async () => {
      await settleFinished
    })
    await waitFor(() => expect(tab1.result.current.send.status).toBe('failed'))

    expect(await operations.readOperation(scopeA, cmid)).toMatchObject({
      operationId: cmid,
      state: 'unknown',
    })

    // Mesmo que aba 2 receba resposta interrompida sem confirmacao e feche, a operacao permanece recuperavel.
    releaseSecond(streamResponse([sseFrame('error', { code: 'provedor_indisponivel' })]))
    await waitFor(() => expect(tab2.result.current.send.status).toBe('unknown'))
    tab1.unmount()
    tab2.unmount()

    const reopened = renderHook(() => useTutorConversation(scopeA))
    await waitFor(() => expect(reopened.result.current.canEdit).toBe(true))
    expect(reopened.result.current.retryTarget).toEqual({
      clientMessageId: cmid,
      content: 'Pergunta multiaba',
    })
  })
})
