import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { requestsTo, routeFetch } from '../../test/fetchRoutes'
import { fetchStudyJournal, parseJournalPage, type JournalPage } from './journalApi'

const validPage: JournalPage = {
  timezone: 'America/Sao_Paulo',
  days: 30,
  kind: 'all',
  items: [
    {
      id: 'mission:10',
      kind: 'mission',
      occurred_at: '2026-12-06T15:00:00Z',
      civil_date: '2026-12-06',
      title: 'Revisar SQL',
      subtitle: 'diaria',
      xp_delta: 40,
      metadata: {
        mission_id: 10,
        mission_type: 'diaria',
        difficulty: 2,
        extra: null,
      },
    },
    {
      id: 'focus:20',
      kind: 'focus',
      occurred_at: '2026-12-06T14:00:00Z',
      civil_date: '2026-12-06',
      title: 'Revisar SQL',
      subtitle: null,
      xp_delta: null,
      metadata: {
        mission_id: 10,
        duration_seconds: 900,
      },
    },
  ],
  next_cursor: 'Y3Vyc29y',
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('journalApi', () => {
  it('busca pagina padrao e pagina com filtros e cursor', async () => {
    const fetchMock = routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () => Response.json(validPage),
      'GET /api/progress/journal?kind=focus&days=7&limit=10&cursor=abc': () =>
        Response.json({ ...validPage, days: 7, kind: 'focus', next_cursor: null }),
    })

    const first = await fetchStudyJournal()
    expect(first).toEqual(validPage)

    const filtered = await fetchStudyJournal({
      kind: 'focus',
      days: 7,
      limit: 10,
      cursor: 'abc',
    })
    expect(filtered.days).toBe(7)
    expect(filtered.kind).toBe('focus')
    expect(filtered.next_cursor).toBeNull()

    expect(
      requestsTo(fetchMock, 'GET /api/progress/journal?kind=all&days=30&limit=20'),
    ).toHaveLength(1)
    expect(
      requestsTo(fetchMock, 'GET /api/progress/journal?kind=focus&days=7&limit=10&cursor=abc'),
    ).toHaveLength(1)
  })

  it.each<unknown>([
    null,
    [],
    { ...validPage, timezone: '' },
    { ...validPage, days: 14 },
    { ...validPage, kind: 'unknown' },
    { ...validPage, items: 'not-an-array' },
    { ...validPage, next_cursor: '' },
    { ...validPage, next_cursor: 123 },
    { ...validPage, items: [null] },
    { ...validPage, items: [{ ...validPage.items[0], id: '' }] },
    { ...validPage, items: [{ ...validPage.items[0], kind: 'other' }] },
    { ...validPage, items: [{ ...validPage.items[0], occurred_at: 'not-a-date' }] },
    { ...validPage, items: [{ ...validPage.items[0], civil_date: '06/12/2026' }] },
    { ...validPage, items: [{ ...validPage.items[0], title: '  ' }] },
    { ...validPage, items: [{ ...validPage.items[0], subtitle: 42 }] },
    { ...validPage, items: [{ ...validPage.items[0], xp_delta: 1.5 }] },
    { ...validPage, items: [{ ...validPage.items[0], xp_delta: '20' }] },
    { ...validPage, items: [{ ...validPage.items[0], metadata: null }] },
    { ...validPage, items: [{ ...validPage.items[0], metadata: [] }] },
    { ...validPage, items: [{ ...validPage.items[0], metadata: { bad: true } }] },
    {
      ...validPage,
      items: [{ ...validPage.items[0], metadata: { bad: Number.POSITIVE_INFINITY } }],
    },
  ])('rejeita payload invalido com ApiError kind=format', (badPayload) => {
    expect(() => parseJournalPage(badPayload)).toThrowError(ApiError)
    try {
      parseJournalPage(badPayload)
    } catch (err) {
      expect(err).toMatchObject({ kind: 'format', status: 200 })
    }
  })
})
