import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionStore } from '../features/auth'
import { recordReview, saveDownload } from '../features/flashcards'
import { setSessionContext } from '../shared/api/sessionContext'
import { DRAFT_TTL_MS } from '../shared/storage/codecs'
import { saveDraft } from '../shared/storage/draftRepository'
import { openLocalDatabase } from '../shared/storage/localDatabase'
import { registerLocalWriteFlusher } from '../shared/storage/localSessionBridge'
import {
  CAMPAIGNS_HEADING_ID,
  DRAFTS_HEADING_ID,
  FLASHCARDS_HEADING_ID,
  HEADQUARTERS_HEADING_ID,
  JOURNAL_HEADING_ID,
  SESSIONS_HEADING_ID,
  SUBJECTS_HEADING_ID,
} from '../pages/headings'
import type { MeRead, SessionScope } from '../shared/types/account'
import { requestsTo, routeFetch, type Route } from '../test/fetchRoutes'
import { renderWithI18n } from '../test/i18n'
import { ANSWERING, COMPLETION, GRADING, OPTIONS } from '../test/quizServer'
import { readSource } from '../test/readSource'
import { stubViewport } from '../test/viewport'
import { AppShell } from './AppShell'
import { APP_PATHS } from './routes'

const scopeA: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const accountA: MeRead = {
  display_name: 'Ana',
  locale: 'pt-BR',
  account_id: scopeA.accountId,
  session_id: scopeA.sessionId,
  email: 'ana@example.com',
  email_verified: true,
  offline_until: '2035-01-01T00:00:00Z',
}

