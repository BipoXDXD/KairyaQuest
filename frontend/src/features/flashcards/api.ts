import {
  EVALUATION_TIMEOUT_MS,
  MUTATION_TIMEOUT_MS,
  deleteJson,
  patchJson,
  postJson,
  requestJson,
  requestText,
} from '../../shared/api/client'
import {
  decodeResponse,
  instant,
  integer,
  listOf,
  literal,
  nullable,
  object,
  oneOf,
  text,
} from '../../shared/api/decode'
import { attachmentFilename } from '../../shared/lib/attachmentFilename'
import { invalidLocalData, snapshotScope } from '../../shared/storage/codecs'
import type { SessionScope } from '../../shared/types/account'
import { assertPositiveInt } from './codecs'
import type {
  CardArchiveRead,
  CardInput,
  CardPatch,
  CardRead,
  CardsCreate,
  CardsCreated,
  DeckArchiveRead,
  DeckCreate,
  DeckExportResult,
  DeckImportFormat,
  DeckImportRead,
  DeckImportRequest,
  DeckListRead,
  DeckPatch,
  DeckRead,
  DeckSnapshot,
  DeckSummaryRead,
  ReviewReceipt,
  ReviewSync,
  SuggestionCreate,
  SuggestionRead,
  SyncRead,
} from './types'

const DECK_SHAPE = {
  id: integer,
  title: text,
  mission_id: nullable(integer),
  content_version: integer,
  created_at: instant,
  updated_at: instant,
}
const deck = object<DeckRead>(DECK_SHAPE)

const deckList = object<DeckListRead>({
  items: listOf(
    object<DeckSummaryRead>({ ...DECK_SHAPE, card_count: integer, due_count: integer }),
  ),
  next_cursor: nullable(text),
  total_decks: integer,
})

const CARD_INPUT_SHAPE = { question: text, answer: text, subject: text }

const card = object<CardRead>({
  ...CARD_INPUT_SHAPE,
  id: integer,
  deck_id: integer,
  content_version: integer,
  review_version: integer,
  step: literal(0, 1, 2, 3, 4, 5),
  due_at: instant,
  created_at: instant,
  last_reviewed_at: nullable(instant),
})

const cardsCreated = object<CardsCreated>({
  operation_id: text,
  deck_id: integer,
  card_ids: listOf(integer),
})

const deckSnapshot = object<DeckSnapshot>({
  schema_version: literal(1),
  schedule_version: literal(1),
  account_id: text,
  generated_at: instant,
  deck,
  cards: listOf(card),
})

const syncRead = object<SyncRead>({
  schema_version: literal(1),
  schedule_version: literal(1),
  generated_at: instant,
  results: listOf(
    object<ReviewReceipt>({
      operation_id: text,
      card_id: integer,
      status: oneOf('applied', 'conflict'),
      reason: nullable(oneOf('content_changed', 'review_changed')),
      effective_at: nullable(instant),
      received_at: instant,
    }),
  ),
  cards: listOf(card),
})

const suggestion = object<SuggestionRead>({
  operation_id: text,
  status: oneOf('ready'),
  candidates: listOf(object<CardInput>(CARD_INPUT_SHAPE)),
})

const deckArchive = object<DeckArchiveRead>({ id: integer, archived_at: instant })

const cardArchive = object<CardArchiveRead>({
  id: integer,
  deck_id: integer,
  archived_at: instant,
})

const deckImport = object<DeckImportRead>({
  operation_id: text,
  deck,
  imported_count: integer,
  card_ids: listOf(integer),
})

export interface ListDecksOptions {
  limit?: number
  cursor?: string | null
  signal?: AbortSignal
}

/** Lista baralhos privados da conta ativa usando cliente central e escopo capturado. */
export async function listDecks(
  scope: SessionScope,
  options: ListDecksOptions = {},
): Promise<DeckListRead> {
  const captured = snapshotScope(scope)
  const params = new URLSearchParams()
  if (options.limit !== undefined) {
    params.set('limit', String(assertPositiveInt(options.limit)))
  }
  if (options.cursor !== undefined && options.cursor !== null) {
    params.set('cursor', options.cursor)
  }
  const query = params.toString()
  const path = query === '' ? '/flashcards/decks' : `/flashcards/decks?${query}`
  return decodeResponse(deckList, await requestJson(path, options.signal, { scope: captured }))
}

