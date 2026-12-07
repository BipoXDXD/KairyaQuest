import { act, renderHook, waitFor } from '@testing-library/react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import { openLocalDatabase } from '../../shared/storage/localDatabase'
import { saveSnapshot } from '../../shared/storage/snapshotCache'
import type { SessionScope } from '../../shared/types/account'
import { pendingUntilAborted, requestsTo, routeFetch } from '../../test/fetchRoutes'
import type { JournalEntry, JournalPage } from './journalApi'
import { useStudyJournal } from './useStudyJournal'

function makeEntry(id: string, kind: JournalEntry['kind'] = 'mission'): JournalEntry {
  return {
    id,
    kind,
    occurred_at: '2026-12-06T15:00:00Z',
    civil_date: '2026-12-06',
    title: `Entrada ${id}`,
    subtitle: null,
    xp_delta: kind === 'mission' ? 20 : null,
    metadata: {},
  }
}

function makePage(
  items: JournalEntry[],
  nextCursor: string | null = null,
  overrides: Partial<JournalPage> = {},
): JournalPage {
  return {
    timezone: 'America/Sao_Paulo',
    days: 30,
    kind: 'all',
    items,
    next_cursor: nextCursor,
    ...overrides,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useStudyJournal', () => {
  it('carrega pagina inicial, troca filtros/janelas, ignora no-ops e faz reload', async () => {
    let all30Calls = 0
    const fetchMock = routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () => {
        all30Calls++
        if (all30Calls === 1) {
          return Response.json(makePage([makeEntry('mission:1')], 'c1'))
        }
        return Response.json(makePage([]))
      },
      'GET /api/progress/journal?kind=focus&days=30&limit=20': () =>
        Response.json(makePage([makeEntry('focus:2', 'focus')], null, { kind: 'focus' })),
      'GET /api/progress/journal?kind=focus&days=90&limit=20': () =>
        Response.json(makePage([makeEntry('focus:3', 'focus')], null, { kind: 'focus', days: 90 })),
    })

    const { result } = renderHook(() => useStudyJournal())
    expect(result.current.state.status).toBe('loading')
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))

    // No-ops nao disparam nova requisicao
    act(() => {
      result.current.setKind('all')
      result.current.setDays(30)
    })
    expect(
      requestsTo(fetchMock, 'GET /api/progress/journal?kind=all&days=30&limit=20'),
    ).toHaveLength(1)

    // Troca categoria para focus
    act(() => {
      result.current.setKind('focus')
    })
    expect(result.current.state.status).toBe('loading')
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
    expect(result.current.kind).toBe('focus')

    // Troca janela para 90d
    act(() => {
      result.current.setDays(90)
    })
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
    expect(result.current.days).toBe(90)

    // Volta para all + 30d que retorna empty e faz reload
    act(() => {
      result.current.setKind('all')
      result.current.setDays(30)
    })
    await waitFor(() => expect(result.current.state.status).toBe('empty'))

    act(() => {
      result.current.reload()
    })
    await waitFor(() => expect(result.current.state.status).toBe('empty'))
    expect(
      requestsTo(fetchMock, 'GET /api/progress/journal?kind=all&days=30&limit=20'),
    ).toHaveLength(3)
  })

  it('suporta loadMore com deduplicacao, guardas de estado e falha inline', async () => {
    let page2Call = 0
    let resolveSlowMore!: (res: Response) => void
    const fetchMock = routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () =>
        Response.json(makePage([makeEntry('mission:1'), makeEntry('mission:2')], 'cursor-2')),
      'GET /api/progress/journal?kind=all&days=30&limit=20&cursor=cursor-2': () => {
        page2Call++
        if (page2Call === 1) {
          return Response.json({ detail: 'fail' }, { status: 500 })
        }
        if (page2Call === 2) {
          return new Promise<Response>((resolve) => {
            resolveSlowMore = resolve
          })
        }
        return Response.json(makePage([makeEntry('mission:2'), makeEntry('mission:3')], null))
      },
      'GET /api/progress/journal?kind=mission&days=30&limit=20': () =>
        Response.json(makePage([makeEntry('mission:9')], null, { kind: 'mission' })),
    })

    const { result } = renderHook(() => useStudyJournal())
    // loadMore durante loading e no-op
    act(() => {
      result.current.loadMore()
    })

    await waitFor(() => expect(result.current.state.status).toBe('loaded'))

    // Primeira tentativa de loadMore falha preservando itens
    act(() => {
      result.current.loadMore()
    })
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
      if (result.current.state.status === 'loaded') {
        expect(result.current.state.loadMoreFailure).not.toBeNull()
        expect(result.current.state.items).toHaveLength(2)
      }
    })

    // Segunda tentativa fica em voo; chamada duplicada de loadMore e ignorada
    act(() => {
      result.current.loadMore()
    })
    act(() => {
      result.current.loadMore()
    })
    expect(
      requestsTo(fetchMock, 'GET /api/progress/journal?kind=all&days=30&limit=20&cursor=cursor-2'),
    ).toHaveLength(2)

    // Trocar de categoria aborta o loadMore pendente e resposta velha e ignorada
    act(() => {
      result.current.setKind('mission')
    })
    await act(async () => {
      resolveSlowMore(Response.json(makePage([makeEntry('mission:old')], null)))
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
      if (result.current.state.status === 'loaded') {
        expect(result.current.state.items.map((i) => i.id)).toEqual(['mission:9'])
      }
    })

    // loadMore quando nextCursor === null e no-op
    act(() => {
      result.current.loadMore()
    })
  })

  it('deduplica itens no loadMore e ignora resposta atrasada se refresh ocorrer durante loadMore', async () => {
    let resolveMore!: (res: Response) => void
    let callInitial = 0
    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () => {
        callInitial++
        if (callInitial === 1) {
          return Response.json(makePage([makeEntry('mission:1')], 'cursor-2'))
        }
        return Response.json(makePage([makeEntry('mission:10')], 'cursor-3'))
      },
      'GET /api/progress/journal?kind=all&days=30&limit=20&cursor=cursor-2': () =>
        Response.json(makePage([makeEntry('mission:1'), makeEntry('mission:2')], null)),
      'GET /api/progress/journal?kind=all&days=30&limit=20&cursor=cursor-3': () =>
        new Promise<Response>((resolve) => {
          resolveMore = resolve
        }),
    })

    const { result } = renderHook(() => useStudyJournal())
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))

    act(() => {
      result.current.loadMore()
    })
    await waitFor(() => {
      if (result.current.state.status === 'loaded') {
        expect(result.current.state.nextCursor).toBeNull()
        expect(result.current.state.items.map((i) => i.id)).toEqual(['mission:1', 'mission:2'])
      } else {
        throw new Error('expected loaded')
      }
    })

    // Refresh traz cursor-3; inicia loadMore que e superado por outro refresh
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => {
      if (result.current.state.status === 'loaded') {
        expect(result.current.state.nextCursor).toBe('cursor-3')
      } else {
        throw new Error('expected loaded')
      }
    })
    act(() => {
      result.current.loadMore()
    })
    act(() => {
      result.current.refresh()
    })
    await act(async () => {
      resolveMore(Response.json(makePage([makeEntry('mission:stale')], null)))
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
  })

  it('trata erro inicial, refresh silencioso, stale e descarte de respostas obsoletas', async () => {
    let call = 0
    let resolveSlow!: (res: Response) => void
    let resolveRefresh!: (res: Response) => void
    let rejectLoadingRefresh!: (err: Error) => void
    let rejectStaleRefresh!: (err: Error) => void

    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': (init) => {
        call++
        if (call === 1) return Response.json({ detail: 'down' }, { status: 503 })
        if (call === 2) return Response.json({ detail: 'err' }, { status: 500 })
        if (call === 3) {
          return new Promise<Response>((resolve) => {
            resolveSlow = resolve
          })
        }
        if (call === 4) return Response.json(makePage([makeEntry('mission:1')]))
        if (call === 5) return Response.json({ detail: 'err' }, { status: 500 })
        if (call === 6) return pendingUntilAborted(init, call)
        if (call === 7) {
          return new Promise<Response>((_res, rej) => {
            rejectLoadingRefresh = rej
          })
        }
        if (call === 8) {
          return new Promise<Response>((res) => {
            resolveRefresh = res
          })
        }
        if (call === 9) return Response.json(makePage([]))
        return new Promise<Response>((_res, rej) => {
          rejectStaleRefresh = rej
        })
      },
      'GET /api/progress/journal?kind=all&days=7&limit=20': () =>
        Response.json(makePage([makeEntry('mission:7')], null, { days: 7 })),
    })

    const { result, unmount } = renderHook(() => useStudyJournal())
    await waitFor(() => expect(result.current.state.status).toBe('error'))

    // Refresh em estado de erro nao sobrescreve
    act(() => {
      result.current.refresh()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.state.status).toBe('error')

    // Reload lento vencido por refresh
    act(() => {
      result.current.reload()
    })
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
    await act(async () => {
      resolveSlow(Response.json(makePage([])))
      await Promise.resolve()
    })
    expect(result.current.state.status).toBe('loaded')

    // Refresh que falha marca refreshFailed mantendo dados
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => {
      expect(result.current.state).toMatchObject({ status: 'loaded', refreshFailed: true })
    })

    // Novo reload fica em loading; refresh falha durante loading -> error
    act(() => {
      result.current.reload()
    })
    act(() => {
      result.current.refresh()
    })
    await act(async () => {
      rejectLoadingRefresh(new Error('net'))
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.state.status).toBe('error'))

    // Refresh lento vencido por outro refresh
    act(() => {
      result.current.refresh()
    })
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => expect(result.current.state.status).toBe('empty'))
    await act(async () => {
      resolveRefresh(Response.json(makePage([makeEntry('mission:old')])))
      await Promise.resolve()
    })
    expect(result.current.state.status).toBe('empty')

    // Refresh falha apos troca de janela -> erro descartado
    act(() => {
      result.current.refresh()
    })
    act(() => {
      result.current.setDays(7)
    })
    await act(async () => {
      rejectStaleRefresh(new Error('stale'))
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
    unmount()
  })

  it('descarta rejeicao de loadMore quando abortado por troca de filtro', async () => {
    let rejectLoadMore!: (err: Error) => void
    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () =>
        Response.json(makePage([makeEntry('mission:1')], 'c-abort')),
      'GET /api/progress/journal?kind=all&days=30&limit=20&cursor=c-abort': () =>
        new Promise<Response>((_res, rej) => {
          rejectLoadMore = rej
        }),
      'GET /api/progress/journal?kind=focus&days=30&limit=20': () =>
        Response.json(makePage([makeEntry('focus:1', 'focus')], null, { kind: 'focus' })),
    })

    const { result } = renderHook(() => useStudyJournal())
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))

    act(() => {
      result.current.loadMore()
    })
    act(() => {
      result.current.setKind('focus')
    })
    await act(async () => {
      rejectLoadMore(new Error('aborted loadMore'))
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
    if (result.current.state.status === 'loaded') {
      expect(result.current.state.items.map((i) => i.id)).toEqual(['focus:1'])
    }
  })

  it('salva snapshot da primeira pagina sem filtros com scope e carrega offline em erro de rede', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const scope: SessionScope = {
      accountId: 'acc-journal-1',
      sessionId: 'sess-journal-1',
      epoch: 1,
      offlineUntil: '2035-01-01T00:00:00Z',
    }
    const db = await openLocalDatabase()
    await db.activateSession(scope)
    setSessionContext({ scope, csrfToken: 'csrf-journal' })

    let fail = false
    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () =>
        fail
          ? Promise.reject(new TypeError('offline'))
          : Response.json(makePage([makeEntry('mission:offline-1')], 'cursor-next')),
      'GET /api/progress/journal?kind=focus&days=30&limit=20': () =>
        Promise.reject(new TypeError('offline')),
    })

    const online = renderHook(() => useStudyJournal('all', 30, scope))
    await waitFor(() => expect(online.result.current.state.status).toBe('loaded'))
    expect(online.result.current.snapshotSyncedAt).toBeNull()

    // refresh() online tambem atualiza snapshot; refresh() offline cai no snapshot
    act(() => {
      online.result.current.refresh()
    })
    await waitFor(() => expect(online.result.current.state.status).toBe('loaded'))

    fail = true
    act(() => {
      online.result.current.refresh()
    })
    await waitFor(() => expect(online.result.current.snapshotSyncedAt).not.toBeNull())

    // Filtro nao usa snapshot sem filtros
    act(() => {
      online.result.current.setKind('focus')
    })
    await waitFor(() => expect(online.result.current.state.status).toBe('error'))
    expect(online.result.current.snapshotSyncedAt).toBeNull()
    online.unmount()

    // Montagem inicial offline cai no snapshot salvo
    const offline = renderHook(() => useStudyJournal('all', 30, scope))
    await waitFor(() => expect(offline.result.current.snapshotSyncedAt).not.toBeNull())
    expect(offline.result.current.state).toMatchObject({
      status: 'loaded',
      items: [makeEntry('mission:offline-1')],
      nextCursor: 'cursor-next',
    })

    // refresh() offline superado por setKind durante loadSnapshot
    let rejectRefreshOffline!: (err: Error) => void
    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () =>
        new Promise<Response>((_res, rej) => {
          rejectRefreshOffline = rej
        }),
      'GET /api/progress/journal?kind=focus&days=30&limit=20': () =>
        Promise.reject(new TypeError('offline')),
    })
    act(() => {
      offline.result.current.refresh()
    })
    await act(async () => {
      rejectRefreshOffline(new TypeError('offline'))
      await Promise.resolve()
    })
    act(() => {
      offline.result.current.setKind('focus')
    })
    await waitFor(() => expect(offline.result.current.state.status).toBe('error'))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15))
    })
    offline.unmount()

    // Erro HTTP 500 nao usa snapshot; snapshot invalido e descartado
    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () =>
        Response.json({ detail: 'err' }, { status: 500 }),
    })
    const httpErr = renderHook(() => useStudyJournal('all', 30, scope))
    await waitFor(() => expect(httpErr.result.current.state.status).toBe('error'))
    expect(httpErr.result.current.snapshotSyncedAt).toBeNull()
    httpErr.unmount()

    for (const invalid of ['bad', { timezone: 123, days: 30, kind: 'all', items: [] }]) {
      await saveSnapshot(scope, 'journal', invalid, '2026-12-07T12:00:00.000Z')
      routeFetch({
        'GET /api/progress/journal?kind=all&days=30&limit=20': () =>
          Promise.reject(new TypeError('offline')),
      })
      const bad = renderHook(() => useStudyJournal('all', 30, scope))
      await waitFor(() => expect(bad.result.current.state.status).toBe('error'))
      expect(bad.result.current.snapshotSyncedAt).toBeNull()
      act(() => {
        bad.result.current.refresh()
      })
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15))
      })
      expect(bad.result.current.snapshotSyncedAt).toBeNull()
      bad.unmount()
    }

    // navigator.onLine=false com erro HTTP 500 + next_cursor=null no snapshot
    await saveSnapshot(scope, 'journal', makePage([], null), '2026-12-07T12:00:00.000Z')
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () =>
        Response.json({ detail: 'err' }, { status: 500 }),
    })
    const navOffline = renderHook(() => useStudyJournal('all', 30, scope))
    await waitFor(() => expect(navOffline.result.current.snapshotSyncedAt).not.toBeNull())
    expect(navOffline.result.current.state.status).toBe('empty')
    navOffline.unmount()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)

    // Desmontagem durante loadSnapshot no useEffect
    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () =>
        Promise.reject(new TypeError('offline')),
    })
    const unmountDuringIdb = renderHook(() => useStudyJournal('all', 30, scope))
    await act(async () => {
      await Promise.resolve()
    })
    unmountDuringIdb.unmount()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })

    // Desmontagem/abort antes do fetch resolver e ignorada
    let resolveDelayed!: (res: Response) => void
    routeFetch({
      'GET /api/progress/journal?kind=all&days=30&limit=20': () =>
        new Promise<Response>((res) => {
          resolveDelayed = res
        }),
    })
    const lateAbort = renderHook(() => useStudyJournal('all', 30, scope))
    await waitFor(() => expect(typeof resolveDelayed).toBe('function'))
    lateAbort.unmount()
    await act(async () => {
      resolveDelayed(Response.json(makePage([])))
      await Promise.resolve()
    })

    setSessionContext({ scope: null, csrfToken: null })
    db.close()
  })
})
