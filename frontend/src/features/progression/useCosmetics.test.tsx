import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import { routeFetch } from '../../test/fetchRoutes'
import * as cosmeticsApi from './cosmeticsApi'
import { EMBLEM_CODES, TITLE_CODES, type CosmeticsRead } from './cosmeticsApi'
import { useCosmetics } from './useCosmetics'

const initialCosmetics: CosmeticsRead = {
  equipped_title_code: null,
  equipped_emblem_code: null,
  titles: TITLE_CODES.map((code, index) => ({
    code,
    kind: 'title',
    requirement_key: index === 0 ? 'level_1' : 'level_10',
    unlocked: index === 0,
    equipped: false,
  })),
  emblems: EMBLEM_CODES.map((code, index) => ({
    code,
    kind: 'emblem',
    requirement_key: index === 0 ? 'level_1' : 'level_20',
    unlocked: index === 0,
    equipped: false,
  })),
  updated_at: null,
}

const updatedCosmetics: CosmeticsRead = {
  ...initialCosmetics,
  equipped_title_code: 'title_initiate',
  updated_at: '2026-12-07T15:00:00Z',
}

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.unstubAllGlobals()
})

describe('useCosmetics', () => {
  it('carrega, recarrega apos erro e atualiza silenciosamente no refresh', async () => {
    let callCount = 0
    routeFetch({
      'GET /api/progress/cosmetics': () => {
        callCount += 1
        if (callCount === 1) return new Response(null, { status: 503 })
        if (callCount === 2) return Response.json(initialCosmetics)
        if (callCount === 3) return Response.json(updatedCosmetics)
        return new Response(null, { status: 500 })
      },
    })

    const { result } = renderHook(() => useCosmetics())
    expect(result.current.state.status).toBe('loading')

    await waitFor(() => {
      expect(result.current.state.status).toBe('error')
    })

    act(() => {
      result.current.reload()
    })
    expect(result.current.state.status).toBe('loading')

    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        cosmetics: initialCosmetics,
        refreshFailed: false,
      })
    })

    act(() => {
      result.current.refresh()
    })

    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        cosmetics: updatedCosmetics,
        refreshFailed: false,
      })
    })

    act(() => {
      result.current.refresh()
    })

    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        cosmetics: updatedCosmetics,
        refreshFailed: true,
      })
    })
  })

  it('trata refresh durante loading e erro apos erro sem quebrar', async () => {
    let failMode = 'hang'
    let resolvePending: (res: Response) => void = () => undefined
    const fetchMock = routeFetch({
      'GET /api/progress/cosmetics': (_init, call) => {
        if (call === 1 && failMode === 'hang') {
          return new Promise<Response>((resolve) => {
            resolvePending = resolve
          })
        }
        return new Response(null, { status: 503 })
      },
    })

    const { result } = renderHook(() => useCosmetics())
    expect(result.current.state.status).toBe('loading')

    // Refresh enquanto ainda carregava invalida a primeira carga e cai em erro
    failMode = 'fail'
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => {
      expect(result.current.state.status).toBe('error')
    })

    // Resolve a primeira resposta obsoleta (deve ser ignorada)
    await act(async () => {
      resolvePending(Response.json(initialCosmetics))
    })
    expect(result.current.state.status).toBe('error')

    // Refresh enquanto ja esta em erro mantem estado de erro apos completar
    await act(async () => {
      result.current.refresh()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(result.current.state.status).toBe('error')
  })

  it('ignora resposta e falha de refresh antiga quando uma nova chamada vence', async () => {
    let resolveFirstRefresh: (res: Response) => void = () => undefined
    let rejectSecondStaleRefresh: (err: unknown) => void = () => undefined
    routeFetch({
      'GET /api/progress/cosmetics': (_init, call) => {
        if (call === 1) return Response.json(initialCosmetics)
        if (call === 2) {
          return new Promise<Response>((resolve) => {
            resolveFirstRefresh = resolve
          })
        }
        if (call === 4) {
          return new Promise<Response>((_resolve, reject) => {
            rejectSecondStaleRefresh = reject
          })
        }
        return Response.json(updatedCosmetics)
      },
    })

    const { result } = renderHook(() => useCosmetics())
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
    })

    act(() => {
      result.current.refresh()
      result.current.refresh()
    })

    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        cosmetics: updatedCosmetics,
        refreshFailed: false,
      })
    })

    await act(async () => {
      resolveFirstRefresh(Response.json(initialCosmetics))
    })
    expect(result.current.state).toEqual({
      status: 'loaded',
      cosmetics: updatedCosmetics,
      refreshFailed: false,
    })

    act(() => {
      result.current.refresh()
      result.current.refresh()
    })
    await act(async () => {
      rejectSecondStaleRefresh(new TypeError('stale error'))
    })
    expect(result.current.state).toEqual({
      status: 'loaded',
      cosmetics: updatedCosmetics,
      refreshFailed: false,
    })
  })

  it('ignora carga tardia apos unmount e permite disabled via enabled=false', async () => {
    let resolveSlow: (res: Response) => void = () => undefined
    let rejectSlow: (reason: unknown) => void = () => undefined
    const fetchMock = routeFetch({
      'GET /api/progress/cosmetics': (_init, call) =>
        call === 1
          ? new Promise<Response>((resolve) => {
              resolveSlow = resolve
            })
          : new Promise<Response>((_resolve, reject) => {
              rejectSlow = reject
            }),
    })

    const disabledHook = renderHook(() => useCosmetics({ enabled: false }))
    act(() => {
      disabledHook.result.current.refresh()
    })
    expect(fetchMock).not.toHaveBeenCalled()

    const mountedSuccess = renderHook(() => useCosmetics())
    mountedSuccess.unmount()
    await act(async () => {
      resolveSlow(Response.json(initialCosmetics))
    })

    const mountedFail = renderHook(() => useCosmetics())
    mountedFail.unmount()
    await act(async () => {
      rejectSlow(new Error('network'))
    })
  })

  it('equipa, limpa feedback e traduz erros locked, offline e failed', async () => {
    setSessionContext({ scope, csrfToken: 'csrf-cosmetics' })
    let patchMode: 'ok' | 'locked' | 'offline' | 'failed' = 'ok'
    routeFetch({
      'GET /api/progress/cosmetics': () => Response.json(initialCosmetics),
      'PATCH /api/progress/cosmetics': () => {
        if (patchMode === 'locked') {
          return Response.json({ code: 'cosmetico_bloqueado', detail: 'locked' }, { status: 409 })
        }
        if (patchMode === 'offline') {
          return Promise.reject(new TypeError('offline'))
        }
        if (patchMode === 'failed') {
          return new Response(null, { status: 500 })
        }
        return Response.json(updatedCosmetics)
      },
    })

    const { result } = renderHook(() => useCosmetics())
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
    })

    let ok = false
    await act(async () => {
      ok = await result.current.equip({ equipped_title_code: 'title_initiate' }, scope)
    })
    expect(ok).toBe(true)
    expect(result.current.saved).toBe(true)
    expect(result.current.saveError).toBeNull()
    expect(result.current.state).toEqual({
      status: 'loaded',
      cosmetics: updatedCosmetics,
      refreshFailed: false,
    })

    act(() => {
      result.current.clearFeedback()
    })
    expect(result.current.saved).toBe(false)

    patchMode = 'locked'
    await act(async () => {
      ok = await result.current.equip({ equipped_title_code: 'title_scholar' }, scope)
    })
    expect(ok).toBe(false)
    expect(result.current.saveError).toBe('locked')

    patchMode = 'offline'
    await act(async () => {
      ok = await result.current.equip({ equipped_title_code: 'title_initiate' }, scope)
    })
    expect(ok).toBe(false)
    expect(result.current.saveError).toBe('offline')

    vi.spyOn(cosmeticsApi, 'updateCosmetics').mockRejectedValueOnce(
      new ApiError('timeout', null, null, { kind: 'timeout' }),
    )
    await act(async () => {
      ok = await result.current.equip({ equipped_title_code: 'title_initiate' }, scope)
    })
    expect(ok).toBe(false)
    expect(result.current.saveError).toBe('offline')

    vi.spyOn(cosmeticsApi, 'updateCosmetics').mockRejectedValueOnce(new SyntaxError('bad json'))
    await act(async () => {
      ok = await result.current.equip({ equipped_title_code: 'title_initiate' }, scope)
    })
    expect(ok).toBe(false)
    expect(result.current.saveError).toBe('failed')

    patchMode = 'failed'
    await act(async () => {
      ok = await result.current.equip({ equipped_title_code: 'title_initiate' }, scope)
    })
    expect(ok).toBe(false)
    expect(result.current.saveError).toBe('failed')
  })

  it('nao atualiza estado se desmontar durante PATCH em voo (sucesso ou falha)', async () => {
    setSessionContext({ scope, csrfToken: 'csrf-cosmetics' })
    let resolvePatch: (res: Response) => void = () => undefined
    let rejectPatch: (err: unknown) => void = () => undefined
    routeFetch({
      'GET /api/progress/cosmetics': () => Response.json(initialCosmetics),
      'PATCH /api/progress/cosmetics': (_init, call) =>
        call === 1
          ? new Promise<Response>((resolve) => {
              resolvePatch = resolve
            })
          : new Promise<Response>((_resolve, reject) => {
              rejectPatch = reject
            }),
    })

    const h1 = renderHook(() => useCosmetics())
    await waitFor(() => expect(h1.result.current.state.status).toBe('loaded'))
    let promise1: Promise<boolean> = Promise.resolve(false)
    act(() => {
      promise1 = h1.result.current.equip({ equipped_title_code: 'title_initiate' }, scope)
    })
    h1.unmount()
    await act(async () => {
      resolvePatch(Response.json(updatedCosmetics))
      expect(await promise1).toBe(false)
    })

    const h2 = renderHook(() => useCosmetics())
    await waitFor(() => expect(h2.result.current.state.status).toBe('loaded'))
    let promise2: Promise<boolean> = Promise.resolve(false)
    act(() => {
      promise2 = h2.result.current.equip({ equipped_title_code: 'title_initiate' }, scope)
    })
    h2.unmount()
    await act(async () => {
      rejectPatch(new TypeError('offline'))
      expect(await promise2).toBe(false)
    })
  })
})
