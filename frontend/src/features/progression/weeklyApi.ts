import { ApiError, requestJson } from '../../shared/api/client'

export type WeekChoice = 'current' | 'previous'

export interface WeeklyPeriod {
  readonly start: string
  readonly end: string
}

export interface WeeklyTotals {
  readonly focus_minutes: number
  readonly missions_completed: number
  readonly flashcards_reviewed: number
  /** `null` sem revisão na semana: nunca é zero. */
  readonly retention_percent: number | null
}

export interface DailyFocus {
  readonly date: string
  readonly focus_minutes: number
}

export type WeeklyAttention =
  | { readonly code: 'overdue_missions' | 'due_flashcards'; readonly count: number }
  | {
      readonly code: 'evaluation_needs_work'
      readonly mission_id: number
      readonly title: string
      readonly verdict: 'parcial' | 'nao_atende'
    }

export interface WeeklyProgress {
  readonly timezone: string
  readonly week: WeekChoice
  readonly period: WeeklyPeriod
  readonly comparison_period: WeeklyPeriod
  readonly totals: WeeklyTotals
  readonly comparison: WeeklyTotals
  /** Segunda a domingo, sempre sete dias. */
  readonly daily_focus: readonly DailyFocus[]
  readonly attention: readonly WeeklyAttention[]
}

const SUCCESS_STATUS = 200
const DAYS_IN_WEEK = 7
const DAY_MS = 86_400_000
const MAX_ATTENTION_ITEMS = 3
const MAX_PERCENT = 100
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function formatError(): ApiError {
  return new ApiError('A resposta chegou num formato inesperado.', SUCCESS_STATUS, null, {
    kind: 'format',
  })
}

/** O objeto com exatamente estas chaves: faltar ou sobrar uma é contrato quebrado. */
function exactRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw formatError()
  const data = value as Record<string, unknown>
  if (Object.keys(data).length !== keys.length || !keys.every((key) => Object.hasOwn(data, key))) {
    throw formatError()
  }
  return data
}

function parseList(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw formatError()
  return value as readonly unknown[]
}

function parseInteger(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw formatError()
  }
  return value
}

function parseText(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw formatError()
  return value
}

function parseOneOf<T extends string>(value: unknown, options: readonly T[]): T {
  const found = options.find((option) => option === value)
  if (found === undefined) throw formatError()
  return found
}

function parseDate(value: unknown): string {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value) || Number.isNaN(Date.parse(value))) {
    throw formatError()
  }
  return value
}

function parsePeriod(raw: unknown): WeeklyPeriod {
  const data = exactRecord(raw, ['start', 'end'])
  const start = parseDate(data.start)
  const end = parseDate(data.end)
  // Datas ISO ordenam como texto.
  if (end < start) throw formatError()
  return { start, end }
}

function parseTotals(raw: unknown): WeeklyTotals {
  const data = exactRecord(raw, [
    'focus_minutes',
    'missions_completed',
    'flashcards_reviewed',
    'retention_percent',
  ])
  return {
    focus_minutes: parseInteger(data.focus_minutes, 0),
    missions_completed: parseInteger(data.missions_completed, 0),
    flashcards_reviewed: parseInteger(data.flashcards_reviewed, 0),
    retention_percent:
      data.retention_percent === null ? null : parseInteger(data.retention_percent, 0, MAX_PERCENT),
  }
}

/** Sete dias seguidos a partir do começo do período; a tela conta com a ordem. */
function parseDailyFocus(raw: unknown, period: WeeklyPeriod): readonly DailyFocus[] {
  const days = parseList(raw).map((item) => {
    const data = exactRecord(item, ['date', 'focus_minutes'])
    return { date: parseDate(data.date), focus_minutes: parseInteger(data.focus_minutes, 0) }
  })
  const first = Date.parse(period.start)
  if (
    days.length !== DAYS_IN_WEEK ||
    days.some((day, index) => Date.parse(day.date) !== first + index * DAY_MS) ||
    Date.parse(period.end) >= first + DAYS_IN_WEEK * DAY_MS
  ) {
    throw formatError()
  }
  return days
}

function parseAttention(raw: unknown): WeeklyAttention {
  if (typeof raw === 'object' && raw !== null && 'mission_id' in raw) {
    const data = exactRecord(raw, ['code', 'mission_id', 'title', 'verdict'])
    return {
      code: parseOneOf(data.code, ['evaluation_needs_work']),
      mission_id: parseInteger(data.mission_id, 1),
      title: parseText(data.title),
      verdict: parseOneOf(data.verdict, ['parcial', 'nao_atende']),
    }
  }
  const data = exactRecord(raw, ['code', 'count'])
  return {
    code: parseOneOf(data.code, ['overdue_missions', 'due_flashcards']),
    count: parseInteger(data.count, 1),
  }
}

/** Valida na fronteira o contrato de `GET /api/progress/weekly`. */
export function parseWeeklyProgress(raw: unknown): WeeklyProgress {
  const data = exactRecord(raw, [
    'timezone',
    'week',
    'period',
    'comparison_period',
    'totals',
    'comparison',
    'daily_focus',
    'attention',
  ])
  const period = parsePeriod(data.period)
  const attention = parseList(data.attention).map(parseAttention)
  if (attention.length > MAX_ATTENTION_ITEMS) throw formatError()
  return {
    timezone: parseText(data.timezone),
    week: parseOneOf(data.week, ['current', 'previous']),
    period,
    comparison_period: parsePeriod(data.comparison_period),
    totals: parseTotals(data.totals),
    comparison: parseTotals(data.comparison),
    daily_focus: parseDailyFocus(data.daily_focus, period),
    attention,
  }
}

/** Busca o resumo da semana; sem `week`, quem escolhe é o servidor. */
export async function fetchWeeklyProgress(
  week?: WeekChoice,
  signal?: AbortSignal,
): Promise<WeeklyProgress> {
  const query = week === undefined ? '' : `?week=${week}`
  return parseWeeklyProgress(await requestJson<unknown>(`/progress/weekly${query}`, signal))
}
