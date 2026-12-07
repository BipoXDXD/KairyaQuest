import { act, renderHook, waitFor } from '@testing-library/react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { setSessionContext } from '../../shared/api/sessionContext'
import { openLocalDatabase } from '../../shared/storage/localDatabase'
import { saveSnapshot } from '../../shared/storage/snapshotCache'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import { pendingUntilAborted, routeFetch } from '../../test/fetchRoutes'
import { useSubjects } from './index'

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const sampleSubject = {
  id: 1,
  title: 'Cálculo I',
  description: '',
  mastery_state: 'not_started' as const,
  prerequisites: [],
  blocked_by: [],
  is_unlocked: true,
  depth: 0,
  linked_missions_count: 0,
  linked_decks_count: 0,
  links: [],
  created_at: '2026-12-07T10:00:00Z',
  updated_at: '2026-12-07T10:00:00Z',
}

beforeEach(() => {
  setSessionContext({ scope, csrfToken: 'csrf-hook' })
})

afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('features/subjects/useSubjects', () => {
  it('mapeia erros de mutação, offline, readOnly, activity e recuperação de carga', async () => {
    let subjectsPayload = [sampleSubject]
    let mutationStatus = 409
    let mutationCode: string | null = 'ciclo_de_prerequisitos'
    let throwUnexpected = false

    routeFetch({
      'GET /api/subjects': () => Response.json(subjectsPayload),
      'GET /api/missions': () => Response.error(),
      'GET /api/flashcards/decks?limit=100': () => Response.error(),
      'POST /api/subjects': () => {
        if (throwUnexpected) return Promise.reject(new Error('boom'))
        return Response.json({ detail: 'erro', code: mutationCode }, { status: mutationStatus })
      },
      'PUT /api/subjects/1/prerequisites': () =>
        Response.json({ detail: 'ciclo', code: mutationCode }, { status: mutationStatus }),
      'PATCH /api/subjects/1': () =>
        Response.json({ detail: 'pendente', code: mutationCode }, { status: mutationStatus }),
      'POST /api/subjects/1/links': () =>
        Response.json({ detail: 'dup', code: mutationCode }, { status: mutationStatus }),
      'DELETE /api/subjects/1': () =>
        Response.json({ detail: '404', code: mutationCode }, { status: mutationStatus }),
      'DELETE /api/subjects/1/links/2': () =>
        Response.json({ id: 2, subject_id: 1, deleted: true }),
    })

    let snap: ActivitySnapshot = { revision: 0, busy: false, frozen: false }
    const listeners = new Set<() => void>()
    const tryStart = vi.fn<() => (() => void) | null>(() => () => undefined)
    const activity: ActivityPort = {
      getSnapshot: () => snap,
      subscribe: (cb) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      tryStart,
      tryFreeze: () => null,
    }

    const { result, rerender } = renderHook(
      ({ readOnly }: { readOnly: boolean }) => useSubjects({ scope, activity, readOnly }),
      { initialProps: { readOnly: false } },
    )

    await waitFor(() => expect(result.current.state.status).toBe('loaded'))
    expect(result.current.missions).toEqual([])
    expect(result.current.decks).toEqual([])

    // Cada código de erro mapeado
    await act(async () => {
      expect(await result.current.setPrerequisites(1, [2])).toBe(false)
    })
    expect(result.current.mutationErrorKey).toBe('subjects.error.cycle')

    mutationCode = 'prerequisito_pendente'
    await act(async () => {
      expect(await result.current.setMasteryState(1, 'mastered')).toBe(false)
    })
    expect(result.current.mutationErrorKey).toBe('subjects.error.pendingPrerequisite')

    mutationCode = 'vinculo_duplicado'
    await act(async () => {
      expect(await result.current.addLink(1, { mission_id: 1 })).toBe(false)
    })
    expect(result.current.mutationErrorKey).toBe('subjects.error.duplicateLink')

    mutationStatus = 404
    mutationCode = 'materia_nao_encontrada'
    await act(async () => {
      expect(await result.current.archiveSubject(1)).toBe(false)
    })
    expect(result.current.mutationErrorKey).toBe('subjects.error.notFound')

    mutationCode = 'codigo_desconhecido'
    await act(async () => {
      expect(await result.current.createSubject({ title: 'X' })).toBe(false)
    })
    expect(result.current.mutationErrorKey).toBe('subjects.error.unexpectedMutation')

    throwUnexpected = true
    await act(async () => {
      expect(await result.current.createSubject({ title: 'X' })).toBe(false)
    })
    expect(result.current.mutationErrorKey).toBe('subjects.error.unexpectedMutation')

    act(() => result.current.clearMutationError())
    expect(result.current.mutationErrorKey).toBeNull()

    // Sucesso removeLink e refreshOnReturn
    subjectsPayload = []
    await act(async () => {
      expect(await result.current.removeLink(1, 2)).toBe(true)
    })
    expect(result.current.state.status).toBe('empty')

    // Activity ocupado bloqueia mutação
    tryStart.mockReturnValueOnce(null)
    await act(async () => {
      expect(await result.current.updateSubject(1, { title: 'Y' })).toBe(false)
    })

    // readOnly / frozen bloqueia mutação
    rerender({ readOnly: true })
    await act(async () => {
      expect(await result.current.createSubject({ title: 'Z' })).toBe(false)
    })
    rerender({ readOnly: false })

    // Offline bloqueia mutação e online restaura
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(result.current.isOffline).toBe(true)
    await act(async () => {
      expect(await result.current.createSubject({ title: 'Off' })).toBe(false)
    })

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    expect(result.current.isOffline).toBe(false)

    // Foco da janela recarrega
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(result.current.state.status).toBe('empty'))

    // Frozen pela ActivityPort
    snap = { revision: 1, busy: false, frozen: true }
    act(() => {
      for (const listener of listeners) listener()
    })
    expect(result.current.frozen).toBe(true)
  })

  it('trata erro de carregamento, resposta obsoleta e aborto na desmontagem', async () => {
    let resolveFirst!: (res: Response) => void
    let callCount = 0
    routeFetch({
      'GET /api/subjects': (init) => {
        callCount += 1
        if (callCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirst = resolve
          })
        }
        if (callCount === 2) {
          return Promise.reject(new ApiError('falha', 500, null))
        }
        return pendingUntilAborted(init, callCount)
      },
      'GET /api/missions': () => Response.json([]),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
    })

    const { result, unmount } = renderHook(() => useSubjects({ scope }))
    await waitFor(() => expect(callCount).toBe(1))

    // Dispara segundo refresh que falha enquanto o primeiro ainda não resolveu
    await act(async () => {
      await result.current.refresh()
    })
    expect(result.current.state.status).toBe('error')

    // Primeiro resolve tarde (já abortado) e é ignorado
    await act(async () => {
      resolveFirst(Response.json([sampleSubject]))
    })
    expect(result.current.state.status).toBe('error')

    // Terceiro refresh fica pendente e é abortado na desmontagem sem lançar
    act(() => {
      void result.current.refresh()
    })
    unmount()

    // Desmontagem imediata antes do microtask de efeito rodar também é segura
    const immediate = renderHook(() => useSubjects({ scope }))
    immediate.unmount()
    await Promise.resolve()
  })

  it('salva snapshot online e exibe snapshot offline em erro de transporte bloqueando mutações', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const db = await openLocalDatabase()
    await db.activateSession(scope)

    let fail = false
    routeFetch({
      'GET /api/subjects': () =>
        fail ? Promise.reject(new TypeError('offline')) : Response.json([sampleSubject]),
      'GET /api/missions': () => Response.json([]),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
    })

    const online = renderHook(() => useSubjects({ scope }))
    await waitFor(() => expect(online.result.current.state.status).toBe('loaded'))
    expect(online.result.current.snapshotSyncedAt).toBeNull()
    online.unmount()

    fail = true
    const offline = renderHook(() => useSubjects({ scope }))
    await waitFor(() => expect(offline.result.current.snapshotSyncedAt).not.toBeNull())
    expect(offline.result.current.state).toEqual({ status: 'loaded', subjects: [sampleSubject] })
    expect(offline.result.current.mutationsDisabled).toBe(true)
    await act(async () => {
      expect(await offline.result.current.createSubject({ title: 'Bloqueada' })).toBe(false)
    })
    offline.unmount()

    // Desmontar antes da leitura de snapshot resolver nao atualiza estado
    let resolveDelayedErr!: (r: Response) => void
    routeFetch({
      'GET /api/subjects': () =>
        new Promise<Response>((resolve) => {
          resolveDelayedErr = resolve
        }),
      'GET /api/missions': () => Response.json([]),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
    })
    const abortTest = renderHook(() => useSubjects({ scope }))
    await waitFor(() => expect(typeof resolveDelayedErr).toBe('function'))
    abortTest.unmount()
    await act(async () => {
      resolveDelayedErr(Response.json([]))
      await Promise.resolve()
    })

    // Sem scope nao grava snapshot
    routeFetch({
      'GET /api/subjects': () => Response.json([sampleSubject]),
      'GET /api/missions': () => Response.json([]),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
    })
    const withoutScope = renderHook(() => useSubjects({}))
    await waitFor(() => expect(withoutScope.result.current.state.status).toBe('loaded'))
    withoutScope.unmount()

    // Snapshot invalido é descartado e erro 500 com navigator.onLine=false cai no snapshot
    for (const invalid of ['bad', { subjects: 'x', missions: [], decks: [] }]) {
      await saveSnapshot(scope, 'subjects', invalid, '2026-12-07T12:00:00.000Z')
      routeFetch({
        'GET /api/subjects': () => Promise.reject(new TypeError('offline')),
        'GET /api/missions': () => Response.json([]),
        'GET /api/flashcards/decks?limit=100': () =>
          Response.json({ items: [], next_cursor: null, total_decks: 0 }),
      })
      const bad = renderHook(() => useSubjects({ scope }))
      await waitFor(() => expect(bad.result.current.state.status).toBe('error'))
      expect(bad.result.current.snapshotSyncedAt).toBeNull()
      bad.unmount()
    }

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await saveSnapshot(scope, 'subjects', { subjects: [sampleSubject], missions: [], decks: [] })
    routeFetch({
      'GET /api/subjects': () => Response.json({ detail: 'err' }, { status: 500 }),
      'GET /api/missions': () => Response.json([]),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
    })
    const navOff = renderHook(() => useSubjects({ scope }))
    await waitFor(() => expect(navOff.result.current.snapshotSyncedAt).not.toBeNull())
    navOff.unmount()

    // Aborto enquanto loadSnapshot esta em curso
    routeFetch({
      'GET /api/subjects': () => Promise.reject(new TypeError('offline')),
      'GET /api/missions': () => Response.json([]),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
    })
    const abortDuringIdb = renderHook(() => useSubjects({ scope }))
    await act(async () => {
      await Promise.resolve()
    })
    abortDuringIdb.unmount()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
    db.close()
  })
})