function stubPrivateApis(overrides: Record<string, Route> = {}) {
  return routeFetch({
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
        xp_total: 10,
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
    'GET /api/subjects': () => Response.json([]),
    'GET /api/progress/journal?kind=all&days=30&limit=20': () =>
      Response.json({
        timezone: 'America/Sao_Paulo',
        days: 30,
        kind: 'all',
        items: [],
        next_cursor: null,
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
    'GET /api/plans/current': () => Response.json({ plan: null, streak: 0, days_to_milestone: 7 }),
    'GET /api/flashcards/decks': () => Response.json({ items: [], next_cursor: null }),
    'GET /api/auth/sessions': () => Response.json({ sessions: [] }),
    'GET /api/me/preferences': () =>
      Response.json({
        intensity: 'balanced',
        reminders_paused: false,
        quiet_start_hour: null,
        quiet_end_hour: null,
        is_quiet_now: false,
        updated_at: null,
      }),
    'GET /api/progress/weekly': () =>
      Response.json(JSON.parse(readSource('../tests/fixtures/weekly_progress.json'))),
    ...overrides,
  })
}

beforeEach(async () => {
  stubViewport('desktop')
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const db = await openLocalDatabase()
  await db.activateSession(scopeA)
  setSessionContext({ scope: scopeA, csrfToken: 'csrf-a' })
  window.history.replaceState(null, '', APP_PATHS.headquarters)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const MISSION_41 = {
  id: 41,
  instructions: 'Derivadas',
  completion_criterion: 'Critério',
  difficulty: 2,
  estimated_minutes: 25,
  mission_type: 'avulsa',
  day: null,
  deadline: '2035-09-25T21:00:00-03:00',
  state: 'pendente',
  availability: 'disponivel',
  started_at: null,
  completed_at: null,
  xp: 50,
  actual_duration_minutes: null,
  verification: null,
  evidence: null,
  evaluation: null,
  reschedules: [],
}

describe('AppShell', () => {
  it('mantem QG montado/oculto ao navegar para Flashcards e Rascunhos, sem foco no QG oculto, preservando chat/rascunho', async () => {
    stubPrivateApis()
    const store = new SessionStore()
    renderWithI18n(
      <AppShell
        scope={scopeA}
        account={accountA}
        offlineReady={false}
        store={store}
        workerRegistration={{ status: 'unsupported' }}
      />,
    )

    const hq = await screen.findByTestId('headquarters')
    expect(hq).toBeVisible()
    expect(screen.queryByTestId('offline-status-banner')).toBeNull()
    const input = await screen.findByTestId('tutor-input')
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    fireEvent.change(input, { target: { value: 'rascunho continuo' } })

    // Vai para Flashcards via link real no SideNav e move foco apos carregar chunk lazy
    fireEvent.click(screen.getByTestId('nav-flashcards'))
    expect(await screen.findByTestId('flashcards')).toBeVisible()
    await waitFor(() => expect(document.getElementById(FLASHCARDS_HEADING_ID)).toHaveFocus())
    expect(window.location.pathname).toBe(APP_PATHS.flashcards)
    expect(hq).toHaveAttribute('hidden')
    expect(screen.getByTestId('tutor-input')).toHaveValue('rascunho continuo')
    // Apenas 1 main e 1 tutor-panel
    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(screen.getAllByTestId('tutor-panel')).toHaveLength(1)

    // Vai para Rascunhos (lazy) com foco no titulo e Sessoes (onde UpdateNotice unsupported aparece) e volta ao QG
    fireEvent.click(screen.getByTestId('nav-drafts'))
    expect(await screen.findByTestId('drafts-page')).toBeVisible()
    await waitFor(() => expect(document.getElementById(DRAFTS_HEADING_ID)).toHaveFocus())

    fireEvent.click(screen.getByTestId('nav-subjects'))
    expect(await screen.findByTestId('subjects-page')).toBeVisible()
    await waitFor(() => expect(document.getElementById(SUBJECTS_HEADING_ID)).toHaveFocus())

    fireEvent.click(screen.getByTestId('nav-journal'))
    expect(await screen.findByTestId('journal-page')).toBeVisible()
    await waitFor(() => expect(document.getElementById(JOURNAL_HEADING_ID)).toHaveFocus())

    fireEvent.click(screen.getByTestId('nav-sessions'))
    expect(await screen.findByTestId('sessions-page')).toBeVisible()
    await waitFor(() => expect(document.getElementById(SESSIONS_HEADING_ID)).toHaveFocus())
    expect(screen.getByText(/A atualização do app não está disponível aqui/)).toBeVisible()

    fireEvent.click(screen.getByTestId('nav-campaigns'))
    expect(await screen.findByTestId('campaigns')).toBeVisible()
    await waitFor(() => expect(document.getElementById(CAMPAIGNS_HEADING_ID)).toHaveFocus())

    fireEvent.click(screen.getByTestId('nav-headquarters'))
    expect(hq).not.toHaveAttribute('hidden')
    expect(screen.getByTestId('tutor-input')).toHaveValue('rascunho continuo')
  })

  it('coordena UpdateNotice com ActivityPort, coloca produtores em readonly durante frozen e dispara flushers', async () => {
    stubPrivateApis()
    let pendingWrite = true
    const flushed = vi.fn(async () => {
      pendingWrite = false
    })
    const stopFlusher = registerLocalWriteFlusher(scopeA, {
      flush: flushed,
      hasPendingWrites: () => pendingWrite,
    })

    const waitingWorker = Object.assign(new EventTarget(), {
      state: 'installed' as ServiceWorkerState,
      postMessage: vi.fn((msg: { type?: string }, transfer: Transferable[]) => {
        if (msg?.type === 'KAIRYAQUEST_GET_BUILD') {
          ;(transfer[0] as MessagePort).postMessage({
            type: 'KAIRYAQUEST_BUILD',
            buildId: 'build-2',
          })
        }
      }),
    })
    const reg = Object.assign(new EventTarget(), {
      waiting: waitingWorker,
      installing: null,
    }) as unknown as ServiceWorkerRegistration
    const container = Object.assign(new EventTarget(), { controller: null })
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: container,
    })

    const store = new SessionStore()
    renderWithI18n(
      <AppShell
        scope={scopeA}
        account={accountA}
        offlineReady={true}
        store={store}
        workerRegistration={Promise.resolve({ status: 'registered', registration: reg })}
      />,
    )

    expect(await screen.findByRole('button', { name: /Atualizar/i })).toBeVisible()
    // Clique em atualizar entra em saving -> frozen bloqueia editor da Kairya
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Atualizar/i }))
    })
    await waitFor(() => expect(flushed).toHaveBeenCalled())
    expect(await screen.findByText(/Atualização em andamento/)).toBeVisible()
    await waitFor(() => expect(screen.getByTestId('tutor-input')).toHaveAttribute('readonly'))
    stopFlusher()
  })

  it('mostra NotFoundPage para rota desconhecida e permite retornar ao Quartel-General', async () => {
    stubPrivateApis()
    window.history.replaceState(null, '', '/rota-desconhecida')
    const store = new SessionStore()
    renderWithI18n(
      <AppShell scope={scopeA} account={accountA} store={store} workerRegistration={null} />,
    )

    expect(await screen.findByTestId('not-found-page')).toBeVisible()
    fireEvent.click(screen.getByRole('link', { name: 'Ir ao Quartel-General' }))
    expect(await screen.findByTestId('headquarters')).toBeVisible()
    expect(window.location.pathname).toBe(APP_PATHS.headquarters)
  })

  it(
    'exibe avisos offline e failed de worker, navega via TutorPanel e abre todos os tipos de rascunho',
    { timeout: 15_000 },
    async () => {
      routeFetch({
        'GET /api/cycle': () =>
          Response.json({
            today: '2026-09-23',
            mission: null,
            streak: 0,
            days_to_milestone: 7,
            special: null,
            late_daily: null,
          }),
        'GET /api/missions': () =>
          Response.json([
            {
              id: 21,
              instructions: 'Resolver 5 exercicios',
              completion_criterion: 'Corrigidos',
              difficulty: 2,
              estimated_minutes: 30,
              mission_type: 'avulsa',
              day: null,
              deadline: '2026-09-24T00:00:00-03:00',
              state: 'pendente',
              availability: 'disponivel',
              started_at: null,
              completed_at: null,
              xp: 50,
              actual_duration_minutes: null,
              verification: null,
              evidence: null,
              evaluation: null,
              reschedules: [],
            },
          ]),
        'GET /api/progress': () =>
          Response.json({
            xp_total: 10,
            level: 1,
            level_floor_xp: 0,
            next_level_xp: 100,
            achievements: [],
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
        'GET /api/plans/current': () =>
          Response.json({ plan: null, streak: 0, days_to_milestone: 7 }),
        'GET /api/flashcards/decks': () => Response.json({ items: [], next_cursor: null }),
        'GET /api/auth/sessions': () => Response.json({ sessions: [] }),
        'GET /api/me/preferences': () =>
          Response.json({
            intensity: 'balanced',
            reminders_paused: false,
            quiet_start_hour: null,
            quiet_end_hour: null,
            is_quiet_now: false,
            updated_at: null,
          }),
      })
      const now = new Date().toISOString()
      const expiresAt = new Date(Date.parse(now) + DRAFT_TTL_MS).toISOString()
      const rawCodec = { encode: (v: unknown) => v, decode: (v: unknown) => v }
      for (const [kind, resourceKey, payload] of [
        [
          'tutor-message',
          `${scopeA.accountId}:tutor:message`,
          { text: 'Pergunta salva', updatedAt: now },
        ],
        ['evidence', `${scopeA.accountId}:mission:21`, { text: 'Prova', updatedAt: now }],
        ['reschedule', `${scopeA.accountId}:reschedule`, { text: 'Prazo', updatedAt: now }],
        ['weekly-plan', `${scopeA.accountId}:weekly-plan:2026-09-21`, { weekStart: '2026-09-21' }],
        ['card-editor', `${scopeA.accountId}:flashcards:editor`, { front: 'F', back: 'B' }],
        ['card-suggestion', `${scopeA.accountId}:flashcards:suggestion`, { sourceText: 'Texto' }],
        [
          'create-mission',
          `${scopeA.accountId}:create-mission:${scopeA.accountId}:${String(scopeA.epoch)}`,
          {
            instructions: 'Nova',
            completionCriterion: 'Feita',
            difficulty: 2,
            estimatedMinutes: '25',
            deadlineCivil: '',
          },
        ],
      ] as const) {
        await saveDraft(
          scopeA,
          {
            kind,
            resourceKey,
            payload,
            updatedAt: now,
            expiresAt,
          },
          null,
          rawCodec,
        )
      }

      const store = new SessionStore()
      renderWithI18n(
        <AppShell
          scope={scopeA}
          account={accountA}
          offline={true}
          store={store}
          workerRegistration={Promise.resolve({ status: 'failed', reason: 'error' })}
        />,
      )

      expect(await screen.findByTestId('offline-status-banner')).toHaveTextContent(
        /Modo offline ativo/,
      )

      // Ir para Sessoes verifica UpdateNotice failed
      fireEvent.click(screen.getByTestId('nav-sessions'))
      expect(await screen.findByTestId('sessions-page')).toBeVisible()
      expect(screen.getByText(/Não foi possível verificar novas versões/)).toBeVisible()

      // Abre todos os tipos de rascunho na pagina Rascunhos (total 6)
      const expectations: Array<[RegExp, () => Promise<void>]> = [
        [
          /Abrir rascunho: Conversa com a Kairya/,
          async () => {
            expect(await screen.findByTestId('tutor-input')).toBeVisible()
          },
        ],
        [
          /Abrir rascunho: Evidência de missão/,
          async () => {
            await waitFor(() => expect(window.location.pathname).toBe(APP_PATHS.headquarters))
          },
        ],
        [
          /Abrir rascunho: Reagendamento/,
          async () => {
            await waitFor(() => expect(window.location.pathname).toBe(APP_PATHS.headquarters))
          },
        ],
        [
          /Abrir rascunho: Plano semanal/,
          async () => {
            expect(await screen.findByTestId('campaigns')).toBeVisible()
          },
        ],
        [
          /Abrir rascunho: Cartão de estudo/,
          async () => {
            expect(await screen.findByTestId('flashcards')).toBeVisible()
          },
        ],
        [
          /Abrir rascunho: Sugestão de cartões/,
          async () => {
            expect(await screen.findByTestId('flashcards')).toBeVisible()
          },
        ],
        [
          /Abrir rascunho: Nova missão manual/,
          async () => {
            await waitFor(() => expect(window.location.pathname).toBe(APP_PATHS.headquarters))
          },
        ],
      ]
      // Fecha painel da Kairya para testar abertura via rascunho tutor-message
      fireEvent.click(screen.getByTestId('tutor-panel-toggle'))
      for (const [buttonPattern, assertOpened] of expectations) {
        if (window.location.pathname !== APP_PATHS.drafts) {
          fireEvent.click(screen.getByTestId('nav-drafts'))
          expect(await screen.findByTestId('drafts-page')).toBeVisible()
        }
        const btn = await screen.findByRole('button', { name: buttonPattern })
        fireEvent.click(btn)
        await assertOpened()
      }
    },
  )

  it('ignora resolucao tardia de workerRegistration apos desmontagem', async () => {
    routeFetch({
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
          xp_total: 10,
          level: 1,
          level_floor_xp: 0,
          next_level_xp: 100,
          achievements: [],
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
    let resolveWorker!: (value: { status: 'unsupported' }) => void
    const workerPromise = new Promise<{ status: 'unsupported' }>((resolve) => {
      resolveWorker = resolve
    })
    const view = renderWithI18n(
      <AppShell
        scope={scopeA}
        account={accountA}
        store={new SessionStore()}
        workerRegistration={workerPromise}
      />,
    )
    view.unmount()
    await act(async () => {
      resolveWorker({ status: 'unsupported' })
    })
  })

  it('mostra contagem local de cartoes devidos no SideNav, atualiza ao revisar e resiste a falha de IDB', async () => {
    stubPrivateApis()
    await saveDownload(scopeA, {
      schema_version: 1,
      schedule_version: 1,
      account_id: scopeA.accountId,
      generated_at: '2026-12-04T10:00:00Z',
      deck: {
        id: 7,
        title: 'Deck Local',
        mission_id: null,
        content_version: 1,
        created_at: '2026-12-04T08:00:00Z',
        updated_at: '2026-12-04T08:00:00Z',
      },
      cards: [
        {
          id: 71,
          deck_id: 7,
          question: 'Q1',
          answer: 'A1',
          subject: 'S1',
          content_version: 1,
          review_version: 0,
          step: 0,
          due_at: '2020-01-01T00:00:00Z',
          created_at: '2020-01-01T00:00:00Z',
          last_reviewed_at: null,
        },
        {
          id: 72,
          deck_id: 7,
          question: 'Q2',
          answer: 'A2',
          subject: 'S1',
          content_version: 1,
          review_version: 0,
          step: 1,
          due_at: '2035-01-01T00:00:00Z',
          created_at: '2020-01-01T00:00:00Z',
          last_reviewed_at: '2026-01-01T00:00:00Z',
        },
      ],
    })

    const store = new SessionStore()
    const view = renderWithI18n(
      <AppShell scope={scopeA} account={accountA} store={store} workerRegistration={null} />,
    )

    expect(await screen.findByTestId('nav-flashcards-due')).toHaveTextContent('1')
    expect(screen.getByTestId('headquarters')).toBeVisible()

    // Navegar para Flashcards mantém e sincroniza contagem
    fireEvent.click(screen.getByTestId('nav-flashcards'))
    expect(await screen.findByTestId('flashcards')).toBeVisible()
    expect(screen.getByTestId('nav-flashcards-due')).toHaveTextContent('1')
    view.unmount()

    // Revisão pendente na outbox mostra banner de sincronização pendente mesmo online
    await recordReview(scopeA, 71, 'remembered', '2026-12-04T12:00:00Z')
    window.history.replaceState(null, '', APP_PATHS.headquarters)
    const pendingView = renderWithI18n(
      <AppShell scope={scopeA} account={accountA} store={store} workerRegistration={null} />,
    )
    expect(await screen.findByTestId('offline-status-banner')).toHaveTextContent(
      '1 revisão local aguardando sincronização.',
    )
    pendingView.unmount()

    // Falha ao ler IndexedDB na contagem local não quebra o shell
    const brokenIdb = {
      open: () => {
        throw new DOMException('blocked', 'SecurityError')
      },
    } as unknown as IDBFactory
    vi.stubGlobal('indexedDB', brokenIdb)
    window.history.replaceState(null, '', APP_PATHS.headquarters)
    const brokenView = renderWithI18n(
      <AppShell scope={scopeA} account={accountA} store={store} workerRegistration={null} />,
    )
    expect(await screen.findByTestId('headquarters')).toBeVisible()
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByTestId('nav-flashcards-due')).toBeNull()
    brokenView.unmount()

    // Desmontagem antes da rejeicao tardia de countLocalDueCards nao tenta atualizar estado
    const lateRejectView = renderWithI18n(
      <AppShell scope={scopeA} account={accountA} store={store} workerRegistration={null} />,
    )
    lateRejectView.unmount()
    await act(async () => {
      await Promise.resolve()
    })
  })

  it('navega para flashcards e abre painel da Kairya a partir do banner de check-in no QG', async () => {
    routeFetch({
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
          xp_total: 10,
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
          flashcards_due: 2,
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
          status: 'active',
          intensity: 'balanced',
          civil_date: '2026-09-23',
          reason_codes: ['due_flashcards'],
          pending_daily: false,
          overdue_missions_count: 0,
          upcoming_missions_count: 0,
          due_flashcards_count: 2,
          next_mission_id: null,
          suggested_action: 'review_flashcards',
        }),
      'GET /api/tutoring/status': () => Response.json({ available: true }),
      'GET /api/tutoring/messages': () => Response.json([]),
      'GET /api/flashcards/decks': () => Response.json({ items: [], next_cursor: null }),
    })
    const store = new SessionStore()
    renderWithI18n(
      <AppShell scope={scopeA} account={accountA} store={store} workerRegistration={null} />,
    )

    const banner = await screen.findByTestId('kairya-checkin-banner')
    fireEvent.click(within(banner).getByTestId('kairya-checkin-talk'))
    expect(screen.getByTestId('tutor-panel')).toBeVisible()

    fireEvent.click(within(banner).getByTestId('kairya-checkin-open-flashcards'))
    expect(await screen.findByTestId('flashcards')).toBeVisible()
  })

  it('aciona offline-sync-retry no banner para sincronizar revisões pendentes e trata erro sem quebrar', async () => {
    stubPrivateApis()
    let failSync = true
    routeFetch({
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
          xp_total: 10,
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
      'POST /api/flashcards/reviews/sync': (init) => {
        if (failSync) return Promise.reject(new TypeError('offline'))
        const body = JSON.parse(String(init?.body)) as { events: Array<{ operation_id: string }> }
        return Response.json({
          schema_version: 1,
          schedule_version: 1,
          generated_at: '2026-12-04T12:00:05Z',
          results: [
            {
              operation_id: body.events[0]!.operation_id,
              card_id: 71,
              status: 'applied',
              reason: null,
              effective_at: '2026-12-04T12:00:00Z',
              received_at: '2026-12-04T12:00:05Z',
            },
          ],
          cards: [
            {
              id: 71,
              deck_id: 7,
              question: 'Q1',
              answer: 'A1',
              subject: 'S1',
              content_version: 1,
              review_version: 1,
              step: 1,
              due_at: '2035-01-01T00:00:00Z',
              created_at: '2020-01-01T00:00:00Z',
              last_reviewed_at: '2026-12-04T12:00:00Z',
            },
          ],
        })
      },
    })

    await saveDownload(scopeA, {
      schema_version: 1,
      schedule_version: 1,
      account_id: scopeA.accountId,
      generated_at: '2026-12-04T10:00:00Z',
      deck: {
        id: 7,
        title: 'Deck Local',
        mission_id: null,
        content_version: 1,
        created_at: '2026-12-04T08:00:00Z',
        updated_at: '2026-12-04T08:00:00Z',
      },
      cards: [
        {
          id: 71,
          deck_id: 7,
          question: 'Q1',
          answer: 'A1',
          subject: 'S1',
          content_version: 1,
          review_version: 0,
          step: 0,
          due_at: '2020-01-01T00:00:00Z',
          created_at: '2020-01-01T00:00:00Z',
          last_reviewed_at: null,
        },
      ],
    })
    await recordReview(scopeA, 71, 'remembered', '2026-12-04T12:00:00Z')

    renderWithI18n(<AppShell scope={scopeA} account={accountA} store={new SessionStore()} />)
    const retryBtn = await screen.findByTestId('offline-sync-retry')
    await act(async () => {
      fireEvent.click(retryBtn)
      await Promise.resolve()
    })
    expect(screen.getByTestId('offline-status-banner')).toBeVisible()

    failSync = false
    await act(async () => {
      fireEvent.click(screen.getByTestId('offline-sync-retry'))
    })
    await waitFor(() => expect(screen.queryByTestId('offline-status-banner')).toBeNull())
  })

  it('navega de Campanhas ao QG, confirma proposta no TutorPanel e usa links entre QG e Campanhas', async () => {
    const confirmedPlanAction = {
      id: 92,
      kind: 'propose_plan',
      state: 'executada',
      payload: {
        week_start: '2026-09-21',
        mode: 'create',
        days: Array.from({ length: 7 }, () => ({
          instructions: 'Estudo',
          completion_criterion: 'Feito',
          difficulty: 2,
          estimated_minutes: 30,
        })),
        preserved_days: [],
        special_preserved: false,
        bonus: {
          instructions: 'Prova',
          completion_criterion: 'Feita',
          estimated_minutes: 45,
        },
      },
      mission_id: null,
      error_code: null,
    }
    const pendingMissionAction = {
      id: 91,
      kind: 'create_mission',
      state: 'proposta',
      payload: {
        instructions: 'Nova missão sugerida',
        completion_criterion: 'Critério',
        difficulty: 2,
        estimated_minutes: 25,
        deadline: '2026-09-25T21:00:00-03:00',
      },
      mission_id: null,
      error_code: null,
    }
    const createdMission = {
      id: 201,
      instructions: 'Nova missão sugerida',
      completion_criterion: 'Critério',
      difficulty: 2,
      estimated_minutes: 25,
      mission_type: 'avulsa',
      day: null,
      deadline: '2026-09-25T21:00:00-03:00',
      state: 'pendente',
      availability: 'disponivel',
      started_at: null,
      completed_at: null,
      xp: 50,
      actual_duration_minutes: null,
      verification: null,
      evidence: null,
      evaluation: null,
      reschedules: [],
    }

    routeFetch({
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
          xp_total: 10,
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
      'GET /api/tutoring/messages': () =>
        Response.json([
          {
            id: 1,
            role: 'tutor',
            content: 'Propostas prontas.',
            status: 'completa',
            client_message_id: null,
            reply_to_id: null,
            error_code: null,
            fallback_model: null,
            created_at: '2026-09-23T12:00:00Z',
            actions: [confirmedPlanAction, pendingMissionAction],
          },
        ]),
      'POST /api/tutoring/actions/91/confirm': () =>
        Response.json({
          action: { ...pendingMissionAction, state: 'executada', mission_id: 201 },
          mission: createdMission,
        }),
      'GET /api/plans/current': () =>
        Response.json({
          plan: {
            week_start: '2026-09-21',
            days: [
              { day: '2026-09-21', availability: 'disponivel', mission: null },
              { day: '2026-09-22', availability: 'bloqueada', mission: null },
              { day: '2026-09-23', availability: 'bloqueada', mission: null },
              { day: '2026-09-24', availability: 'bloqueada', mission: null },
              { day: '2026-09-25', availability: 'bloqueada', mission: null },
              { day: '2026-09-26', availability: 'bloqueada', mission: null },
              { day: '2026-09-27', availability: 'bloqueada', mission: null },
            ],
            special: { availability: 'bloqueada', progress: 0, mission: null },
          },
          streak: 0,
          days_to_milestone: 7,
        }),
      'GET /api/progress/analytics?days=30': () =>
        Response.json({
          window_days: 30,
          timezone: 'America/Sao_Paulo',
          daily_activity: [],
          due_forecast_7d: [],
          deck_retention: [],
        }),
    })

    renderWithI18n(<AppShell scope={scopeA} account={accountA} store={new SessionStore()} />)
    await screen.findByTestId('proposal-campaigns-link')

    // Clica "Ver em Campanhas" do QG (cobre onGoToCampaigns)
    fireEvent.click(screen.getByTestId('proposal-campaigns-link'))
    expect(await screen.findByTestId('trail-go-headquarters')).toBeVisible()

    // Clica "Ir ao Quartel-General" dentro de Campanhas (cobre onOpenHeadquarters)
    fireEvent.click(screen.getByTestId('trail-go-headquarters'))
    expect(window.location.pathname).toBe(APP_PATHS.headquarters)

    // Vai para Campanhas e confirma proposta no TutorPanel (cobre handleActionConfirmed e onGoToBoard)
    fireEvent.click(screen.getByTestId('nav-campaigns'))
    expect(await screen.findByTestId('campaigns')).toBeVisible()
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Confirmar a proposta: Nova missão sugerida' }),
      )
    })
    const goBoard = await screen.findByRole('button', { name: 'Ver no Quartel-General' })
    fireEvent.click(goBoard)
    expect(window.location.pathname).toBe(APP_PATHS.headquarters)
  })

  it(
    'centraliza <main> com max-w-6xl no desktop e preserva responsividade no mobile 390x844 sem violações de acessibilidade',
    { timeout: 15_000 },
    async () => {
      stubPrivateApis()
      const store = new SessionStore()
      const desktopView = renderWithI18n(
        <AppShell scope={scopeA} account={accountA} store={store} workerRegistration={null} />,
      )

      await screen.findByTestId('missions-empty')
      await screen.findByTestId('progress-level')
      const mainDesktop = screen.getByRole('main')
      expect(mainDesktop).toHaveClass(
        'area-main',
        'area-main--fab-clearance',
        'mx-auto',
        'max-w-6xl',
      )
      expect(mainDesktop.parentElement).toHaveClass('headquarters-layout', 'lg:flex')
      expect((await axe.run(desktopView.container, { preload: false })).violations).toEqual([])

      const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      act(() => {
        window.dispatchEvent(new Event('offline'))
      })
      expect(await screen.findByTestId('offline-status-banner')).toBeVisible()
      onlineSpy.mockReturnValue(true)
      act(() => {
        window.dispatchEvent(new Event('online'))
      })
      await waitFor(() => expect(screen.queryByTestId('offline-status-banner')).toBeNull())
      onlineSpy.mockRestore()
      desktopView.unmount()

      stubViewport('mobile')
      const mobileView = renderWithI18n(
        <AppShell scope={scopeA} account={accountA} store={store} workerRegistration={null} />,
      )
      await screen.findByTestId('missions-empty')
      await screen.findByTestId('progress-level')
      const mainMobile = screen.getByRole('main')
      expect(mainMobile).toHaveClass('area-main', 'area-main--fab-clearance', 'w-full', 'max-w-6xl')
      expect((await axe.run(mobileView.container, { preload: false })).violations).toEqual([])
    },
  )

  it('"Configurar" da oferta abre Preferências, e o menu volta a abrir Perfil', async () => {
    const reminders = {
      available: true,
      public_key: 'BA',
      reminder_hour: 19,
      blocked_by: null,
      show_offer: true,
      devices: [],
    }
    stubPrivateApis({
      'GET /api/tutoring/check-in': () =>
        Response.json({
          status: 'active',
          intensity: 'balanced',
          civil_date: '2026-09-23',
          reason_codes: ['pending_daily'],
          pending_daily: true,
          overdue_missions_count: 0,
          upcoming_missions_count: 0,
          due_flashcards_count: 0,
          next_mission_id: null,
          suggested_action: null,
        }),
      'GET /api/me/reminders': () => Response.json(reminders),
      'PATCH /api/me/reminders': () => Response.json({ ...reminders, show_offer: false }),
    })
    renderWithI18n(
      <AppShell
        scope={scopeA}
        account={accountA}
        offlineReady={false}
        store={new SessionStore()}
        workerRegistration={{ status: 'unsupported' }}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Configurar' }))
    const coaching = await screen.findByTestId('account-tab-coaching')
    expect(coaching).toHaveAttribute('aria-selected', 'true')
    expect(window.location.pathname).toBe(APP_PATHS.sessions)
    await waitFor(() => expect(document.activeElement?.id).toBe(SESSIONS_HEADING_ID))

    fireEvent.click(screen.getByTestId('nav-headquarters'))
    fireEvent.click(screen.getByTestId('nav-sessions'))
    const profile = await screen.findByTestId('account-tab-profile')
    expect(profile).toHaveAttribute('aria-selected', 'true')
  })

  describe('a semana no Diário', () => {
    async function openJournal(
      options: {
        locale?: 'pt-BR' | 'en'
        viewport?: 'desktop' | 'mobile'
        overrides?: Record<string, Route>
      } = {},
    ) {
      stubViewport(options.viewport ?? 'desktop')
      const fetchMock = stubPrivateApis(options.overrides)
      renderWithI18n(
        <AppShell
          scope={scopeA}
          account={accountA}
          store={new SessionStore()}
          workerRegistration={null}
        />,
        { locale: options.locale },
      )
      await screen.findByTestId('progress-level')
      fireEvent.click(screen.getAllByTestId('nav-journal')[0]!)
      await screen.findByTestId('week-totals')
      return fetchMock
    }

    it.each([
      [
        'pt-BR',
        'desktop',
        'Planejar com a Kairya',
        'Com base na minha semana, o que devo estudar agora?',
      ],
      ['en', 'desktop', 'Plan with Kairya', 'Based on my week, what should I study now?'],
      [
        'pt-BR',
        'mobile',
        'Planejar com a Kairya',
        'Com base na minha semana, o que devo estudar agora?',
      ],
    ] as const)(
      'com a conversa oculta, planejar a abre com a frase escrita, sem enviar (%s, %s)',
      async (locale, viewport, name, phrase) => {
        const fetchMock = await openJournal({ locale, viewport })
        if (viewport === 'desktop') {
          const input = screen.getByTestId('tutor-input')
          await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
          fireEvent.click(screen.getByTestId('tutor-panel-toggle'))
        }
        expect(screen.queryByTestId('tutor-input')).toBeNull()

        fireEvent.click(screen.getByRole('button', { name }))

        const input = await screen.findByTestId<HTMLTextAreaElement>('tutor-input')
        await waitFor(() => expect(input).toHaveValue(phrase))
        expect(input).toBeVisible()
        await waitFor(() => expect(input).toHaveFocus())
        expect(input.selectionStart).toBe(phrase.length)
        expect(window.location.pathname).toBe(APP_PATHS.journal)
        expect(requestsTo(fetchMock, 'POST /api/tutoring/messages')).toHaveLength(0)
      },
    )

    it('com um rascunho na conversa, planejar a abre e mantém o texto', async () => {
      await openJournal()
      const input = screen.getByTestId('tutor-input')
      await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
      fireEvent.change(input, { target: { value: 'Minha dúvida' } })
      fireEvent.click(screen.getByTestId('tutor-panel-toggle'))

      fireEvent.click(screen.getByRole('button', { name: 'Planejar com a Kairya' }))
      expect(await screen.findByTestId('tutor-input')).toHaveValue('Minha dúvida')
    })

    it('as ações levam ao Quartel-General e aos Flashcards', async () => {
      await openJournal()
      fireEvent.click(screen.getByRole('button', { name: 'Ver missões' }))
      expect(window.location.pathname).toBe(APP_PATHS.headquarters)

      fireEvent.click(screen.getByTestId('nav-journal'))
      fireEvent.click(await screen.findByRole('button', { name: 'Revisar' }))
      expect(window.location.pathname).toBe(APP_PATHS.flashcards)
      expect(await screen.findByTestId('flashcards')).toBeVisible()
    })

    it('abrir a missão foca o cartão dela no Quartel-General', async () => {
      await openJournal({
        overrides: { 'GET /api/missions': () => Response.json([MISSION_41]) },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Abrir missão' }))

      expect(window.location.pathname).toBe(APP_PATHS.headquarters)
      expect(document.activeElement?.closest('[data-mission-id="41"]')).not.toBeNull()
    })

    it('a missão que não está no quadro só leva ao Quartel-General', async () => {
      await openJournal()
      fireEvent.click(screen.getByRole('button', { name: 'Abrir missão' }))
      expect(window.location.pathname).toBe(APP_PATHS.headquarters)
      expect(document.getElementById(HEADQUARTERS_HEADING_ID)).toHaveFocus()
    })

    it('a queda da internet desativa o botão da Kairya', async () => {
      await openJournal()
      const plan = screen.getByRole('button', { name: 'Planejar com a Kairya' })
      expect(plan).not.toHaveAttribute('aria-disabled')

      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      act(() => {
        window.dispatchEvent(new Event('offline'))
      })
      expect(plan).toHaveAttribute('aria-disabled', 'true')
    })
  })
})

describe('AppShell: Enviar opinião', () => {
  it.each([
    ['headquarters', 'Quartel-General'],
    ['campaigns', 'Campanhas'],
    ['subjects', 'Matérias'],
    ['flashcards', 'Flashcards'],
    ['journal', 'Diário'],
    ['drafts', 'Rascunhos'],
    ['sessions', 'Conta e sessões'],
  ] as const)('em %s, abre e envia a tela aberta', async (area, label) => {
    window.history.replaceState(null, '', APP_PATHS[area])
    const fetchMock = stubPrivateApis({
      'POST /api/me/feedback': () =>
        Response.json({ id: 'f1', created_at: '2026-12-12T12:00:00Z' }, { status: 201 }),
    })
    renderWithI18n(<AppShell scope={scopeA} account={accountA} />)
    const opener = screen.getByRole('button', { name: 'Enviar opinião' })
    opener.focus()
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'Enviar opinião' })
    expect(
      within(dialog).getByText(new RegExp(`Vão junto: a tela ${label} e o número da sua conta`)),
    ).toBeInTheDocument()
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Boa' } })
    fireEvent.click(within(dialog).getByTestId('feedback-send'))
    await waitFor(() =>
      expect(within(dialog).getByTestId('feedback-status')).toHaveTextContent('Opinião enviada.'),
    )
    const [init] = requestsTo(fetchMock, 'POST /api/me/feedback')
    expect(JSON.parse(String(init!.body))).toMatchObject({ body: 'Boa', screen: area })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('dialog', { name: 'Enviar opinião' })).toBeNull()
    expect(opener).toHaveFocus()
  })

  it('numa página que não existe não há tela a informar, e o botão não aparece', async () => {
    window.history.replaceState(null, '', '/nao-existe')
    stubPrivateApis()
    renderWithI18n(<AppShell scope={scopeA} account={accountA} />)
    await waitFor(() => expect(screen.getByRole('navigation')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Enviar opinião' })).toBeNull()
  })
})

