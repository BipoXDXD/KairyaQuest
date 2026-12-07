import { act, renderHook, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routeFetch } from '../../test/fetchRoutes'
import type { CheckInRead } from './checkInApi'
import { useKairyaCheckIn } from './useKairyaCheckIn'

const ACTIVE_CHECKIN: CheckInRead = {
  status: 'active',
  intensity: 'balanced',
  civil_date: '2026-12-06',
  reason_codes: ['pending_daily'],
  pending_daily: true,
  overdue_missions_count: 0,
  upcoming_missions_count: 0,
  due_flashcards_count: 0,
  next_mission_id: null,
  suggested_action: 'start_daily',
}

describe('useKairyaCheckIn', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('carrega estado pronto e recarrega via reload e refreshSignal', async () => {
    routeFetch({
      'GET /api/tutoring/check-in': (_init, call) =>
        Response.json(
          call === 1
            ? ACTIVE_CHECKIN
            : {
                ...ACTIVE_CHECKIN,
                status: 'clear',
                reason_codes: [],
                pending_daily: false,
                suggested_action: null,
              },
        ),
    })

    const { result, rerender } = renderHook(({ signal }) => useKairyaCheckIn(signal), {
      initialProps: { signal: 0 },
    })

    expect(result.current.state).toEqual({ status: 'loading' })
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'ready',
        data: ACTIVE_CHECKIN,
        dismissing: false,
        dismissError: false,
      })
    })

    rerender({ signal: 1 })
    await waitFor(() => {
      expect(result.current.state.status).toBe('ready')
      if (result.current.state.status === 'ready') {
        expect(result.current.state.data.status).toBe('clear')
      }
    })

    act(() => {
      result.current.reload()
    })
    expect(result.current.state).toEqual({ status: 'loading' })
    await waitFor(() => {
      expect(result.current.state.status).toBe('ready')
    })
  })

  it('falha na leitura vai para error sem quebrar', async () => {
    routeFetch({
      'GET /api/tutoring/check-in': () => Response.json({}, { status: 500 }),
    })

    const { result } = renderHook(() => useKairyaCheckIn())
    await waitFor(() => {
      expect(result.current.state).toEqual({ status: 'error' })
    })

    // Chamar dismiss fora de ready nao altera o estado error mesmo em falha.
    routeFetch({
      'POST /api/tutoring/check-in/dismiss': () => Promise.reject(new Error('nope')),
    })
    act(() => {
      result.current.dismiss()
    })
    await waitFor(() => {
      expect(result.current.state).toEqual({ status: 'error' })
    })
  })

  it('ignora abort no StrictMode e respostas atrasadas apos reload', async () => {
    let releaseSecond: ((response: Response) => void) | undefined
    routeFetch({
      'GET /api/tutoring/check-in': (init, call) =>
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

    const { result } = renderHook(() => useKairyaCheckIn(), { wrapper: StrictMode })
    await waitFor(() => {
      expect(releaseSecond).toBeDefined()
    })
    expect(result.current.state).toEqual({ status: 'loading' })

    act(() => {
      releaseSecond?.(Response.json(ACTIVE_CHECKIN))
    })
    await waitFor(() => {
      expect(result.current.state.status).toBe('ready')
    })

    // Simula fetch que ignora abort na chamada 1 do reload e responde depois da chamada 2.
    let resolveSlow: ((response: Response) => void) | undefined
    let resolveFast: ((response: Response) => void) | undefined
    routeFetch({
      'GET /api/tutoring/check-in': (_init, call) =>
        new Promise<Response>((resolve) => {
          if (call === 1) resolveSlow = resolve
          else resolveFast = resolve
        }),
    })
    act(() => {
      result.current.reload()
    })
    await waitFor(() => {
      expect(resolveSlow).toBeDefined()
    })
    act(() => {
      result.current.reload()
    })
    await waitFor(() => {
      expect(resolveFast).toBeDefined()
    })
    act(() => {
      resolveFast?.(Response.json({ ...ACTIVE_CHECKIN, civil_date: '2026-12-07' }))
      resolveSlow?.(Response.json({ ...ACTIVE_CHECKIN, civil_date: '2026-12-01' }))
    })
    await waitFor(() => {
      expect(result.current.state.status).toBe('ready')
      if (result.current.state.status === 'ready') {
        expect(result.current.state.data.civil_date).toBe('2026-12-07')
      }
    })
  })

  it('dispensa check-in, evita duplo envio e trata erro de dismiss', async () => {
    let resolveDismiss: ((response: Response) => void) | undefined
    let rejectDismiss: ((err: unknown) => void) | undefined
    let dismissCalls = 0

    routeFetch({
      'GET /api/tutoring/check-in': () => Response.json(ACTIVE_CHECKIN),
      'POST /api/tutoring/check-in/dismiss': (_init, call) => {
        dismissCalls = call
        return new Promise<Response>((resolve, reject) => {
          if (call === 1) {
            rejectDismiss = reject
          } else {
            resolveDismiss = resolve
          }
        })
      },
    })

    const { result } = renderHook(() => useKairyaCheckIn())
    await waitFor(() => {
      expect(result.current.state.status).toBe('ready')
    })

    act(() => {
      result.current.dismiss()
      result.current.dismiss()
    })
    expect(dismissCalls).toBe(1)
    expect(result.current.state).toEqual({
      status: 'ready',
      data: ACTIVE_CHECKIN,
      dismissing: true,
      dismissError: false,
    })

    act(() => {
      rejectDismiss?.(new Error('network fail'))
    })
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'ready',
        data: ACTIVE_CHECKIN,
        dismissing: false,
        dismissError: true,
      })
    })

    act(() => {
      result.current.dismiss()
    })
    await waitFor(() => {
      expect(resolveDismiss).toBeDefined()
    })
    act(() => {
      resolveDismiss?.(
        Response.json({
          ...ACTIVE_CHECKIN,
          status: 'dismissed_today',
          reason_codes: [],
          suggested_action: null,
        }),
      )
    })
    await waitFor(() => {
      expect(result.current.state.status).toBe('ready')
      if (result.current.state.status === 'ready') {
        expect(result.current.state.data.status).toBe('dismissed_today')
        expect(result.current.state.dismissing).toBe(false)
      }
    })
  })

  it('ignora resposta de dismiss apos unmount', async () => {
    let resolveDismiss: ((response: Response) => void) | undefined
    let rejectDismiss: ((err: unknown) => void) | undefined

    routeFetch({
      'GET /api/tutoring/check-in': () => Response.json(ACTIVE_CHECKIN),
      'POST /api/tutoring/check-in/dismiss': () =>
        new Promise<Response>((resolve, reject) => {
          resolveDismiss = resolve
          rejectDismiss = reject
        }),
    })

    const first = renderHook(() => useKairyaCheckIn())
    await waitFor(() => {
      expect(first.result.current.state.status).toBe('ready')
    })
    act(() => {
      first.result.current.dismiss()
    })
    first.unmount()
    act(() => {
      resolveDismiss?.(Response.json({ ...ACTIVE_CHECKIN, status: 'dismissed_today' }))
    })

    const second = renderHook(() => useKairyaCheckIn())
    await waitFor(() => {
      expect(second.result.current.state.status).toBe('ready')
    })
    act(() => {
      second.result.current.dismiss()
    })
    second.unmount()
    act(() => {
      rejectDismiss?.(new Error('late error'))
    })
  })
})
