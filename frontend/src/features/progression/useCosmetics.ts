import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../../shared/api/client'
import { useRefreshOnReturn } from '../../shared/hooks/useRefreshOnReturn'
import { loadFailureFor, type LoadFailure } from '../../shared/i18n/failureText'
import type { SessionScope } from '../../shared/types/account'
import {
  fetchCosmetics,
  updateCosmetics,
  type CosmeticsRead,
  type CosmeticsUpdate,
} from './cosmeticsApi'

export type CosmeticsState =
  | { status: 'loading' }
  | { status: 'error'; failure: LoadFailure }
  | { status: 'loaded'; cosmetics: CosmeticsRead; refreshFailed: boolean }

export type CosmeticsSaveError = 'locked' | 'offline' | 'failed'

export interface UseCosmeticsOptions {
  enabled?: boolean
}

export interface UseCosmeticsResult {
  state: CosmeticsState
  saving: boolean
  saved: boolean
  saveError: CosmeticsSaveError | null
  reload: () => void
  refresh: () => void
  equip: (payload: CosmeticsUpdate, scope?: SessionScope) => Promise<boolean>
  clearFeedback: () => void
}

function saveErrorFor(error: unknown): CosmeticsSaveError {
  if (error instanceof ApiError) {
    if (error.code === 'cosmetico_bloqueado') return 'locked'
    if (error.kind === 'network' || error.kind === 'timeout') return 'offline'
  }
  return 'failed'
}

/** Carrega, atualiza em silêncio e equipa cosméticos do dojo (`/api/progress/cosmetics`). */
export function useCosmetics({ enabled = true }: UseCosmeticsOptions = {}): UseCosmeticsResult {
  const [state, setState] = useState<CosmeticsState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState<CosmeticsSaveError | null>(null)

  const requestId = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const reload = useCallback(() => {
    requestId.current += 1
    setState({ status: 'loading' })
    setAttempt((prev) => prev + 1)
  }, [])

  useEffect(() => {
    if (!enabled) return
    const id = (requestId.current += 1)
    const controller = new AbortController()
    fetchCosmetics(controller.signal)
      .then((cosmetics) => {
        if (requestId.current !== id) return
        setState({ status: 'loaded', cosmetics, refreshFailed: false })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || requestId.current !== id) return
        setState({ status: 'error', failure: loadFailureFor(error) })
      })
    return () => {
      controller.abort()
    }
  }, [attempt, enabled])

  const refresh = useCallback(() => {
    if (!enabled) return
    const id = (requestId.current += 1)
    fetchCosmetics()
      .then((cosmetics) => {
        if (requestId.current !== id) return
        setState({ status: 'loaded', cosmetics, refreshFailed: false })
      })
      .catch((error: unknown) => {
        if (requestId.current !== id) return
        setState((current) =>
          current.status === 'loaded'
            ? { ...current, refreshFailed: true }
            : current.status === 'loading'
              ? { status: 'error', failure: loadFailureFor(error) }
              : current,
        )
      })
  }, [enabled])

  useRefreshOnReturn(refresh)

  const clearFeedback = useCallback(() => {
    setSaved(false)
    setSaveError(null)
  }, [])

  const equip = useCallback(async (payload: CosmeticsUpdate, scope?: SessionScope) => {
    setSaving(true)
    setSaved(false)
    setSaveError(null)
    try {
      const updated = await updateCosmetics(payload, scope)
      if (!mountedRef.current) return false
      requestId.current += 1
      setState({ status: 'loaded', cosmetics: updated, refreshFailed: false })
      setSaved(true)
      return true
    } catch (error: unknown) {
      if (mountedRef.current) {
        setSaveError(saveErrorFor(error))
      }
      return false
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }, [])

  return { state, saving, saved, saveError, reload, refresh, equip, clearFeedback }
}
