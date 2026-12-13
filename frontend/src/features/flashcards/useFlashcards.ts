import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ApiError } from '../../shared/api/client'
import { SessionChangedError } from '../../shared/api/sessionContext'
import {
  DRAFT_TTL_MS,
  ownerEntries,
  requestResult,
  snapshotScope,
  type DraftCodec,
} from '../../shared/storage/codecs'
import { readDraft, saveDraft, withLocalDatabase } from '../../shared/storage/draftRepository'
import { registerLocalWriteFlusher, trackLocalWrite } from '../../shared/storage/localSessionBridge'
import { AiQueueLeftError, resultMayExist, useAiTurn } from '../../shared/ai'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import {
  archiveCard as archiveCardApi,
  archiveDeck as archiveDeckApi,
  createCards,
  createDeck,
  createSuggestions,
  downloadDeckSnapshot,
  exportDeck as exportDeckApi,
  importDeck as importDeckApi,
  listDecks,
  renameDeck as renameDeckApi,
  syncReviewsApi,
  updateCard,
} from './api'
import {
  decodeDeckRecord,
  decodeReviewRecord,
  deckResourceKey,
  type StoredDeckRecord,
  type StoredPendingReview,
  type StoredReviewReceipt,
} from './codecs'
import {
  CARD_EDITOR_DRAFT_KEY,
  MAX_ANSWER_LENGTH,
  MAX_QUESTION_LENGTH,
  MAX_SOURCE_TEXT_LENGTH,
  MAX_SUBJECT_LENGTH,
  MAX_SUGGESTION_COUNT,
  MAX_TITLE_LENGTH,
  MIN_SUGGESTION_COUNT,
  SUGGESTION_DRAFT_KEY,
  cardEditorDraftCodec,
  emptyCardEditorDraft,
  emptySuggestionDraft,
  suggestionDraftCodec,
  validatePlainField,
  type CardEditorDraft,
  type EditableCandidate,
  type SuggestionDraft,
} from './drafts'
import {
  SyncBlockedByUpdateError,
  discardLocalConflict,
  listConflicts,
  listOutbox,
  listReviewReceipts,
  syncPendingReviews,
} from './outbox'
import { parseUtcInstant } from './schedule'
import {
  applySync,
  listDownloadedDecks,
  recordReview,
  removeDeckDownload,
  saveDownload,
  type SyncSummary,
} from './storage'
import type {
  CardRead,
  DeckExportResult,
  DeckImportFormat,
  DeckImportRead,
  DeckImportRequest,
  DeckRead,
  DeckSummaryRead,
  ReviewEvent,
  ReviewResult,
} from './types'

export type DraftWriteStatus = 'idle' | 'saving' | 'saved' | 'error'

export type FlashcardsStudyStatus = Readonly<{
  activeDeckId: number | null
  dueCount: number
  currentCardId: number | null
  revealed: boolean
}>

export type FlashcardsSyncStatus = Readonly<{
  offline: boolean
  pendingCount: number
  conflictCount: number
  receiptCount: number
  syncing: boolean
  lastSummary: SyncSummary | null
}>

export type FlashcardsEditorStatus = Readonly<{
  cardDraftStatus: DraftWriteStatus
  suggestionDraftStatus: DraftWriteStatus
  hasPendingWrites: boolean
  frozen: boolean
}>

export type FlashcardsActivityPort = ActivityPort

export interface UseFlashcardsOptions {
  scope: SessionScope
  activity?: FlashcardsActivityPort
  initialDeckId?: number | null
  readOnly?: boolean
  now?: () => string
}

export interface UseFlashcardsResult {
  ready: boolean
  isOffline: boolean
  frozen: boolean
  decks: DeckSummaryRead[]
  nextCursor: string | null
  totalDecks: number
  loadingDecks: boolean
  loadingMoreDecks: boolean
  decksError: unknown
  downloadedDecks: StoredDeckRecord[]
  downloadingDeckId: number | null
  lastDownloadedDeckId: number | null
  downloadError: unknown
  outbox: ReviewEvent[]
  conflicts: StoredPendingReview[]
  receipts: StoredReviewReceipt[]
  syncing: boolean
  syncError: unknown
  lastSyncSummary: SyncSummary | null
  activeDeckId: number | null
  activeDeck: StoredDeckRecord | null
  dueCards: CardRead[]
  currentCard: CardRead | null
  revealed: boolean
  recordingReview: boolean
  reviewError: unknown
  editorDraft: CardEditorDraft
  editorWriteStatus: DraftWriteStatus
  editorSubmitting: boolean
  editorError: unknown
  editorSuccessMessage: string | null
  suggestionDraft: SuggestionDraft
  suggestionWriteStatus: DraftWriteStatus
  generatingSuggestions: boolean
  /** Quantos estão na frente na fila da Kairya, ou `null` fora da espera. */
  suggestionWaiting: number | null
  /** O pedido deste rascunho já saiu, e não se sabe se o servidor tem a resposta. */
  suggestionResultUnknown: boolean
  savingSuggestions: boolean
  suggestionError: unknown
  suggestionSuccessCount: number | null
  manageError: unknown
  importError: unknown
  exportError: unknown
  studyStatus: FlashcardsStudyStatus
  syncStatus: FlashcardsSyncStatus
  editorStatus: FlashcardsEditorStatus
  refreshDecks: () => Promise<void>
  loadMoreDecks: () => Promise<void>
  selectDeck: (deckId: number | null) => void
  downloadDeck: (deckId: number) => Promise<boolean>
  removeDownload: (deckId: number) => Promise<boolean>
  renameDeck: (deckId: number, title: string, expectedContentVersion: number) => Promise<boolean>
  archiveDeck: (deckId: number) => Promise<boolean>
  archiveCard: (cardId: number, deckId: number) => Promise<boolean>
  exportDeck: (deckId: number, format: DeckImportFormat) => Promise<DeckExportResult | null>
  importDeck: (request: DeckImportRequest) => Promise<DeckImportRead | null>
  revealAnswer: () => void
  submitReview: (result: ReviewResult) => Promise<boolean>
  syncNow: () => Promise<SyncSummary | null>
  discardConflict: (operationId: string) => Promise<boolean>
  /**
   * Grava nos baralhos baixados os cartões que o servidor trouxe para hoje e relê as
   * contagens. Rejeita se o aparelho não gravou: chamar de novo com a mesma resposta é seguro.
   */
  applyRequeuedCards: (input: { generated_at: string; cards: CardRead[] }) => Promise<void>
  updateEditorDraft: (patch: Partial<CardEditorDraft>) => boolean
  startEditCard: (card: CardRead) => boolean
  startCreateCard: (deckId: number) => boolean
  startCreateDeck: () => boolean
  submitEditor: () => Promise<boolean>
  updateSuggestionDraft: (patch: Partial<SuggestionDraft>) => boolean
  updateCandidate: (
    id: string,
    patch: Partial<{ selected: boolean; question: string; answer: string; subject: string }>,
  ) => boolean
  removeCandidate: (id: string) => boolean
  generateSuggestions: () => Promise<boolean>
  cancelSuggestionWaiting: () => void
  saveSelectedSuggestions: () => Promise<boolean>
  flush: () => Promise<void>
  hasPendingWrites: () => boolean
}

