import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../../shared/api/client'
import { useRefreshOnReturn } from '../../shared/hooks/useRefreshOnReturn'
import { loadFailureFor, type LoadFailure } from '../../shared/i18n/failureText'
import {
  isFiniteNumber,
  isRecordValue,
  isValidIsoDate,
  loadSnapshot,
  saveSnapshot,
} from '../../shared/storage/snapshotCache'
import type { SessionScope } from '../../shared/types/account'
import {
  fetchStudyJournal,
  type JournalEntry,
  type JournalFilterKind,
  type JournalPage,
  type JournalWindowDays,
} from './journalApi'

export type StudyJournalState =
  | { status: 'loading' }
  | { status: 'error'; failure: LoadFailure }
  | { status: 'empty'; timezone: string; refreshFailed: boolean }
  | {
      status: 'loaded'
      items: readonly JournalEntry[]
      nextCursor: string | null
      timezone: string
      loadingMore: boolean
      loadMoreFailure: LoadFailure | null
      refreshFailed: boolean
    }

export interface UseStudyJournalResult {
  kind: JournalFilterKind
  setKind: (nextKind: JournalFilterKind) => void
  days: JournalWindowDays
  setDays: (nextDays: JournalWindowDays) => void
  state: StudyJournalState
  snapshotSyncedAt: string | null
  reload: () => void
  refresh: () => void
  loadMore: () => void
}

const TRANSPORT_ERROR_KINDS: ReadonlySet<string> = new Set(['network', 'timeout', 'interrupted'])

export function isTransportError(error: unknown): boolean {
  if (!navigator.onLine) return true
  return error instanceof ApiError && TRANSPORT_ERROR_KINDS.has(error.kind)
}

function isJournalEntrySnapshot(value: unknown): value is JournalEntry {
  return (
    isRecordValue(value) &&
    typeof value.id === 'string' &&
    typeof value.kind === 'string' &&
    isValidIsoDate(value.occurred_at) &&
    typeof value.civil_date === 'string' &&
    typeof value.title === 'string'
  )
}

function validateJournalPageSnapshot(value: unknown): JournalPage | null {
  if (!isRecordValue(value)) return null
  if (
    typeof value.timezone !== 'string' ||
    !isFiniteNumber(value.days) ||
    typeof value.kind !== 'string' ||
    !Array.isArray(value.items) ||
    !value.items.every(isJournalEntrySnapshot)
  ) {
    return null
  }
  return {
    timezone: value.timezone,
    days: value.days as JournalWindowDays,
    kind: value.kind as JournalFilterKind,
    items: value.items,
    next_cursor: typeof value.next_cursor === 'string' ? value.next_cursor : null,
  }
}

function stateFromPage(page: JournalPage): StudyJournalState {
  if (page.items.length === 0) {
    return { status: 'empty', timezone: page.timezone, refreshFailed: false }
  }
  return {
    status: 'loaded',
    items: page.items,
    nextCursor: page.next_cursor,
    timezone: page.timezone,
    loadingMore: false,
    loadMoreFailure: null,
    refreshFailed: false,
  }
}

function mergeUniqueEntries(
  existing: readonly JournalEntry[],
  incoming: readonly JournalEntry[],
): JournalEntry[] {
  const seen = new Set(existing.map((entry) => entry.id))
  const merged = [...existing]
  for (const entry of incoming) {
    if (!seen.has(entry.id)) {
      seen.add(entry.id)
      merged.push(entry)
    }
  }
  return merged
}

