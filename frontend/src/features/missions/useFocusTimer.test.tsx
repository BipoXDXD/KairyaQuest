import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mission } from '../../shared/types/mission'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import * as missionsApi from './api'
import { computeFocusSeconds, formatFocusDuration, useFocusTimer } from './useFocusTimer'

const baseMission: Mission = {
  id: 42,
  instructions: 'Estudar DP',
  completion_criterion: '3 problemas resolvidos',
  difficulty: 3,
  estimated_minutes: 45,
  mission_type: 'avulsa',
  day: null,
  deadline: '2026-10-10T18:00:00Z',
  state: 'em_andamento',
  availability: 'disponivel',
  started_at: '2026-10-01T12:00:00Z',
  completed_at: null,
  xp: 100,
  actual_duration_minutes: null,
  verification: null,
  evidence: null,
  evaluation: null,
  reschedules: [],
  focus: {
    state: 'running',
    accumulated_seconds: 120,
    active_started_at: '2026-10-01T12:05:00Z',
  },
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-01T12:06:05Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useFocusTimer', () => {
  it('calcula segundos acumulados + segmento aberto e formata MM:SS e HH:MM:SS', () => {
    expect(
      computeFocusSeconds(
        { state: 'running', accumulated_seconds: 120, active_started_at: '2026-10-01T12:05:00Z' },
        Date.parse('2026-10-01T12:06:05Z'),
      ),
    ).toBe(185)
    expect(
      computeFocusSeconds(
        { state: 'paused', accumulated_seconds: 120, active_started_at: '2026-10-01T12:05:00Z' },
        Date.parse('2026-10-01T12:06:05Z'),
      ),
    ).toBe(120)
    expect(
      computeFocusSeconds(
        { state: 'running', accumulated_seconds: 90, active_started_at: 'invalida' },
        Date.parse('2026-10-01T12:06:05Z'),
      ),
    ).toBe(90)

    expect(formatFocusDuration(-5)).toBe('00:00')
    expect(formatFocusDuration(185)).toBe('03:05')
    expect(formatFocusDuration(3661)).toBe('01:01:01')
  })

  it('avança a cada segundo enquanto running e sobrevive a recarga a partir do snapshot do servidor', () => {
    const { result, rerender } = renderHook(
      ({ focus }) => useFocusTimer({ missionId: 42, focus }),
      { initialProps: { focus: baseMission.focus } },
    )

    expect(result.current.elapsedSeconds).toBe(185)
    expect(result.current.formattedDuration).toBe('03:05')

    act(() => {
      vi.advanceTimersByTime(3000)
    })
    expect(result.current.elapsedSeconds).toBe(188)
    expect(result.current.formattedDuration).toBe('03:08')

    // Ao pausar, para de incrementar
    rerender({
      focus: { state: 'paused', accumulated_seconds: 188, active_started_at: null },
    })
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(result.current.elapsedSeconds).toBe(188)
    expect(result.current.formattedDuration).toBe('03:08')

    // Sem focus (legado), zera
    rerender({ focus: undefined })
    expect(result.current.focus).toBeNull()
    expect(result.current.elapsedSeconds).toBe(0)
  })

  it('pausa e retoma via POST /focus/{pause,resume} com operation_id idempotente em retries', async () => {
    let pauseMode: 'network' | 'ok' = 'network'
    let resumeMode: 'reused' | 'conflict' | 'ok' = 'ok'
    const fetchMock = routeFetch({
      'POST /api/missions/42/focus/pause': () => {
        if (pauseMode === 'network') return Promise.reject(new TypeError('offline'))
        return Response.json({
          ...baseMission,
          focus: { state: 'paused', accumulated_seconds: 185, active_started_at: null },
        })
      },
      'POST /api/missions/42/focus/resume': () => {
        if (resumeMode === 'reused') {
          return Response.json({ code: 'operacao_reutilizada', detail: 'used' }, { status: 409 })
        }
        if (resumeMode === 'conflict') {
          return Response.json({ code: 'transicao_ilegal', detail: 'bad' }, { status: 409 })
        }
        return Response.json({
          ...baseMission,
          focus: {
            state: 'running',
            accumulated_seconds: 185,
            active_started_at: '2026-10-01T12:06:05Z',
          },
        })
      },
    })

    const onUpdated = vi.fn()
    const started = vi.fn()
    const settled = vi.fn()
    let isCurrent = true
    const registry = {
      scope: undefined,
      started,
      settled,
      isCurrent: () => isCurrent,
    }

    const { result } = renderHook(() =>
      useFocusTimer({
        missionId: 42,
        focus: baseMission.focus,
        registry,
        onMissionUpdated: onUpdated,
      }),
    )

    await act(async () => {
      result.current.pause()
      await Promise.resolve()
    })
    expect(result.current.status).toBe('failed')
    expect(result.current.failure).toEqual({
      message: 'missions.focus.failure.unconfirmed',
      recovery: 'missions.failure.tryAgain',
      action: 'retry',
    })

    // Retry mantém o mesmo operation_id
    pauseMode = 'ok'
    await act(async () => {
      result.current.pause()
      await Promise.resolve()
    })
    const pauseCalls = requestsTo(fetchMock, 'POST /api/missions/42/focus/pause')
    expect(pauseCalls).toHaveLength(2)
    expect(jsonBody(pauseCalls[0])).toEqual(jsonBody(pauseCalls[1]))
    expect(result.current.status).toBe('paused')
    expect(onUpdated).toHaveBeenCalledTimes(1)

    // Resume com operacao_reutilizada libera a chave para próximo clique
    resumeMode = 'reused'
    await act(async () => {
      result.current.resume()
      await Promise.resolve()
    })
    expect(result.current.failure).toEqual({
      message: 'missions.focus.failure.unconfirmed',
      recovery: 'missions.failure.tryAgain',
      action: 'retry',
    })

    resumeMode = 'ok'
    await act(async () => {
      result.current.resume()
      await Promise.resolve()
    })
    const resumeCalls = requestsTo(fetchMock, 'POST /api/missions/42/focus/resume')
    expect(resumeCalls).toHaveLength(2)
    expect(jsonBody(resumeCalls[0])).not.toEqual(jsonBody(resumeCalls[1]))
    expect(result.current.status).toBe('resumed')

    // Conflito 409 transicao_ilegal pede refresh
    resumeMode = 'conflict'
    await act(async () => {
      result.current.resume()
      await Promise.resolve()
    })
    expect(result.current.failure).toEqual({
      message: 'missions.focus.failure.conflict',
      recovery: 'missions.failure.refresh',
      action: 'refresh',
    })

    // Ignora mutação quando registry.isCurrent() é falso
    isCurrent = false
    act(() => {
      result.current.pause()
    })
    expect(requestsTo(fetchMock, 'POST /api/missions/42/focus/pause')).toHaveLength(2)
    expect(started).toHaveBeenCalledTimes(5)
    expect(settled).toHaveBeenCalledTimes(5)
  })

  it('ignora respostas tardias após unmount ou troca de sessão e protege erro síncrono em onMissionUpdated', async () => {
    const consoleErr = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let resolveReq!: (res: Response) => void
    routeFetch({
      'POST /api/missions/42/focus/pause': () =>
        new Promise<Response>((resolve) => {
          resolveReq = resolve
        }),
    })

    let isCurrent = true
    const { result } = renderHook(() =>
      useFocusTimer({
        missionId: 42,
        focus: baseMission.focus,
        registry: {
          scope: undefined,
          started: vi.fn(),
          settled: vi.fn(),
          isCurrent: () => isCurrent,
        },
        onMissionUpdated: () => {
          throw new Error('boom')
        },
      }),
    )

    // Dispara e rejeita clique duplicado em voo
    act(() => {
      result.current.pause()
      result.current.pause()
    })
    await act(async () => {
      resolveReq(Response.json(baseMission))
      await Promise.resolve()
    })
    expect(consoleErr).toHaveBeenCalled()

    // Descarta resposta/erro tardio quando isCurrent vira false antes de resolver
    let resolveStale!: (m: Mission) => void
    const spyPause = vi.spyOn(missionsApi, 'pauseMissionFocus')
    spyPause.mockImplementationOnce(
      () =>
        new Promise<Mission>((resolve) => {
          resolveStale = resolve
        }),
    )
    const hookStale = renderHook(() =>
      useFocusTimer({
        missionId: 42,
        focus: baseMission.focus,
        registry: {
          scope: undefined,
          started: vi.fn(),
          settled: vi.fn(),
          isCurrent: () => isCurrent,
        },
      }),
    )
    isCurrent = true
    act(() => {
      hookStale.result.current.pause()
    })
    isCurrent = false
    await act(async () => {
      resolveStale(baseMission)
      await Promise.resolve()
    })
    expect(hookStale.result.current.status).toBe('submitting')

    // Descarta erro tardio quando isCurrent vira false antes da rejeição
    isCurrent = true
    routeFetch({
      'POST /api/missions/42/focus/resume': () => Promise.reject(new TypeError('offline')),
    })
    await act(async () => {
      result.current.resume()
      isCurrent = false
      await Promise.resolve()
    })
    expect(result.current.status).toBe('submitting')

    // Unmount durante voo (resolve e reject após unmount) + erro não-ApiError
    let resolveUnmounted!: (m: Mission) => void
    spyPause.mockImplementationOnce(
      () =>
        new Promise<Mission>((resolve) => {
          resolveUnmounted = resolve
        }),
    )
    isCurrent = true
    const hook2 = renderHook(() => useFocusTimer({ missionId: 42, focus: baseMission.focus }))
    act(() => {
      hook2.result.current.pause()
    })
    hook2.unmount()
    await act(async () => {
      resolveUnmounted(baseMission)
      await Promise.resolve()
    })

    spyPause.mockRejectedValueOnce(new Error('non-api'))
    const hook3 = renderHook(() => useFocusTimer({ missionId: 42, focus: baseMission.focus }))
    await act(async () => {
      hook3.result.current.pause()
      await Promise.resolve()
    })
    expect(hook3.result.current.failure?.action).toBe('retry')

    let rejectUnmounted!: (err: unknown) => void
    spyPause.mockImplementationOnce(
      () =>
        new Promise<Mission>((_, reject) => {
          rejectUnmounted = reject
        }),
    )
    const hook4 = renderHook(() => useFocusTimer({ missionId: 42, focus: baseMission.focus }))
    act(() => {
      hook4.result.current.pause()
    })
    hook4.unmount()
    await act(async () => {
      rejectUnmounted(new Error('late reject'))
      await Promise.resolve()
    })
  })

  it('ativa wakeLock apenas quando focus.state === running e libera ao pausar', async () => {
    const release = vi.fn().mockResolvedValue(undefined)
    const request = vi.fn().mockResolvedValue({ release })
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request },
    })

    const { rerender, unmount } = renderHook(
      ({ focus }) => useFocusTimer({ missionId: 42, focus }),
      { initialProps: { focus: baseMission.focus } },
    )
    expect(request).toHaveBeenCalledWith('screen')
    await act(async () => {
      await Promise.resolve()
    })

    rerender({
      focus: { state: 'paused', accumulated_seconds: 185, active_started_at: null },
    })
    expect(release).toHaveBeenCalledTimes(1)

    unmount()
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: undefined,
    })
  })
})