export class FlashcardValidationError extends Error {
  readonly code = 'validation_error'
  constructor() {
    super('validation_error')
  }
}

const DRAFT_DEBOUNCE_MS = 200
const UNMANAGED_SNAPSHOT: ActivitySnapshot = Object.freeze({
  revision: 0,
  busy: false,
  frozen: false,
})
const noopRelease = () => undefined
const unmanagedAcquire = () => noopRelease
const UNMANAGED_ACTIVITY: ActivityPort = {
  getSnapshot: () => UNMANAGED_SNAPSHOT,
  subscribe: () => noopRelease,
  tryStart: unmanagedAcquire,
  tryFreeze: unmanagedAcquire,
}

function scopeKeyOf(scope: SessionScope): string {
  return JSON.stringify([scope.accountId, scope.sessionId, scope.epoch, scope.offlineUntil])
}

class DraftLane<T> {
  private readonly kind: 'card-editor' | 'card-suggestion'
  private readonly resourceKey: string
  private readonly codec: DraftCodec<T>
  storedRevision: number | null = null
  editRevision = 0
  private pendingTimer: ReturnType<typeof setTimeout> | null = null
  private pendingPayload: T | null = null
  private pendingWrites = 0
  private writeError: unknown = null
  private tail: Promise<void> = Promise.resolve()

  constructor(kind: 'card-editor' | 'card-suggestion', resourceKey: string, codec: DraftCodec<T>) {
    this.kind = kind
    this.resourceKey = resourceKey
    this.codec = codec
  }

  reset(): void {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer)
      this.pendingTimer = null
    }
    this.pendingPayload = null
    this.storedRevision = null
    this.editRevision = 0
    this.pendingWrites = 0
    this.writeError = null
    this.tail = Promise.resolve()
  }

  hasPendingWrites(): boolean {
    return this.pendingTimer !== null || this.pendingWrites > 0 || this.writeError !== null
  }

  private enqueue(
    scope: SessionScope,
    payload: T,
    revision: number,
    isCurrent: () => boolean,
    onStatus: (status: DraftWriteStatus) => void,
  ): void {
    const encoded = this.codec.decode(this.codec.encode(payload))
    this.pendingWrites += 1
    this.writeError = null
    const nowMs = Date.now()
    this.tail = this.tail
      .then(async () => {
        const saved = await saveDraft(
          scope,
          {
            kind: this.kind,
            resourceKey: this.resourceKey,
            payload: encoded,
            updatedAt: new Date(nowMs).toISOString(),
            expiresAt: new Date(nowMs + DRAFT_TTL_MS).toISOString(),
          },
          this.storedRevision,
          this.codec,
        )
        this.storedRevision = saved.revision
        this.writeError = null
        if (isCurrent() && this.editRevision === revision) {
          onStatus('saved')
        }
      })
      .catch((error: unknown) => {
        this.writeError = error
        if (isCurrent()) {
          onStatus('error')
        }
      })
      .finally(() => {
        this.pendingWrites -= 1
      })
  }

  schedule(
    scope: SessionScope,
    payload: T,
    isCurrent: () => boolean,
    onStatus: (status: DraftWriteStatus) => void,
  ): void {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer)
    }
    this.editRevision += 1
    const revision = this.editRevision
    this.pendingPayload = payload
    this.writeError = null
    onStatus('saving')
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null
      const nextPayload = this.pendingPayload!
      this.pendingPayload = null
      this.enqueue(scope, nextPayload, revision, isCurrent, onStatus)
    }, DRAFT_DEBOUNCE_MS)
  }

  async flush(
    scope: SessionScope,
    isCurrent: () => boolean,
    onStatus: (status: DraftWriteStatus) => void,
  ): Promise<void> {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer)
      this.pendingTimer = null
      const payload = this.pendingPayload!
      this.pendingPayload = null
      this.enqueue(scope, payload, this.editRevision, isCurrent, onStatus)
    }
    let pending: Promise<void>
    do {
      pending = this.tail
      await pending
    } while (pending !== this.tail)
    if (this.writeError !== null) {
      throw this.writeError
    }
  }
}

const defaultNow = () => new Date().toISOString()

async function updateLocalDeckMetadata(scope: SessionScope, deck: DeckRead): Promise<void> {
  const captured = snapshotScope(scope)
  const key = deckResourceKey(deck.id)
  await trackLocalWrite(captured, `flashcards:rename:${key}`, () =>
    withLocalDatabase((db) =>
      db.withOwnerTransaction(captured, ['downloaded_decks'], 'readwrite', async (tx) => {
        const store = tx.objectStore('downloaded_decks')
        const raw = await requestResult(store.get([captured.accountId, key]))
        if (raw === undefined) return
        const existing = decodeDeckRecord(raw, captured, key)
        const updated: StoredDeckRecord = {
          ...existing,
          updated_at: deck.updated_at,
          authoritative: {
            deck: { ...deck },
            cards: existing.authoritative.cards,
          },
        }
        await requestResult(store.put(updated, [captured.accountId, key]))
      }),
    ),
  )
}

async function purgeLocalDeck(scope: SessionScope, deckId: number): Promise<void> {
  const captured = snapshotScope(scope)
  const key = deckResourceKey(deckId)
  await trackLocalWrite(captured, `flashcards:archive-deck:${deckId}`, () =>
    withLocalDatabase((db) =>
      db.withOwnerTransaction(
        captured,
        ['downloaded_decks', 'review_events'],
        'readwrite',
        async (tx) => {
          await requestResult(tx.objectStore('downloaded_decks').delete([captured.accountId, key]))
          const reviewStore = tx.objectStore('review_events')
          const entries = await ownerEntries(reviewStore, captured.accountId)
          for (const entry of entries) {
            const parsed = decodeReviewRecord(entry.value, entry.key)
            if (parsed.state !== 'receipt' && parsed.deck_id === deckId) {
              await requestResult(reviewStore.delete([captured.accountId, entry.key]))
            }
          }
        },
      ),
    ),
  )
}

