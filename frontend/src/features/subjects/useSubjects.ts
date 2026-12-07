import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ApiError } from '../../shared/api/client'
import { useRefreshOnReturn } from '../../shared/hooks/useRefreshOnReturn'
import type { MessageKey } from '../../shared/i18n/catalog'
import { loadFailureFor, type LoadFailure } from '../../shared/i18n/failureText'
import {
  isFiniteNumber,
  isRecordValue,
  loadSnapshot,
  saveSnapshot,
} from '../../shared/storage/snapshotCache'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import {
  addSubjectLink,
  archiveSubject,
  createSubject,
  listLinkableDecks,
  listLinkableMissions,
  listSubjects,
  removeSubjectLink,
  updateSubject,
  updateSubjectPrerequisites,
} from './api'
import type {
  MasteryState,
  SubjectCreate,
  SubjectDeckOption,
  SubjectLinkCreate,
  SubjectMissionOption,
  SubjectPatch,
  SubjectRead,
} from './types'

export type SubjectsViewState =
  | { status: 'loading' }
  | { status: 'empty' }
  | { status: 'loaded'; subjects: SubjectRead[] }
  | { status: 'error'; failure: LoadFailure }

const IDLE_SNAPSHOT: ActivitySnapshot = { revision: 0, busy: false, frozen: false }
const noopSubscribe = () => () => undefined
const readIdleSnapshot = () => IDLE_SNAPSHOT

const MUTATION_ERROR_BY_CODE: Readonly<Record<string, MessageKey>> = {
  ciclo_de_prerequisitos: 'subjects.error.cycle',
  prerequisito_pendente: 'subjects.error.pendingPrerequisite',
  vinculo_duplicado: 'subjects.error.duplicateLink',
  materia_nao_encontrada: 'subjects.error.notFound',
  missao_nao_encontrada: 'subjects.error.notFound',
}

function mutationErrorKeyFor(error: unknown): MessageKey {
  if (error instanceof ApiError && error.code !== null) {
    return MUTATION_ERROR_BY_CODE[error.code] ?? 'subjects.error.unexpectedMutation'
  }
  return 'subjects.error.unexpectedMutation'
}

export interface UseSubjectsOptions {
  scope?: SessionScope
  activity?: ActivityPort
  readOnly?: boolean
}

interface SubjectsSnapshot {
  subjects: SubjectRead[]
  missions: SubjectMissionOption[]
  decks: SubjectDeckOption[]
}

function isTransportError(error: unknown): boolean {
  if (!navigator.onLine) return true
  return (
    error instanceof ApiError &&
    (error.kind === 'network' || error.kind === 'timeout' || error.kind === 'interrupted')
  )
}

function isSubjectSnapshotItem(value: unknown): value is SubjectRead {
  return (
    isRecordValue(value) &&
    isFiniteNumber(value.id) &&
    typeof value.title === 'string' &&
    typeof value.mastery_state === 'string' &&
    isFiniteNumber(value.depth) &&
    Array.isArray(value.prerequisites) &&
    Array.isArray(value.links)
  )
}

function validateSubjectsSnapshot(value: unknown): SubjectsSnapshot | null {
  if (!isRecordValue(value)) return null
  if (
    !Array.isArray(value.subjects) ||
    !value.subjects.every(isSubjectSnapshotItem) ||
    !Array.isArray(value.missions) ||
    !Array.isArray(value.decks)
  ) {
    return null
  }
  return {
    subjects: value.subjects,
    missions: value.missions as SubjectMissionOption[],
    decks: value.decks as SubjectDeckOption[],
  }
}

function fetchSubjectsBundle(
  scope: SessionScope | undefined,
  signal: AbortSignal,
): Promise<[SubjectRead[], SubjectMissionOption[], SubjectDeckOption[]]> {
  return Promise.all([
    listSubjects(scope, signal),
    listLinkableMissions(scope, signal).catch(() => [] as SubjectMissionOption[]),
    listLinkableDecks(scope, signal).catch(() => [] as SubjectDeckOption[]),
  ])
}

/**
 * Gerencia leitura, mutações, vínculos, offline e coordenação de atividade do DAG de matérias.
 */
