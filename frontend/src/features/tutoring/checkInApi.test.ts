import { afterEach, describe, expect, it, vi } from 'vitest'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { dismissKairyaCheckIn, fetchKairyaCheckIn, type CheckInRead } from './checkInApi'

const SAMPLE_CHECKIN: CheckInRead = {
  status: 'active',
  intensity: 'balanced',
  civil_date: '2026-12-06',
  reason_codes: ['overdue_missions', 'due_flashcards'],
  pending_daily: false,
  overdue_missions_count: 1,
  upcoming_missions_count: 0,
  due_flashcards_count: 2,
  next_mission_id: 42,
  suggested_action: 'resume_mission',
}

describe('checkInApi', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('fetchKairyaCheckIn consulta GET /api/tutoring/check-in com signal', async () => {
    const controller = new AbortController()
    let seenSignal: AbortSignal | null | undefined
    routeFetch({
      'GET /api/tutoring/check-in': (init) => {
        seenSignal = init?.signal
        return Response.json(SAMPLE_CHECKIN)
      },
    })

    await expect(fetchKairyaCheckIn(controller.signal)).resolves.toEqual(SAMPLE_CHECKIN)
    expect(seenSignal?.aborted).toBe(false)
    controller.abort()
    expect(seenSignal?.aborted).toBe(true)
  })

  it('dismissKairyaCheckIn envia POST /api/tutoring/check-in/dismiss com corpo vazio', async () => {
    const dismissed: CheckInRead = {
      ...SAMPLE_CHECKIN,
      status: 'dismissed_today',
      reason_codes: [],
      suggested_action: null,
    }
    const fetchMock = routeFetch({
      'POST /api/tutoring/check-in/dismiss': () => Response.json(dismissed),
    })

    await expect(dismissKairyaCheckIn()).resolves.toEqual(dismissed)
    const [req] = requestsTo(fetchMock, 'POST /api/tutoring/check-in/dismiss')
    expect(jsonBody(req)).toEqual({})
  })
})
