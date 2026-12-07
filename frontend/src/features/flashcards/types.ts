/** Contratos JSON; instantes sao strings ISO UTC, identidade vem da sessao. */
export type ReviewResult = 'again' | 'remembered'
export type ReviewStatus = 'applied' | 'conflict'
export type ReviewConflictReason = 'content_changed' | 'review_changed'

export interface CardInput {
  question: string
  answer: string
  subject: string
}

export interface DeckCreate {
  operation_id: string
  title: string
  mission_id: number | null
}

export interface CardsCreate {
  operation_id: string
  cards: CardInput[]
}

export interface CardsCreated {
  operation_id: string
  deck_id: number
  card_ids: number[]
}

export interface CardPatch extends CardInput {
  expected_content_version: number
}

export interface DeckRead {
  id: number
  title: string
  mission_id: number | null
  content_version: number
  created_at: string
  updated_at: string
}

export interface DeckSummaryRead extends DeckRead {
  card_count: number
  due_count: number
}

export interface DeckListRead {
  items: DeckSummaryRead[]
  next_cursor: string | null
  total_decks: number
}

export interface CardRead extends CardInput {
  id: number
  deck_id: number
  content_version: number
  review_version: number
  step: 0 | 1 | 2 | 3 | 4 | 5
  due_at: string
  created_at: string
  last_reviewed_at: string | null
}

export interface ReviewEvent {
  operation_id: string
  card_id: number
  expected_content_version: number
  expected_review_version: number
  result: ReviewResult
  reviewed_at: string
}

export interface ReviewSync {
  events: ReviewEvent[]
}

export interface ReviewReceipt {
  operation_id: string
  card_id: number
  status: ReviewStatus
  reason: ReviewConflictReason | null
  effective_at: string | null
  received_at: string
}

export interface DeckSnapshot {
  schema_version: 1
  schedule_version: 1
  account_id: string
  generated_at: string
  deck: DeckRead
  cards: CardRead[]
}

export interface SyncRead {
  schema_version: 1
  schedule_version: 1
  generated_at: string
  results: ReviewReceipt[]
  cards: CardRead[]
}

export interface SuggestionCreate {
  operation_id: string
  subject: string
  source_text: string
  count: number
}

export interface SuggestionRead {
  operation_id: string
  status: 'ready'
  candidates: CardInput[]
}

export type DeckImportFormat = 'json' | 'tsv' | 'csv'

export interface DeckPatch {
  title: string
  expected_content_version: number
}

export interface DeckArchiveRead {
  id: number
  archived_at: string
}

export interface CardArchiveRead {
  id: number
  deck_id: number
  archived_at: string
}

export interface DeckExportResult {
  content: string
  mediaType: string
  filename: string
}

export interface DeckImportRequest {
  operation_id: string
  format: DeckImportFormat
  title: string | null
  default_subject: string | null
  payload: string
}

export interface DeckImportRead {
  operation_id: string
  deck: DeckRead
  imported_count: number
  card_ids: number[]
}
