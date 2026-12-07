import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import {
  fetchCoachingPreferences,
  updateCoachingPreferences,
  type CoachingPreferencesRead,
} from './preferencesApi'

const scopeA: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const samplePrefs: CoachingPreferencesRead = {
  intensity: 'balanced',
  reminders_paused: false,
  quiet_start_hour: 22,
  quiet_end_hour: 7,
  is_quiet_now: false,
  updated_at: '2026-12-06T12:00:00Z',
}

afterEach(() => {
  vi.unstubAllGlobals()
  setSessionContext({ scope: null, csrfToken: null })
})

describe('preferencesApi', () => {
  it('fetchCoachingPreferences chama GET /api/me/preferences e aceita janela nula e updated_at nulo', async () => {
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-prefs' })
    const defaultPrefs: CoachingPreferencesRead = {
      intensity: 'gentle',
      reminders_paused: true,
      quiet_start_hour: null,
      quiet_end_hour: null,
      is_quiet_now: false,
      updated_at: null,
    }
    const fetcher = vi.fn().mockResolvedValue(Response.json(defaultPrefs))
    vi.stubGlobal('fetch', fetcher)

    const controller = new AbortController()
    const result = await fetchCoachingPreferences(controller.signal)

    expect(result).toEqual(defaultPrefs)
    expect(fetcher).toHaveBeenCalledWith(
      '/api/me/preferences',
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        credentials: 'same-origin',
      }),
    )
  })

  it('updateCoachingPreferences envia PATCH /api/me/preferences com JSON, CSRF e X-Session-ID', async () => {
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-prefs' })
    const updated: CoachingPreferencesRead = {
      intensity: 'firm',
      reminders_paused: true,
      quiet_start_hour: 22,
      quiet_end_hour: 7,
      is_quiet_now: true,
      updated_at: '2026-12-06T23:00:00+00:00',
    }
    const fetcher = vi.fn().mockResolvedValue(Response.json(updated))
    vi.stubGlobal('fetch', fetcher)

    const result = await updateCoachingPreferences(
      {
        intensity: 'firm',
        reminders_paused: true,
        quiet_start_hour: 22,
        quiet_end_hour: 7,
      },
      scopeA,
    )

    expect(result).toEqual(updated)
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/me/preferences')
    expect(init.method).toBe('PATCH')
    const headers = new Headers(init.headers)
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(headers.get('X-CSRF-Token')).toBe('csrf-prefs')
    expect(headers.get('X-Session-ID')).toBe(scopeA.sessionId)
    expect(JSON.parse(String(init.body))).toEqual({
      intensity: 'firm',
      reminders_paused: true,
      quiet_start_hour: 22,
      quiet_end_hour: 7,
    })
  })

  it.each([
    null,
    [],
    { ...samplePrefs, intensity: 'extreme' },
    { ...samplePrefs, reminders_paused: 'yes' },
    { ...samplePrefs, is_quiet_now: 1 },
    { ...samplePrefs, quiet_start_hour: 22, quiet_end_hour: null },
    { ...samplePrefs, quiet_start_hour: null, quiet_end_hour: 7 },
    { ...samplePrefs, quiet_start_hour: -1, quiet_end_hour: 7 },
    { ...samplePrefs, quiet_start_hour: 22, quiet_end_hour: 24 },
    { ...samplePrefs, quiet_start_hour: 10, quiet_end_hour: 10 },
    { ...samplePrefs, quiet_start_hour: 10.5, quiet_end_hour: 12 },
    { ...samplePrefs, updated_at: '' },
    { ...samplePrefs, updated_at: 123 },
    { ...samplePrefs, updated_at: 'not-a-date' },
  ])('rejeita payload fora do contrato como ApiError de formato %#', async (badPayload) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(badPayload)))
    await expect(fetchCoachingPreferences()).rejects.toMatchObject({ kind: 'format' })
  })
})