/** Gerencia filtros, paginação por cursor e atualização silenciosa do diário. */
export function useStudyJournal(
  initialKind: JournalFilterKind = 'all',
  initialDays: JournalWindowDays = 30,
  scope?: SessionScope,
): UseStudyJournalResult {
  const [kind, setKindState] = useState<JournalFilterKind>(initialKind)
  const [days, setDaysState] = useState<JournalWindowDays>(initialDays)
  const [state, setState] = useState<StudyJournalState>({ status: 'loading' })
  const [snapshotSyncedAt, setSnapshotSyncedAt] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const requestId = useRef(0)
  const loadMoreController = useRef<AbortController | null>(null)
  const canUseSnapshot = scope !== undefined && kind === 'all' && days === 30

  const abortLoadMore = useCallback(() => {
    if (loadMoreController.current !== null) {
      loadMoreController.current.abort()
      loadMoreController.current = null
    }
  }, [])

  const setKind = useCallback(
    (nextKind: JournalFilterKind) => {
      if (nextKind === kind) {
        return
      }
      abortLoadMore()
      requestId.current += 1
      setSnapshotSyncedAt(null)
      setState({ status: 'loading' })
      setKindState(nextKind)
    },
    [abortLoadMore, kind],
  )

  const setDays = useCallback(
    (nextDays: JournalWindowDays) => {
      if (nextDays === days) {
        return
      }
      abortLoadMore()
      requestId.current += 1
      setSnapshotSyncedAt(null)
      setState({ status: 'loading' })
      setDaysState(nextDays)
    },
    [abortLoadMore, days],
  )

  const reload = useCallback(() => {
    abortLoadMore()
    requestId.current += 1
    setSnapshotSyncedAt(null)
    setState({ status: 'loading' })
    setAttempt((prev) => prev + 1)
  }, [abortLoadMore])

  useEffect(() => {
    const id = (requestId.current += 1)
    const controller = new AbortController()
    fetchStudyJournal({ kind, days }, controller.signal)
      .then((page) => {
        if (requestId.current !== id) {
          return
        }
        setSnapshotSyncedAt(null)
        setState(stateFromPage(page))
        if (canUseSnapshot) {
          void saveSnapshot(scope, 'journal', page)
        }
      })
      .catch(async (error: unknown) => {
        if (controller.signal.aborted || requestId.current !== id) {
          return
        }
        if (canUseSnapshot && isTransportError(error)) {
          const cached = await loadSnapshot(scope, 'journal', validateJournalPageSnapshot)
          if (controller.signal.aborted || requestId.current !== id) {
            return
          }
          if (cached !== null) {
            setSnapshotSyncedAt(cached.syncedAt)
            setState(stateFromPage(cached.payload))
            return
          }
        }
        setSnapshotSyncedAt(null)
        setState({ status: 'error', failure: loadFailureFor(error) })
      })
    return () => {
      controller.abort()
      abortLoadMore()
    }
  }, [abortLoadMore, attempt, canUseSnapshot, days, kind, scope])

  const refresh = useCallback(() => {
    abortLoadMore()
    const id = (requestId.current += 1)
    fetchStudyJournal({ kind, days })
      .then((page) => {
        if (requestId.current !== id) {
          return
        }
        setSnapshotSyncedAt(null)
        setState(stateFromPage(page))
        if (canUseSnapshot) {
          void saveSnapshot(scope, 'journal', page)
        }
      })
      .catch(async (error: unknown) => {
        if (requestId.current !== id) {
          return
        }
        if (canUseSnapshot && isTransportError(error)) {
          const cached = await loadSnapshot(scope, 'journal', validateJournalPageSnapshot)
          if (requestId.current !== id) {
            return
          }
          if (cached !== null) {
            setSnapshotSyncedAt(cached.syncedAt)
            setState(stateFromPage(cached.payload))
            return
          }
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
  }, [abortLoadMore, canUseSnapshot, days, kind, scope])

  const loadMore = useCallback(() => {
    if (state.status !== 'loaded' || state.nextCursor === null || state.loadingMore) {
      return
    }
    const controller = new AbortController()
    loadMoreController.current = controller
    const id = (requestId.current += 1)
    const cursor = state.nextCursor

    setState({ ...state, loadingMore: true, loadMoreFailure: null })

    fetchStudyJournal({ kind, days, cursor }, controller.signal)
      .then((page) => {
        if (requestId.current !== id) {
          return
        }
        loadMoreController.current = null
        setState({
          ...state,
          items: mergeUniqueEntries(state.items, page.items),
          nextCursor: page.next_cursor,
          loadingMore: false,
          loadMoreFailure: null,
        })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || requestId.current !== id) {
          return
        }
        loadMoreController.current = null
        setState({
          ...state,
          loadingMore: false,
          loadMoreFailure: loadFailureFor(error),
        })
      })
  }, [days, kind, state])

  useRefreshOnReturn(refresh)

  return { kind, setKind, days, setDays, state, snapshotSyncedAt, reload, refresh, loadMore }
}
