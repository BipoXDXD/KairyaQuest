import { ownerEntries, requestResult, snapshotScope } from '../../shared/storage/codecs'
import { withLocalDatabase } from '../../shared/storage/draftRepository'
import { trackLocalWrite } from '../../shared/storage/localSessionBridge'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import {
  assertUuid,
  cloneCard,
  cloneDeck,
  cloneReviewEvent,
  decodeDeckRecord,
  decodeReviewRecord,
  deckResourceKey,
  eventResourceKey,
  type StoredDeckRecord,
  type StoredPendingReview,
  type StoredReviewRecord,
  type StoredReviewReceipt,
} from './codecs'
import { reconcileDeckState } from './reconcile'
import { applySync, type SyncSummary } from './storage'
import type { ReviewEvent, SyncRead } from './types'

export const MAX_SYNC_BATCH_SIZE = 100

export class SyncBlockedByUpdateError extends Error {
  readonly code = 'activity_frozen'
  constructor() {
    super('activity_frozen')
  }
}

async function listRecordsByFilter(
  scope: SessionScope,
  predicate: (record: StoredReviewRecord) => boolean,
): Promise<StoredReviewRecord[]> {
  const captured = snapshotScope(scope)
  return withLocalDatabase((db) =>
    db.withOwnerTransaction(captured, ['review_events'], 'readonly', async (tx) => {
      const entries = await ownerEntries(tx.objectStore('review_events'), captured.accountId)
      return entries
        .map(({ key, value }) => decodeReviewRecord(value, key))
        .filter(predicate)
        .sort((left, right) => left.sequence - right.sequence)
    }),
  )
}

export async function listOutbox(scope: SessionScope): Promise<ReviewEvent[]> {
  const records = await listRecordsByFilter(scope, (item) => item.state === 'pending')
  return records.map((item) => cloneReviewEvent(item.event))
}

export async function listConflicts(scope: SessionScope): Promise<StoredPendingReview[]> {
  const records = await listRecordsByFilter(scope, (item) => item.state === 'conflict')
  return records as StoredPendingReview[]
}

export async function listReviewReceipts(scope: SessionScope): Promise<StoredReviewReceipt[]> {
  const records = await listRecordsByFilter(scope, (item) => item.state === 'receipt')
  return records as StoredReviewReceipt[]
}

/** Divide eventos pendentes na outbox em lotes de no maximo 100 itens. */
export function buildSyncBatches(events: readonly ReviewEvent[]): ReviewEvent[][] {
  const batches: ReviewEvent[][] = []
  for (let i = 0; i < events.length; i += MAX_SYNC_BATCH_SIZE) {
    batches.push(events.slice(i, i + MAX_SYNC_BATCH_SIZE).map(cloneReviewEvent))
  }
  return batches
}

/**
 * Descarta explicitamente um conflito local nao confirmado sem apagar recibos
 * historicos nem eventos pendentes validos, recalculando a projecao do baralho.
 */
export function discardLocalConflict(scope: SessionScope, operationId: string): Promise<void> {
  const captured = snapshotScope(scope)
  const validOpId = assertUuid(operationId)
  const opKey = eventResourceKey(validOpId)

  return trackLocalWrite(captured, `flashcards:conflict:${validOpId}`, () =>
    withLocalDatabase((db) =>
      db.withOwnerTransaction(
        captured,
        ['downloaded_decks', 'review_events'],
        'readwrite',
        async (tx) => {
          const reviewStore = tx.objectStore('review_events')
          const raw = await requestResult(reviewStore.get([captured.accountId, opKey]))
          if (raw === undefined) {
            return
          }
          const target = decodeReviewRecord(raw, opKey)
          if (target.state !== 'conflict') {
            return
          }
          await requestResult(reviewStore.delete([captured.accountId, opKey]))

          const deckStore = tx.objectStore('downloaded_decks')
          const deckKey = deckResourceKey(target.deck_id)
          const rawDeck = await requestResult(deckStore.get([captured.accountId, deckKey]))
          if (rawDeck === undefined) {
            return
          }
          const deckRecord = decodeDeckRecord(rawDeck, captured, deckKey)
          const remainingEntries = await ownerEntries(reviewStore, captured.accountId)
          const deckPending = remainingEntries
            .map(({ key, value }) => decodeReviewRecord(value, key))
            .filter(
              (item): item is StoredPendingReview =>
                item.state !== 'receipt' && item.deck_id === target.deck_id,
            )
          const reconciled = reconcileDeckState({
            authoritativeCards: deckRecord.authoritative.cards,
            pendingRecords: deckPending,
          })
          const nextDeck: StoredDeckRecord = {
            ...deckRecord,
            authoritative: {
              deck: cloneDeck(deckRecord.authoritative.deck),
              cards: deckRecord.authoritative.cards.map(cloneCard),
            },
            projected: {
              cards: reconciled.projectedCards,
            },
          }
          await requestResult(deckStore.put(nextDeck, [captured.accountId, deckKey]))
        },
      ),
    ),
  )
}

/**
 * Executa sincronizacao explicita coordenada pela porta `ActivityPort` de P5:
 * adquire o handle sincronamente antes de qualquer efeito, recusa quando congelada
 * e libera em `finally` de forma idempotente mesmo em erro.
 */
export async function syncPendingReviews(
  scope: SessionScope,
  activity: ActivityPort,
  sendBatch: (events: ReviewEvent[], capturedScope: SessionScope) => Promise<SyncRead>,
): Promise<SyncSummary> {
  const captured = snapshotScope(scope)
  const release = activity.tryStart()
  if (release === null) {
    throw new SyncBlockedByUpdateError()
  }

  try {
    const pending = await listOutbox(captured)
    const initialConflicts = await listConflicts(captured)
    if (pending.length === 0) {
      return {
        confirmed: 0,
        conflicts: initialConflicts.length,
        pending: 0,
      }
    }

    let totalConfirmed = 0
    let lastConflicts = initialConflicts.length
    let lastPending = pending.length
    for (const batch of buildSyncBatches(pending)) {
      const response = await sendBatch(batch, captured)
      const summary = await applySync(captured, response)
      totalConfirmed += summary.confirmed
      lastConflicts = summary.conflicts
      lastPending = summary.pending
    }
    return {
      confirmed: totalConfirmed,
      conflicts: lastConflicts,
      pending: lastPending,
    }
  } finally {
    release()
  }
}
