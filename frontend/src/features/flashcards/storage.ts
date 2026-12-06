import {
  invalidLocalData,
  ownerEntries,
  requestResult,
  snapshotScope,
} from '../../shared/storage/codecs'
import { withLocalDatabase } from '../../shared/storage/draftRepository'
import { trackLocalWrite } from '../../shared/storage/localSessionBridge'
import type { SessionScope } from '../../shared/types/account'
import {
  assertPositiveInt,
  assertReviewResult,
  assertUtcInstant,
  cloneCard,
  cloneDeck,
  cloneReviewEvent,
  cloneStoredDeckRecord,
  decodeDeckRecord,
  decodeReviewRecord,
  deckResourceKey,
  eventResourceKey,
  hasBlockingReviewRecords,
  snapshotDeckSnapshot,
  snapshotSyncRead,
  type StoredDeckRecord,
  type StoredPendingReview,
  type StoredReviewRecord,
} from './codecs'
import { mergeAuthoritativeCard, reconcileDeckState } from './reconcile'
import type { CardRead, DeckSnapshot, ReviewEvent, ReviewResult, SyncRead } from './types'

export interface SyncSummary {
  confirmed: number
  conflicts: number
  pending: number
}

export class FlashcardPendingReviewsError extends Error {
  readonly code = 'pending_reviews'
  constructor() {
    super('pending_reviews')
  }
}

function mergeSnapshotDeck(
  existing: StoredDeckRecord | null,
  incoming: DeckSnapshot,
): { deck: DeckSnapshot['deck']; cards: CardRead[] } {
  if (existing === null) {
    return {
      deck: cloneDeck(incoming.deck),
      cards: incoming.cards.map(cloneCard),
    }
  }
  const existingById = new Map(existing.authoritative.cards.map((card) => [card.id, card]))
  if (incoming.deck.content_version < existing.authoritative.deck.content_version) {
    const incomingById = new Map(incoming.cards.map((card) => [card.id, card]))
    const cards = existing.authoritative.cards.map((card) => {
      const candidate = incomingById.get(card.id)
      return candidate === undefined ? cloneCard(card) : mergeAuthoritativeCard(card, candidate)
    })
    return { deck: cloneDeck(existing.authoritative.deck), cards }
  }
  return {
    deck: cloneDeck(incoming.deck),
    cards: incoming.cards.map((card) => mergeAuthoritativeCard(existingById.get(card.id), card)),
  }
}

async function readAllReviewRecords(
  store: IDBObjectStore,
  accountId: string,
): Promise<{ key: string; record: StoredReviewRecord }[]> {
  const entries = await ownerEntries(store, accountId)
  return entries.map(({ key, value }) => ({
    key,
    record: decodeReviewRecord(value, key),
  }))
}

async function persistReconciledRecords(
  store: IDBObjectStore,
  accountId: string,
  previous: readonly StoredPendingReview[],
  next: readonly StoredPendingReview[],
): Promise<void> {
  const prevByOp = new Map(previous.map((item) => [item.event.operation_id, item]))
  for (const item of next) {
    const prior = prevByOp.get(item.event.operation_id)
    if (prior?.state !== item.state || prior.conflict_reason !== item.conflict_reason) {
      await requestResult(store.put(item, [accountId, eventResourceKey(item.event.operation_id)]))
    }
  }
}

/**
 * Persiste a base autoritativa do baralho em `downloaded_decks` sem apagar eventos
 * pendentes em `review_events`, recomputando a projecao local na mesma transacao.
 */
export function saveDownload(scope: SessionScope, snapshot: DeckSnapshot): Promise<void> {
  const captured = snapshotScope(scope)
  const validated = snapshotDeckSnapshot(captured, snapshot)
  const deckKey = deckResourceKey(validated.deck.id)

  return trackLocalWrite(captured, `flashcards:${deckKey}`, () =>
    withLocalDatabase((db) =>
      db.withOwnerTransaction(
        captured,
        ['downloaded_decks', 'review_events'],
        'readwrite',
        async (tx) => {
          const deckStore = tx.objectStore('downloaded_decks')
          const reviewStore = tx.objectStore('review_events')

          const existingRaw = await requestResult(deckStore.get([captured.accountId, deckKey]))
          const existing =
            existingRaw === undefined ? null : decodeDeckRecord(existingRaw, captured, deckKey)
          const merged = mergeSnapshotDeck(existing, validated)

          const allReviews = await readAllReviewRecords(reviewStore, captured.accountId)
          const deckPending = allReviews
            .map((entry) => entry.record)
            .filter(
              (item): item is StoredPendingReview =>
                item.state !== 'receipt' && item.deck_id === validated.deck.id,
            )

          const reconciled = reconcileDeckState({
            authoritativeCards: merged.cards,
            pendingRecords: deckPending,
          })
          await persistReconciledRecords(
            reviewStore,
            captured.accountId,
            deckPending,
            reconciled.reconciledRecords,
          )

          const nextDeck: StoredDeckRecord = {
            schema_version: 1,
            schedule_version: 1,
            account_id: captured.accountId,
            updated_at: validated.generated_at,
            authoritative: merged,
            projected: { cards: reconciled.projectedCards },
          }
          await requestResult(deckStore.put(nextDeck, [captured.accountId, deckKey]))
        },
      ),
    ),
  )
}