export function useSubjects({ scope, activity, readOnly = false }: UseSubjectsOptions) {
  const [state, setState] = useState<SubjectsViewState>({ status: 'loading' })
  const [missions, setMissions] = useState<SubjectMissionOption[]>([])
  const [decks, setDecks] = useState<SubjectDeckOption[]>([])
  const [mutating, setMutating] = useState(false)
  const [mutationErrorKey, setMutationErrorKey] = useState<MessageKey | null>(null)
  const [isOffline, setIsOffline] = useState(() => !navigator.onLine)
  const [snapshotSyncedAt, setSnapshotSyncedAt] = useState<string | null>(null)

  const abortRef = useRef<AbortController | null>(null)

  const activitySnapshot = useSyncExternalStore(
    activity ? activity.subscribe : noopSubscribe,
    activity ? activity.getSnapshot : readIdleSnapshot,
  )
  const frozen = readOnly || activitySnapshot.frozen
  const isSnapshotMode = snapshotSyncedAt !== null

  useEffect(() => {
    const syncOnline = () => setIsOffline(!navigator.onLine)
    window.addEventListener('online', syncOnline)
    window.addEventListener('offline', syncOnline)
    return () => {
      window.removeEventListener('online', syncOnline)
      window.removeEventListener('offline', syncOnline)
    }
  }, [])

  const applyLoaded = useCallback(
    (
      subjects: SubjectRead[],
      missionsRes: SubjectMissionOption[],
      decksRes: SubjectDeckOption[],
    ) => {
      setMissions(missionsRes)
      setDecks(decksRes)
      setState(subjects.length === 0 ? { status: 'empty' } : { status: 'loaded', subjects })
    },
    [],
  )

  const loadAll = useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    try {
      const [subjects, missionsRes, decksRes] = await fetchSubjectsBundle(scope, controller.signal)
      if (controller.signal.aborted) return
      setSnapshotSyncedAt(null)
      applyLoaded(subjects, missionsRes, decksRes)
      if (scope !== undefined) {
        void saveSnapshot(scope, 'subjects', {
          subjects,
          missions: missionsRes,
          decks: decksRes,
        })
      }
    } catch (error) {
      if (controller.signal.aborted) return
      if (scope !== undefined && isTransportError(error)) {
        const cached = await loadSnapshot(scope, 'subjects', validateSubjectsSnapshot)
        if (controller.signal.aborted) return
        if (cached !== null) {
          applyLoaded(cached.payload.subjects, cached.payload.missions, cached.payload.decks)
          setSnapshotSyncedAt(cached.syncedAt)
          return
        }
      }
      setSnapshotSyncedAt(null)
      setState({ status: 'error', failure: loadFailureFor(error) })
    }
  }, [applyLoaded, scope])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => {
      if (active) return loadAll()
      return undefined
    })

    return () => {
      active = false
      abortRef.current?.abort()
    }
  }, [loadAll])

  useRefreshOnReturn(() => {
    void loadAll()
  })

  const runMutation = useCallback(
    async (action: () => Promise<unknown>): Promise<boolean> => {
      if (isOffline || frozen || isSnapshotMode) return false
      const release = activity?.tryStart() ?? null
      if (activity !== undefined && release === null) return false
      setMutating(true)
      setMutationErrorKey(null)
      try {
        await action()
        await loadAll()
        return true
      } catch (error) {
        setMutationErrorKey(mutationErrorKeyFor(error))
        return false
      } finally {
        setMutating(false)
        release?.()
      }
    },
    [activity, frozen, isOffline, isSnapshotMode, loadAll],
  )

  const handleCreate = useCallback(
    (body: SubjectCreate) => runMutation(() => createSubject(scope, body)),
    [runMutation, scope],
  )

  const handleUpdate = useCallback(
    (subjectId: number, body: SubjectPatch) =>
      runMutation(() => updateSubject(scope, subjectId, body)),
    [runMutation, scope],
  )

  const handleSetMastery = useCallback(
    (subjectId: number, masteryState: MasteryState) =>
      runMutation(() => updateSubject(scope, subjectId, { mastery_state: masteryState })),
    [runMutation, scope],
  )

  const handleArchive = useCallback(
    (subjectId: number) => runMutation(() => archiveSubject(scope, subjectId)),
    [runMutation, scope],
  )

  const handleSetPrerequisites = useCallback(
    (subjectId: number, prerequisiteIds: number[]) =>
      runMutation(() => updateSubjectPrerequisites(scope, subjectId, prerequisiteIds)),
    [runMutation, scope],
  )

  const handleAddLink = useCallback(
    (subjectId: number, body: SubjectLinkCreate) =>
      runMutation(() => addSubjectLink(scope, subjectId, body)),
    [runMutation, scope],
  )

  const handleRemoveLink = useCallback(
    (subjectId: number, linkId: number) =>
      runMutation(() => removeSubjectLink(scope, subjectId, linkId)),
    [runMutation, scope],
  )

  return {
    state,
    missions,
    decks,
    mutating,
    mutationErrorKey,
    clearMutationError: () => setMutationErrorKey(null),
    isOffline,
    frozen,
    snapshotSyncedAt,
    mutationsDisabled: isOffline || frozen || mutating || isSnapshotMode,
    refresh: loadAll,
    createSubject: handleCreate,
    updateSubject: handleUpdate,
    setMasteryState: handleSetMastery,
    archiveSubject: handleArchive,
    setPrerequisites: handleSetPrerequisites,
    addLink: handleAddLink,
    removeLink: handleRemoveLink,
  }
}
