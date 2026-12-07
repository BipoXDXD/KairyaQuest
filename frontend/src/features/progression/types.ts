/**
 * O contrato de progresso como `GET /api/progress` o publica.
 *
 * Os nomes dos campos estao em `snake_case` e em ingles porque sao as chaves
 * do payload -- contrato que atravessa a rede --, o mesmo motivo de
 * `features/missions/types.ts`.
 */

/** Uma conquista do catalogo, destravada ou nao. */
export interface Achievement {
  code: string
  title: string
  description: string
  /** Instante ISO 8601 em que foi destravada, ou `null` se ainda bloqueada. */
  unlocked_at: string | null
}

/** O progresso da unica pessoa usuaria, como `GET /api/progress` o publica. */
export interface Progress {
  xp_total: number
  level: number
  level_floor_xp: number
  next_level_xp: number
  /**
   * A faixa (`rank_seed` ... `rank_star`). Opcional de proposito: um back
   * defasado nao a envia, e o painel simplesmente nao mostra a faixa.
   */
  rank?: string
  achievements: Achievement[]
}

/** O resumo analítico de estudo e retenção publicado por `GET /api/progress/summary`. */
export interface ProgressSummary {
  focus_seconds_7d: number
  focus_seconds_30d: number
  missions_completed_7d: number
  missions_completed_30d: number
  streak: number
  flashcards_due: number
  flashcards_reviewed_7d: number
  flashcards_retention_rate: number | null
}

export type AnalyticsWindowDays = 30 | 90
export type IntensityLevel = 0 | 1 | 2 | 3 | 4

export interface DailyActivity {
  date: string
  focus_seconds: number
  missions_completed: number
  flashcards_reviewed: number
  intensity_level: IntensityLevel
}

export interface DueForecastDay {
  date: string
  due_count: number
}

export interface DeckRetention {
  deck_id: number
  deck_title: string
  card_count: number
  due_count: number
  reviewed_30d: number
  retention_rate_30d: number | null
}

/** Snapshot de analytics longitudinais publicado por `GET /api/progress/analytics`. */
export interface ProgressAnalytics {
  window_days: AnalyticsWindowDays
  timezone: string
  daily_activity: DailyActivity[]
  due_forecast_7d: DueForecastDay[]
  deck_retention: DeckRetention[]
}