async function purgeLocalCard(
  scope: SessionScope,
  deckId: number,
  cardId: number,
  nowIso: string,
): Promise<boolean> {
  const captured = snapshotScope(scope)
  const key = deckResourceKey(deckId)
  let wasDue = false
  await trackLocalWrite(captured, `flashcards:archive-card:${cardId}`, () =>
    withLocalDatabase((db) =>
      db.withOwnerTransaction(
        captured,
        ['downloaded_decks', 'review_events'],
        'readwrite',
        async (tx) => {
          const deckStore = tx.objectStore('downloaded_decks')
          const raw = await requestResult(deckStore.get([captured.accountId, key]))
          if (raw !== undefined) {
            const existing = decodeDeckRecord(raw, captured, key)
            const target = existing.projected.cards.find((card) => card.id === cardId)
            wasDue =
              target !== undefined && parseUtcInstant(target.due_at) <= parseUtcInstant(nowIso)
            const nextDeck: StoredDeckRecord = {
              ...existing,
              authoritative: {
                deck: existing.authoritative.deck,
                cards: existing.authoritative.cards.filter((card) => card.id !== cardId),
              },
              projected: {
                cards: existing.projected.cards.filter((card) => card.id !== cardId),
              },
            }
            await requestResult(deckStore.put(nextDeck, [captured.accountId, key]))
          }
          const reviewStore = tx.objectStore('review_events')
          const entries = await ownerEntries(reviewStore, captured.accountId)
          for (const entry of entries) {
            const parsed = decodeReviewRecord(entry.value, entry.key)
            if (parsed.state !== 'receipt' && parsed.event.card_id === cardId) {
              await requestResult(reviewStore.delete([captured.accountId, entry.key]))
            }
          }
        },
      ),
    ),
  )
  return wasDue
}

