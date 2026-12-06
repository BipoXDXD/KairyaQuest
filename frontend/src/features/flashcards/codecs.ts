import { invalidLocalData, nonempty, record } from '../../shared/storage/codecs'
import type { SessionScope } from '../../shared/types/account'
import { SCHEDULE_VERSION, parseUtcInstant, type CardStep } from './schedule'
import type {
  CardRead,
  DeckRead,
  DeckSnapshot,
  ReviewConflictReason,
  ReviewEvent,
  ReviewReceipt,
  ReviewResult,
  SyncRead,
} from './types'

export const FLASHCARD_SCHEMA_VERSION = 1 as const

const DECK_KEY_PREFIX = 'deck:'
const EVENT_KEY_PREFIX = 'event:'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type LocalConflictReason = ReviewConflictReason | 'card_missing'

export interface StoredDeckRecord {
  schema_version: 1
  schedule_version: 1
  account_id: string
  updated_at: string
  authoritative: {
    deck: DeckRead
    cards: CardRead[]
  }
  projected: {
    cards: CardRead[]
  }
}

export interface StoredPendingReview {
  schema_version: 1
  state: 'pending' | 'conflict'
  deck_id: number
  sequence: number
  event: ReviewEvent
  conflict_reason: LocalConflictReason | null
}

export interface StoredReviewReceipt {
  schema_version: 1
  state: 'receipt'
  deck_id: number
  sequence: number
  event: ReviewEvent
  receipt: ReviewReceipt
}

export type StoredReviewRecord = StoredPendingReview | StoredReviewReceipt

export function deckResourceKey(deckId: number): string {
  return `${DECK_KEY_PREFIX}${deckId}`
}

export function eventResourceKey(operationId: string): string {
  return `${EVENT_KEY_PREFIX}${operationId}`
}

export function assertPositiveInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    return invalidLocalData()
  }
  return value
}

function assertNonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return invalidLocalData()
  }
  return value
}

export function assertUuid(value: unknown): string {
  const text = nonempty(value)
  if (!UUID_RE.test(text)) {
    return invalidLocalData()
  }
  return text
}

export function assertUtcInstant(value: unknown): string {
  const text = nonempty(value)
  try {
    parseUtcInstant(text)
  } catch {
    return invalidLocalData()
  }
  return text
}

function assertPlainText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string' || value.includes('\u0000')) {
    return invalidLocalData()
  }
  const trimmed = value.trim()
  if (trimmed.length === 0 || value.length > maxLength) {
    return invalidLocalData()
  }
  return value
}

export function assertReviewResult(value: unknown): ReviewResult {
  if (value !== 'again' && value !== 'remembered') {
    return invalidLocalData()
  }
  return value
}

function assertStep(value: unknown): CardStep {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 5) {
    return invalidLocalData()
  }
  return value as CardStep
}

function assertExactKeys(data: Record<string, unknown>, count: number): void {
  if (Object.keys(data).length !== count) {
    invalidLocalData()
  }
}

export function cloneCard(card: CardRead): CardRead {
  return { ...card }
}

export function cloneDeck(deck: DeckRead): DeckRead {
  return { ...deck }
}

export function cloneReviewEvent(event: ReviewEvent): ReviewEvent {
  return { ...event }
}

export function cloneStoredDeckRecord(entry: StoredDeckRecord): StoredDeckRecord {
  return {
    schema_version: 1,
    schedule_version: 1,
    account_id: entry.account_id,
    updated_at: entry.updated_at,
    authoritative: {
      deck: cloneDeck(entry.authoritative.deck),
      cards: entry.authoritative.cards.map(cloneCard),
    },
    projected: {
      cards: entry.projected.cards.map(cloneCard),
    },
  }
}

