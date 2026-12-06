// Superficie publica da feature flashcards: outras areas e app importam apenas daqui.
export { CardEditor, type CardEditorProps } from './CardEditor'
export { DeckList, type DeckListProps } from './DeckList'
export { ReviewSession, type ReviewSessionProps } from './ReviewSession'
export { SuggestionEditor, type SuggestionEditorProps } from './SuggestionEditor'
export { SyncStatus, type SyncStatusProps } from './SyncStatus'
export {
  createCards,
  createDeck,
  createSuggestions,
  downloadDeckSnapshot,
  listDecks,
  syncReviewsApi,
  updateCard,
  type ListDecksOptions,
} from './api'
export {
  hasBlockingReviewRecords,
  type LocalConflictReason,
  type StoredDeckRecord,
  type StoredPendingReview,
  type StoredReviewReceipt,
  type StoredReviewRecord,
} from './codecs'
export {
  CARD_EDITOR_DRAFT_KEY,
  MAX_ANSWER_LENGTH,
  MAX_QUESTION_LENGTH,
  MAX_SOURCE_TEXT_LENGTH,
  MAX_SUBJECT_LENGTH,
  MAX_SUGGESTION_COUNT,
  MAX_TITLE_LENGTH,
  MIN_SUGGESTION_COUNT,
  SUGGESTION_DRAFT_KEY,
  emptyCardEditorDraft,
  emptySuggestionDraft,
  validatePlainField,
  type CardEditorDraft,
  type CardEditorMode,
  type EditableCandidate,
  type SuggestionDraft,
  type TextValidationError,
} from './drafts'
export {
  MAX_SYNC_BATCH_SIZE,
  SyncBlockedByUpdateError,
  buildSyncBatches,
  discardLocalConflict,
  listConflicts,
  listOutbox,
  listReviewReceipts,
  syncPendingReviews,
} from './outbox'
export {
  INTERVAL_DAYS,
  SCHEDULE_VERSION,
  cardLowerBound,
  scheduleReview,
  type CardStep,
  type ScheduledReview,
} from './schedule'
export {
  FlashcardPendingReviewsError,
  applySync,
  listDownloadedDecks,
  readDownloadedDeck,
  recordReview,
  removeDeckDownload,
  saveDownload,
  type SyncSummary,
} from './storage'
export { countLocalDueCards } from './dueCount'
export type {
  CardInput,
  CardPatch,
  CardRead,
  CardsCreate,
  CardsCreated,
  DeckCreate,
  DeckListRead,
  DeckRead,
  DeckSnapshot,
  DeckSummaryRead,
  ReviewConflictReason,
  ReviewEvent,
  ReviewReceipt,
  ReviewResult,
  ReviewStatus,
  ReviewSync,
  SuggestionCreate,
  SuggestionRead,
  SyncRead,
} from './types'
export {
  FlashcardValidationError,
  useFlashcards,
  type DraftWriteStatus,
  type FlashcardsActivityPort,
  type FlashcardsEditorStatus,
  type FlashcardsStudyStatus,
  type FlashcardsSyncStatus,
  type UseFlashcardsOptions,
  type UseFlashcardsResult,
} from './useFlashcards'
