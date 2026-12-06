import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, requestJson } from '../../shared/api/client'
import { useRefreshOnReturn } from '../../shared/hooks/useRefreshOnReturn'
import { loadFailureFor, type LoadFailure } from '../../shared/i18n/failureText'
import type { ProgressSummary } from './types'

const SUCCESS_STATUS = 200

function formatError(): ApiError {
  return new ApiError('A resposta chegou num formato inesperado.', SUCCESS_STATUS, null, {
    kind: 'format',
  })
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** Valida na fronteira o contrato de `GET /api/progress/summary`. */
export function parseProgressSummary(raw: unknown): ProgressSummary {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw formatError()
  }
  const data = raw as Record<string, unknown>
  if (
    !isNonNegativeNumber(data.focus_seconds_7d) ||
    !isNonNegativeNumber(data.focus_seconds_30d) ||
    !isNonNegativeNumber(data.missions_completed_7d) ||
    !isNonNegativeNumber(data.missions_completed_30d) ||
    !isNonNegativeNumber(data.streak) ||
    !isNonNegativeNumber(data.flashcards_due) ||
    !isNonNegativeNumber(data.flashcards_reviewed_7d)
  ) {
    throw formatError()
  }
  const rate = data.flashcards_retention_rate
  if (
    rate !== null &&
    (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1)
  ) {
    throw formatError()
  }
  return {
    focus_seconds_7d: data.focus_seconds_7d,
    focus_seconds_30d: data.focus_seconds_30d,
    missions_completed_7d: data.missions_completed_7d,
    missions_completed_30d: data.missions_completed_30d,
    streak: data.streak,
    flashcards_due: data.flashcards_due,
    flashcards_reviewed_7d: data.flashcards_reviewed_7d,
    flashcards_retention_rate: rate,
  }
}

/** Indica quando ainda não há histórico de estudo para resumir. */
export function isProgressSummaryEmpty(summary: ProgressSummary): boolean {
  return (
    summary.focus_seconds_30d === 0 &&
    summary.missions_completed_30d === 0 &&
    summary.streak === 0 &&
    summary.flashcards_due === 0 &&
    summary.flashcards_reviewed_7d === 0 &&
    summary.flashcards_retention_rate === null
  )
}

export type ProgressSummaryState =
  | { status: 'loading' }
  | { status: 'error'; failure: LoadFailure }
  | { status: 'empty'; refreshFailed: boolean }
  | { status: 'loaded'; summary: ProgressSummary; refreshFailed: boolean }

export interface UseProgressSummaryResult {
  state: ProgressSummaryState
  reload: () => void
  refresh: () => void
}

function loadedState(summary: ProgressSummary): ProgressSummaryState {
  return isProgressSummaryEmpty(summary)
    ? { status: 'empty', refreshFailed: false }
    : { status: 'loaded', summary, refreshFailed: false }
}

/** Carrega e atualiza em silêncio o resumo de estudo (`GET /api/progress/summary`). */
export function useProgressSummary(): UseProgressSummaryResult {
  const [state, setState] = useState<ProgressSummaryState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const requestId = useRef(0)

  const reload = useCallback(() => {
    requestId.current += 1
    setState({ status: 'loading' })
    setAttempt((prev) => prev + 1)
  }, [])

  useEffect(() => {
    const id = (requestId.current += 1)
    const controller = new AbortController()
    requestJson<unknown>('/progress/summary', controller.signal)
      .then(parseProgressSummary)
      .then((summary) => {
        if (requestId.current !== id) {
          return
        }
        setState(loadedState(summary))
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || requestId.current !== id) {
          return
        }
        setState({ status: 'error', failure: loadFailureFor(error) })
      })
    return () => {
      controller.abort()
    }
  }, [attempt])

  const refresh = useCallback(() => {
    const id = (requestId.current += 1)
    requestJson<unknown>('/progress/summary')
      .then(parseProgressSummary)
      .then((summary) => {
        if (requestId.current !== id) {
          return
        }
        setState(loadedState(summary))
      })
      .catch((error: unknown) => {
        if (requestId.current !== id) {
          return
        }
        setState((current) => {
          if (current.status === 'loaded' || current.status === 'empty') {
            return { ...current, refreshFailed: true }
          }
          if (current.status === 'loading') {
            return { status: 'error', failure: loadFailureFor(error) }
          }
          return current
        })
      })
  }, [])

  useRefreshOnReturn(refresh)

  return { state, reload, refresh }
}