export function decodeDeckRead(value: unknown): DeckRead {
  const data = record(value)
  assertExactKeys(data, 6)
  const missionId = data.mission_id === null ? null : assertPositiveInt(data.mission_id)
  return {
    id: assertPositiveInt(data.id),
    title: assertPlainText(data.title, 120),
    mission_id: missionId,
    content_version: assertPositiveInt(data.content_version),
    created_at: assertUtcInstant(data.created_at),
    updated_at: assertUtcInstant(data.updated_at),
  }
}

export function decodeCardRead(value: unknown): CardRead {
  const data = record(value)
  assertExactKeys(data, 11)
  const lastReviewed =
    data.last_reviewed_at === null ? null : assertUtcInstant(data.last_reviewed_at)
  return {
    id: assertPositiveInt(data.id),
    deck_id: assertPositiveInt(data.deck_id),
    question: assertPlainText(data.question, 500),
    answer: assertPlainText(data.answer, 4000),
    subject: assertPlainText(data.subject, 120),
    content_version: assertPositiveInt(data.content_version),
    review_version: assertNonNegativeInt(data.review_version),
    step: assertStep(data.step),
    due_at: assertUtcInstant(data.due_at),
    created_at: assertUtcInstant(data.created_at),
    last_reviewed_at: lastReviewed,
  }
}

export function decodeReviewEvent(value: unknown): ReviewEvent {
  const data = record(value)
  assertExactKeys(data, 6)
  return {
    operation_id: assertUuid(data.operation_id),
    card_id: assertPositiveInt(data.card_id),
    expected_content_version: assertPositiveInt(data.expected_content_version),
    expected_review_version: assertNonNegativeInt(data.expected_review_version),
    result: assertReviewResult(data.result),
    reviewed_at: assertUtcInstant(data.reviewed_at),
  }
}

function decodeConflictReason(value: unknown): LocalConflictReason {
  if (value !== 'content_changed' && value !== 'review_changed' && value !== 'card_missing') {
    return invalidLocalData()
  }
  return value
}

export function decodeReviewReceipt(value: unknown): ReviewReceipt {
  const data = record(value)
  assertExactKeys(data, 6)
  if (data.status !== 'applied' && data.status !== 'conflict') {
    return invalidLocalData()
  }
  if (data.status === 'applied') {
    if (data.reason !== null) {
      return invalidLocalData()
    }
    return {
      operation_id: assertUuid(data.operation_id),
      card_id: assertPositiveInt(data.card_id),
      status: 'applied',
      reason: null,
      effective_at: assertUtcInstant(data.effective_at),
      received_at: assertUtcInstant(data.received_at),
    }
  }
  if (data.reason !== 'content_changed' && data.reason !== 'review_changed') {
    return invalidLocalData()
  }
  return {
    operation_id: assertUuid(data.operation_id),
    card_id: assertPositiveInt(data.card_id),
    status: 'conflict',
    reason: data.reason,
    effective_at: data.effective_at === null ? null : assertUtcInstant(data.effective_at),
    received_at: assertUtcInstant(data.received_at),
  }
}

/** Captura e valida `DeckSnapshot` sincronamente antes de qualquer `await`. */
export function snapshotDeckSnapshot(scope: SessionScope, value: unknown): DeckSnapshot {
  const data = record(value)
  assertExactKeys(data, 6)
  if (
    data.schema_version !== FLASHCARD_SCHEMA_VERSION ||
    data.schedule_version !== SCHEDULE_VERSION
  ) {
    return invalidLocalData()
  }
  if (data.account_id !== scope.accountId || !Array.isArray(data.cards)) {
    return invalidLocalData()
  }
  const deck = decodeDeckRead(data.deck)
  const cards = data.cards.map((item) => {
    const card = decodeCardRead(item)
    if (card.deck_id !== deck.id) {
      return invalidLocalData()
    }
    return card
  })
  return {
    schema_version: 1,
    schedule_version: 1,
    account_id: scope.accountId,
    generated_at: assertUtcInstant(data.generated_at),
    deck,
    cards,
  }
}

