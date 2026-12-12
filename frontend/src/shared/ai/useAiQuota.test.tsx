import { act, renderHook } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { setSessionContext } from '../api/sessionContext'
import type { SessionScope } from '../types/account'
import fixture from './quota.fixture.json'
import { refreshAiQuota, useAiQuota } from './useAiQuota'

const KEY = 'GET /api/ai/quota'
const scopeA: SessionScope = {
  accountId: 'a',
  sessionId: 's-a',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const scopeB: SessionScope = { ...scopeA, accountId: 'b', sessionId: 's-b', epoch: 2 }
const quota = (remaining: number, resets_at = fixture.resets_at) => ({
  ...fixture,
  remaining,
  resets_at,
})

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-13T02:59:00Z') })
  setSessionContext({ scope: scopeA, csrfToken: 'csrf' })
})

afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useAiQuota', () => {
  it('sem conta não vai à rede', async () => {
    const mock = routeFetch({})
    const { result } = renderHook(() => useAiQuota(undefined))
    await flush()
    result.current.refresh()
    expect(result.current.quota).toBeNull()
    expect(mock).not.toHaveBeenCalled()
  })

  it('várias telas dividem uma leitura, e o refresh de uma atualiza todas', async () => {
    const mock = routeFetch({ [KEY]: (_init, call) => Response.json(quota(call === 1 ? 4 : 3)) })
    const one = renderHook(() => useAiQuota(scopeA))
    const two = renderHook(() => useAiQuota({ ...scopeA }))
    await flush()
    expect(requestsTo(mock, KEY)).toHaveLength(1)
    expect(two.result.current.quota?.remaining).toBe(4)

    act(() => one.result.current.refresh())
    // Enquanto relê, o número anterior fica na tela.
    expect(one.result.current.quota?.remaining).toBe(4)
    await flush()
    expect(one.result.current.quota?.remaining).toBe(3)
    expect(two.result.current.quota?.remaining).toBe(3)

    act(() => refreshAiQuota())
    await flush()
    expect(requestsTo(mock, KEY)).toHaveLength(3)
  })

  it('a leitura que falha some com a cota, e a seguinte a traz de volta', async () => {
    routeFetch({
      [KEY]: (_init, call) =>
        call === 2 ? Response.json({}, { status: 500 }) : Response.json(quota(4)),
    })
    const { result } = renderHook(() => useAiQuota(scopeA))
    await flush()
    act(() => result.current.refresh())
    await flush()
    expect(result.current.quota).toBeNull()
    act(() => void window.dispatchEvent(new Event('online')))
    await flush()
    expect(result.current.quota?.remaining).toBe(4)
  })

  it('a resposta atrasada não apaga a mais nova', async () => {
    const releases: ((response: Response) => void)[] = []
    const route: Route = () => new Promise<Response>((resolve) => releases.push(resolve))
    routeFetch({ [KEY]: route })
    const { result } = renderHook(() => useAiQuota(scopeA))
    act(() => result.current.refresh())
    releases[1]!(Response.json(quota(3)))
    await flush()
    releases[0]!(Response.json(quota(4)))
    await flush()
    expect(result.current.quota?.remaining).toBe(3)
  })

  it('volta à aba: visível e foco juntos fazem uma leitura; oculta, nenhuma', async () => {
    const mock = routeFetch({ [KEY]: () => Response.json(quota(4)) })
    renderHook(() => useAiQuota(scopeA))
    await flush()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    await flush()
    expect(requestsTo(mock, KEY)).toHaveLength(1)
    visibility.mockReturnValue('visible')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
    })
    await flush()
    expect(requestsTo(mock, KEY)).toHaveLength(2)
  })

  it('na meia-noite relê com um só temporizador, mesmo depois de vários refresh', async () => {
    const mock = routeFetch({
      [KEY]: () =>
        Response.json(
          Date.now() < Date.parse(fixture.resets_at) ? quota(0) : quota(6, '2026-12-14T03:00:00Z'),
        ),
    })
    const { result } = renderHook(() => useAiQuota(scopeA))
    await flush()
    act(() => result.current.refresh())
    await flush()
    expect(vi.getTimerCount()).toBe(1)
    await flush(59_000)
    expect(result.current.quota?.remaining).toBe(0)
    await flush(2_000)
    expect(result.current.quota?.remaining).toBe(6)
    expect(requestsTo(mock, KEY)).toHaveLength(3)
  })

  it('com o relógio do aparelho adiantado, não repete a leitura sem parar', async () => {
    const mock = routeFetch({ [KEY]: () => Response.json(quota(0, '2026-12-13T02:00:00Z')) })
    renderHook(() => useAiQuota(scopeA))
    await flush(29_000)
    expect(requestsTo(mock, KEY)).toHaveLength(1)
    await flush(1_000)
    expect(requestsTo(mock, KEY)).toHaveLength(2)
  })

  it('a troca de conta não mostra a cota anterior', async () => {
    let release: (response: Response) => void = () => undefined
    routeFetch({
      [KEY]: (_init, call) =>
        call === 1
          ? Response.json(quota(1))
          : new Promise<Response>((resolve) => {
              release = resolve
            }),
    })
    const { result, rerender } = renderHook(({ scope }) => useAiQuota(scope), {
      initialProps: { scope: scopeA },
    })
    await flush()
    expect(result.current.quota?.remaining).toBe(1)
    setSessionContext({ scope: scopeB, csrfToken: 'csrf-b' })
    rerender({ scope: scopeB })
    expect(result.current.quota).toBeNull()
    release(Response.json(quota(5)))
    await flush()
    expect(result.current.quota?.remaining).toBe(5)
  })

  it('a leitura que caiu na troca do prazo offline da mesma sessão é refeita', async () => {
    const renewed = { ...scopeA, offlineUntil: '2036-01-01T00:00:00Z' }
    const mock = routeFetch({ [KEY]: () => Response.json(quota(4)) })
    setSessionContext({ scope: renewed, csrfToken: 'csrf' })
    const { result, rerender } = renderHook(({ scope }) => useAiQuota(scope), {
      initialProps: { scope: scopeA },
    })
    await flush()
    expect(result.current.quota).toBeNull()
    rerender({ scope: renewed })
    await flush()
    expect(result.current.quota?.remaining).toBe(4)
    expect(requestsTo(mock, KEY)).toHaveLength(1)
  })

  it('desmontar a última tela cancela a leitura, o temporizador e os ouvintes', async () => {
    let signal: AbortSignal | null | undefined
    const mock = routeFetch({
      [KEY]: (init, call) => {
        signal = init?.signal
        return call === 1 ? Response.json(quota(4)) : new Promise<Response>(() => undefined)
      },
    })
    const { result, unmount } = renderHook(() => useAiQuota(scopeA), { wrapper: StrictMode })
    await flush()
    act(() => result.current.refresh())
    unmount()
    expect(signal?.aborted).toBe(true)
    const before = requestsTo(mock, KEY).length
    window.dispatchEvent(new Event('focus'))
    result.current.refresh()
    await flush(120_000)
    expect(requestsTo(mock, KEY)).toHaveLength(before)
  })
})
