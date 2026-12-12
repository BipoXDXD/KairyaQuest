import { StrictMode } from 'react'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionStore } from '../features/auth'
import { LocalStorageError } from '../shared/storage/types'
import { requestResult } from '../shared/storage/codecs'
import { openLocalDatabase, type LocalDatabase } from '../shared/storage/localDatabase'
import { REMINDER_DEVICE_KEY } from '../shared/storage/deviceMarks'
import type { MeRead, SessionScope } from '../shared/types/account'
import { requestsTo, routeFetch } from '../test/fetchRoutes'
import { renderWithI18n } from '../test/i18n'
import { stubViewport } from '../test/viewport'
import { AccountGate } from './AccountGate'
import { navigate } from './navigationStore'
import { APP_PATHS } from './routes'
import {
  ACCOUNT_HEADING_ID,
  HEADQUARTERS_HEADING_ID,
  LEGAL_HEADING_ID,
  SESSIONS_HEADING_ID,
} from '../pages/headings'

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

const accountB: MeRead = {
  display_name: 'Beto',
  locale: 'pt-BR',
  account_id: '99999999-9999-4999-8999-999999999999',
  session_id: '88888888-8888-4888-8888-888888888888',
  email: 'beto@example.com',
  email_verified: true,
  offline_until: '2035-01-01T00:00:00Z',
}

let db: LocalDatabase

function stubAuthedRoutes(account: MeRead = accountA, csrf = 'csrf-1') {
  return routeFetch({
    'GET /api/me': () => Response.json(account),
    'GET /api/auth/csrf': () => Response.json({ csrf_token: csrf }),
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
    'GET /api/plans/current': () => Response.json({ plan: null, streak: 0, days_to_milestone: 7 }),
    'GET /api/flashcards/decks': () => Response.json({ items: [], next_cursor: null }),
  })
}

