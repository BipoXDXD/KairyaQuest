import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pendingUntilAborted, requestsTo, routeFetch } from '../../test/fetchRoutes'
import type { ProgressSummary } from './types'
import {
  isProgressSummaryEmpty,
  parseProgressSummary,
  useProgressSummary,
} from './useProgressSummary'

const summaryPopulated: ProgressSummary = {
  focus_seconds_7d: 5400,
  focus_seconds_30d: 18000,
  missions_completed_7d: 3,
  missions_completed_30d: 11,
  streak: 4,
  flashcards_due: 6,
  flashcards_reviewed_7d: 25,
  flashcards_retention_rate: 0.88,
}

const summaryEmpty: ProgressSummary = {
  focus_seconds_7d: 0,
  focus_seconds_30d: 0,
  missions_completed_7d: 0,
  missions_completed_30d: 0,
  streak: 0,
  flashcards_due: 0,
  flashcards_reviewed_7d: 0,
  flashcards_retention_rate: null,
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('parseProgressSummary & isProgressSummaryEmpty', () => {
  it('valida contrato e recusa payloads inválidos', () => {
    expect(parseProgressSummary(summaryPopulated)).toEqual(summaryPopulated)
    expect(parseProgressSummary(summaryEmpty)).toEqual(summaryEmpty)
    expect(isProgressSummaryEmpty(summaryEmpty)).toBe(true)
    expect(isProgressSummaryEmpty(summaryPopulated)).toBe(false)

    expect(() => parseProgressSummary(null)).toThrow()
    expect(() => parseProgressSummary([])).toThrow()
    expect(() => parseProgressSummary({ ...summaryPopulated, streak: -1 })).toThrow()
    expect(() =>
      parseProgressSummary({ ...summaryPopulated, flashcards_retention_rate: 1.5 }),
    ).toThrow()
    expect(() =>
      parseProgressSummary({ ...summaryPopulated, flashcards_retention_rate: '0.5' }),
    ).toThrow()
  })
})

describe('useProgressSummary', () => {
  it('carrega estado empty, erro com retry e refresh silencioso preservando estado', async () => {
    let call = 0
    let resolveSlowRefresh!: (res: Response) => void
    const fetchMock = routeFetch({
      'GET /api/progress/summary': () => {
        call++
        if (call === 1) return Response.json(null, { status: 200 }) // format error
        if (call === 2) return Response.json(summaryEmpty)
        if (call === 3) return Response.json({ detail: 'err' }, { status: 503 })
        if (call === 4) {
          return new Promise<Response>((resolve) => {
            resolveSlowRefresh = resolve
          })
        }
        return Response.json(summaryPopulated)
      },
    })

    const { result } = renderHook(() => useProgressSummary())
    await waitFor(() => expect(result.current.state.status).toBe('error'))

    act(() => {
      result.current.reload()
    })
    await waitFor(() => expect(result.current.state.status).toBe('empty'))

    // Refresh falha -> mantém empty com refreshFailed=true
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => {
      expect(result.current.state).toEqual({ status: 'empty', refreshFailed: true })
    })

    // Refresh antigo descartado quando outro refresh mais novo completa antes
    act(() => {
      result.current.refresh()
      result.current.refresh()
    })
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        summary: summaryPopulated,
        refreshFailed: false,
      })
    })
    await act(async () => {
      resolveSlowRefresh(Response.json(summaryEmpty))
      await Promise.resolve()
    })
    expect(result.current.state.status).toBe('loaded')
    expect(requestsTo(fetchMock, 'GET /api/progress/summary')).toHaveLength(5)
  })

  it('refresh enquanto loading que falha vira error e abort no unmount não vira error', async () => {
    let call = 0
    routeFetch({
      'GET /api/progress/summary': (init) => {
        call++
        if (call === 1) return pendingUntilAborted(init, call)
        return Response.json({ detail: 'fail' }, { status: 500 })
      },
    })

    const { result, unmount } = renderHook(() => useProgressSummary())
    expect(result.current.state.status).toBe('loading')

    // Refresh durante loading invalida carga inicial e se falhar vai para error
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => expect(result.current.state.status).toBe('error'))

    // Segundo refresh quando já está em error não muda o erro
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => expect(result.current.state.status).toBe('error'))
    unmount()
  })

  it('ignora erro tardio de refresh após reload invalidar sequência', async () => {
    let rejectSlowRefresh!: (reason: unknown) => void
    let call = 0
    routeFetch({
      'GET /api/progress/summary': () => {
        call++
        if (call === 1) return Response.json(summaryPopulated)
        if (call === 2) {
          return new Promise<Response>((_resolve, reject) => {
            rejectSlowRefresh = reject
          })
        }
        return Response.json(summaryEmpty)
      },
    })

    const { result } = renderHook(() => useProgressSummary())
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))

    act(() => {
      result.current.refresh()
      result.current.reload()
    })
    await waitFor(() => expect(result.current.state.status).toBe('empty'))
    await act(async () => {
      rejectSlowRefresh(new TypeError('late network error'))
      await Promise.resolve()
    })
    expect(result.current.state.status).toBe('empty')
  })
})