/**
 * Grava uma resposta na outbox (`review_events`) e atualiza a projecao local na
 * mesma transacao IndexedDB, mantendo a base autoritativa intacta.
 */
export function recordReview(
  scope: SessionScope,
  cardId: number,
  result: ReviewResult,
  at: string,
): Promise<ReviewEvent> {
  const captured = snapshotScope(scope)
  const validCardId = assertPositiveInt(cardId)
  const validResult = assertReviewResult(result)
  const validAt = assertUtcInstant(at)
  const operationId = crypto.randomUUID()

  return trackLocalWrite(captured, `flashcards:card:${validCardId}`, () =>
    withLocalDatabase((db) =>
      db.withOwnerTransaction(
        captured,
        ['downloaded_decks', 'review_events'],
        'readwrite',
        async (tx) => {
          const deckStore = tx.objectStore('downloaded_decks')
          const reviewStore = tx.objectStore('review_events')

          const deckEntries = await ownerEntries(deckStore, captured.accountId)
          let targetDeck: StoredDeckRecord | null = null
          let targetCard: CardRead | undefined
          for (const entry of deckEntries) {
            const decoded = decodeDeckRecord(entry.value, captured, entry.key)
            const candidate = decoded.projected.cards.find((card) => card.id === validCardId)
            if (candidate !== undefined) {
              targetDeck = decoded
              targetCard = candidate
              break
            }
          }
          if (targetDeck === null || targetCard === undefined) {
            return invalidLocalData()
          }

          const allReviews = await readAllReviewRecords(reviewStore, captured.accountId)
          let maxSeq = 0
          const deckPending: StoredPendingReview[] = []
          for (const { record: item } of allReviews) {
            maxSeq = Math.max(maxSeq, item.sequence)
            if (item.state !== 'receipt' && item.deck_id === targetDeck.authoritative.deck.id) {
              deckPending.push(item)
            }
          }

          const event: ReviewEvent = {
            operation_id: operationId,
            card_id: validCardId,
            expected_content_version: targetCard.content_version,
            expected_review_version: targetCard.review_version,
            result: validResult,
            reviewed_at: validAt,
          }
          const newPending: StoredPendingReview = {
            schema_version: 1,
            state: 'pending',
            deck_id: targetDeck.authoritative.deck.id,
            sequence: maxSeq + 1,
            event,
            conflict_reason: null,
          }

          const reconciled = reconcileDeckState({
            authoritativeCards: targetDeck.authoritative.cards,
            pendingRecords: [...deckPending, newPending],
          })

          const updatedDeck: StoredDeckRecord = {
            ...targetDeck,
            projected: { cards: reconciled.projectedCards },
          }
          await requestResult(
            deckStore.put(updatedDeck, [
              captured.accountId,
              deckResourceKey(targetDeck.authoritative.deck.id),
            ]),
          )
          await requestResult(
            reviewStore.put(newPending, [captured.accountId, eventResourceKey(operationId)]),
          )
          return cloneReviewEvent(event)
        },
      ),
    ),
  )
}

function mergeSyncCardsForDeck(
  existingCards: readonly CardRead[],
  incomingById: ReadonlyMap<number, CardRead>,
): CardRead[] {
  const seen = new Set<number>()
  const merged = existingCards.map((card) => {
    seen.add(card.id)
    const incoming = incomingById.get(card.id)
    return incoming === undefined ? cloneCard(card) : mergeAuthoritativeCard(card, incoming)
  })
  for (const incoming of incomingById.values()) {
    if (!seen.has(incoming.id)) {
      merged.push(cloneCard(incoming))
    }
  }
  return merged
}

/**
 * Confirma somente os `operation_id`s nomeados em `response.results`, adota a base
 * autoritativa sem retroceder versoes e reconcilia os pendentes restantes.
 */