describe('AppShell: atalho do simulado em Matérias', () => {
  const subjectsList = [
    {
      id: 3,
      title: 'Banco de dados',
      description: '',
      mastery_state: 'studying',
      prerequisites: [],
      blocked_by: [],
      is_unlocked: true,
      depth: 0,
      linked_missions_count: 0,
      linked_decks_count: 1,
      links: [],
      created_at: '2026-12-07T10:00:00Z',
      updated_at: '2026-12-07T10:00:00Z',
    },
    {
      id: 4,
      title: 'Redes',
      description: '',
      mastery_state: 'not_started',
      prerequisites: [],
      blocked_by: [],
      is_unlocked: true,
      depth: 0,
      linked_missions_count: 0,
      linked_decks_count: 1,
      links: [],
      created_at: '2026-12-07T10:00:00Z',
      updated_at: '2026-12-07T10:00:00Z',
    },
    {
      id: 5,
      title: 'Cálculo',
      description: '',
      mastery_state: 'not_started',
      prerequisites: [],
      blocked_by: [],
      is_unlocked: true,
      depth: 0,
      linked_missions_count: 0,
      linked_decks_count: 0,
      links: [],
      created_at: '2026-12-07T10:00:00Z',
      updated_at: '2026-12-07T10:00:00Z',
    },
  ]

  it('abre Flashcards na aba Simulado com a matéria escolhida, foca o título e volta à biblioteca pelo menu', async () => {
    stubPrivateApis({
      'GET /api/subjects': () => Response.json(subjectsList),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
      'GET /api/quizzes/options': () => Response.json({ ...OPTIONS, open: null, latest: null }),
    })

    renderWithI18n(<AppShell scope={scopeA} account={accountA} store={new SessionStore()} />)
    fireEvent.click(screen.getByTestId('nav-subjects'))
    const shortcut = await screen.findByRole('button', {
      name: 'Fazer simulado de Banco de dados',
    })
    fireEvent.click(shortcut)

    expect(window.location.pathname).toBe(APP_PATHS.flashcards)
    expect(await screen.findByTestId('quiz-panel')).toBeVisible()
    await waitFor(() => expect(document.getElementById(FLASHCARDS_HEADING_ID)).toHaveFocus())
    expect(screen.getByRole('button', { name: 'Simulado' })).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByRole('combobox', { name: 'Matéria' })).toHaveDisplayValue(
      'Banco de dados',
    )

    // Navegar para fora e voltar a Flashcards pelo menu abre a biblioteca, sem matéria guardada.
    fireEvent.click(screen.getByTestId('nav-headquarters'))
    fireEvent.click(screen.getByTestId('nav-flashcards'))
    expect(await screen.findByTestId('flashcards-deck-list')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Baralhos' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('quiz-panel')).toBeNull()
  })

  it('matéria com menos de 5 cartões também abre e explica o que falta; sem baralho volta para Matérias', async () => {
    stubPrivateApis({
      'GET /api/subjects': () => Response.json(subjectsList),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
      'GET /api/quizzes/options': () => Response.json({ ...OPTIONS, open: null, latest: null }),
    })

    renderWithI18n(<AppShell scope={scopeA} account={accountA} store={new SessionStore()} />)
    fireEvent.click(screen.getByTestId('nav-subjects'))
    fireEvent.click(await screen.findByRole('button', { name: 'Fazer simulado de Redes' }))

    expect(await screen.findByRole('combobox', { name: 'Matéria' })).toHaveDisplayValue('Redes')
    expect(screen.getByText('Faltam 2 cartões para um simulado')).toBeVisible()

    // Matéria sem baralho: "Ir para Matérias" volta para Matérias.
    fireEvent.click(screen.getByTestId('nav-subjects'))
    fireEvent.click(await screen.findByRole('button', { name: 'Fazer simulado de Cálculo' }))
    expect(await screen.findByText('Esta matéria ainda não tem baralho')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Ir para Matérias' }))
    expect(window.location.pathname).toBe(APP_PATHS.subjects)
    expect(await screen.findByTestId('subjects-page')).toBeVisible()
    await waitFor(() => expect(document.getElementById(SUBJECTS_HEADING_ID)).toHaveFocus())
  })

  it('concluir simulado com recompensa atualiza o Quartel-General', async () => {
    const markedGrading = {
      ...GRADING,
      items: GRADING.items.map((item) => ({ ...item, mark: item.mark ?? ('wrong' as const) })),
    }
    const fetchMock = stubPrivateApis({
      'GET /api/subjects': () => Response.json(subjectsList),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
      'GET /api/quizzes/options': () => Response.json({ ...OPTIONS, open: null, latest: null }),
      'POST /api/quizzes': () => Response.json(ANSWERING, { status: 201 }),
      'POST /api/quizzes/7/close': () => Response.json(GRADING),
      'PUT /api/quizzes/7/marks': () => Response.json(markedGrading),
      'POST /api/quizzes/7/complete': () => Response.json(COMPLETION),
    })

    renderWithI18n(<AppShell scope={scopeA} account={accountA} store={new SessionStore()} />)
    await screen.findByTestId('progress-level')
    const progressBefore = requestsTo(fetchMock, 'GET /api/progress').length

    fireEvent.click(screen.getByTestId('nav-subjects'))
    fireEvent.click(await screen.findByRole('button', { name: 'Fazer simulado de Banco de dados' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Começar simulado' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Terminar e corrigir' }))
    const finishDialog = await screen.findByRole('dialog', { name: 'Terminar agora?' })
    fireEvent.click(within(finishDialog).getByRole('button', { name: 'Terminar e corrigir' }))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Marcar as que faltam como erradas' }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Concluir simulado' }))

    expect(await screen.findByText('+20 XP')).toBeVisible()
    await waitFor(() =>
      expect(requestsTo(fetchMock, 'GET /api/progress').length).toBeGreaterThan(progressBefore),
    )
  })
})