/** Cria um novo baralho privado com operation_id idempotente e sem efeitos em missoes/XP. */
export async function createDeck(scope: SessionScope, body: DeckCreate): Promise<DeckRead> {
  const captured = snapshotScope(scope)
  const payload: DeckCreate = {
    operation_id: body.operation_id,
    title: body.title,
    mission_id: body.mission_id,
  }
  return decodeResponse(
    deck,
    await postJson('/flashcards/decks', payload, {
      scope: captured,
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Cria de 1 a 100 cartoes em um baralho existente de forma idempotente. */
export async function createCards(
  scope: SessionScope,
  deckId: number,
  body: CardsCreate,
): Promise<CardsCreated> {
  const captured = snapshotScope(scope)
  const validDeckId = assertPositiveInt(deckId)
  const payload: CardsCreate = {
    operation_id: body.operation_id,
    cards: body.cards.map((card) => ({
      question: card.question,
      answer: card.answer,
      subject: card.subject,
    })),
  }
  return decodeResponse(
    cardsCreated,
    await postJson(`/flashcards/decks/${String(validDeckId)}/cards`, payload, {
      scope: captured,
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Edita um cartao existente exigindo expected_content_version para evitar sobrescrita cega. */
export async function updateCard(
  scope: SessionScope,
  cardId: number,
  body: CardPatch,
): Promise<CardRead> {
  const captured = snapshotScope(scope)
  const validCardId = assertPositiveInt(cardId)
  const payload: CardPatch = {
    question: body.question,
    answer: body.answer,
    subject: body.subject,
    expected_content_version: assertPositiveInt(body.expected_content_version),
  }
  return decodeResponse(
    card,
    await patchJson(`/flashcards/cards/${String(validCardId)}`, payload, {
      scope: captured,
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Baixa o snapshot completo de um baralho para estudo offline. */
export async function downloadDeckSnapshot(
  scope: SessionScope,
  deckId: number,
  signal?: AbortSignal,
): Promise<DeckSnapshot> {
  const captured = snapshotScope(scope)
  const validDeckId = assertPositiveInt(deckId)
  return decodeResponse(
    deckSnapshot,
    await requestJson(`/flashcards/decks/${String(validDeckId)}/download`, signal, {
      scope: captured,
    }),
  )
}

/** Sincroniza um lote de eventos de revisao pendentes por acao explicita. */
export async function syncReviewsApi(scope: SessionScope, body: ReviewSync): Promise<SyncRead> {
  const captured = snapshotScope(scope)
  const payload: ReviewSync = {
    events: body.events.map((event) => ({ ...event })),
  }
  return decodeResponse(
    syncRead,
    await postJson('/flashcards/reviews/sync', payload, {
      scope: captured,
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Solicita candidatos revisaveis de flashcards gerados por IA sem salva-los automaticamente. */
export async function createSuggestions(
  scope: SessionScope,
  body: SuggestionCreate,
): Promise<SuggestionRead> {
  const captured = snapshotScope(scope)
  const payload: SuggestionCreate = {
    operation_id: body.operation_id,
    subject: body.subject,
    source_text: body.source_text,
    count: body.count,
  }
  return decodeResponse(
    suggestion,
    await postJson('/flashcards/suggestions', payload, {
      scope: captured,
      timeoutMs: EVALUATION_TIMEOUT_MS,
    }),
  )
}

const EXPORT_MEDIA_TYPES: Record<DeckImportFormat, string> = {
  json: 'application/json; charset=utf-8',
  tsv: 'text/tab-separated-values; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
}

function assertImportFormat(format: unknown): DeckImportFormat {
  if (format !== 'json' && format !== 'tsv' && format !== 'csv') {
    return invalidLocalData()
  }
  return format
}

/** Renomeia um baralho ativo exigindo expected_content_version. */
export async function renameDeck(
  scope: SessionScope,
  deckId: number,
  body: DeckPatch,
): Promise<DeckRead> {
  const captured = snapshotScope(scope)
  const validDeckId = assertPositiveInt(deckId)
  const payload: DeckPatch = {
    title: body.title,
    expected_content_version: assertPositiveInt(body.expected_content_version),
  }
  return decodeResponse(
    deck,
    await patchJson(`/flashcards/decks/${String(validDeckId)}`, payload, {
      scope: captured,
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Arquiva (soft-archive) um baralho ativo e seus cartoes preservando historico. */
export async function archiveDeck(scope: SessionScope, deckId: number): Promise<DeckArchiveRead> {
  const captured = snapshotScope(scope)
  const validDeckId = assertPositiveInt(deckId)
  return decodeResponse(
    deckArchive,
    await deleteJson(`/flashcards/decks/${String(validDeckId)}`, {
      scope: captured,
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Arquiva (soft-archive) um cartao ativo preservando recibos historicos. */
export async function archiveCard(scope: SessionScope, cardId: number): Promise<CardArchiveRead> {
  const captured = snapshotScope(scope)
  const validCardId = assertPositiveInt(cardId)
  return decodeResponse(
    cardArchive,
    await deleteJson(`/flashcards/cards/${String(validCardId)}`, {
      scope: captured,
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Exporta um baralho em JSON, TSV ou CSV preservando isolamento de sessao e prazo de leitura. */
export async function exportDeck(
  scope: SessionScope,
  deckId: number,
  format: DeckImportFormat,
  signal?: AbortSignal,
): Promise<DeckExportResult> {
  const captured = snapshotScope(scope)
  const validDeckId = assertPositiveInt(deckId)
  const validFormat = assertImportFormat(format)
  const { text: content, headers } = await requestText(
    `/flashcards/decks/${String(validDeckId)}/export?format=${validFormat}`,
    { scope: captured, signal },
  )
  return {
    content,
    mediaType: headers.get('Content-Type') ?? EXPORT_MEDIA_TYPES[validFormat],
    filename: attachmentFilename(headers) ?? `deck-${String(validDeckId)}.${validFormat}`,
  }
}

/** Importa um baralho portavel em JSON, TSV ou CSV com operation_id idempotente. */
export async function importDeck(
  scope: SessionScope,
  body: DeckImportRequest,
): Promise<DeckImportRead> {
  const captured = snapshotScope(scope)
  const payload: DeckImportRequest = {
    operation_id: body.operation_id,
    format: assertImportFormat(body.format),
    title: body.title,
    default_subject: body.default_subject,
    payload: body.payload,
  }
  return decodeResponse(
    deckImport,
    await postJson('/flashcards/decks/import', payload, {
      scope: captured,
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}