export function applySync(scope: SessionScope, response: SyncRead): Promise<SyncSummary> {
  const captured = snapshotScope(scope)
  const validated = snapshotSyncRead(response)

  return trackLocalWrite(captured, 'flashcards:sync', () =>
    withLocalDatabase((db) =>
      db.withOwnerTransaction(
        captured,
        ['downloaded_decks', 'review_events'],
        'readwrite',
        async (tx) => {
          const deckStore = tx.objectStore('downloaded_decks')
          const reviewStore = tx.objectStore('review_events')

          const deckEntries = await ownerEntries(deckStore, captured.accountId)
          const decks = deckEntries.map(({ key, value }) => decodeDeckRecord(value, captured, key))
          const reviewEntries = await readAllReviewRecords(reviewStore, captured.accountId)
          const byOperation = new Map(
            reviewEntries.map((entry) => [entry.record.event.operation_id, entry]),
          )

          const incomingByDeck = new Map<number, Map<number, CardRead>>()
          for (const card of validated.cards) {
            let deckCards = incomingByDeck.get(card.deck_id)
            if (deckCards === undefined) {
              deckCards = new Map()
              incomingByDeck.set(card.deck_id, deckCards)
            }
            deckCards.set(card.id, card)
          }

          const touchedDeckIds = new Set<number>(incomingByDeck.keys())
          let confirmed = 0
          let serverConflicts = 0
          for (const receipt of validated.results) {
            if (receipt.status === 'applied') confirmed++
            else serverConflicts++

            const existing = byOperation.get(receipt.operation_id)
            if (existing !== undefined && existing.record.state !== 'receipt') {
              const settled: StoredReviewRecord = {
                schema_version: 1,
                state: 'receipt',
                deck_id: existing.record.deck_id,
                sequence: existing.record.sequence,
                event: existing.record.event,
                receipt,
              }
              await requestResult(reviewStore.put(settled, [captured.accountId, existing.key]))
              byOperation.set(receipt.operation_id, { key: existing.key, record: settled })
              touchedDeckIds.add(existing.record.deck_id)
            }
          }

          for (const deckRecord of decks) {
            const deckId = deckRecord.authoritative.deck.id
            const deckIncoming = incomingByDeck.get(deckId)
            const deckPending = [...byOperation.values()]
              .map((entry) => entry.record)
              .filter(
                (item): item is StoredPendingReview =>
                  item.state !== 'receipt' && item.deck_id === deckId,
              )

            if (!touchedDeckIds.has(deckId) && deckPending.length === 0) {
              continue
            }

            const authoritativeCards =
              deckIncoming === undefined
                ? deckRecord.authoritative.cards.map(cloneCard)
                : mergeSyncCardsForDeck(deckRecord.authoritative.cards, deckIncoming)

            const reconciled = reconcileDeckState({
              authoritativeCards,
              pendingRecords: deckPending,
            })
            await persistReconciledRecords(
              reviewStore,
              captured.accountId,
              deckPending,
              reconciled.reconciledRecords,
            )
            for (const updated of reconciled.reconciledRecords) {
              const key = eventResourceKey(updated.event.operation_id)
              byOperation.set(updated.event.operation_id, { key, record: updated })
            }

            const updatedDeck: StoredDeckRecord = {
              ...deckRecord,
              authoritative: {
                deck: cloneDeck(deckRecord.authoritative.deck),
                cards: authoritativeCards,
              },
              projected: {
                cards: reconciled.projectedCards,
              },
            }
            await requestResult(
              deckStore.put(updatedDeck, [captured.accountId, deckResourceKey(deckId)]),
            )
          }

          let localConflicts = 0
          let pending = 0
          for (const { record: item } of byOperation.values()) {
            if (item.state === 'conflict') localConflicts++
            else if (item.state === 'pending') pending++
          }

          return {
            confirmed,
            conflicts: serverConflicts + localConflicts,
            pending,
          }
        },
      ),
    ),
  )
}

export function readDownloadedDeck(
  scope: SessionScope,
  deckId: number,
): Promise<StoredDeckRecord | null> {
  const captured = snapshotScope(scope)
  const validDeckId = assertPositiveInt(deckId)
  const key = deckResourceKey(validDeckId)
  return withLocalDatabase((db) =>
    db.withOwnerTransaction(captured, ['downloaded_decks'], 'readonly', async (tx) => {
      const value = await requestResult(
        tx.objectStore('downloaded_decks').get([captured.accountId, key]),
      )
      return value === undefined
        ? null
        : cloneStoredDeckRecord(decodeDeckRecord(value, captured, key))
    }),
  )
}

export function listDownloadedDecks(scope: SessionScope): Promise<StoredDeckRecord[]> {
  const captured = snapshotScope(scope)
  return withLocalDatabase((db) =>
    db.withOwnerTransaction(captured, ['downloaded_decks'], 'readonly', async (tx) => {
      const entries = await ownerEntries(tx.objectStore('downloaded_decks'), captured.accountId)
      return entries.map(({ key, value }) =>
        cloneStoredDeckRecord(decodeDeckRecord(value, captured, key)),
      )
    }),
  )
}

/**
 * Remove o cache baixado de um baralho especifico apenas quando nao existem
 * pendencias nem conflitos para esse baralho, preservando recibos historicos.
 */
export function removeDeckDownload(scope: SessionScope, deckId: number): Promise<void> {
  const captured = snapshotScope(scope)
  const validDeckId = assertPositiveInt(deckId)
  const key = deckResourceKey(validDeckId)

  return trackLocalWrite(captured, `flashcards:download-remove:${validDeckId}`, async () => {
    const removed = await withLocalDatabase((db) =>
      db.withOwnerTransaction(
        captured,
        ['downloaded_decks', 'review_events'],
        'readwrite',
        async (tx) => {
          const range = IDBKeyRange.bound([captured.accountId], [captured.accountId, []])
          const values = await requestResult<unknown[]>(
            tx.objectStore('review_events').getAll(range),
          )
          if (hasBlockingReviewRecords(values, validDeckId)) {
            return false
          }
          await requestResult(tx.objectStore('downloaded_decks').delete([captured.accountId, key]))
          return true
        },
      ),
    )
    if (!removed) {
      throw new FlashcardPendingReviewsError()
    }
  })
}
