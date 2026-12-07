import { ApiError, requestJson } from '../../shared/api/client'

export type JournalKind =
  'focus' | 'mission' | 'evaluation' | 'reschedule' | 'achievement' | 'flashcards'

export type JournalFilterKind = 'all' | JournalKind

export type JournalWindowDays = 7 | 30 | 90

export type JournalMetadataValue = string | number | null

export interface JournalEntry {
  id: string
  kind: JournalKind
  occurred_at: string
  civil_date: string
  title: string
  subtitle: string | null
  xp_delta: number | null
  metadata: Record<string, JournalMetadataValue>
}

export interface JournalPage {
  timezone: string
  days: JournalWindowDays
  kind: JournalFilterKind
  items: JournalEntry[]
  next_cursor: string | null
}

export interface FetchStudyJournalParams {
  kind?: JournalFilterKind
  days?: JournalWindowDays
  limit?: number
  cursor?: string | null
}

const SUCCESS_STATUS = 200
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const JOURNAL_KINDS: ReadonlySet<string> = new Set<JournalKind>([
  'focus',
  'mission',
  'evaluation',
  'reschedule',
  'achievement',
  'flashcards',
])

function formatError(): ApiError {
  return new ApiError('A resposta chegou num formato inesperado.', SUCCESS_STATUS, null, {
    kind: 'format',
  })
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isJournalKind(value: unknown): value is JournalKind {
  return typeof value === 'string' && JOURNAL_KINDS.has(value)
}

function isJournalFilterKind(value: unknown): value is JournalFilterKind {
  return value === 'all' || isJournalKind(value)
}

function isWindowDays(value: unknown): value is JournalWindowDays {
  return value === 7 || value === 30 || value === 90
}

function parseMetadata(raw: unknown): Record<string, JournalMetadataValue> {
  if (!isObjectRecord(raw)) throw formatError()
  const parsed: Record<string, JournalMetadataValue> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (
      value === null ||
      typeof value === 'string' ||
      (typeof value === 'number' && Number.isFinite(value))
    ) {
      parsed[key] = value
    } else {
      throw formatError()
    }
  }
  return parsed
}

function parseJournalEntry(raw: unknown): JournalEntry {
  if (!isObjectRecord(raw)) throw formatError()
  if (
    !isNonEmptyString(raw.id) ||
    !isJournalKind(raw.kind) ||
    !isNonEmptyString(raw.occurred_at) ||
    Number.isNaN(Date.parse(raw.occurred_at)) ||
    typeof raw.civil_date !== 'string' ||
    !ISO_DATE_RE.test(raw.civil_date) ||
    !isNonEmptyString(raw.title)
  ) {
    throw formatError()
  }

  if (raw.subtitle !== null && typeof raw.subtitle !== 'string') {
    throw formatError()
  }

  if (
    raw.xp_delta !== null &&
    (typeof raw.xp_delta !== 'number' || !Number.isSafeInteger(raw.xp_delta))
  ) {
    throw formatError()
  }

  return {
    id: raw.id,
    kind: raw.kind,
    occurred_at: raw.occurred_at,
    civil_date: raw.civil_date,
    title: raw.title,
    subtitle: raw.subtitle,
    xp_delta: raw.xp_delta,
    metadata: parseMetadata(raw.metadata),
  }
}

/** Valida na fronteira o contrato de `GET /api/progress/journal`. */
export function parseJournalPage(raw: unknown): JournalPage {
  if (!isObjectRecord(raw)) throw formatError()
  if (
    !isNonEmptyString(raw.timezone) ||
    !isWindowDays(raw.days) ||
    !isJournalFilterKind(raw.kind) ||
    !Array.isArray(raw.items)
  ) {
    throw formatError()
  }
  if (raw.next_cursor !== null && !isNonEmptyString(raw.next_cursor)) {
    throw formatError()
  }
  return {
    timezone: raw.timezone,
    days: raw.days,
    kind: raw.kind,
    items: raw.items.map(parseJournalEntry),
    next_cursor: raw.next_cursor,
  }
}

/** Busca uma página do diário de estudo (`GET /api/progress/journal`). */
export async function fetchStudyJournal(
  params: FetchStudyJournalParams = {},
  signal?: AbortSignal,
): Promise<JournalPage> {
  const { kind = 'all', days = 30, limit = 20, cursor = null } = params
  const query = new URLSearchParams({
    kind,
    days: String(days),
    limit: String(limit),
  })
  if (cursor !== null) {
    query.set('cursor', cursor)
  }
  const raw = await requestJson<unknown>(`/progress/journal?${query.toString()}`, signal)
  return parseJournalPage(raw)
}
