import { useCallback, useEffect, useRef, useState } from 'react'
import { dismissKairyaCheckIn, fetchKairyaCheckIn, type CheckInRead } from './checkInApi'

export type KairyaCheckInState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; data: CheckInRead; dismissing: boolean; dismissError: boolean }

export interface KairyaCheckInController {
  state: KairyaCheckInState
  dismiss: () => void
  reload: () => void
}

/**
 * Carrega o check-in proativo da Kairya e coordena a dispensa diária.
 *
 * Falhas na leitura inicial não derrubam o QG: o estado vai para `error` e o
 * banner fica silencioso.
 */
export function useKairyaCheckIn(refreshSignal = 0): KairyaCheckInController {
  const [state, setState] = useState<KairyaCheckInState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const requestId = useRef(0)
  const mountedRef = useRef(false)
  const dismissInFlight = useRef(false)

  const reload = useCallback(() => {
    requestId.current += 1
    setState({ status: 'loading' })
    setAttempt((n) => n + 1)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const id = (requestId.current += 1)
    const controller = new AbortController()
    fetchKairyaCheckIn(controller.signal)
      .then((data) => {
        if (controller.signal.aborted || requestId.current !== id) {
          return
        }
        setState({ status: 'ready', data, dismissing: false, dismissError: false })
      })
      .catch(() => {
        if (!controller.signal.aborted && requestId.current === id) {
          setState({ status: 'error' })
        }
      })
    return () => {
      mountedRef.current = false
      requestId.current += 1
      controller.abort()
    }
  }, [refreshSignal, attempt])

  const dismiss = useCallback(() => {
    if (dismissInFlight.current) return
    dismissInFlight.current = true
    const activeRequestId = requestId.current
    setState((prev) =>
      prev.status === 'ready' ? { ...prev, dismissing: true, dismissError: false } : prev,
    )
    dismissKairyaCheckIn()
      .then((updated) => {
        if (!mountedRef.current || requestId.current !== activeRequestId) {
          return
        }
        setState({ status: 'ready', data: updated, dismissing: false, dismissError: false })
      })
      .catch(() => {
        if (!mountedRef.current || requestId.current !== activeRequestId) {
          return
        }
        setState((prev) =>
          prev.status === 'ready' ? { ...prev, dismissing: false, dismissError: true } : prev,
        )
      })
      .finally(() => {
        dismissInFlight.current = false
      })
  }, [])

  return { state, dismiss, reload }
}
