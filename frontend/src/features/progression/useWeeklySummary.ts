import { useCallback, useEffect, useRef, useState } from 'react'
import { useRefreshOnReturn } from '../../shared/hooks/useRefreshOnReturn'
import { loadFailureFor, type LoadFailure } from '../../shared/i18n/failureText'
import {
  loadSnapshot,
  saveSnapshot,
  type SnapshotKey,
  type StoredSnapshot,
} from '../../shared/storage/snapshotCache'
import type { SessionScope } from '../../shared/types/account'
import { isTransportError } from './useStudyJournal'
import {
  fetchWeeklyProgress,
  parseWeeklyProgress,
  type WeekChoice,
  type WeeklyProgress,
} from './weeklyApi'

export type WeeklySummaryState =
  | { status: 'loading' }
  | { status: 'error'; failure: LoadFailure }
  /** `savedAt` é a hora da cópia deste aparelho; `null` é o dado do servidor. */
  | { status: 'loaded'; summary: WeeklyProgress; savedAt: string | null }

export interface UseWeeklySummaryResult {
  state: WeeklySummaryState
  /** A semana marcada; `null` até o servidor dizer qual abriu. */
  week: WeekChoice | null
  setWeek: (next: WeekChoice) => void
  reload: () => void
}

const SNAPSHOT_KEY: Readonly<Record<WeekChoice, SnapshotKey>> = {
  current: 'week-current',
  previous: 'week-previous',
}

/** A cópia da semana escolhida ou, sem escolha, a que foi salva por último. */
async function loadSaved(
  scope: SessionScope,
  choice: WeekChoice | null,
): Promise<StoredSnapshot<WeeklyProgress> | null> {
  const weeks: readonly WeekChoice[] = choice === null ? ['current', 'previous'] : [choice]
  // O validador que lança vale como recusa: `loadSnapshot` devolve `null`.
  const copies = await Promise.all(
    weeks.map((week) => loadSnapshot(scope, SNAPSHOT_KEY[week], parseWeeklyProgress)),
  )
  return copies.reduce((latest, copy) => {
    if (latest === null || copy === null) return latest ?? copy
    return Date.parse(copy.syncedAt) > Date.parse(latest.syncedAt) ? copy : latest
  })
}

/** Carrega o resumo da semana, com a cópia deste aparelho quando não há internet. */
export function useWeeklySummary(scope?: SessionScope): UseWeeklySummaryResult {
  const [choice, setChoice] = useState<WeekChoice | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<WeeklySummaryState>({ status: 'loading' })
  const requestId = useRef(0)

  const load = useCallback(
    (signal?: AbortSignal) => {
      const id = (requestId.current += 1)
      fetchWeeklyProgress(choice ?? undefined, signal)
        .then((summary) => {
          if (requestId.current !== id) return
          setState({ status: 'loaded', summary, savedAt: null })
          if (scope !== undefined) void saveSnapshot(scope, SNAPSHOT_KEY[summary.week], summary)
        })
        .catch(async (error: unknown) => {
          const saved =
            scope !== undefined && isTransportError(error) ? await loadSaved(scope, choice) : null
          if (requestId.current !== id) return
          if (saved !== null) {
            setState({ status: 'loaded', summary: saved.payload, savedAt: saved.syncedAt })
            return
          }
          // Uma atualização que falha não apaga o que já está na tela.
          setState((shown) =>
            shown.status === 'loaded' ? shown : { status: 'error', failure: loadFailureFor(error) },
          )
        })
    },
    [choice, scope],
  )

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
    return () => controller.abort()
  }, [load, attempt])

  useRefreshOnReturn(load)

  const week = state.status === 'loaded' ? state.summary.week : choice

  const setWeek = useCallback(
    (next: WeekChoice) => {
      if (next === week) return
      // A partir daqui, a resposta do pedido anterior não vale mais.
      requestId.current += 1
      setState({ status: 'loading' })
      setChoice(next)
      setAttempt((n) => n + 1)
    },
    [week],
  )

  const reload = useCallback(() => {
    setState({ status: 'loading' })
    setAttempt((n) => n + 1)
  }, [])

  return { state, week, setWeek, reload }
}
