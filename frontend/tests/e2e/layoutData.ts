import type { Page } from '@playwright/test'
import type { CurrentPlan } from '../../src/features/campaigns/types'
import type { MessageRead } from '../../src/features/tutoring/types'
import type { Mission } from '../../src/shared/types/mission'
import { diaRelativo, instanteRelativo, isoUtc } from './datas'

/** Os pedidos do dia à Kairya, que a conversa lê ao abrir. */
export const COTA_DA_KAIRYA = {
  limit: 100,
  used: 0,
  remaining: 100,
  resets_at: isoUtc(instanteRelativo(1, 0)),
  service_exhausted: false,
}

// Respostas GET determinísticas para os cenários de apresentação (layout e
// fontes): o conteúdo não depende da ordem dos cenários do banco. O resto das
// requisições segue para a API real.
export async function layoutData(
  page: Page,
  missions: Mission[] = [],
  history: MessageRead[] = [],
  plan: CurrentPlan = { plan: null, streak: 0, days_to_milestone: 7 },
) {
  const responses: Record<string, unknown> = {
    '/api/missions': missions,
    '/api/tutoring/status': { available: true },
    '/api/ai/quota': COTA_DA_KAIRYA,
    '/api/tutoring/messages': history,
    '/api/plans/current': plan,
    '/api/cycle': {
      today: diaRelativo(0),
      mission: null,
      streak: 0,
      days_to_milestone: 7,
      special: null,
      late_daily: null,
    },
    '/api/progress': {
      xp_total: 0,
      level: 1,
      level_floor_xp: 0,
      next_level_xp: 100,
      achievements: [],
    },
    '/api/progress/summary': {
      focus_seconds_7d: 0,
      focus_seconds_30d: 0,
      missions_completed_7d: 0,
      missions_completed_30d: 0,
      streak: 0,
      flashcards_due: 0,
      flashcards_reviewed_7d: 0,
      flashcards_retention_rate: null,
    },
    '/api/progress/analytics': {
      window_days: 30,
      timezone: 'America/Sao_Paulo',
      daily_activity: [],
      due_forecast_7d: [],
      deck_retention: [],
    },
    '/api/progress/cosmetics': {
      equipped_title_code: null,
      equipped_emblem_code: null,
      titles: [],
      emblems: [],
      updated_at: null,
    },
    '/api/tutoring/check-in': {
      status: 'clear',
      intensity: 'balanced',
      civil_date: diaRelativo(0),
      reason_codes: [],
      pending_daily: false,
      overdue_missions_count: 0,
      upcoming_missions_count: 0,
      due_flashcards_count: 0,
      next_mission_id: null,
      suggested_action: null,
    },
  }
  await page.route('**/api/**', (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (route.request().method() === 'GET' && pathname in responses) {
      return route.fulfill({ json: responses[pathname] })
    }
    return route.continue()
  })
}
