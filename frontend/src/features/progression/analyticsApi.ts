import { ApiError, requestJson } from '../../shared/api/client'
import type {
  AnalyticsWindowDays,
  DailyActivity,
  DeckRetention,
  DueForecastDay,
  IntensityLevel,
  ProgressAnalytics,
} from './types'

const SUCCESS_STATUS = 200
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function formatError(): ApiError {
  return new ApiError('A resposta chegou num formato inesperado.', SUCCESS_STATUS, null, {
    kind: 'format',
  })
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveInt(value: unknown): value is number {
  return isNonNegativeInt(value) && value >= 1
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATE_RE.test(value)
}

function isIntensityLevel(value: unknown): value is IntensityLevel {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 4
}

function parseDailyActivity(raw: unknown): DailyActivity {
  if (!isObjectRecord(raw)) throw formatError()
  if (
    !isIsoDate(raw.date) ||
    !isNonNegativeInt(raw.focus_seconds) ||
    !isNonNegativeInt(raw.missions_completed) ||
    !isNonNegativeInt(raw.flashcards_reviewed) ||
    !isIntensityLevel(raw.intensity_level)
  ) {
    throw formatError()
  }
  return {
    date: raw.date,
    focus_seconds: raw.focus_seconds,
    missions_completed: raw.missions_completed,
    flashcards_reviewed: raw.flashcards_reviewed,
    intensity_level: raw.intensity_level,
  }
}

function parseDueForecastDay(raw: unknown): DueForecastDay {
  if (!isObjectRecord(raw)) throw formatError()
  if (!isIsoDate(raw.date) || !isNonNegativeInt(raw.due_count)) {
    throw formatError()
  }
  return {
    date: raw.date,
    due_count: raw.due_count,
  }
}

function parseDeckRetention(raw: unknown): DeckRetention {
  if (!isObjectRecord(raw)) throw formatError()
  if (
    !isPositiveInt(raw.deck_id) ||
    typeof raw.deck_title !== 'string' ||
    raw.deck_title.trim().length === 0 ||
    !isNonNegativeInt(raw.card_count) ||
    !isNonNegativeInt(raw.due_count) ||
    !isNonNegativeInt(raw.reviewed_30d)
  ) {
    throw formatError()
  }
  const rate = raw.retention_rate_30d
  if (
    rate !== null &&
    (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1)
  ) {
    throw formatError()
  }
  return {
    deck_id: raw.deck_id,
    deck_title: raw.deck_title,
    card_count: raw.card_count,
    due_count: raw.due_count,
    reviewed_30d: raw.reviewed_30d,
    retention_rate_30d: rate,
  }
}

/** Valida na fronteira o contrato de `GET /api/progress/analytics`. */
export function parseProgressAnalytics(raw: unknown): ProgressAnalytics {
  if (!isObjectRecord(raw)) throw formatError()
  if (raw.window_days !== 30 && raw.window_days !== 90) throw formatError()
  if (typeof raw.timezone !== 'string' || raw.timezone.trim().length === 0) throw formatError()
  if (
    !Array.isArray(raw.daily_activity) ||
    !Array.isArray(raw.due_forecast_7d) ||
    !Array.isArray(raw.deck_retention)
  ) {
    throw formatError()
  }
  return {
    window_days: raw.window_days,
    timezone: raw.timezone,
    daily_activity: raw.daily_activity.map(parseDailyActivity),
    due_forecast_7d: raw.due_forecast_7d.map(parseDueForecastDay),
    deck_retention: raw.deck_retention.map(parseDeckRetention),
  }
}

/** Indica quando ainda não há atividade nem baralhos para exibir na análise. */
export function isProgressAnalyticsEmpty(analytics: ProgressAnalytics): boolean {
  const hasActivity = analytics.daily_activity.some(
    (day) => day.focus_seconds > 0 || day.missions_completed > 0 || day.flashcards_reviewed > 0,
  )
  const hasForecast = analytics.due_forecast_7d.some((day) => day.due_count > 0)
  return !hasActivity && !hasForecast && analytics.deck_retention.length === 0
}

/** Busca e valida os analytics de estudo (`GET /api/progress/analytics?days=30|90`). */
export async function fetchProgressAnalytics(
  days: AnalyticsWindowDays = 30,
  signal?: AbortSignal,
): Promise<ProgressAnalytics> {
  const raw = await requestJson<unknown>(`/progress/analytics?days=${String(days)}`, signal)
  return parseProgressAnalytics(raw)
}
