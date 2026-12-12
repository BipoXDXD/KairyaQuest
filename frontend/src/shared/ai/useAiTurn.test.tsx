import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routeFetch } from '../../test/fetchRoutes'
import { controlledStream, sseFrame } from '../../test/sse'
import { ApiError } from '../api/client'
import { setSessionContext } from '../api/sessionContext'
import type { SessionScope } from '../types/account'
import { AiQueueError } from './aiQueue'
import { AiQueueLeftError, useAiTurn } from './useAiTurn'

const scope: SessionScope = {
  accountId: 'a',
  sessionId: 's',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const limited = () =>
  Promise.reject(new ApiError('x', 429, 'ai_limit_exceeded', { retryAfterSeconds: 20 }))

afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.unstubAllGlobals()
})

function mount(initial?: SessionScope) {
  const stream = controlledStream()
  const signals: (AbortSignal | null | undefined)[] = []
  routeFetch({
    'POST /api/ai/queue': (init) => {
      signals.push(init?.signal)
      return stream.response
    },
  })
  const hook = renderHook(({ current }) => useAiTurn(current), {
    initialProps: { current: initial },
  })
  return { stream, signals, ...hook }
}

describe('useAiTurn', () => {
  it('mostra a posição só enquanto espera', async () => {
    const { stream, result } = mount()
    const call = vi.fn().mockImplementationOnce(limited).mockResolvedValueOnce('ok')
    let done!: Promise<string>
    act(() => {
      done = result.current.run('op', call)
    })
    act(() => stream.push(sseFrame('queued', { ahead: 2 })))
    await waitFor(() => expect(result.current.waiting).toBe(2))
    act(() => stream.push(sseFrame('ready', {})))
    await act(async () => {
      await expect(done).resolves.toBe('ok')
    })
    expect(result.current.waiting).toBeNull()
  })

  it('cancelar rejeita como saída da fila, e fora da espera não faz nada', async () => {
    const { stream, signals, result } = mount()
    act(() => result.current.cancel())
    const call = vi.fn(limited)
    let failure: unknown
    let done!: Promise<void>
    act(() => {
      done = result.current.run('op', call).catch((error: unknown) => {
        failure = error
      })
    })
    act(() => stream.push(sseFrame('queued', { ahead: 0 })))
    await waitFor(() => expect(result.current.waiting).toBe(0))
    act(() => result.current.cancel())
    await act(async () => done)
    expect(failure).toBeInstanceOf(AiQueueLeftError)
    expect(result.current.waiting).toBeNull()
    expect(signals[0]?.aborted).toBe(true)
    expect(call).toHaveBeenCalledTimes(1)
  })

  it.each(['desmontar', 'trocar de conta'])('%s fecha o stream da fila', async (how) => {
    setSessionContext({ scope, csrfToken: 'csrf' })
    const { stream, signals, result, unmount, rerender } = mount(scope)
    act(() => {
      void result.current.run('op', limited).catch(() => undefined)
    })
    await waitFor(() => expect(signals).toHaveLength(1))
    act(() => stream.push(sseFrame('queued', { ahead: 0 })))
    if (how === 'desmontar') unmount()
    else rerender({ current: { ...scope, accountId: 'b', epoch: 2 } })
    await waitFor(() => expect(signals[0]?.aborted).toBe(true))
  })

  describe('a operação de resultado desconhecido', () => {
    const http = (status: number, code: string | null) => new ApiError('x', status, code)
    const lost = new ApiError('x', null, null, { kind: 'network' })
    const attempt = async (
      result: { current: ReturnType<typeof useAiTurn> },
      error: unknown,
      operation = 'op',
    ) => {
      await act(async () => {
        await result.current
          .run(operation, () => Promise.reject(error as Error))
          .catch(() => undefined)
      })
      return result.current.unknownOperation
    }

    it.each([
      ['rede', lost],
      ['prazo do proxy', http(504, null)],
      ['corpo ilegível', new ApiError('x', 200, null, { kind: 'format' })],
      ['avaliação em andamento', http(409, 'avaliacao_em_andamento')],
      ['mensagem em andamento', http(409, 'mensagem_em_andamento')],
    ])('%s deixa o resultado em aberto', async (_name, error) => {
      const { result } = mount()
      expect(await attempt(result, error)).toBe('op')
    })

    it.each([
      ['limite do dia', new ApiError('x', 429, 'ai_limit_exceeded', { retryAfterSeconds: 3600 })],
      ['texto longo demais', http(422, 'ai_request_too_large')],
      ['recusa conhecida', http(502, 'provedor_indisponivel')],
      ['corpo recusado', http(422, null)],
      ['defeito nosso', new Error('x')],
      ['fila', new AiQueueError('full')],
    ])('%s não abre nada', async (_name, error) => {
      const { result } = mount()
      expect(await attempt(result, error)).toBeNull()
    })

    it('a recusa da borda não responde pela operação; o limite de uso responde', async () => {
      const { result } = mount()
      await attempt(result, lost)
      expect(await attempt(result, http(429, 'rate_limited'))).toBe('op')
      expect(await attempt(result, http(429, 'rate_limited'), 'outra')).toBeNull()
      await attempt(result, lost)
      expect(await attempt(result, new ApiError('x', 429, 'ai_limit_exceeded'))).toBeNull()
      await attempt(result, lost)
      expect(await attempt(result, http(422, 'ai_request_too_large'))).toBeNull()
    })

    it('o resultado que chega encerra a dúvida', async () => {
      const { result } = mount()
      await attempt(result, lost)
      await act(async () => {
        await result.current.run('op', () => Promise.resolve('ok'))
      })
      expect(result.current.unknownOperation).toBeNull()
    })
  })
})
