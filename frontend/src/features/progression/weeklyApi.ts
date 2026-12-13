import { ApiError, requestJson } from '../../shared/api/client'
import {
  decodeResponse,
  integer,
  listOf,
  nullable,
  object,
  oneOf,
  text,
  type Decoder,
} from '../../shared/api/decode'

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
  readonly quizzes_completed: number
}

/** As marcas somadas dos simulados concluídos na semana. */
export interface WeeklyQuizResults {
  readonly correct: number
  readonly partial: number
  readonly wrong: number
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
  /** `null` sem simulado concluído na semana. */
  readonly quiz_results: WeeklyQuizResults | null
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

/** O formato de `inner` e mais a regra deste contrato. */
function checked<T>(inner: Decoder<T>, isValid: (value: T) => boolean): Decoder<T> {
  return (value) => {
    const decoded = inner(value)
    if (!isValid(decoded)) throw formatError()
    return decoded
  }
}

const count = checked(integer, (value) => value >= 0)
const positive = checked(integer, (value) => value >= 1)
const percent = checked(count, (value) => value <= MAX_PERCENT)
const filledText = checked(text, (value) => value.trim().length > 0)
const civilDate = checked(
  text,
  (value) => ISO_DATE_RE.test(value) && !Number.isNaN(Date.parse(value)),
)

// Datas ISO ordenam como texto.
const period = checked(
  object<WeeklyPeriod>({ start: civilDate, end: civilDate }),
  ({ start, end }) => start <= end,
)

const totals = object<WeeklyTotals>({
  focus_minutes: count,
  missions_completed: count,
  flashcards_reviewed: count,
  retention_percent: nullable(percent),
  quizzes_completed: count,
})

const evaluationAttention = object<Extract<WeeklyAttention, { mission_id: number }>>({
  code: oneOf('evaluation_needs_work'),
  mission_id: positive,
  title: filledText,
  verdict: oneOf('parcial', 'nao_atende'),
})

const countAttention = object<Extract<WeeklyAttention, { count: number }>>({
  code: oneOf('overdue_missions', 'due_flashcards'),
  count: positive,
})

const attentionCode = object<Pick<WeeklyAttention, 'code'>>({
  code: oneOf('overdue_missions', 'due_flashcards', 'evaluation_needs_work'),
})

/** Quem decide o formato é o código: um campo a mais não muda o tipo do item. */
const attention: Decoder<WeeklyAttention> = (value) =>
  attentionCode(value).code === 'evaluation_needs_work'
    ? evaluationAttention(value)
    : countAttention(value)

/** Sete dias seguidos a partir do começo do período; a tela conta com a ordem. */
function coversTheWeek({ period: { start, end }, daily_focus: days }: WeeklyProgress): boolean {
  const first = Date.parse(start)
  return (
    days.length === DAYS_IN_WEEK &&
    days.every((day, index) => Date.parse(day.date) === first + index * DAY_MS) &&
    Date.parse(end) < first + DAYS_IN_WEEK * DAY_MS
  )
}

const weeklyProgress = checked(
  object<WeeklyProgress>({
    timezone: filledText,
    week: oneOf('current', 'previous'),
    period,
    comparison_period: period,
    totals,
    comparison: totals,
    daily_focus: listOf(object<DailyFocus>({ date: civilDate, focus_minutes: count })),
    attention: checked(listOf(attention), (items) => items.length <= MAX_ATTENTION_ITEMS),
    quiz_results: nullable(
      object<WeeklyQuizResults>({ correct: count, partial: count, wrong: count }),
    ),
  }),
  coversTheWeek,
)

/** Valida na fronteira o contrato de `GET /api/progress/weekly`; campo a mais é ignorado. */
export function parseWeeklyProgress(raw: unknown): WeeklyProgress {
  return decodeResponse(weeklyProgress, raw)
}

/** Busca o resumo da semana; sem `week`, quem escolhe é o servidor. */
export async function fetchWeeklyProgress(
  week?: WeekChoice,
  signal?: AbortSignal,
): Promise<WeeklyProgress> {
  const query = week === undefined ? '' : `?week=${week}`
  return parseWeeklyProgress(await requestJson(`/progress/weekly${query}`, signal))
}
