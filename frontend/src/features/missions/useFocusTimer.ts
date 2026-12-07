import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../../shared/api/client'
import { useWakeLock } from '../../shared/hooks/useWakeLock'
import type { FailureText } from '../../shared/i18n/failureText'
import type { FocusSummary, Mission } from '../../shared/types/mission'
import { pauseMissionFocus, resumeMissionFocus } from './api'
import type { CompletionRegistry } from './useCompletionRegistry'

export type FocusMutationAction = 'pause' | 'resume'
export type FocusControlStatus = 'idle' | 'submitting' | 'paused' | 'resumed' | 'failed'

export type FocusFailure = FailureText & {
  action: 'retry' | 'refresh'
}

export interface UseFocusTimerOptions {
  missionId: number
  focus: FocusSummary | undefined
  registry?: Pick<CompletionRegistry, 'scope' | 'started' | 'settled' | 'isCurrent'>
  onMissionUpdated?: (mission: Mission, action: FocusMutationAction) => void
}

export interface UseFocusTimerResult {
  focus: FocusSummary | null
  elapsedSeconds: number
  formattedDuration: string
  submitting: boolean
  status: FocusControlStatus
  failure: FocusFailure | null
  pause: () => boolean
  resume: () => boolean
}

/** Calcula os segundos totais focados considerando o segmento aberto atual. */
export function computeFocusSeconds(focus: FocusSummary, nowMs: number): number {
  const base = Math.max(0, Math.floor(focus.accumulated_seconds))
  if (focus.state !== 'running' || focus.active_started_at === null) {
    return base
  }
  const startedMs = Date.parse(focus.active_started_at)
  if (!Number.isFinite(startedMs)) {
    return base
  }
  return base + Math.max(0, Math.floor((nowMs - startedMs) / 1000))
}

/** Formata segundos inteiros em `MM:SS` ou `HH:MM:SS`. */
export function formatFocusDuration(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(clamped / 3600)
  const minutes = Math.floor((clamped % 3600) / 60)
  const seconds = clamped % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return hours > 0
    ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`
}

function classifyFocusError(error: unknown): { failure: FocusFailure; releaseKey: boolean } {
  if (error instanceof ApiError) {
    if (error.code === 'operacao_reutilizada') {
      return {
        failure: {
          message: 'missions.focus.failure.unconfirmed',
          recovery: 'missions.failure.tryAgain',
          action: 'retry',
        },
        releaseKey: true,
      }
    }
    if (
      error.status === 404 ||
      error.code === 'transicao_ilegal' ||
      error.code === 'missao_nao_encontrada' ||
      error.code === 'missao_expirada'
    ) {
      return {
        failure: {
          message: 'missions.focus.failure.conflict',
          recovery: 'missions.failure.refresh',
          action: 'refresh',
        },
        releaseKey: true,
      }
    }
  }
  return {
    failure: {
      message: 'missions.focus.failure.unconfirmed',
      recovery: 'missions.failure.tryAgain',
      action: 'retry',
    },
    releaseKey: false,
  }
}

/**
 * Gerencia o cronômetro ao vivo de foco da missão e as mutações idempotentes de pausa/retomada.
 */
export function useFocusTimer({
  missionId,
  focus,
  registry,
  onMissionUpdated,
}: UseFocusTimerOptions): UseFocusTimerResult {
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [submitting, setSubmitting] = useState(false)
  const [status, setStatus] = useState<FocusControlStatus>('idle')
  const [failure, setFailure] = useState<FocusFailure | null>(null)

  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)
  const pendingOperationRef = useRef<{
    action: FocusMutationAction
    operationId: string
  } | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const isRunning = focus?.state === 'running'
  useWakeLock(isRunning)
  useEffect(() => {
    if (!isRunning) return
    const timer = setInterval(() => {
      setNowMs(Date.now())
    }, 1000)
    return () => {
      clearInterval(timer)
    }
  }, [isRunning])

  const mutateFocus = useCallback(
    (action: FocusMutationAction): boolean => {
      if (inFlightRef.current || !mountedRef.current) return false
      if (registry !== undefined && !registry.isCurrent()) return false
      const currentPending = pendingOperationRef.current
      const operationId =
        currentPending !== null && currentPending.action === action
          ? currentPending.operationId
          : crypto.randomUUID()
      pendingOperationRef.current = { action, operationId }

      inFlightRef.current = true
      setSubmitting(true)
      setStatus('submitting')
      setFailure(null)
      registry?.started()

      const request =
        action === 'pause'
          ? pauseMissionFocus(missionId, operationId, registry?.scope)
          : resumeMissionFocus(missionId, operationId, registry?.scope)

      request
        .then((updatedMission) => {
          if (!mountedRef.current) return
          if (registry !== undefined && !registry.isCurrent()) return
          pendingOperationRef.current = null
          setNowMs(Date.now())
          setStatus(action === 'pause' ? 'paused' : 'resumed')
          try {
            onMissionUpdated?.(updatedMission, action)
          } catch {
            console.error('onMissionUpdated lançou após atualizar foco.')
          }
        })
        .catch((error: unknown) => {
          if (!mountedRef.current) return
          if (registry !== undefined && !registry.isCurrent()) return
          const classified = classifyFocusError(error)
          if (classified.releaseKey) {
            pendingOperationRef.current = null
          }
          setFailure(classified.failure)
          setStatus('failed')
        })
        .finally(() => {
          inFlightRef.current = false
          if (mountedRef.current) setSubmitting(false)
          registry?.settled()
        })
      return true
    },
    [missionId, onMissionUpdated, registry],
  )

  const pause = useCallback(() => mutateFocus('pause'), [mutateFocus])

  const resume = useCallback(() => mutateFocus('resume'), [mutateFocus])

  const normalizedFocus = focus ?? null
  const elapsedSeconds = normalizedFocus === null ? 0 : computeFocusSeconds(normalizedFocus, nowMs)

  return {
    focus: normalizedFocus,
    elapsedSeconds,
    formattedDuration: formatFocusDuration(elapsedSeconds),
    submitting,
    status,
    failure,
    pause,
    resume,
  }
}
