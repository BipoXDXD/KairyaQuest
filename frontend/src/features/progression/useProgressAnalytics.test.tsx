import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pendingUntilAborted, requestsTo, routeFetch } from '../../test/fetchRoutes'
import type { ProgressAnalytics } from './types'
import { useProgressAnalytics } from './useProgressAnalytics'

const makeAnalytics = (days: 30 | 90 = 30, focus = 1200): ProgressAnalytics => ({
  window_days: days,
  timezone: 'America/Sao_Paulo',
  daily_activity: [
    {
      date: '2026-12-06',
      focus_seconds: focus,
      missions_completed: 0,
      flashcards_reviewed: focus > 0 ? 2 : 0,
      intensity_level: focus > 0 ? 2 : 0,
    },
  ],
  due_forecast_7d: [{ date: '2026-12-06', due_count: focus > 0 ? 1 : 0 }],
  deck_retention:
    focus > 0
      ? [
          {
            deck_id: 1,
            deck_title: 'Python',
            card_count: 5,
            due_count: 1,
            reviewed_30d: 4,
            retention_rate_30d: 0.75,
          },
        ]
      : [],
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useProgressAnalytics', () => {
  it('carrega 30d, troca para 90d, ignora setDays repetido e suporta reload e refresh', async () => {
    let call30 = 0
    const fetchMock = routeFetch({
      'GET /api/progress/analytics?days=30': () => {
        call30++
        if (call30 === 1) return Response.json(makeAnalytics(30, 1200))
        return Response.json(makeAnalytics(30, 0))
      },
      'GET /api/progress/analytics?days=90': () => Response.json(makeAnalytics(90, 2400)),
    })

    const { result } = renderHook(() => useProgressAnalytics())
    expect(result.current.state.status).toBe('loading')
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
    expect(result.current.days).toBe(30)

    // Chamar setDays com o valor atual e no-op
    act(() => {
      result.current.setDays(30)
    })
    expect(requestsTo(fetchMock, 'GET /api/progress/analytics?days=30')).toHaveLength(1)

    // Troca para 90d
    act(() => {
      result.current.setDays(90)
    })
    expect(result.current.state.status).toBe('loading')
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
    if (result.current.state.status === 'loaded') {
      expect(result.current.state.analytics.window_days).toBe(90)
    }

    // Volta para 30d que retorna empty
    act(() => {
      result.current.setDays(30)
    })
    await waitFor(() => expect(result.current.state.status).toBe('empty'))

    // Reload no mesmo window
    act(() => {
      result.current.reload()
    })
    await waitFor(() => expect(result.current.state.status).toBe('empty'))
    expect(requestsTo(fetchMock, 'GET /api/progress/analytics?days=30')).toHaveLength(3)
  })

  it('trata erro inicial, refresh silencioso, stale e descarte de resposta velha', async () => {
    let call = 0
    let resolveSlow!: (res: Response) => void
    routeFetch({
      'GET /api/progress/analytics?days=30': (init) => {
        call++
        if (call === 1) return Response.json({ detail: 'down' }, { status: 503 })
        if (call === 2) return Response.json({ detail: 'err' }, { status: 500 })
        if (call === 3) {
          return new Promise<Response>((resolve) => {
            resolveSlow = resolve
          })
        }
        if (call === 4) return Response.json(makeAnalytics(30, 900))
        if (call === 5) return Response.json({ detail: 'err' }, { status: 500 })
        return pendingUntilAborted(init, call)
      },
      'GET /api/progress/analytics?days=90': () => Response.json(makeAnalytics(90, 1800)),
    })

    const { result } = renderHook(() => useProgressAnalytics())
    await waitFor(() => expect(result.current.state.status).toBe('error'))

    // Refresh em erro nao sobrescreve
    act(() => {
      result.current.refresh()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.state.status).toBe('error')

    // Reload fica lento e um refresh mais novo vence; resposta velha e ignorada
    act(() => {
      result.current.reload()
    })
    expect(result.current.state.status).toBe('loading')
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
    await act(async () => {
      resolveSlow(Response.json(makeAnalytics(30, 0)))
      await Promise.resolve()
    })
    expect(result.current.state.status).toBe('loaded')

    // Refresh que falha marca refreshFailed=true mantendo dados carregados
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => {
      expect(result.current.state).toMatchObject({ status: 'loaded', refreshFailed: true })
    })
  })

  it('ignora resposta de refresh antiga e falha quando refresh falha durante loading', async () => {
    let call = 0
    let resolveRefresh!: (res: Response) => void
    let rejectLoadingRefresh!: (err: Error) => void
    routeFetch({
      'GET /api/progress/analytics?days=30': (init) => {
        call++
        if (call === 1) return pendingUntilAborted(init, call)
        if (call === 2) {
          return new Promise<Response>((_res, reject) => {
            rejectLoadingRefresh = reject
          })
        }
        if (call === 3) {
          return new Promise<Response>((resolve) => {
            resolveRefresh = resolve
          })
        }
        return Response.json(makeAnalytics(30, 500))
      },
      'GET /api/progress/analytics?days=90': () => Response.json(makeAnalytics(90, 1000)),
    })

    const { result } = renderHook(() => useProgressAnalytics())
    expect(result.current.state.status).toBe('loading')

    // Refresh falha enquanto loading -> vai para error
    act(() => {
      result.current.refresh()
    })
    await act(async () => {
      rejectLoadingRefresh(new Error('network'))
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.state.status).toBe('error'))

    // Reload -> novo refresh lento -> outro refresh sobrescreve antes
    act(() => {
      result.current.reload()
    })
    act(() => {
      result.current.refresh()
    })
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
    await act(async () => {
      resolveRefresh(Response.json(makeAnalytics(30, 0)))
      await Promise.resolve()
    })
    expect(result.current.state.status).toBe('loaded')

    // Refresh lento falha apos outro request ter tomado a frente -> ignorado
    act(() => {
      result.current.setDays(90)
    })
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
  })

  it('aborta silenciosamente ao desmontar e ignora refresh rejeitado apos troca de janela', async () => {
    let rejectFirstRefresh!: (err: Error) => void
    let call30 = 0
    routeFetch({
      'GET /api/progress/analytics?days=30': (init) => {
        call30++
        if (call30 === 1) return pendingUntilAborted(init, call30)
        return new Promise<Response>((_resolve, reject) => {
          rejectFirstRefresh = reject
        })
      },
      'GET /api/progress/analytics?days=90': () => Response.json(makeAnalytics(90, 600)),
    })

    const { result, unmount } = renderHook(() => useProgressAnalytics())
    act(() => {
      result.current.refresh()
    })
    act(() => {
      result.current.setDays(90)
    })
    await act(async () => {
      rejectFirstRefresh(new Error('stale fail'))
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
    unmount()
  })
})
