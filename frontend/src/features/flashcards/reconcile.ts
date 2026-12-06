import { cloneCard, cloneReviewEvent, type StoredPendingReview } from './codecs'
import { cardLowerBound, parseUtcInstant, scheduleReview } from './schedule'
import type { CardRead, ReviewConflictReason } from './types'

/** Compara versoes autoritativas pela ordem estrita `(content_version, review_version)`. */
export function compareCardVersion(left: CardRead, right: CardRead): number {
  if (left.content_version !== right.content_version) {
    return left.content_version - right.content_version
  }
  return left.review_version - right.review_version
}

/** Adota a versao recebida somente se nao retroceder uma versao autoritativa ja conhecida. */
export function mergeAuthoritativeCard(
  existing: CardRead | undefined,
  incoming: CardRead,
): CardRead {
  if (existing !== undefined && compareCardVersion(existing, incoming) > 0) {
    return cloneCard(existing)
  }
  return cloneCard(incoming)
}

function conflictReasonFor(
  card: CardRead,
  event: StoredPendingReview['event'],
): ReviewConflictReason | null {
  if (event.expected_content_version !== card.content_version) {
    return 'content_changed'
  }
  if (event.expected_review_version !== card.review_version) {
    return 'review_changed'
  }
  return null
}

function projectCardReview(card: CardRead, event: StoredPendingReview['event']): CardRead {
  const lowerBound = cardLowerBound(card)
  const receivedAt =
    parseUtcInstant(event.reviewed_at) < parseUtcInstant(lowerBound)
      ? lowerBound
      : event.reviewed_at
  const scheduled = scheduleReview({
    step: card.step,
    lowerBound,
    result: event.result,
    declaredAt: event.reviewed_at,
    receivedAt,
  })
  return {
    ...cloneCard(card),
    step: scheduled.step,
    due_at: scheduled.due_at,
    last_reviewed_at: scheduled.effective_at,
    review_version: card.review_version + 1,
  }
}

/**
 * Reprojeta eventos pendentes em ordem sobre a base autoritativa atual sem alterar
 * `operation_id` ou corpo dos eventos; cadeias incompativeis ficam como conflito explicito.
 */
export function reconcileDeckState(input: {
  authoritativeCards: readonly CardRead[]
  pendingRecords: readonly StoredPendingReview[]
}): {
  projectedCards: CardRead[]
  reconciledRecords: StoredPendingReview[]
} {
  const orderedPending = [...input.pendingRecords].sort((a, b) => a.sequence - b.sequence)
  const projectedByCardId = new Map<number, CardRead>()
  const projectedCards = input.authoritativeCards.map((card) => {
    const copy = cloneCard(card)
    projectedByCardId.set(copy.id, copy)
    return copy
  })

  const reconciledRecords: StoredPendingReview[] = orderedPending.map((entry) => {
    const event = cloneReviewEvent(entry.event)
    if (entry.state === 'conflict') {
      return {
        ...entry,
        event,
      }
    }
    const currentCard = projectedByCardId.get(event.card_id)
    if (currentCard === undefined) {
      return {
        schema_version: 1,
        state: 'conflict',
        deck_id: entry.deck_id,
        sequence: entry.sequence,
        event,
        conflict_reason: 'card_missing',
      }
    }
    const conflict = conflictReasonFor(currentCard, event)
    if (conflict !== null) {
      return {
        schema_version: 1,
        state: 'conflict',
        deck_id: entry.deck_id,
        sequence: entry.sequence,
        event,
        conflict_reason: conflict,
      }
    }
    const updatedCard = projectCardReview(currentCard, event)
    projectedByCardId.set(updatedCard.id, updatedCard)
    const index = projectedCards.findIndex((card) => card.id === updatedCard.id)
    projectedCards[index] = updatedCard
    return {
      schema_version: 1,
      state: 'pending',
      deck_id: entry.deck_id,
      sequence: entry.sequence,
      event,
      conflict_reason: null,
    }
  })

  return { projectedCards, reconciledRecords }
}