/** Captura e valida `SyncRead` sincronamente antes de qualquer `await`. */
export function snapshotSyncRead(value: unknown): SyncRead {
  const data = record(value)
  assertExactKeys(data, 5)
  if (
    data.schema_version !== FLASHCARD_SCHEMA_VERSION ||
    data.schedule_version !== SCHEDULE_VERSION ||
    !Array.isArray(data.results) ||
    !Array.isArray(data.cards)
  ) {
    return invalidLocalData()
  }
  return {
    schema_version: 1,
    schedule_version: 1,
    generated_at: assertUtcInstant(data.generated_at),
    results: data.results.map(decodeReviewReceipt),
    cards: data.cards.map(decodeCardRead),
  }
}

export function decodeDeckRecord(
  value: unknown,
  scope: SessionScope,
  expectedKey?: string,
): StoredDeckRecord {
  const data = record(value)
  assertExactKeys(data, 6)
  if (
    data.schema_version !== FLASHCARD_SCHEMA_VERSION ||
    data.schedule_version !== SCHEDULE_VERSION ||
    data.account_id !== scope.accountId
  ) {
    return invalidLocalData()
  }
  const authRaw = record(data.authoritative)
  const projRaw = record(data.projected)
  assertExactKeys(authRaw, 2)
  assertExactKeys(projRaw, 1)
  if (!Array.isArray(authRaw.cards) || !Array.isArray(projRaw.cards)) {
    return invalidLocalData()
  }
  const deck = decodeDeckRead(authRaw.deck)
  if (expectedKey !== undefined && expectedKey !== deckResourceKey(deck.id)) {
    return invalidLocalData()
  }
  return {
    schema_version: 1,
    schedule_version: 1,
    account_id: scope.accountId,
    updated_at: assertUtcInstant(data.updated_at),
    authoritative: {
      deck,
      cards: authRaw.cards.map(decodeCardRead),
    },
    projected: {
      cards: projRaw.cards.map(decodeCardRead),
    },
  }
}

export function decodeReviewRecord(value: unknown, expectedKey?: string): StoredReviewRecord {
  const data = record(value)
  if (data.schema_version !== FLASHCARD_SCHEMA_VERSION) {
    return invalidLocalData()
  }
  const event = decodeReviewEvent(data.event)
  if (expectedKey !== undefined && expectedKey !== eventResourceKey(event.operation_id)) {
    return invalidLocalData()
  }
  const deckId = assertPositiveInt(data.deck_id)
  const sequence = assertPositiveInt(data.sequence)
  if (data.state === 'receipt') {
    assertExactKeys(data, 6)
    const receipt = decodeReviewReceipt(data.receipt)
    if (receipt.operation_id !== event.operation_id || receipt.card_id !== event.card_id) {
      return invalidLocalData()
    }
    return {
      schema_version: 1,
      state: 'receipt',
      deck_id: deckId,
      sequence,
      event,
      receipt,
    }
  }
  if (data.state !== 'pending' && data.state !== 'conflict') {
    return invalidLocalData()
  }
  assertExactKeys(data, 6)
  const reason =
    data.state === 'pending'
      ? data.conflict_reason === null
        ? null
        : invalidLocalData()
      : decodeConflictReason(data.conflict_reason)
  return {
    schema_version: 1,
    state: data.state,
    deck_id: deckId,
    sequence,
    event,
    conflict_reason: reason,
  }
}

/**
 * Distingue recibos confirmados de pendencias/conflitos locais e registros desconhecidos.
 * Registros desconhecidos ou nao confirmados bloqueiam conservadoramente a remocao de cache.
 */
export function hasBlockingReviewRecords(values: readonly unknown[], deckId?: number): boolean {
  for (const value of values) {
    let parsed: StoredReviewRecord
    try {
      parsed = decodeReviewRecord(value)
    } catch {
      return true
    }
    if (parsed.state === 'receipt') {
      continue
    }
    if (deckId === undefined || parsed.deck_id === deckId) {
      return true
    }
  }
  return false
}