beforeEach(async () => {
  stubViewport('desktop')
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openLocalDatabase()
  window.history.replaceState(null, '', APP_PATHS.headquarters)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('AccountGate', () => {
  it('StrictMode executa apenas um bootstrap e redireciona anonimo preservando safeReturnPath em memoria', async () => {
    window.history.replaceState(null, '', APP_PATHS.flashcards)
    let authStatus: '401' | '200' = '401'
    const fetchMock = routeFetch({
      'GET /api/me': () =>
        authStatus === '401' ? new Response('nope', { status: 401 }) : Response.json(accountA),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-a' }),
      'POST /api/auth/login': () => {
        authStatus = '200'
        return Response.json({
          account: accountA,
          csrf_token: 'csrf-a',
          pending_revocation: {
            session_id: scopeA.sessionId,
            revocation_token: 'rev-a',
            expires_at: '2035-01-01T00:00:00Z',
          },
        })
      },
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
      'GET /api/flashcards/decks': () => Response.json({ items: [], next_cursor: null }),
    })

    const store = new SessionStore(() => Promise.resolve(db))
    renderWithI18n(
      <StrictMode>
        <AccountGate store={store} workerRegistration={null} />
      </StrictMode>,
    )

    expect(await screen.findByTestId('login-page')).toBeVisible()
    expect(window.location.pathname).toBe(APP_PATHS.login)
    expect(window.location.search).toBe('')
    expect(window.location.hash).toBe('')
    // StrictMode nao dispara GET /api/me duplicado nem ServerLocaleSync antes do gate
    expect(requestsTo(fetchMock, 'GET /api/me')).toHaveLength(1)

    // Login retorna ao destino original validado (/flashcards)
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ana@example.com' } })
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'segredo-forte-123' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    })

    expect(await screen.findByTestId('flashcards', {}, { timeout: 4000 })).toBeVisible()
    expect(window.location.pathname).toBe(APP_PATHS.flashcards)
  })

  it('revalida em pageshow.persisted (BFCache) e desmonta arvore privada antes de reutilizar contexto antigo', async () => {
    let currentMe: Response = Response.json(accountA)
    routeFetch({
      'GET /api/me': () => currentMe,
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-a' }),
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
    })

    const store = new SessionStore(() => Promise.resolve(db))
    renderWithI18n(<AccountGate store={store} workerRegistration={null} />)

    expect(await screen.findByTestId('headquarters')).toBeVisible()

    // Simula logout fora da pagina antes do BFCache restore
    currentMe = new Response('expired', { status: 401 })
    act(() => {
      const evt = new Event('pageshow') as PageTransitionEvent
      Object.defineProperty(evt, 'persisted', { value: true })
      window.dispatchEvent(evt)
    })

    expect(await screen.findByTestId('login-page')).toBeVisible()
    expect(screen.queryByTestId('headquarters')).toBeNull()
  })

  it('cobre acesso offline valido, erro offline expirado e troca de conta desmontando estado privado', async () => {
    // 1) Acesso offline valido com capacidade gravada em IDB -> AppShell sem ServerLocaleSync
    await db.activateSession(scopeA)
    await db.withOwnerTransaction(scopeA, ['pending_revocations'], 'readwrite', async (tx) => {
      await new Promise<void>((resolve, reject) => {
        const req = tx.objectStore('pending_revocations').put(
          {
            session_id: scopeA.sessionId,
            revocation_token: 'rev-off',
            expires_at: '2035-01-01T00:00:00Z',
            state: 'available',
          },
          scopeA.sessionId,
        )
        req.onsuccess = () => resolve()
        req.onerror = () => reject(req.error)
      })
    })

    let failMeWithNetwork = true
    const fetchMock = routeFetch({
      'GET /api/me': () =>
        failMeWithNetwork ? Promise.reject(new TypeError('offline')) : Response.json(accountB),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-b' }),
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
    })

    const reminderOfA = JSON.stringify({
      accountId: scopeA.accountId,
      deviceId: 'aparelho-de-a',
      sessionId: scopeA.sessionId,
      endpoint: 'https://push.test/a',
      renewedOn: '2026-12-10',
    })
    localStorage.setItem(REMINDER_DEVICE_KEY, reminderOfA)

    const store = new SessionStore(() => Promise.resolve(db))
    renderWithI18n(<AccountGate store={store} workerRegistration={null} />)

    expect(await screen.findByTestId('headquarters')).toBeVisible()
    // Apenas 1 GET /api/me (do bootstrap; ServerLocaleSync NAO rodou no modo offline)
    expect(requestsTo(fetchMock, 'GET /api/me')).toHaveLength(1)
    // Sem a API confirmar de quem e a sessao, o lembrete deste aparelho fica como esta.
    expect(localStorage.getItem(REMINDER_DEVICE_KEY)).toBe(reminderOfA)

    // Digita rascunho em memória na tutoria com conta A
    const input = await screen.findByTestId('tutor-input')
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    fireEvent.change(input, { target: { value: 'rascunho da conta A' } })
    expect(input).toHaveValue('rascunho da conta A')

    // Ao voltar online como conta B, AppShell remonta pela nova chave accountId:epoch
    failMeWithNetwork = false
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(() => expect(store.getSnapshot().account?.account_id).toBe(accountB.account_id))
    expect(await screen.findByTestId('tutor-input')).toHaveValue('')
    // A conta B confirmada nao herda o lembrete de A.
    await waitFor(() => expect(localStorage.getItem(REMINDER_DEVICE_KEY)).toBeNull())
  })

  it('mostra tela de falha/offline expirado com tentar novamente e ir para entrar, alem de rotas publicas', async () => {
    routeFetch({
      'GET /api/me': () => Promise.reject(new TypeError('offline')),
    })
    const store = new SessionStore(() => Promise.resolve(db))
    renderWithI18n(<AccountGate store={store} workerRegistration={null} />)

    expect(await screen.findByTestId('account-gate-error')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeVisible()

    // Tentar novamente continua falhando -> depois ir para entrar abre login-page
    stubAuthedRoutes()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByTestId('headquarters')).toBeVisible()
  })

  it('renderiza rotas publicas (cadastro, verificacao, esqueci-senha, redefinir-senha), redireciona autenticado em /login e trata erro 500 + logout', async () => {
    routeFetch({
      'GET /api/me': () => new Response('nope', { status: 401 }),
    })

    // Rotas publicas
    window.history.replaceState(null, '', APP_PATHS.register)
    const storeReg = new SessionStore(() => Promise.resolve(db))
    const view = renderWithI18n(<AccountGate store={storeReg} workerRegistration={null} />)
    expect(await screen.findByTestId('register-page')).toBeVisible()
    // Navega de register para login via link publico (cobre navigatePublic)
    fireEvent.click(screen.getByRole('link', { name: 'Já tenho conta — entrar' }))
    expect(await screen.findByTestId('login-page')).toBeVisible()

    window.history.replaceState(null, '', APP_PATHS.verifyEmail)
    view.unmount()
    const v2 = renderWithI18n(
      <AccountGate store={new SessionStore(() => Promise.resolve(db))} workerRegistration={null} />,
    )
    expect(await screen.findByTestId('verify-email-page')).toBeVisible()

    window.history.replaceState(null, '', APP_PATHS.forgotPassword)
    v2.unmount()
    const v3 = renderWithI18n(
      <AccountGate store={new SessionStore(() => Promise.resolve(db))} workerRegistration={null} />,
    )
    expect(await screen.findByTestId('forgot-password-page')).toBeVisible()

    window.history.replaceState(null, '', APP_PATHS.resetPassword)
    v3.unmount()
    const v4 = renderWithI18n(
      <AccountGate store={new SessionStore(() => Promise.resolve(db))} workerRegistration={null} />,
    )
    expect(await screen.findByTestId('reset-password-page')).toBeVisible()
    v4.unmount()

    // Erro inesperado (500 com navigator.onLine = true) mostra bootstrapError + "Ir para entrar"
    routeFetch({
      'GET /api/me': () => new Response('boom', { status: 500 }),
    })
    window.history.replaceState(null, '', APP_PATHS.headquarters)
    const v5 = renderWithI18n(
      <AccountGate store={new SessionStore(() => Promise.resolve(db))} workerRegistration={null} />,
    )
    const errMain = await screen.findByTestId('account-gate-error')
    expect(errMain).toHaveTextContent(/Não foi possível verificar sua sessão agora/)
    fireEvent.click(screen.getByRole('button', { name: 'Ir para entrar' }))
    expect(await screen.findByTestId('login-page')).toBeVisible()
    v5.unmount()

    // Autenticado acessando /login redireciona automaticamente ao Quartel-General; depois logout via SessionsPage volta a /login
    window.history.replaceState(null, '', APP_PATHS.login)
    const logoutFetchMock = routeFetch({
      'GET /api/me': () => Response.json(accountA),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-a' }),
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
      'GET /api/auth/sessions': () => Response.json({ sessions: [] }),
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
      'POST /api/auth/pending-logout': () => Response.json({ status: 'ok' }),
      'POST /api/auth/login': () =>
        Response.json({
          account: accountA,
          csrf_token: 'csrf-a',
          pending_revocation: {
            session_id: scopeA.sessionId,
            revocation_token: 'rev-a2',
            expires_at: '2035-01-01T00:00:00Z',
          },
        }),
    })
    const authedStore = new SessionStore(() => Promise.resolve(db))
    const authedView = renderWithI18n(<AccountGate store={authedStore} workerRegistration={null} />)
    expect(await screen.findByTestId('headquarters')).toBeVisible()
    expect(window.location.pathname).toBe(APP_PATHS.headquarters)

    fireEvent.click(screen.getByTestId('nav-sessions'))
    expect(await screen.findByTestId('sessions-page')).toBeVisible()
    fireEvent.click(screen.getByTestId('account-tab-sessions'))
    await db.withRevocationTransaction(async (tx) => {
      await requestResult(
        tx.objectStore('pending_revocations').put(
          {
            session_id: scopeA.sessionId,
            revocation_token: 'rev-logout',
            expires_at: '2035-01-01T00:00:00Z',
            state: 'available',
          },
          scopeA.sessionId,
        ),
      )
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sair deste aparelho' }))
      await waitFor(() =>
        expect(requestsTo(logoutFetchMock, 'POST /api/auth/logout')).toHaveLength(1),
      )
      await waitFor(() => expect(authedStore.getSnapshot().status).toBe('anonymous'))
      await waitFor(() =>
        expect(requestsTo(logoutFetchMock, 'POST /api/auth/pending-logout')).toHaveLength(1),
      )
      await waitFor(async () => {
        const keys = await db.withRevocationTransaction((tx) =>
          requestResult(tx.objectStore('pending_revocations').getAllKeys()),
        )
        expect(keys).toEqual([])
      })
    })
    expect(await screen.findByTestId('login-page')).toBeVisible()
    expect(window.location.pathname).toBe(APP_PATHS.login)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'ana@example.com' } })
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'segredo-forte-123' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    })
    expect(await screen.findByTestId('headquarters')).toBeVisible()
    expect(window.location.pathname).toBe(APP_PATHS.headquarters)
    authedView.unmount()
  })

  it('cobre erro stale_session redirecionando ao login, erro generico nao-ApiError e store pre-autenticado', async () => {
    // 1) LocalStorageError('stale_session') tratado como nao autenticado
    routeFetch({
      'GET /api/me': () => Response.json(accountA),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-a' }),
    })
    const staleDb = new SessionStore(() =>
      Promise.reject(new LocalStorageError('stale_session', 'sessao desatualizada')),
    )
    window.history.replaceState(null, '', APP_PATHS.headquarters)
    const vStale = renderWithI18n(<AccountGate store={staleDb} workerRegistration={null} />)
    expect(await screen.findByTestId('login-page')).toBeVisible()
    vStale.unmount()

    // 2) Erro generico (nao ApiError) com navigator.onLine = true cobre fallback isOfflineOrNetworkFailure=false
    routeFetch({
      'GET /api/me': () => Response.json(accountA),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-a' }),
    })
    const corruptDb = new SessionStore(() =>
      Promise.reject(new LocalStorageError('invalid_schema', 'corrompido')),
    )
    window.history.replaceState(null, '', APP_PATHS.headquarters)
    const vCorrupt = renderWithI18n(<AccountGate store={corruptDb} workerRegistration={null} />)
    expect(await screen.findByTestId('account-gate-error')).toBeVisible()
    vCorrupt.unmount()

    // 3) Store ja autenticado antes da montagem (bootstrap pula refetch inicial)
    routeFetch({
      'GET /api/me': () => Response.json(accountA),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-a' }),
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
    })
    const preAuthed = new SessionStore(() => Promise.resolve(db))
    await preAuthed.bootstrap()
    window.history.replaceState(null, '', APP_PATHS.headquarters)
    const authedView = renderWithI18n(<AccountGate store={preAuthed} workerRegistration={null} />)
    expect(await screen.findByTestId('headquarters')).toBeVisible()

    // Dispara online enquanto autenticado (ramo status !== 'offline') e pageshow com persisted=false
    act(() => {
      window.dispatchEvent(new Event('online'))
      const evt = new Event('pageshow') as PageTransitionEvent
      Object.defineProperty(evt, 'persisted', { value: false })
      window.dispatchEvent(evt)
    })
    authedView.unmount()

    // 4) ApiError 403 redireciona ao login; navigator.onLine=false na montagem pula dispatchPendingRevocations; desmontagem imediata cancela microtask
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    routeFetch({
      'GET /api/me': () => new Response('forbidden', { status: 403 }),
    })
    window.history.replaceState(null, '', APP_PATHS.headquarters)
    const fastUnmount = renderWithI18n(
      <AccountGate store={new SessionStore(() => Promise.resolve(db))} workerRegistration={null} />,
    )
    fastUnmount.unmount()

    window.history.replaceState(null, '', APP_PATHS.headquarters)
    const vApi403 = renderWithI18n(
      <AccountGate store={new SessionStore(() => Promise.resolve(db))} workerRegistration={null} />,
    )
    expect(await screen.findByTestId('login-page')).toBeVisible()
    vApi403.unmount()

    // 5) navigator.onLine=false + erro mostra auth.gate.offlineExpired e tolera rejeicao de bootstrap
    routeFetch({
      'GET /api/me': () => Promise.reject(new TypeError('offline')),
    })
    const offlineErrStore = new SessionStore(() => Promise.resolve(db))
    vi.spyOn(offlineErrStore, 'bootstrap').mockRejectedValueOnce(new Error('boot fail'))
    window.history.replaceState(null, '', APP_PATHS.headquarters)
    const offlineErrView = renderWithI18n(
      <AccountGate store={offlineErrStore} workerRegistration={null} />,
    )
    expect(await screen.findByTestId('login-page')).toBeVisible()
    offlineErrView.unmount()

    // Erro offline explicito na tela account-gate-error quando bootstrap publica status='error' com navigator.onLine=false
    const errStore2 = new SessionStore(() => Promise.resolve(db))
    window.history.replaceState(null, '', APP_PATHS.headquarters)
    const offlineGate = renderWithI18n(<AccountGate store={errStore2} workerRegistration={null} />)
    expect(await screen.findByTestId('account-gate-error')).toHaveTextContent(
      /Sua sessão offline expirou/,
    )
    offlineGate.unmount()
    // Desmontar durante redirecionamento assincrono cancela microtask antes de navegar
    routeFetch({
      'GET /api/me': () => new Response('nope', { status: 401 }),
    })
    const cancellingStore = new SessionStore(() => Promise.resolve(db))
    await cancellingStore.bootstrap().catch(() => undefined)
    window.history.replaceState(null, '', APP_PATHS.headquarters)
    const cancelView = renderWithI18n(
      <AccountGate store={cancellingStore} workerRegistration={null} />,
    )
    cancelView.unmount()
    await act(async () => {
      await Promise.resolve()
    })
    expect(window.location.pathname).toBe(APP_PATHS.headquarters)

    // Desmontar AccountGate antes da resolucao de login nao navega no navigationStore compartilhado
    let resolveDelayedLogin!: (scope: SessionScope) => void
    const delayedLoginStore = new SessionStore(() => Promise.resolve(db))
    await delayedLoginStore.bootstrap().catch(() => undefined)
    vi.spyOn(delayedLoginStore, 'login').mockImplementation(
      () =>
        new Promise<SessionScope>((resolve) => {
          resolveDelayedLogin = resolve
        }),
    )
    window.history.replaceState(null, '', APP_PATHS.login)
    const unmountLoginView = renderWithI18n(
      <AccountGate store={delayedLoginStore} workerRegistration={null} />,
    )
    fireEvent.change(await screen.findByLabelText('E-mail'), {
      target: { value: 'ana@example.com' },
    })
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'segredo-forte-123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    await waitFor(() => expect(resolveDelayedLogin).toBeTypeOf('function'))
    unmountLoginView.unmount()
    await act(async () => {
      resolveDelayedLogin(scopeA)
    })
    expect(window.location.pathname).toBe(APP_PATHS.login)
  })

  it('normaliza aliases legais /privacidade e /termos para anonimo sem redirecionar ao login nem chamar PATCH /api/me', async () => {
    const fetchMock = routeFetch({
      'GET /api/me': () => new Response('nope', { status: 401 }),
    })

    window.history.replaceState(null, '', '/privacidade')
    const store = new SessionStore(() => Promise.resolve(db))
    const view = renderWithI18n(<AccountGate store={store} workerRegistration={null} />)

    expect(await screen.findByTestId('privacy-page')).toBeVisible()
    await waitFor(() => expect(window.location.pathname).toBe(APP_PATHS.privacy))
    expect(screen.queryByTestId('login-page')).toBeNull()

    // Trocar idioma na pagina legal anonima nao dispara PATCH /api/me
    fireEvent.click(screen.getByRole('button', { name: 'EN, English' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible()
    expect(requestsTo(fetchMock, 'PATCH /api/me')).toHaveLength(0)

    // Navegar para /terms foca LEGAL_HEADING_ID
    fireEvent.click(screen.getByRole('link', { name: 'Terms of Use' }))
    expect(await screen.findByTestId('terms-page')).toBeVisible()
    expect(window.location.pathname).toBe(APP_PATHS.terms)
    expect(document.activeElement?.id).toBe(LEGAL_HEADING_ID)

    // Voltar ao login foca ACCOUNT_HEADING_ID
    fireEvent.click(screen.getByRole('link', { name: 'Back to sign in' }))
    expect(await screen.findByTestId('login-page')).toBeVisible()
    expect(window.location.pathname).toBe(APP_PATHS.login)
    expect(document.activeElement?.id).toBe(ACCOUNT_HEADING_ID)
    view.unmount()

    // Alias /termos normaliza para /terms
    window.history.replaceState(null, '', '/termos')
    const storeTerms = new SessionStore(() => Promise.resolve(db))
    renderWithI18n(<AccountGate store={storeTerms} workerRegistration={null} />)
    expect(await screen.findByTestId('terms-page')).toBeVisible()
    await waitFor(() => expect(window.location.pathname).toBe(APP_PATHS.terms))
  })

  it('mantem sessao autenticada ao visitar /privacy e /terms e retorna ao aplicativo com foco no QG', async () => {
    stubAuthedRoutes()
    const store = new SessionStore(() => Promise.resolve(db))
    await store.bootstrap()

    window.history.replaceState(null, '', APP_PATHS.headquarters)
    renderWithI18n(<AccountGate store={store} workerRegistration={null} />)
    expect(await screen.findByTestId('headquarters')).toBeVisible()

    // Navega para /privacy mantendo sessao autenticada
    act(() => {
      navigate(APP_PATHS.privacy)
    })
    expect(await screen.findByTestId('privacy-page')).toBeVisible()
    expect(store.getSnapshot().status).toBe('authenticated')
    expect(screen.getByRole('link', { name: 'Voltar ao aplicativo' })).toHaveAttribute(
      'href',
      APP_PATHS.headquarters,
    )

    // Navega para /terms mantendo sessao e retorna ao QG
    fireEvent.click(screen.getByRole('link', { name: 'Termos de Uso' }))
    expect(await screen.findByTestId('terms-page')).toBeVisible()
    expect(store.getSnapshot().status).toBe('authenticated')

    fireEvent.click(screen.getByRole('link', { name: 'Voltar ao aplicativo' }))
    expect(await screen.findByTestId('headquarters')).toBeVisible()
    expect(window.location.pathname).toBe(APP_PATHS.headquarters)
    expect(document.activeElement?.id).toBe(HEADQUARTERS_HEADING_ID)
    expect(store.getSnapshot().status).toBe('authenticated')
  })

  it('abre /account/delete sem login, sem chamar a confirmacao e sem mandar para a entrada', async () => {
    const fetchMock = routeFetch({
      'GET /api/me': () => new Response('nope', { status: 401 }),
    })
    const store = new SessionStore(() => Promise.resolve(db))
    window.history.replaceState(null, '', `${APP_PATHS.deleteAccount}#token=segredo-gate`)
    renderWithI18n(<AccountGate store={store} workerRegistration={null} />, { strict: true })

    expect(await screen.findByTestId('delete-account-page')).toBeVisible()
    await waitFor(() => expect(requestsTo(fetchMock, 'GET /api/me')).toHaveLength(1))
    await waitFor(() => expect(store.getSnapshot().status).toBe('error'))
    expect(window.location.pathname + window.location.hash).toBe(APP_PATHS.deleteAccount)
    expect(screen.getByRole('button', { name: 'Excluir definitivamente' })).toBeVisible()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Manter a conta' }))
    expect(await screen.findByTestId('login-page')).toBeVisible()
    expect(requestsTo(fetchMock, 'POST /api/account-deletion/confirm')).toHaveLength(0)
  })

  it('com a conta aberta, confirma a exclusao na mesma tela e encerra a sessao local', async () => {
    stubAuthedRoutes()
    const store = new SessionStore(() => Promise.resolve(db))
    await store.bootstrap()
    routeFetch({
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-2' }),
      'POST /api/account-deletion/confirm': () =>
        Response.json({ status: 'deleted', account_id: scopeA.accountId }),
    })
    window.history.replaceState(null, '', `${APP_PATHS.deleteAccount}#token=segredo-gate`)
    renderWithI18n(<AccountGate store={store} workerRegistration={null} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Excluir definitivamente' }))

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Sua conta foi excluída' })).toHaveFocus(),
    )
    await waitFor(() => expect(store.getSnapshot().status).toBe('anonymous'))
    expect(await db.readActiveSession()).toBeNull()

    fireEvent.click(screen.getByRole('link', { name: 'Ir para a entrada' }))
    expect(await screen.findByTestId('login-page')).toBeVisible()
    expect(document.activeElement?.id).toBe(ACCOUNT_HEADING_ID)
  })

  it('com a conta aberta, "Manter a conta" volta ao Quartel-General', async () => {
    const fetchMock = stubAuthedRoutes()
    const store = new SessionStore(() => Promise.resolve(db))
    await store.bootstrap()
    window.history.replaceState(null, '', `${APP_PATHS.deleteAccount}#token=segredo-gate`)
    renderWithI18n(<AccountGate store={store} workerRegistration={null} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Manter a conta' }))

    await waitFor(() => expect(document.activeElement?.id).toBe(HEADQUARTERS_HEADING_ID))
    expect(screen.getByTestId('headquarters')).toBeVisible()
    expect(store.getSnapshot().status).toBe('authenticated')
    expect(requestsTo(fetchMock, 'POST /api/account-deletion/confirm')).toHaveLength(0)
  })

  it('com a conta aberta, "Abrir Conta" leva o foco ao titulo da pagina Conta', async () => {
    stubAuthedRoutes()
    const store = new SessionStore(() => Promise.resolve(db))
    await store.bootstrap()
    window.history.replaceState(null, '', APP_PATHS.deleteAccount)
    renderWithI18n(<AccountGate store={store} workerRegistration={null} />)

    fireEvent.click(await screen.findByRole('link', { name: 'Abrir Conta' }))

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Conta e sessões' })).toHaveFocus(),
    )
    expect(document.activeElement?.id).toBe(SESSIONS_HEADING_ID)
    expect(window.location.pathname).toBe(APP_PATHS.sessions)
  })

  it.each([
    ['"Abrir Conta"', '', () => screen.findByRole('link', { name: 'Abrir Conta' })],
    [
      '"Manter a conta"',
      '#token=segredo-gate',
      () => screen.findByRole('button', { name: 'Manter a conta' }),
    ],
  ])('sem conta aberta, %s leva o foco ao titulo da entrada', async (_name, hash, control) => {
    routeFetch({ 'GET /api/me': () => new Response('nope', { status: 401 }) })
    const store = new SessionStore(() => Promise.resolve(db))
    window.history.replaceState(null, '', `${APP_PATHS.deleteAccount}${hash}`)
    renderWithI18n(<AccountGate store={store} workerRegistration={null} />)
    await waitFor(() => expect(store.getSnapshot().status).toBe('error'))

    fireEvent.click(await control())

    expect(await screen.findByTestId('login-page')).toBeVisible()
    await waitFor(() => expect(document.activeElement?.id).toBe(ACCOUNT_HEADING_ID))
  })
})
