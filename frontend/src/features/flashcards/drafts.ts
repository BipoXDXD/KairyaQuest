import { invalidLocalData, record, type DraftCodec } from '../../shared/storage/codecs'
import { assertPositiveInt, assertUuid } from './codecs'

export const CARD_EDITOR_DRAFT_KEY = 'flashcards:card-editor'
export const SUGGESTION_DRAFT_KEY = 'flashcards:card-suggestion'

export const MAX_TITLE_LENGTH = 120
export const MAX_SUBJECT_LENGTH = 120
export const MAX_QUESTION_LENGTH = 500
export const MAX_ANSWER_LENGTH = 4000
export const MAX_SOURCE_TEXT_LENGTH = 4000
export const MIN_SUGGESTION_COUNT = 1
export const MAX_SUGGESTION_COUNT = 10

export type CardEditorMode = 'create-deck' | 'create-card' | 'edit-card'

export interface CardEditorDraft {
  mode: CardEditorMode
  deckId: number | null
  deckTitle: string
  cardId: number | null
  expectedContentVersion: number | null
  question: string
  answer: string
  subject: string
  operationId: string | null
}

export interface EditableCandidate {
  id: string
  selected: boolean
  question: string
  answer: string
  subject: string
}

export interface SuggestionDraft {
  deckId: number | null
  subject: string
  sourceText: string
  count: number
  generateOperationId: string | null
  saveOperationId: string | null
  candidates: EditableCandidate[]
}

export type TextValidationError = 'required' | 'tooLong' | 'invalidChars'

export function emptyCardEditorDraft(deckId: number | null = null): CardEditorDraft {
  return {
    mode: deckId === null ? 'create-deck' : 'create-card',
    deckId,
    deckTitle: '',
    cardId: null,
    expectedContentVersion: null,
    question: '',
    answer: '',
    subject: '',
    operationId: null,
  }
}

export function emptySuggestionDraft(deckId: number | null = null): SuggestionDraft {
  return {
    deckId,
    subject: '',
    sourceText: '',
    count: 3,
    generateOperationId: null,
    saveOperationId: null,
    candidates: [],
  }
}

export function validatePlainField(value: string, maxLength: number): TextValidationError | null {
  if (value.includes('\u0000')) {
    return 'invalidChars'
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return 'required'
  }
  return trimmed.length > maxLength ? 'tooLong' : null
}

function assertDraftString(value: unknown, maxLength: number): string {
  if (typeof value !== 'string' || value.includes('\u0000') || value.length > maxLength) {
    return invalidLocalData()
  }
  return value
}

function assertNullablePositiveInt(value: unknown): number | null {
  return value === null ? null : assertPositiveInt(value)
}

function assertNullableUuid(value: unknown): string | null {
  return value === null ? null : assertUuid(value)
}

function assertEditorMode(value: unknown): CardEditorMode {
  if (value !== 'create-deck' && value !== 'create-card' && value !== 'edit-card') {
    return invalidLocalData()
  }
  return value
}

function decodeCardEditorDraft(value: unknown): CardEditorDraft {
  const data = record(value)
  if (Object.keys(data).length !== 9) {
    return invalidLocalData()
  }
  return {
    mode: assertEditorMode(data.mode),
    deckId: assertNullablePositiveInt(data.deckId),
    deckTitle: assertDraftString(data.deckTitle, MAX_TITLE_LENGTH),
    cardId: assertNullablePositiveInt(data.cardId),
    expectedContentVersion: assertNullablePositiveInt(data.expectedContentVersion),
    question: assertDraftString(data.question, MAX_QUESTION_LENGTH),
    answer: assertDraftString(data.answer, MAX_ANSWER_LENGTH),
    subject: assertDraftString(data.subject, MAX_SUBJECT_LENGTH),
    operationId: assertNullableUuid(data.operationId),
  }
}

function decodeCandidate(value: unknown): EditableCandidate {
  const data = record(value)
  if (
    Object.keys(data).length !== 5 ||
    typeof data.id !== 'string' ||
    data.id.length === 0 ||
    typeof data.selected !== 'boolean'
  ) {
    return invalidLocalData()
  }
  return {
    id: data.id,
    selected: data.selected,
    question: assertDraftString(data.question, MAX_QUESTION_LENGTH),
    answer: assertDraftString(data.answer, MAX_ANSWER_LENGTH),
    subject: assertDraftString(data.subject, MAX_SUBJECT_LENGTH),
  }
}

function decodeSuggestionDraft(value: unknown): SuggestionDraft {
  const data = record(value)
  if (
    Object.keys(data).length !== 7 ||
    typeof data.count !== 'number' ||
    !Number.isInteger(data.count) ||
    data.count < MIN_SUGGESTION_COUNT ||
    data.count > MAX_SUGGESTION_COUNT ||
    !Array.isArray(data.candidates) ||
    data.candidates.length > MAX_SUGGESTION_COUNT
  ) {
    return invalidLocalData()
  }
  return {
    deckId: assertNullablePositiveInt(data.deckId),
    subject: assertDraftString(data.subject, MAX_SUBJECT_LENGTH),
    sourceText: assertDraftString(data.sourceText, MAX_SOURCE_TEXT_LENGTH),
    count: data.count,
    generateOperationId: assertNullableUuid(data.generateOperationId),
    saveOperationId: assertNullableUuid(data.saveOperationId),
    candidates: data.candidates.map(decodeCandidate),
  }
}

export const cardEditorDraftCodec: DraftCodec<CardEditorDraft> = {
  decode: decodeCardEditorDraft,
  encode: decodeCardEditorDraft,
}

export const suggestionDraftCodec: DraftCodec<SuggestionDraft> = {
  decode: decodeSuggestionDraft,
  encode: decodeSuggestionDraft,
}