export function useFlashcards(options: UseFlashcardsOptions): UseFlashcardsResult {
  const {
    scope,
    activity = UNMANAGED_ACTIVITY,
    initialDeckId = null,
    readOnly = false,
    now = defaultNow,
  } = options

  const activitySnapshot = useSyncExternalStore(activity.subscribe, activity.getSnapshot)
  const frozen = activitySnapshot.frozen || readOnly

  const scopeKey = scopeKeyOf(scope)
  const scopeRef = useRef(snapshotScope(scope))
  const generationRef = useRef(0)
  const mountedRef = useRef(true)

  const editorLaneRef = useRef(
    new DraftLane<CardEditorDraft>('card-editor', CARD_EDITOR_DRAFT_KEY, cardEditorDraftCodec),
  )
  const suggestionLaneRef = useRef(
    new DraftLane<SuggestionDraft>('card-suggestion', SUGGESTION_DRAFT_KEY, suggestionDraftCodec),
  )

  const [stateScopeKey, setStateScopeKey] = useState(scopeKey)
  const [ready, setReady] = useState(false)
  const [isOffline, setIsOffline] = useState(() => !navigator.onLine)
  const [decks, setDecks] = useState<DeckSummaryRead[]>([])
  const decksRef = useRef(decks)
  useEffect(() => {
    decksRef.current = decks
  }, [decks])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [totalDecks, setTotalDecks] = useState(0)
  const [loadingDecks, setLoadingDecks] = useState(false)
  const [loadingMoreDecks, setLoadingMoreDecks] = useState(false)
  const [decksError, setDecksError] = useState<unknown>(null)

  const [downloadedDecks, setDownloadedDecks] = useState<StoredDeckRecord[]>([])
  const [downloadingDeckId, setDownloadingDeckId] = useState<number | null>(null)
  const [lastDownloadedDeckId, setLastDownloadedDeckId] = useState<number | null>(null)
  const [downloadError, setDownloadError] = useState<unknown>(null)

  const [outbox, setOutbox] = useState<ReviewEvent[]>([])
  const [conflicts, setConflicts] = useState<StoredPendingReview[]>([])
  const [receipts, setReceipts] = useState<StoredReviewReceipt[]>([])
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState<unknown>(null)
  const [lastSyncSummary, setLastSyncSummary] = useState<SyncSummary | null>(null)

  const [activeDeckId, setActiveDeckId] = useState<number | null>(initialDeckId)
  const [revealed, setRevealed] = useState(false)
  const [recordingReview, setRecordingReview] = useState(false)
  const [reviewError, setReviewError] = useState<unknown>(null)

  const [editorDraft, setEditorDraft] = useState<CardEditorDraft>(() =>
    emptyCardEditorDraft(initialDeckId),
  )
  const editorDraftRef = useRef(editorDraft)
  const [editorWriteStatus, setEditorWriteStatus] = useState<DraftWriteStatus>('idle')
  const [editorSubmitting, setEditorSubmitting] = useState(false)
  const [editorError, setEditorError] = useState<unknown>(null)
  const [editorSuccessMessage, setEditorSuccessMessage] = useState<string | null>(null)

  const [suggestionDraft, setSuggestionDraft] = useState<SuggestionDraft>(() =>
    emptySuggestionDraft(initialDeckId),
  )
  const suggestionDraftRef = useRef(suggestionDraft)
  const [suggestionWriteStatus, setSuggestionWriteStatus] = useState<DraftWriteStatus>('idle')
  const [generatingSuggestions, setGeneratingSuggestions] = useState(false)
  const [savingSuggestions, setSavingSuggestions] = useState(false)
  const [suggestionError, setSuggestionError] = useState<unknown>(null)
  const [suggestionSuccessCount, setSuggestionSuccessCount] = useState<number | null>(null)
  const [manageError, setManageError] = useState<unknown>(null)
  const [importError, setImportError] = useState<unknown>(null)
  const [exportError, setExportError] = useState<unknown>(null)

  useEffect(() => {
    const onLineChanged = () => setIsOffline(!navigator.onLine)
    window.addEventListener('online', onLineChanged)
    window.addEventListener('offline', onLineChanged)
    return () => {
      window.removeEventListener('online', onLineChanged)
      window.removeEventListener('offline', onLineChanged)
    }
  }, [])

  const isCurrent = useCallback(
    (gen: number) => mountedRef.current && generationRef.current === gen,
    [],
  )

  const reloadLocalState = useCallback(
    async (captured: SessionScope, gen: number) => {
      const [downloaded, pending, localConflicts, localReceipts] = await Promise.all([
        listDownloadedDecks(captured),
        listOutbox(captured),
        listConflicts(captured),
        listReviewReceipts(captured),
      ])
      if (!isCurrent(gen)) return
      setDownloadedDecks(downloaded)
      setOutbox(pending)
      setConflicts(localConflicts)
      setReceipts(localReceipts)
    },
    [isCurrent],
  )

  const refreshDecks = useCallback(async () => {
    const captured = scopeRef.current
    const gen = generationRef.current
    setLoadingDecks(true)
    setDecksError(null)
    try {
      const response = await listDecks(captured)
      if (!isCurrent(gen)) return
      setDecks(response.items)
      setNextCursor(response.next_cursor)
      setTotalDecks(response.total_decks)
      if (response.items.length > 0 && suggestionDraftRef.current.deckId === null) {
        const nextSuggestion = { ...suggestionDraftRef.current, deckId: response.items[0].id }
        suggestionDraftRef.current = nextSuggestion
        setSuggestionDraft(nextSuggestion)
      }
    } catch (error) {
      if (!isCurrent(gen)) return
      if (!(error instanceof SessionChangedError)) {
        setDecksError(error)
      }
    } finally {
      if (isCurrent(gen)) {
        setLoadingDecks(false)
      }
    }
  }, [isCurrent])

  const loadMoreDecks = useCallback(async () => {
    if (nextCursor === null || loadingMoreDecks) return
    const captured = scopeRef.current
    const gen = generationRef.current
    setLoadingMoreDecks(true)
    setDecksError(null)
    try {
      const response = await listDecks(captured, { cursor: nextCursor })
      if (!isCurrent(gen)) return
      setDecks((previous) => [...previous, ...response.items])
      setNextCursor(response.next_cursor)
      setTotalDecks(response.total_decks)
    } catch (error) {
      if (!isCurrent(gen)) return
      if (!(error instanceof SessionChangedError)) {
        setDecksError(error)
      }
    } finally {
      if (isCurrent(gen)) {
        setLoadingMoreDecks(false)
      }
    }
  }, [isCurrent, loadingMoreDecks, nextCursor])

  const flush = useCallback(async () => {
    const captured = scopeRef.current
    const gen = generationRef.current
    const checkCurrent = () => isCurrent(gen)
    await Promise.all([
      editorLaneRef.current.flush(captured, checkCurrent, setEditorWriteStatus),
      suggestionLaneRef.current.flush(captured, checkCurrent, setSuggestionWriteStatus),
    ])
  }, [isCurrent])

  const hasPendingWrites = useCallback(
    () => editorLaneRef.current.hasPendingWrites() || suggestionLaneRef.current.hasPendingWrites(),
    [],
  )

  useEffect(() => {
    mountedRef.current = true
    const captured = snapshotScope(scope)
    scopeRef.current = captured
    const gen = (generationRef.current += 1)
    const editorLane = editorLaneRef.current
    const suggestionLane = suggestionLaneRef.current
    editorLane.reset()
    suggestionLane.reset()
    editorDraftRef.current = emptyCardEditorDraft(initialDeckId)
    suggestionDraftRef.current = emptySuggestionDraft(initialDeckId)

    const stopFlusher = registerLocalWriteFlusher(captured, { flush, hasPendingWrites })

    void (async () => {
      await Promise.resolve()
      if (!isCurrent(gen)) return

      setStateScopeKey(scopeKey)
      setReady(false)
      setDecks([])
      setNextCursor(null)
      setTotalDecks(0)
      setDecksError(null)
      setDownloadedDecks([])
      setDownloadingDeckId(null)
      setLastDownloadedDeckId(null)
      setDownloadError(null)
      setOutbox([])
      setConflicts([])
      setReceipts([])
      setSyncing(false)
      setSyncError(null)
      setLastSyncSummary(null)
      setActiveDeckId(initialDeckId)
      setRevealed(false)
      setReviewError(null)
      setEditorDraft(editorDraftRef.current)
      setEditorWriteStatus('idle')
      setEditorError(null)
      setEditorSuccessMessage(null)
      setSuggestionDraft(suggestionDraftRef.current)
      setSuggestionWriteStatus('idle')
      setSuggestionError(null)
      setSuggestionSuccessCount(null)
      setManageError(null)
      setImportError(null)
      setExportError(null)

      let hydrated = false
      try {
        const [savedEditor, savedSuggestion] = await Promise.all([
          readDraft(captured, CARD_EDITOR_DRAFT_KEY, cardEditorDraftCodec),
          readDraft(captured, SUGGESTION_DRAFT_KEY, suggestionDraftCodec),
          reloadLocalState(captured, gen),
        ])
        if (!isCurrent(gen)) return
        if (savedEditor !== null) {
          editorLane.storedRevision = savedEditor.revision
          editorDraftRef.current = savedEditor.payload
          setEditorDraft(savedEditor.payload)
          setEditorWriteStatus('saved')
        }
        if (savedSuggestion !== null) {
          suggestionLane.storedRevision = savedSuggestion.revision
          suggestionDraftRef.current = savedSuggestion.payload
          setSuggestionDraft(savedSuggestion.payload)
          setSuggestionWriteStatus('saved')
        }
        hydrated = true
      } catch (error) {
        if (isCurrent(gen)) {
          setDecksError(error)
        }
      } finally {
        if (isCurrent(gen)) {
          setReady(true)
        }
      }
      if (hydrated && isCurrent(gen) && navigator.onLine) {
        await refreshDecks()
      }
    })()

    return () => {
      mountedRef.current = false
      stopFlusher()
      editorLane.reset()
      suggestionLane.reset()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey])

  const withActivity = useCallback(
    async (
      onBlocked: (error: SyncBlockedByUpdateError) => void,
      work: (captured: SessionScope, gen: number) => Promise<boolean>,
    ): Promise<boolean> => {
      if (readOnly) {
        onBlocked(new SyncBlockedByUpdateError())
        return false
      }
      const release = activity.tryStart()
      if (release === null) {
        onBlocked(new SyncBlockedByUpdateError())
        return false
      }
      const captured = scopeRef.current
      const gen = generationRef.current
      try {
        return await work(captured, gen)
      } finally {
        release()
      }
    },
    [activity, readOnly],
  )

  const runSyncEdit = useCallback(
    (apply: (captured: SessionScope, gen: number) => void): boolean => {
      if (readOnly) return false
      const release = activity.tryStart()
      if (release === null) return false
      try {
        apply(scopeRef.current, generationRef.current)
        return true
      } finally {
        release()
      }
    },
    [activity, readOnly],
  )

  const selectDeck = useCallback((deckId: number | null) => {
    setActiveDeckId(deckId)
    setRevealed(false)
    setReviewError(null)
  }, [])

  const downloadDeck = useCallback(
    (deckId: number): Promise<boolean> => {
      setDownloadError(null)
      return withActivity(setDownloadError, async (captured, gen) => {
        setDownloadingDeckId(deckId)
        try {
          const snapshot = await downloadDeckSnapshot(captured, deckId)
          await saveDownload(captured, snapshot)
          await reloadLocalState(captured, gen)
          if (!isCurrent(gen)) return false
          setLastDownloadedDeckId(deckId)
          return true
        } catch (error) {
          if (isCurrent(gen)) {
            setDownloadError(error)
          }
          return false
        } finally {
          if (isCurrent(gen)) {
            setDownloadingDeckId(null)
          }
        }
      })
    },
    [isCurrent, reloadLocalState, withActivity],
  )

  const removeDownload = useCallback(
    (deckId: number): Promise<boolean> => {
      setDownloadError(null)
      return withActivity(setDownloadError, async (captured, gen) => {
        try {
          await removeDeckDownload(captured, deckId)
          await reloadLocalState(captured, gen)
          if (!isCurrent(gen)) return false
          if (lastDownloadedDeckId === deckId) {
            setLastDownloadedDeckId(null)
          }
          return true
        } catch (error) {
          if (isCurrent(gen)) {
            setDownloadError(error)
          }
          return false
        }
      })
    },
    [isCurrent, lastDownloadedDeckId, reloadLocalState, withActivity],
  )

  const activeDeck = useMemo(
    () => downloadedDecks.find((item) => item.authoritative.deck.id === activeDeckId) ?? null,
    [activeDeckId, downloadedDecks],
  )

  const dueCards = useMemo(() => {
    if (activeDeck === null) return []
    const nowMs = parseUtcInstant(now())
    return activeDeck.projected.cards
      .filter((card) => parseUtcInstant(card.due_at) <= nowMs)
      .sort((left, right) => {
        const diff = parseUtcInstant(left.due_at) - parseUtcInstant(right.due_at)
        return diff !== 0 ? diff : left.id - right.id
      })
  }, [activeDeck, now])

  const currentCard = dueCards[0] ?? null

  const revealAnswer = useCallback(() => {
    if (currentCard !== null) {
      setRevealed(true)
    }
  }, [currentCard])

  const submitReview = useCallback(
    async (result: ReviewResult): Promise<boolean> => {
      if (currentCard === null || !revealed) return false
      const targetCardId = currentCard.id
      setReviewError(null)
      return withActivity(setReviewError, async (captured, gen) => {
        setRecordingReview(true)
        try {
          await recordReview(captured, targetCardId, result, now())
          await reloadLocalState(captured, gen)
          if (!isCurrent(gen)) return false
          setRevealed(false)
          return true
        } catch (error) {
          if (isCurrent(gen)) {
            setReviewError(error)
          }
          return false
        } finally {
          if (isCurrent(gen)) {
            setRecordingReview(false)
          }
        }
      })
    },
    [currentCard, isCurrent, now, reloadLocalState, revealed, withActivity],
  )

  const syncNow = useCallback(async (): Promise<SyncSummary | null> => {
    setSyncError(null)
    if (readOnly) {
      setSyncError(new SyncBlockedByUpdateError())
      return null
    }
    const captured = scopeRef.current
    const gen = generationRef.current
    setSyncing(true)
    try {
      const summary = await syncPendingReviews(captured, activity, (events, capturedScope) =>
        syncReviewsApi(capturedScope, { events }),
      )
      await reloadLocalState(captured, gen)
      if (!isCurrent(gen)) return null
      setLastSyncSummary(summary)
      return summary
    } catch (error) {
      if (isCurrent(gen)) {
        setSyncError(error)
      }
      return null
    } finally {
      if (isCurrent(gen)) {
        setSyncing(false)
      }
    }
  }, [activity, isCurrent, readOnly, reloadLocalState])

  const discardConflict = useCallback(
    (operationId: string): Promise<boolean> => {
      setSyncError(null)
      return withActivity(setSyncError, async (captured, gen) => {
        try {
          await discardLocalConflict(captured, operationId)
          await reloadLocalState(captured, gen)
          return true
        } catch (error) {
          if (isCurrent(gen)) {
            setSyncError(error)
          }
          return false
        }
      })
    },
    [isCurrent, reloadLocalState, withActivity],
  )

  const applyRequeuedCards = useCallback(
    async (input: { generated_at: string; cards: CardRead[] }): Promise<void> => {
      const release = readOnly ? null : activity.tryStart()
      if (release === null) throw new SyncBlockedByUpdateError()
      const captured = scopeRef.current
      const gen = generationRef.current
      try {
        // Sem recibos: a fila local não muda, e o cartão só é adotado se não for mais velho.
        await applySync(captured, {
          schema_version: 1,
          schedule_version: 1,
          generated_at: input.generated_at,
          results: [],
          cards: input.cards,
        })
        await reloadLocalState(captured, gen)
      } finally {
        release()
        // O servidor já mudou, mesmo que o aparelho não tenha gravado.
        await refreshDecks()
      }
    },
    [activity, readOnly, refreshDecks, reloadLocalState],
  )

  const scheduleEditorDraft = useCallback(
    (next: CardEditorDraft, captured: SessionScope, gen: number) => {
      editorDraftRef.current = next
      setEditorDraft(next)
      setEditorError(null)
      setEditorSuccessMessage(null)
      editorLaneRef.current.schedule(captured, next, () => isCurrent(gen), setEditorWriteStatus)
    },
    [isCurrent],
  )

  const updateEditorDraft = useCallback(
    (patch: Partial<CardEditorDraft>) =>
      runSyncEdit((captured, gen) => {
        const prev = editorDraftRef.current
        const next: CardEditorDraft = {
          ...prev,
          ...patch,
          operationId: null,
        }
        scheduleEditorDraft(next, captured, gen)
      }),
    [runSyncEdit, scheduleEditorDraft],
  )

  const startEditCard = useCallback(
    (card: CardRead) =>
      runSyncEdit((captured, gen) => {
        const next: CardEditorDraft = {
          mode: 'edit-card',
          deckId: card.deck_id,
          deckTitle: '',
          cardId: card.id,
          expectedContentVersion: card.content_version,
          question: card.question,
          answer: card.answer,
          subject: card.subject,
          operationId: null,
        }
        scheduleEditorDraft(next, captured, gen)
      }),
    [runSyncEdit, scheduleEditorDraft],
  )

  const startCreateCard = useCallback(
    (deckId: number) =>
      runSyncEdit((captured, gen) => {
        const next = emptyCardEditorDraft(deckId)
        scheduleEditorDraft(next, captured, gen)
      }),
    [runSyncEdit, scheduleEditorDraft],
  )

  const startCreateDeck = useCallback(
    () =>
      runSyncEdit((captured, gen) => {
        const next = emptyCardEditorDraft(null)
        scheduleEditorDraft(next, captured, gen)
      }),
    [runSyncEdit, scheduleEditorDraft],
  )

  const submitEditor = useCallback((): Promise<boolean> => {
    setEditorError(null)
    setEditorSuccessMessage(null)
    return withActivity(setEditorError, async (captured, gen) => {
      const draft = editorDraftRef.current
      if (draft.mode === 'create-deck') {
        if (validatePlainField(draft.deckTitle, MAX_TITLE_LENGTH) !== null) {
          setEditorError(new FlashcardValidationError())
          return false
        }
      } else {
        if (
          draft.deckId === null ||
          validatePlainField(draft.question, MAX_QUESTION_LENGTH) !== null ||
          validatePlainField(draft.answer, MAX_ANSWER_LENGTH) !== null ||
          validatePlainField(draft.subject, MAX_SUBJECT_LENGTH) !== null
        ) {
          setEditorError(new FlashcardValidationError())
          return false
        }
        if (
          draft.mode === 'edit-card' &&
          (draft.cardId === null || draft.expectedContentVersion === null)
        ) {
          setEditorError(new FlashcardValidationError())
          return false
        }
      }

      const submittedRevision = editorLaneRef.current.editRevision
      const opId = draft.operationId ?? crypto.randomUUID()
      if (draft.operationId === null && draft.mode !== 'edit-card') {
        const withOp = { ...draft, operationId: opId }
        editorDraftRef.current = withOp
        setEditorDraft(withOp)
      }

      setEditorSubmitting(true)
      try {
        if (draft.mode === 'create-deck') {
          const created = await createDeck(captured, {
            operation_id: opId,
            title: draft.deckTitle.trim(),
            mission_id: null,
          })
          if (!isCurrent(gen)) return false
          setDecks((prev) => [
            { ...created, card_count: 0, due_count: 0 },
            ...prev.filter((d) => d.id !== created.id),
          ])
          setTotalDecks((n) => n + 1)
          setActiveDeckId(created.id)
          setEditorSuccessMessage('deck_created')
          if (editorLaneRef.current.editRevision === submittedRevision) {
            scheduleEditorDraft(emptyCardEditorDraft(created.id), captured, gen)
            setEditorSuccessMessage('deck_created')
          }
          return true
        }

        if (draft.mode === 'create-card') {
          const targetDeckId = draft.deckId!
          await createCards(captured, targetDeckId, {
            operation_id: opId,
            cards: [
              {
                question: draft.question.trim(),
                answer: draft.answer.trim(),
                subject: draft.subject.trim(),
              },
            ],
          })
          if (!isCurrent(gen)) return false
          setDecks((prev) =>
            prev.map((d) =>
              d.id === targetDeckId
                ? { ...d, card_count: d.card_count + 1, due_count: d.due_count + 1 }
                : d,
            ),
          )
          if (editorLaneRef.current.editRevision === submittedRevision) {
            scheduleEditorDraft(emptyCardEditorDraft(targetDeckId), captured, gen)
          }
          setEditorSuccessMessage('card_created')
          return true
        }

        const updated = await updateCard(captured, draft.cardId!, {
          question: draft.question.trim(),
          answer: draft.answer.trim(),
          subject: draft.subject.trim(),
          expected_content_version: draft.expectedContentVersion!,
        })
        if (!isCurrent(gen)) return false
        if (editorLaneRef.current.editRevision === submittedRevision) {
          scheduleEditorDraft(
            {
              ...emptyCardEditorDraft(updated.deck_id),
              mode: 'edit-card',
              cardId: updated.id,
              expectedContentVersion: updated.content_version,
              question: updated.question,
              answer: updated.answer,
              subject: updated.subject,
            },
            captured,
            gen,
          )
        }
        setEditorSuccessMessage('card_updated')
        return true
      } catch (error) {
        if (isCurrent(gen)) {
          setEditorError(error)
        }
        return false
      } finally {
        if (isCurrent(gen)) {
          setEditorSubmitting(false)
        }
      }
    })
  }, [isCurrent, scheduleEditorDraft, withActivity])

  const scheduleSuggestionDraft = useCallback(
    (next: SuggestionDraft, captured: SessionScope, gen: number) => {
      suggestionDraftRef.current = next
      setSuggestionDraft(next)
      setSuggestionError(null)
      setSuggestionSuccessCount(null)
      setManageError(null)
      setImportError(null)
      setExportError(null)
      suggestionLaneRef.current.schedule(
        captured,
        next,
        () => isCurrent(gen),
        setSuggestionWriteStatus,
      )
    },
    [isCurrent],
  )

  const updateSuggestionDraft = useCallback(
    (patch: Partial<SuggestionDraft>) =>
      runSyncEdit((captured, gen) => {
        const prev = suggestionDraftRef.current
        const sourceChanged =
          patch.subject !== undefined || patch.sourceText !== undefined || patch.count !== undefined
        const next: SuggestionDraft = {
          ...prev,
          ...patch,
          generateOperationId: sourceChanged ? null : prev.generateOperationId,
        }
        scheduleSuggestionDraft(next, captured, gen)
      }),
    [runSyncEdit, scheduleSuggestionDraft],
  )

  const updateCandidate = useCallback(
    (
      id: string,
      patch: Partial<{ selected: boolean; question: string; answer: string; subject: string }>,
    ) =>
      runSyncEdit((captured, gen) => {
        const prev = suggestionDraftRef.current
        const next: SuggestionDraft = {
          ...prev,
          saveOperationId: null,
          candidates: prev.candidates.map((item) =>
            item.id === id ? { ...item, ...patch } : item,
          ),
        }
        scheduleSuggestionDraft(next, captured, gen)
      }),
    [runSyncEdit, scheduleSuggestionDraft],
  )

  const removeCandidate = useCallback(
    (id: string) =>
      runSyncEdit((captured, gen) => {
        const prev = suggestionDraftRef.current
        const next: SuggestionDraft = {
          ...prev,
          saveOperationId: null,
          candidates: prev.candidates.filter((item) => item.id !== id),
        }
        scheduleSuggestionDraft(next, captured, gen)
      }),
    [runSyncEdit, scheduleSuggestionDraft],
  )

  const {
    waiting: suggestionWaiting,
    unknownOperation: unknownSuggestion,
    run: runAiTurn,
    cancel: cancelSuggestionWaiting,
  } = useAiTurn(scope)

  const generateSuggestions = useCallback((): Promise<boolean> => {
    setSuggestionError(null)
    setSuggestionSuccessCount(null)
    return withActivity(setSuggestionError, async (captured, gen) => {
      const draft = suggestionDraftRef.current
      if (
        validatePlainField(draft.subject, MAX_SUBJECT_LENGTH) !== null ||
        validatePlainField(draft.sourceText, MAX_SOURCE_TEXT_LENGTH) !== null ||
        !Number.isInteger(draft.count) ||
        draft.count < MIN_SUGGESTION_COUNT ||
        draft.count > MAX_SUGGESTION_COUNT
      ) {
        setSuggestionError(new FlashcardValidationError())
        return false
      }

      const submittedRevision = suggestionLaneRef.current.editRevision
      const opId = draft.generateOperationId ?? crypto.randomUUID()
      const wasUnknown = unknownSuggestion === opId
      if (draft.generateOperationId === null) {
        const withOp = { ...draft, generateOperationId: opId }
        suggestionDraftRef.current = withOp
        setSuggestionDraft(withOp)
      }

      setGeneratingSuggestions(true)
      try {
        const result = await runAiTurn(opId, () =>
          createSuggestions(captured, {
            operation_id: opId,
            subject: draft.subject.trim(),
            source_text: draft.sourceText.trim(),
            count: draft.count,
          }),
        )
        if (!isCurrent(gen)) return false
        const candidates: EditableCandidate[] = result.candidates.map((candidate, index) => ({
          id: `${result.operation_id}:${String(index)}`,
          selected: true,
          question: candidate.question,
          answer: candidate.answer,
          subject: candidate.subject,
        }))
        const base =
          suggestionLaneRef.current.editRevision === submittedRevision
            ? { ...draft, generateOperationId: null, saveOperationId: null }
            : suggestionDraftRef.current
        scheduleSuggestionDraft({ ...base, candidates }, captured, gen)
        return true
      } catch (error) {
        if (isCurrent(gen)) {
          if (
            (error instanceof AiQueueLeftError || !resultMayExist(error, wasUnknown)) &&
            suggestionDraftRef.current.generateOperationId === opId
          ) {
            const resetOp = { ...suggestionDraftRef.current, generateOperationId: null }
            suggestionDraftRef.current = resetOp
            setSuggestionDraft(resetOp)
          }
          setSuggestionError(error)
        }
        return false
      } finally {
        if (isCurrent(gen)) {
          setGeneratingSuggestions(false)
        }
      }
    })
  }, [isCurrent, runAiTurn, scheduleSuggestionDraft, unknownSuggestion, withActivity])

  const saveSelectedSuggestions = useCallback((): Promise<boolean> => {
    setSuggestionError(null)
    setSuggestionSuccessCount(null)
    return withActivity(setSuggestionError, async (captured, gen) => {
      const draft = suggestionDraftRef.current
      const selected = draft.candidates.filter((candidate) => candidate.selected)
      if (
        draft.deckId === null ||
        selected.length === 0 ||
        selected.some(
          (candidate) =>
            validatePlainField(candidate.question, MAX_QUESTION_LENGTH) !== null ||
            validatePlainField(candidate.answer, MAX_ANSWER_LENGTH) !== null ||
            validatePlainField(candidate.subject, MAX_SUBJECT_LENGTH) !== null,
        )
      ) {
        setSuggestionError(new FlashcardValidationError())
        return false
      }

      const submittedRevision = suggestionLaneRef.current.editRevision
      const opId = draft.saveOperationId ?? crypto.randomUUID()
      if (draft.saveOperationId === null) {
        const withOp = { ...draft, saveOperationId: opId }
        suggestionDraftRef.current = withOp
        setSuggestionDraft(withOp)
      }

      setSavingSuggestions(true)
      try {
        await createCards(captured, draft.deckId, {
          operation_id: opId,
          cards: selected.map((candidate) => ({
            question: candidate.question.trim(),
            answer: candidate.answer.trim(),
            subject: candidate.subject.trim(),
          })),
        })
        if (!isCurrent(gen)) return false
        setDecks((prev) =>
          prev.map((d) =>
            d.id === draft.deckId
              ? {
                  ...d,
                  card_count: d.card_count + selected.length,
                  due_count: d.due_count + selected.length,
                }
              : d,
          ),
        )
        if (suggestionLaneRef.current.editRevision === submittedRevision) {
          scheduleSuggestionDraft(
            {
              ...draft,
              saveOperationId: null,
              candidates: [],
            },
            captured,
            gen,
          )
        }
        setSuggestionSuccessCount(selected.length)
        return true
      } catch (error) {
        if (isCurrent(gen)) {
          if (error instanceof ApiError && error.code === 'flashcard_operacao_reutilizada') {
            const resetOp = { ...suggestionDraftRef.current, saveOperationId: null }
            suggestionDraftRef.current = resetOp
            setSuggestionDraft(resetOp)
          }
          setSuggestionError(error)
        }
        return false
      } finally {
        if (isCurrent(gen)) {
          setSavingSuggestions(false)
        }
      }
    })
  }, [isCurrent, scheduleSuggestionDraft, withActivity])

  const renameDeck = useCallback(
    (deckId: number, title: string, expectedContentVersion: number): Promise<boolean> => {
      setManageError(null)
      return withActivity(setManageError, async (captured, gen) => {
        if (validatePlainField(title, MAX_TITLE_LENGTH) !== null) {
          setManageError(new FlashcardValidationError())
          return false
        }
        try {
          const updated = await renameDeckApi(captured, deckId, {
            title: title.trim(),
            expected_content_version: expectedContentVersion,
          })
          await updateLocalDeckMetadata(captured, updated)
          await reloadLocalState(captured, gen)
          if (!isCurrent(gen)) return false
          setDecks((prev) =>
            prev.map((deck) =>
              deck.id === deckId
                ? {
                    ...deck,
                    title: updated.title,
                    content_version: updated.content_version,
                    updated_at: updated.updated_at,
                  }
                : deck,
            ),
          )
          return true
        } catch (error) {
          if (isCurrent(gen)) {
            setManageError(error)
          }
          return false
        }
      })
    },
    [isCurrent, reloadLocalState, withActivity],
  )

  const archiveDeck = useCallback(
    (deckId: number): Promise<boolean> => {
      setManageError(null)
      return withActivity(setManageError, async (captured, gen) => {
        try {
          await archiveDeckApi(captured, deckId)
          await purgeLocalDeck(captured, deckId)
          await reloadLocalState(captured, gen)
          if (!isCurrent(gen)) return false
          setDecks((prev) => prev.filter((deck) => deck.id !== deckId))
          setTotalDecks((n) => Math.max(0, n - 1))
          setActiveDeckId((current) => (current === deckId ? null : current))
          return true
        } catch (error) {
          if (isCurrent(gen)) {
            setManageError(error)
          }
          return false
        }
      })
    },
    [isCurrent, reloadLocalState, withActivity],
  )

  const archiveCard = useCallback(
    (cardId: number, deckId: number): Promise<boolean> => {
      setEditorError(null)
      setEditorSuccessMessage(null)
      return withActivity(setEditorError, async (captured, gen) => {
        try {
          await archiveCardApi(captured, cardId)
          const wasDue = await purgeLocalCard(captured, deckId, cardId, now())
          await reloadLocalState(captured, gen)
          if (!isCurrent(gen)) return false
          setDecks((prev) =>
            prev.map((deck) =>
              deck.id === deckId
                ? {
                    ...deck,
                    card_count: Math.max(0, deck.card_count - 1),
                    due_count: wasDue ? Math.max(0, deck.due_count - 1) : deck.due_count,
                  }
                : deck,
            ),
          )
          if (editorDraftRef.current.cardId === cardId) {
            scheduleEditorDraft(emptyCardEditorDraft(deckId), captured, gen)
          }
          setEditorSuccessMessage('card_archived')
          return true
        } catch (error) {
          if (isCurrent(gen)) {
            setEditorError(error)
          }
          return false
        }
      })
    },
    [isCurrent, now, reloadLocalState, scheduleEditorDraft, withActivity],
  )

  const exportDeck = useCallback(
    async (deckId: number, format: DeckImportFormat): Promise<DeckExportResult | null> => {
      setExportError(null)
      const captured = scopeRef.current
      const gen = generationRef.current
      try {
        return await exportDeckApi(captured, deckId, format)
      } catch (error) {
        if (isCurrent(gen)) {
          setExportError(error)
        }
        return null
      }
    },
    [isCurrent],
  )

  const importDeck = useCallback(
    async (request: DeckImportRequest): Promise<DeckImportRead | null> => {
      setImportError(null)
      let imported: DeckImportRead | null = null
      await withActivity(setImportError, async (captured, gen) => {
        try {
          const result = await importDeckApi(captured, request)
          if (!isCurrent(gen)) return false
          imported = result
          const isNewDeck = !decksRef.current.some((d) => d.id === result.deck.id)
          setDecks((prev) => [
            {
              ...result.deck,
              card_count: result.imported_count,
              due_count: result.imported_count,
            },
            ...prev.filter((d) => d.id !== result.deck.id),
          ])
          if (isNewDeck) {
            setTotalDecks((n) => n + 1)
          }
          setActiveDeckId(result.deck.id)
          return true
        } catch (error) {
          if (isCurrent(gen)) {
            setImportError(error)
          }
          return false
        }
      })
      return imported
    },
    [isCurrent, withActivity],
  )

  const studyStatus = useMemo<FlashcardsStudyStatus>(
    () => ({
      activeDeckId,
      dueCount: dueCards.length,
      currentCardId: currentCard?.id ?? null,
      revealed,
    }),
    [activeDeckId, currentCard?.id, dueCards.length, revealed],
  )

  const syncStatus = useMemo<FlashcardsSyncStatus>(
    () => ({
      offline: isOffline,
      pendingCount: outbox.length,
      conflictCount: conflicts.length,
      receiptCount: receipts.length,
      syncing,
      lastSummary: lastSyncSummary,
    }),
    [conflicts.length, isOffline, lastSyncSummary, outbox.length, receipts.length, syncing],
  )

  const editorStatus = useMemo<FlashcardsEditorStatus>(
    () => ({
      cardDraftStatus: editorWriteStatus,
      suggestionDraftStatus: suggestionWriteStatus,
      hasPendingWrites: editorWriteStatus === 'saving' || suggestionWriteStatus === 'saving',
      frozen,
    }),
    [editorWriteStatus, frozen, suggestionWriteStatus],
  )

  return {
    ready: ready && stateScopeKey === scopeKey,
    isOffline,
    frozen,
    decks,
    nextCursor,
    totalDecks,
    loadingDecks,
    loadingMoreDecks,
    decksError,
    downloadedDecks,
    downloadingDeckId,
    lastDownloadedDeckId,
    downloadError,
    outbox,
    conflicts,
    receipts,
    syncing,
    syncError,
    lastSyncSummary,
    activeDeckId,
    activeDeck,
    dueCards,
    currentCard,
    revealed,
    recordingReview,
    reviewError,
    editorDraft,
    editorWriteStatus,
    editorSubmitting,
    editorError,
    editorSuccessMessage,
    suggestionDraft,
    suggestionWriteStatus,
    generatingSuggestions,
    suggestionWaiting,
    suggestionResultUnknown:
      unknownSuggestion !== null && unknownSuggestion === suggestionDraft.generateOperationId,
    savingSuggestions,
    suggestionError,
    suggestionSuccessCount,
    manageError,
    importError,
    exportError,
    studyStatus,
    syncStatus,
    editorStatus,
    refreshDecks,
    loadMoreDecks,
    selectDeck,
    downloadDeck,
    removeDownload,
    renameDeck,
    archiveDeck,
    archiveCard,
    exportDeck,
    importDeck,
    revealAnswer,
    submitReview,
    syncNow,
    discardConflict,
    applyRequeuedCards,
    updateEditorDraft,
    startEditCard,
    startCreateCard,
    startCreateDeck,
    submitEditor,
    updateSuggestionDraft,
    updateCandidate,
    removeCandidate,
    generateSuggestions,
    cancelSuggestionWaiting,
    saveSelectedSuggestions,
    flush,
    hasPendingWrites,
  }
}
