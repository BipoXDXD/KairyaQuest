import { act, renderHook, waitFor } from '@testing-library/react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { loadSnapshot, saveSnapshot } from '../../shared/storage/snapshotCache'
import type { SessionScope } from '../../shared/types/account'
import { requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import { readSource } from '../../test/readSource'
import { useWeeklySummary } from './useWeeklySummary'
import { parseWeeklyProgress, type WeekChoice, type WeeklyProgress } from './weeklyApi'

const DEFAULT = 'GET /api/progress/weekly'
const CURRENT = 'GET /api/progress/weekly?week=current'
const PREVIOUS = 'GET /api/progress/weekly?week=previous'

const currentWeek = parseWeeklyProgress(
  JSON.parse(readSource('../tests/fixtures/weekly_progress.json')),
)

function week(choice: WeekChoice, focus: number): WeeklyProgress {
  return {
    ...currentWeek,
    week: choice,
    totals: { ...currentWeek.totals, focus_minutes: focus },
  }
}

const offline: Route = () => Promise.reject(new TypeError('sem rede'))

const scope: SessionScope = {
  accountId: 'acc-week',
  sessionId: 'sess-week',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

function focusOf(state: ReturnType<typeof useWeeklySummary>['state']): number | null {
  return state.status === 'loaded' ? state.summary.totals.focus_minutes : null
}

function returnToTab() {
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
}

describe('useWeeklySummary', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('a primeira carga deixa o servidor escolher, e a semana marcada é a que veio', async () => {
    const fetchMock = routeFetch({ [DEFAULT]: () => Response.json(week('previous', 10)) })
    const { result } = renderHook(() => useWeeklySummary())
    expect(result.current).toMatchObject({ state: { status: 'loading' }, week: null })

    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
    expect(result.current.week).toBe('previous')
    expect(result.current.state).toMatchObject({ savedAt: null })
    expect(requestsTo(fetchMock, DEFAULT)).toHaveLength(1)
  })

  it('trocar de semana mostra a carga e marca a escolha; repetir a mesma não pede de novo', async () => {
    const fetchMock = routeFetch({
      [DEFAULT]: () => Response.json(week('current', 10)),
      [PREVIOUS]: () => Response.json(week('previous', 20)),
    })
    const { result } = renderHook(() => useWeeklySummary())
    await waitFor(() => expect(result.current.week).toBe('current'))

    act(() => result.current.setWeek('current'))
    expect(result.current.state.status).toBe('loaded')

    act(() => result.current.setWeek('previous'))
    expect(result.current).toMatchObject({ state: { status: 'loading' }, week: 'previous' })
    await waitFor(() => expect(focusOf(result.current.state)).toBe(20))
    expect(requestsTo(fetchMock, PREVIOUS)).toHaveLength(1)
    expect(requestsTo(fetchMock, DEFAULT)).toHaveLength(1)
  })

  it.each([
    ['a resposta', () => Response.json(week('previous', 20))],
    ['a falha', () => new Response(null, { status: 500 })],
  ] as const)('duas trocas rápidas mostram só a última: %s atrasada some', async (_case, late) => {
    let answer!: (response: Response) => void
    routeFetch({
      [DEFAULT]: () => Response.json(week('current', 10)),
      // Não obedece ao `signal`: é a resposta que já estava a caminho.
      [PREVIOUS]: () =>
        new Promise((resolve) => {
          answer = resolve
        }),
      [CURRENT]: () => Response.json(week('current', 30)),
    })
    const { result } = renderHook(() => useWeeklySummary())
    await waitFor(() => expect(result.current.week).toBe('current'))

    act(() => result.current.setWeek('previous'))
    act(() => result.current.setWeek('current'))
    await waitFor(() => expect(focusOf(result.current.state)).toBe(30))
    await act(async () => answer(late()))

    expect(focusOf(result.current.state)).toBe(30)
    expect(result.current.week).toBe('current')
  })

  it('ao voltar para a aba, atualiza sem passar pela carga; uma falha mantém o que está na tela', async () => {
    const answers = [
      () => Response.json(week('previous', 10)),
      () => Response.json(week('current', 20)),
      () => new Response(null, { status: 500 }),
    ]
    const fetchMock = routeFetch({ [DEFAULT]: (_init, call) => answers[call - 1]!() })
    const seen: string[] = []
    const { result } = renderHook(() => {
      const value = useWeeklySummary()
      seen.push(value.state.status)
      return value
    })
    await waitFor(() => expect(focusOf(result.current.state)).toBe(10))
    seen.length = 0

    // Sem escolha da pessoa, a semana continua sendo a do servidor.
    returnToTab()
    await waitFor(() => expect(focusOf(result.current.state)).toBe(20))
    expect(result.current.week).toBe('current')

    returnToTab()
    await waitFor(() => expect(requestsTo(fetchMock, DEFAULT)).toHaveLength(3))
    await act(async () => undefined)
    expect(focusOf(result.current.state)).toBe(20)
    expect(new Set(seen)).toEqual(new Set(['loaded']))
  })

  it('falha sem nada na tela vira erro, e tentar de novo carrega', async () => {
    routeFetch({
      [DEFAULT]: (_init, call) =>
        call === 1 ? new Response(null, { status: 500 }) : Response.json(week('current', 10)),
    })
    const { result } = renderHook(() => useWeeklySummary())
    await waitFor(() => expect(result.current.state.status).toBe('error'))
    expect(result.current.week).toBeNull()

    act(() => result.current.reload())
    expect(result.current.state.status).toBe('loading')
    await waitFor(() => expect(focusOf(result.current.state)).toBe(10))
  })

  it('desmontar cancela o pedido', async () => {
    const fetchMock = routeFetch({ [DEFAULT]: () => new Promise(() => undefined) })
    const { unmount } = renderHook(() => useWeeklySummary())
    const [request] = requestsTo(fetchMock, DEFAULT)
    unmount()
    expect(request?.signal?.aborted).toBe(true)
    await act(async () => undefined)
  })

  describe('sem internet', () => {
    let database: LocalDatabase

    beforeEach(async () => {
      vi.stubGlobal('indexedDB', new IDBFactory())
      vi.stubGlobal('IDBKeyRange', IDBKeyRange)
      database = await openLocalDatabase()
      await database.activateSession(scope)
      setSessionContext({ scope, csrfToken: 'csrf-week' })
    })

    afterEach(() => {
      setSessionContext({ scope: null, csrfToken: null })
      database.close()
    })

    it('guarda cada resposta na chave da semana que veio', async () => {
      routeFetch({ [DEFAULT]: () => Response.json(week('previous', 10)) })
      const { result } = renderHook(() => useWeeklySummary(scope))
      await waitFor(() => expect(result.current.state.status).toBe('loaded'))

      await waitFor(async () =>
        expect((await loadSnapshot(scope, 'week-previous', parseWeeklyProgress))?.payload).toEqual(
          week('previous', 10),
        ),
      )
      expect(await loadSnapshot(scope, 'week-current', parseWeeklyProgress)).toBeNull()
    })

    it.each([
      ['a semana passada', '2026-12-11T09:00:00.000Z', '2026-12-11T10:00:00.000Z', 'previous'],
      ['esta semana', '2026-12-11T11:00:00.000Z', '2026-12-11T10:00:00.000Z', 'current'],
    ] as const)(
      'sem escolha, mostra a cópia salva por último: %s',
      async (_case, currentAt, previousAt, expected) => {
        await saveSnapshot(scope, 'week-current', week('current', 1), currentAt)
        await saveSnapshot(scope, 'week-previous', week('previous', 2), previousAt)
        routeFetch({ [DEFAULT]: offline })

        const { result } = renderHook(() => useWeeklySummary(scope))

        await waitFor(() => expect(result.current.week).toBe(expected))
        expect(result.current.state).toEqual({
          status: 'loaded',
          summary: week(expected, expected === 'current' ? 1 : 2),
          savedAt: expected === 'current' ? currentAt : previousAt,
        })
      },
    )

    it('com escolha, mostra a cópia dela; sem cópia dela, erro', async () => {
      await saveSnapshot(scope, 'week-current', week('current', 1), '2026-12-11T09:00:00.000Z')
      routeFetch({ [DEFAULT]: offline, [CURRENT]: offline, [PREVIOUS]: offline })
      const { result } = renderHook(() => useWeeklySummary(scope))
      await waitFor(() => expect(focusOf(result.current.state)).toBe(1))

      act(() => result.current.setWeek('previous'))
      await waitFor(() => expect(result.current.state.status).toBe('error'))
      expect(result.current.week).toBe('previous')

      act(() => result.current.setWeek('current'))
      await waitFor(() => expect(focusOf(result.current.state)).toBe(1))
    })

    it('cópia fora do contrato não aparece', async () => {
      await saveSnapshot(scope, 'week-current', { week: 'current' })
      routeFetch({ [DEFAULT]: offline })
      const { result } = renderHook(() => useWeeklySummary(scope))
      await waitFor(() => expect(result.current.state.status).toBe('error'))
    })

    it('a cópia que chega depois da troca de semana é descartada', async () => {
      await saveSnapshot(scope, 'week-current', week('current', 1))
      const cache = await import('../../shared/storage/snapshotCache')
      let release!: () => void
      vi.spyOn(cache, 'loadSnapshot').mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ payload: week('current', 1), syncedAt: '' } as never)
          }),
      )
      routeFetch({
        [DEFAULT]: offline,
        [PREVIOUS]: () => Response.json(week('previous', 20)),
      })
      const { result } = renderHook(() => useWeeklySummary(scope))
      await waitFor(() => expect(cache.loadSnapshot).toHaveBeenCalled())

      act(() => result.current.setWeek('previous'))
      await waitFor(() => expect(focusOf(result.current.state)).toBe(20))
      await act(async () => release())
      expect(focusOf(result.current.state)).toBe(20)
    })

    it('erro do servidor não usa a cópia', async () => {
      await saveSnapshot(scope, 'week-current', week('current', 1))
      routeFetch({ [DEFAULT]: () => new Response(null, { status: 500 }) })
      const { result } = renderHook(() => useWeeklySummary(scope))
      await waitFor(() => expect(result.current.state.status).toBe('error'))
    })

    it('a conexão que volta troca a cópia pelo dado do servidor, sem aviso de salvo', async () => {
      await saveSnapshot(scope, 'week-current', week('current', 1))
      routeFetch({
        [DEFAULT]: (init, call) =>
          call === 1 ? offline(init, call) : Response.json(week('current', 5)),
      })
      const { result } = renderHook(() => useWeeklySummary(scope))
      await waitFor(() => expect(focusOf(result.current.state)).toBe(1))

      returnToTab()
      await waitFor(() => expect(focusOf(result.current.state)).toBe(5))
      expect(result.current.state).toMatchObject({ savedAt: null })
    })
  })
})
