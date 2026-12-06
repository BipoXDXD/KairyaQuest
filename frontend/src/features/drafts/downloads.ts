import type { SessionScope } from '../../shared/types/account'
import { PersistenceConflictError, requestResult, snapshotScope } from '../../shared/storage/codecs'
import { withLocalDatabase } from '../../shared/storage/draftRepository'
import { trackLocalWrite } from '../../shared/storage/localSessionBridge'
import { hasBlockingReviewRecords } from '../flashcards'

export class PendingReviewsError extends Error {
  readonly code = 'pending_reviews'
  constructor() {
    super('pending_reviews')
  }
}

/** Gesto explícito: revisão e remoção compartilham a mesma transação. Nunca escreve review_events. */
export function removeLocalDownloads(scope: SessionScope, expectedCount: number): Promise<void> {
  const captured = snapshotScope(scope)
  return trackLocalWrite(captured, 'drafts-hub:downloads', async () => {
    const removed = await withLocalDatabase((db) =>
      db.withOwnerTransaction(
        captured,
        ['downloaded_decks', 'review_events'],
        'readwrite',
        async (tx) => {
          const range = IDBKeyRange.bound([captured.accountId], [captured.accountId, []])
          const reviews = await requestResult<unknown[]>(
            tx.objectStore('review_events').getAll(range),
          )
          if (hasBlockingReviewRecords(reviews)) return false
          const store = tx.objectStore('downloaded_decks')
          if ((await requestResult(store.count(range))) !== expectedCount)
            throw new PersistenceConflictError('revision_conflict')
          await requestResult(store.delete(range))
          return true
        },
      ),
    )
    if (!removed) throw new PendingReviewsError()
  })
}
