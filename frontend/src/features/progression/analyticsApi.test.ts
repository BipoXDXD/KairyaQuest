import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { requestsTo, routeFetch } from '../../test/fetchRoutes'
import {
  fetchProgressAnalytics,
  isProgressAnalyticsEmpty,
  parseProgressAnalytics,
} from './analyticsApi'
import type { ProgressAnalytics } from './types'

const validAnalytics: ProgressAnalytics = {
  window_days: 30,
  timezone: 'America/Sao_Paulo',
  daily_activity: [
    {
      date: '2026-12-06',
      focus_seconds: 1800,
      missions_completed: 1,
      flashcards_reviewed: 5,
      intensity_level: 3,
    },
  ],
  due_forecast_7d: [
    { date: '2026-12-06', due_count: 3 },
    { date: '2026-12-07', due_count: 0 },
  ],
  deck_retention: [
    {
      deck_id: 1,
      deck_title: 'Algoritmos',
      card_count: 10,
      due_count: 3,
      reviewed_30d: 8,
      retention_rate_30d: 0.75,
    },
    {
      deck_id: 2,
      deck_title: 'Redes',
      card_count: 4,
      due_count: 0,
      reviewed_30d: 0,
      retention_rate_30d: null,
    },
  ],
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('analyticsApi', () => {
  it('busca e valida analytics para 30 e 90 dias', async () => {
    const fetchMock = routeFetch({
      'GET /api/progress/analytics?days=30': () => Response.json(validAnalytics),
      'GET /api/progress/analytics?days=90': () =>
        Response.json({ ...validAnalytics, window_days: 90 }),
    })

    const data30 = await fetchProgressAnalytics()
    expect(data30).toEqual(validAnalytics)
    expect(isProgressAnalyticsEmpty(data30)).toBe(false)

    const data90 = await fetchProgressAnalytics(90)
    expect(data90.window_days).toBe(90)

    expect(requestsTo(fetchMock, 'GET /api/progress/analytics?days=30')).toHaveLength(1)
    expect(requestsTo(fetchMock, 'GET /api/progress/analytics?days=90')).toHaveLength(1)
  })

  it('detecta corretamente snapshot vazio', () => {
    const empty: ProgressAnalytics = {
      window_days: 30,
      timezone: 'America/Sao_Paulo',
      daily_activity: [
        {
          date: '2026-12-06',
          focus_seconds: 0,
          missions_completed: 0,
          flashcards_reviewed: 0,
          intensity_level: 0,
        },
      ],
      due_forecast_7d: [{ date: '2026-12-06', due_count: 0 }],
      deck_retention: [],
    }
    expect(isProgressAnalyticsEmpty(empty)).toBe(true)
    expect(
      isProgressAnalyticsEmpty({
        ...empty,
        daily_activity: [{ ...empty.daily_activity[0], flashcards_reviewed: 1 }],
      }),
    ).toBe(false)
    expect(
      isProgressAnalyticsEmpty({
        ...empty,
        daily_activity: [{ ...empty.daily_activity[0], missions_completed: 1 }],
      }),
    ).toBe(false)
    expect(
      isProgressAnalyticsEmpty({
        ...empty,
        due_forecast_7d: [{ date: '2026-12-06', due_count: 1 }],
      }),
    ).toBe(false)
  })

  it.each<unknown>([
    null,
    [],
    { ...validAnalytics, window_days: 7 },
    { ...validAnalytics, timezone: '' },
    { ...validAnalytics, daily_activity: 'invalid' },
    { ...validAnalytics, daily_activity: [null] },
    {
      ...validAnalytics,
      daily_activity: [{ ...validAnalytics.daily_activity[0], date: '06/12/2026' }],
    },
    {
      ...validAnalytics,
      daily_activity: [{ ...validAnalytics.daily_activity[0], focus_seconds: -1 }],
    },
    {
      ...validAnalytics,
      daily_activity: [{ ...validAnalytics.daily_activity[0], intensity_level: 5 }],
    },
    { ...validAnalytics, due_forecast_7d: [null] },
    { ...validAnalytics, due_forecast_7d: [{ date: '2026-12-06', due_count: -1 }] },
    { ...validAnalytics, deck_retention: [null] },
    {
      ...validAnalytics,
      deck_retention: [{ ...validAnalytics.deck_retention[0], deck_id: 0 }],
    },
    {
      ...validAnalytics,
      deck_retention: [{ ...validAnalytics.deck_retention[0], deck_title: ' ' }],
    },
    {
      ...validAnalytics,
      deck_retention: [{ ...validAnalytics.deck_retention[0], retention_rate_30d: 1.5 }],
    },
    {
      ...validAnalytics,
      deck_retention: [{ ...validAnalytics.deck_retention[0], retention_rate_30d: '0.5' }],
    },
  ])('rejeita payload invalido com ApiError kind=format', (badPayload) => {
    expect(() => parseProgressAnalytics(badPayload)).toThrowError(ApiError)
    try {
      parseProgressAnalytics(badPayload)
    } catch (err) {
      expect(err).toMatchObject({ kind: 'format', status: 200 })
    }
  })
})
