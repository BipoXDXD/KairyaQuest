import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { controlledStream, sseFrame, streamResponse } from '../../test/sse'
import { ApiError } from '../api/client'
import { setSessionContext, subscribeSessionInvalidation } from '../api/sessionContext'
import { AiQueueError, withAiTurn } from './aiQueue'
import queueFixture from './queue.fixture.json'

const QUEUE = 'POST /api/ai/queue'
const aiLimit = (retryAfterSeconds: number | null, code = 'ai_limit_exceeded') =>
  new ApiError('x', 429, code, { retryAfterSeconds })
const frames = (...events: { event: string; data: unknown }[]) =>
  streamResponse(events.map(({ event, data }) => sseFrame(event, data)))

const [queued, ready, timeout, full, refused] = queueFixture as [
  { event: string; data: unknown },
  { event: string; data: unknown },
  { event: string; data: unknown },
  { event: string; data: unknown },
  { event: string; data: unknown },
]

/** Entrega um pedaço e cai no meio, como a rede faz. */
const brokenAfter = (chunk: string) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start: (stream) => stream.enqueue(new TextEncoder().encode(chunk)),
      pull: (stream) => stream.error(new TypeError('rede')),
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  )

let controller: AbortController
let onWaiting: ReturnType<typeof vi.fn<(ahead: number) => void>>
const options = () => ({ scope: undefined, signal: controller.signal, onWaiting })

