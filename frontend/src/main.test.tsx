import { act } from 'react'
import { waitFor } from '@testing-library/react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestsTo, routeFetch } from './test/fetchRoutes'
import { stubViewport } from './test/viewport'

const mountedRoots: Array<{ unmount: () => void }> = []
vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom/client')>()
  return {
    ...actual,
    createRoot: (container: Element | DocumentFragment) => {
      const root = actual.createRoot(container)
      mountedRoots.push(root)
      return root
    },
  }
})

describe('main', () => {
  let fetchMock: ReturnType<typeof routeFetch>

  // A primeira carga do app inteiro leva segundos só para compilar. Aqui ela não gasta
  // o prazo do primeiro teste.
  beforeAll(async () => {
    await import('./App')
  })

  beforeEach(() => {
    // main.tsx monta a arvore no proprio import; sem o reset, o segundo teste
    // receberia o modulo do cache e nada seria montado de novo.
    vi.resetModules()
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    window.history.replaceState(null, '', '/headquarters')
    document.body.innerHTML = '<div id="root"></div>'
    // O `fetch` e o `matchMedia` sao stubbados ANTES do import porque main.tsx
    // monta a arvore no proprio import: a arvore passa pelo AccountGate e,
    // autenticada, busca ciclo/missoes/progresso/tutoria/idioma.
    stubViewport('desktop')
    fetchMock = routeFetch({
      'GET /api/me': () =>
        Response.json({
          display_name: 'Aventureira',
          locale: 'pt-BR',
          account_id: '11111111-1111-4111-8111-111111111111',
          session_id: '22222222-2222-4222-8222-222222222222',
          email: 'aventureira@example.com',
          email_verified: true,
          offline_until: '2035-01-01T00:00:00Z',
        }),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-main-test' }),
      'GET /api/cycle': () =>
        Response.json({
          today: '2026-09-23',
          mission: null,
          streak: 0,
          days_to_milestone: 7,
          special: null,
          late_daily: null,
        }),
      'GET /api/missions': () => Response.json([]),
      'GET /api/progress': () =>
        Response.json({
          xp_total: 0,
          level: 1,
          level_floor_xp: 0,
          next_level_xp: 100,
          achievements: [],
        }),
      'GET /api/progress/summary': () =>
        Response.json({
          focus_seconds_7d: 0,
          focus_seconds_30d: 0,
          missions_completed_7d: 0,
          missions_completed_30d: 0,
          streak: 0,
          flashcards_due: 0,
          flashcards_reviewed_7d: 0,
          flashcards_retention_rate: null,
        }),
      'GET /api/progress/cosmetics': () =>
        Response.json({
          equipped_title_code: null,
          equipped_emblem_code: null,
          titles: [],
          emblems: [],
          updated_at: null,
        }),
      'GET /api/tutoring/check-in': () =>
        Response.json({
          status: 'clear',
          intensity: 'balanced',
          civil_date: '2026-09-23',
          reason_codes: [],
          pending_daily: false,
          overdue_missions_count: 0,
          upcoming_missions_count: 0,
          due_flashcards_count: 0,
          next_mission_id: null,
          suggested_action: null,
        }),
      'GET /api/tutoring/status': () => Response.json({ available: true }),
      'GET /api/tutoring/messages': () => Response.json([]),
    })
  })

  afterEach(() => {
    for (const root of mountedRoots.splice(0)) {
      root.unmount()
    }
    vi.unstubAllGlobals()
  })

  it('monta a aplicação dentro de #root', async () => {
    await act(async () => {
      await import('./main')
    })

    await waitFor(
      () => {
        expect(document.querySelector('#root h1')).toHaveTextContent('Quartel-General')
      },
      { timeout: 4000 },
    )
    // O AudioProvider está montado: os controles de som do menu o consomem
    // via `useAudio`, que lança fora dele.
    expect(document.querySelector('[data-testid="sound-controls"]')).not.toBeNull()
  })

  it('registra o worker real sem bloquear a montagem quando o registro falha', async () => {
    const register = vi.fn().mockRejectedValue(new Error('denied'))
    vi.stubGlobal('navigator', { language: 'pt-BR', onLine: true, serviceWorker: { register } })
    await act(async () => {
      await import('./main')
    })
    await waitFor(
      () => {
        expect(document.querySelector('#root h1')).toHaveTextContent('Quartel-General')
      },
      { timeout: 4000 },
    )
    expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js', {
      scope: '/',
      type: 'module',
      updateViaCache: 'none',
    })
  })

  it.each([
    ['I18nProvider', './shared/i18n/I18nProvider'],
    ['AudioProvider', './shared/audio/AudioProvider'],
  ])('a falha do %s mostra a tela de falha geral', async (name, path) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.doMock(path, () => ({
      [name]: () => {
        throw new Error('provedor quebrado')
      },
    }))
    try {
      await act(async () => {
        await import('./main')
      })
      expect(document.querySelector('#root [role="alert"]')).toHaveTextContent(
        'The app hit an error and stopped.',
      )
    } finally {
      vi.doUnmock(path)
      consoleError.mockRestore()
    }
  })

  it('confronta o idioma com o servidor no boot autenticado', async () => {
    await act(async () => {
      await import('./main')
    })

    await waitFor(() => {
      expect(document.querySelector('#root h1')).toHaveTextContent('Quartel-General')
      expect(requestsTo(fetchMock, 'GET /api/me')).toHaveLength(3)
    })
    // Primeiro GET e do bootstrap unico do AccountGate; em seguida, em
    // desenvolvimento com StrictMode, ServerLocaleSync monta, aborta e remonta.
    const gets = requestsTo(fetchMock, 'GET /api/me')
    expect(gets.map((init) => init.signal?.aborted)).toEqual([false, true, false])
    // O servidor devolveu o mesmo idioma: nenhuma escrita.
    expect(requestsTo(fetchMock, 'PATCH /api/me')).toHaveLength(0)
    expect(document.documentElement.lang).toBe('pt-BR')
  })
})
