import { useCallback, useEffect, useRef, useState } from 'react'
import { useRefreshOnReturn } from '../../shared/hooks/useRefreshOnReturn'
import { loadFailureFor, type LoadFailure } from '../../shared/i18n/failureText'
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
  reload: () => void
  refresh: () => void
  loadMore: () => void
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
): UseStudyJournalResult {
  const [kind, setKindState] = useState<JournalFilterKind>(initialKind)
  const [days, setDaysState] = useState<JournalWindowDays>(initialDays)
  const [state, setState] = useState<StudyJournalState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const requestId = useRef(0)
  const loadMoreController = useRef<AbortController | null>(null)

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
      setState({ status: 'loading' })
      setDaysState(nextDays)
    },
    [abortLoadMore, days],
  )

  const reload = useCallback(() => {
    abortLoadMore()
    requestId.current += 1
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
        setState(stateFromPage(page))
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || requestId.current !== id) {
          return
        }
        setState({ status: 'error', failure: loadFailureFor(error) })
      })
    return () => {
      controller.abort()
      abortLoadMore()
    }
  }, [abortLoadMore, attempt, days, kind])

  const refresh = useCallback(() => {
    abortLoadMore()
    const id = (requestId.current += 1)
    fetchStudyJournal({ kind, days })
      .then((page) => {
        if (requestId.current !== id) {
          return
        }
        setState(stateFromPage(page))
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
  }, [abortLoadMore, days, kind])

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

  return { kind, setKind, days, setDays, state, reload, refresh, loadMore }
}
