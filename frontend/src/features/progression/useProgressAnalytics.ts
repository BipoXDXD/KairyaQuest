import { useCallback, useEffect, useRef, useState } from 'react'
import { useRefreshOnReturn } from '../../shared/hooks/useRefreshOnReturn'
import { loadFailureFor, type LoadFailure } from '../../shared/i18n/failureText'
import { fetchProgressAnalytics, isProgressAnalyticsEmpty } from './analyticsApi'
import type { AnalyticsWindowDays, ProgressAnalytics } from './types'

export type ProgressAnalyticsState =
  | { status: 'loading' }
  | { status: 'error'; failure: LoadFailure }
  | { status: 'empty'; refreshFailed: boolean }
  | { status: 'loaded'; analytics: ProgressAnalytics; refreshFailed: boolean }

export interface UseProgressAnalyticsResult {
  days: AnalyticsWindowDays
  setDays: (nextDays: AnalyticsWindowDays) => void
  state: ProgressAnalyticsState
  reload: () => void
  refresh: () => void
}

function loadedState(analytics: ProgressAnalytics): ProgressAnalyticsState {
  return isProgressAnalyticsEmpty(analytics)
    ? { status: 'empty', refreshFailed: false }
    : { status: 'loaded', analytics, refreshFailed: false }
}

/** Carrega e atualiza em silêncio os analytics de estudo (`GET /api/progress/analytics`). */
export function useProgressAnalytics(
  initialDays: AnalyticsWindowDays = 30,
): UseProgressAnalyticsResult {
  const [days, setDaysState] = useState<AnalyticsWindowDays>(initialDays)
  const [state, setState] = useState<ProgressAnalyticsState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const requestId = useRef(0)

  const setDays = useCallback(
    (nextDays: AnalyticsWindowDays) => {
      if (nextDays === days) {
        return
      }
      requestId.current += 1
      setState({ status: 'loading' })
      setDaysState(nextDays)
    },
    [days],
  )

  const reload = useCallback(() => {
    requestId.current += 1
    setState({ status: 'loading' })
    setAttempt((prev) => prev + 1)
  }, [])

  useEffect(() => {
    const id = (requestId.current += 1)
    const controller = new AbortController()
    fetchProgressAnalytics(days, controller.signal)
      .then((analytics) => {
        if (requestId.current !== id) {
          return
        }
        setState(loadedState(analytics))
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
  }, [days, attempt])

  const refresh = useCallback(() => {
    const id = (requestId.current += 1)
    fetchProgressAnalytics(days)
      .then((analytics) => {
        if (requestId.current !== id) {
          return
        }
        setState(loadedState(analytics))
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
  }, [days])

  useRefreshOnReturn(refresh)

  return { days, setDays, state, reload, refresh }
}