beforeEach(() => {
  controller = new AbortController()
  onWaiting = vi.fn<(ahead: number) => void>()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('withAiTurn', () => {
  it('sem recusa, chama uma vez e não abre a fila', async () => {
    const fetchMock = routeFetch({})
    await expect(withAiTurn(() => Promise.resolve('ok'), options())).resolves.toBe('ok')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('entra na fila só depois do 429 curto e refaz uma vez', async () => {
    const fetchMock = routeFetch({ [QUEUE]: () => frames(queued, ready) })
    const call = vi.fn().mockRejectedValueOnce(aiLimit(20)).mockResolvedValueOnce('ok')
    await expect(withAiTurn(call, options())).resolves.toBe('ok')
    expect(onWaiting.mock.calls).toEqual([[1]])
    expect(call).toHaveBeenCalledTimes(2)
    expect(jsonBody(requestsTo(fetchMock, QUEUE)[0]!)).toEqual({})
  })

  it.each([
    ['o limite do dia', aiLimit(3600)],
    ['a espera desconhecida', aiLimit(null)],
    ['o limite da borda', aiLimit(1, 'rate_limited')],
    ['outro erro', new Error('defeito')],
  ])('%s passa direto, sem fila', async (_name, error) => {
    const fetchMock = routeFetch({})
    await expect(withAiTurn(() => Promise.reject(error), options())).rejects.toBe(error)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sem internet, não entra', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const fetchMock = routeFetch({})
    const error = aiLimit(20)
    await expect(withAiTurn(() => Promise.reject(error), options())).rejects.toBe(error)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('recusada de novo, volta à fila uma vez e depois falha com timeout', async () => {
    const fetchMock = routeFetch({ [QUEUE]: () => frames(ready) })
    const call = vi.fn().mockRejectedValue(aiLimit(20))
    await expect(withAiTurn(call, options())).rejects.toMatchObject({
      name: 'AiQueueError',
      reason: 'timeout',
    })
    expect(call).toHaveBeenCalledTimes(3)
    expect(requestsTo(fetchMock, QUEUE)).toHaveLength(2)
  })

  it.each([
    ['timeout', timeout],
    ['full', full],
    ['refused', refused],
  ])('%s encerra a espera com o motivo', async (reason, event) => {
    routeFetch({ [QUEUE]: () => frames(queued, event) })
    const call = vi.fn().mockRejectedValue(aiLimit(20))
    const failure = await withAiTurn(call, options()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AiQueueError)
    expect(failure).toMatchObject({ reason })
    expect(call).toHaveBeenCalledTimes(1)
  })

  const broken: [string, Route][] = [
    ['traz evento desconhecido', () => frames({ event: 'novo', data: {} }, ready)],
    ['traz ahead negativo', () => frames({ event: 'queued', data: { ahead: -1 } }, ready)],
    ['traz ahead em texto', () => frames({ event: 'queued', data: { ahead: '1' } }, ready)],
    ['traz queued sem dados', () => frames({ event: 'queued', data: null }, ready)],
    ['recusa o pedido', () => Response.json({}, { status: 503 })],
  ]
  it.each(broken)('o stream que %s vira timeout', async (_name, route) => {
    routeFetch({ [QUEUE]: route })
    const call = vi.fn().mockRejectedValue(aiLimit(20))
    await expect(withAiTurn(call, options())).rejects.toMatchObject({ reason: 'timeout' })
    expect(call).toHaveBeenCalledTimes(1)
  })

  const lost: [string, Route][] = [
    ['nem abre', () => Promise.reject(new TypeError('rede'))],
    ['acaba sem final', () => frames(queued)],
    ['cai no meio', () => brokenAfter(sseFrame(queued.event, queued.data))],
  ]
  it.each(lost)('o stream que %s é conexão perdida, e não Kairya ocupada', async (_name, route) => {
    routeFetch({ [QUEUE]: route })
    const call = vi.fn().mockRejectedValue(aiLimit(20))
    await expect(withAiTurn(call, options())).rejects.toMatchObject({ reason: 'lost' })
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('sessão encerrada na fila: avisa a sessão como as outras rotas, e não vira espera', async () => {
    const scope = { accountId: 'a', sessionId: 's', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' }
    setSessionContext({ scope, csrfToken: 'csrf' })
    const ended = vi.fn()
    const stop = subscribeSessionInvalidation(ended)
    routeFetch({
      [QUEUE]: () => Response.json({ code: 'authentication_required' }, { status: 401 }),
    })
    await expect(
      withAiTurn(() => Promise.reject(aiLimit(20)), { ...options(), scope }),
    ).rejects.toMatchObject({ status: 401, code: 'authentication_required' })
    expect(ended).toHaveBeenCalledExactlyOnceWith({ scope, reason: 'unauthorized' })
    stop()
    setSessionContext({ scope: null, csrfToken: null })
  })

  it('a posição pode aumentar, e a vez pode chegar sem passar pelo zero', async () => {
    const at = (ahead: number) => ({ event: 'queued', data: { ahead } })
    routeFetch({ [QUEUE]: () => frames(at(0), at(2), at(1), ready) })
    const call = vi.fn().mockRejectedValueOnce(aiLimit(20)).mockResolvedValueOnce('ok')
    await expect(withAiTurn(call, options())).resolves.toBe('ok')
    expect(onWaiting.mock.calls).toEqual([[0], [2], [1]])
  })

  it('a fila muda de repente: sem notícia no prazo, a conexão morreu e o stream fecha', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | null | undefined
    routeFetch({
      [QUEUE]: (init) => {
        signal = init?.signal
        return controlledStream().response
      },
    })
    const turn = withAiTurn(() => Promise.reject(aiLimit(20)), options())
    const failed = expect(turn).rejects.toMatchObject({ reason: 'lost' })
    await vi.advanceTimersByTimeAsync(75_000)
    await failed
    expect(signal?.aborted).toBe(true)
  })

  it('abortar na espera fecha o stream e não refaz a chamada', async () => {
    const stream = controlledStream()
    let signal: AbortSignal | null | undefined
    routeFetch({
      [QUEUE]: (init) => {
        signal = init?.signal
        return stream.response
      },
    })
    const call = vi.fn().mockRejectedValue(aiLimit(20))
    const turn = withAiTurn(call, options())
    stream.push(sseFrame('queued', { ahead: 2 }))
    await vi.waitFor(() => expect(onWaiting).toHaveBeenCalledWith(2))
    const reason = new Error('saiu')
    controller.abort(reason)
    await expect(turn).rejects.toBe(reason)
    expect(signal?.aborted).toBe(true)
    stream.push(sseFrame('ready', {}))
    await Promise.resolve()
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('já abortado, nem chama; abortado durante a chamada, não entra na fila', async () => {
    const fetchMock = routeFetch({})
    const call = vi.fn(() => {
      controller.abort()
      return Promise.reject(aiLimit(20))
    })
    await expect(withAiTurn(call, options())).rejects.toMatchObject({ name: 'AbortError' })
    await expect(withAiTurn(call, options())).rejects.toMatchObject({ name: 'AbortError' })
    expect(call).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
