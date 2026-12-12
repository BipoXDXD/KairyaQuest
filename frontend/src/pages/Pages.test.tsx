import { act, fireEvent, screen, within } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityCoordinator } from '../pwa/activityCoordinator'
import { setSessionContext } from '../shared/api/sessionContext'
import { openLocalDatabase } from '../shared/storage/localDatabase'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../shared/types/activity'
import { requestsTo, routeFetch } from '../test/fetchRoutes'
import { renderWithI18n } from '../test/i18n'
import {
  ForgotPasswordPage,
  LoginPage,
  NotFoundPage,
  RegisterPage,
  ResetPasswordPage,
  SessionsPage,
  VerifyEmailPage,
} from './AccountPages'
import { Drafts } from './Drafts'

const scopeA: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const REMINDERS = {
  available: true,
  public_key: 'BA',
  reminder_hour: 19,
  blocked_by: null,
  show_offer: false,
  devices: [
    {
      id: '7b0c8c0e-3c59-4d0e-9a55-0d8a4f5f2a22',
      platform: 'macos',
      created_at: '2026-12-01T12:00:00Z',
      last_opened_at: '2026-12-09T02:00:00Z',
    },
  ],
}

const publicProps = {
  loginHref: '/account/login',
  registerHref: '/account/register',
  forgotPasswordHref: '/account/forgot-password',
  verifyEmailHref: '/account/verify-email',
}

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const db = await openLocalDatabase()
  await db.activateSession(scopeA)
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Pages: Drafts e AccountPages', () => {
  it('Drafts renderiza cabecalho, passa scope e activity para DraftsHub e respeita readOnly', async () => {
    const snap: ActivitySnapshot = { revision: 0, busy: false, frozen: false }
    const tryStart = vi.fn(() => () => undefined)
    const activity: ActivityPort = {
      getSnapshot: () => snap,
      subscribe: () => () => undefined,
      tryStart,
      tryFreeze: () => null,
    }
    const onOpen = vi.fn()
    const view = renderWithI18n(<Drafts scope={scopeA} activity={activity} onOpen={onOpen} />)

    expect(
      screen.getByRole('heading', { level: 1, name: 'Rascunhos e pendências locais' }),
    ).toBeVisible()
    expect(await screen.findByText(/Nenhum rascunho/i)).toBeVisible()
    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
    view.unmount()

    const noActivity = renderWithI18n(<Drafts scope={scopeA} readOnly onOpen={onOpen} />)
    expect(await screen.findByText(/Aguarde o término/)).toBeVisible()
    noActivity.unmount()
  })

  it('LoginPage mostra a marca e os documentos legais, com acessibilidade', async () => {
    const login = renderWithI18n(
      <LoginPage {...publicProps} onNavigate={vi.fn()} onAuthenticated={vi.fn()} />,
    )
    expect(screen.getByTestId('login-page')).toBeVisible()
    expect(screen.getByRole('heading', { level: 1, name: 'KairyaQuest' })).toBeVisible()
    const publicMain = screen.getByRole('main')
    const publicFooter = within(publicMain).getByRole('navigation', { name: 'Documentos legais' })
    expect(publicFooter.closest('footer')).not.toBeNull()
    expect(
      within(publicFooter).getByRole('link', { name: 'Política de Privacidade' }),
    ).toBeVisible()
    expect(within(publicFooter).getByRole('link', { name: 'Termos de Uso' })).toBeVisible()
    expect((await axe.run(login.container)).violations).toEqual([])
  })

  it('RegisterPage mostra o cadastro e a vitrine', () => {
    renderWithI18n(
      <RegisterPage returnPath="/journal" loginHref={publicProps.loginHref} onNavigate={vi.fn()} />,
    )
    expect(screen.getByTestId('register-page')).toBeVisible()
    expect(screen.getByTestId('auth-desktop-showcase')).toBeInTheDocument()
  })

  it('VerifyEmailPage renderiza', () => {
    renderWithI18n(<VerifyEmailPage loginHref={publicProps.loginHref} onNavigate={vi.fn()} />)
    expect(screen.getByTestId('verify-email-page')).toBeVisible()
  })

  it('ForgotPasswordPage renderiza', () => {
    renderWithI18n(<ForgotPasswordPage loginHref={publicProps.loginHref} onNavigate={vi.fn()} />)
    expect(screen.getByTestId('forgot-password-page')).toBeVisible()
  })

  it('ResetPasswordPage renderiza', () => {
    renderWithI18n(
      <ResetPasswordPage
        loginHref={publicProps.loginHref}
        forgotPasswordHref={publicProps.forgotPasswordHref}
        onNavigate={vi.fn()}
      />,
    )
    expect(screen.getByTestId('reset-password-page')).toBeVisible()
  })

  it('NotFoundPage leva ao início só no clique simples', () => {
    const onNavigateHome = vi.fn()
    renderWithI18n(<NotFoundPage homeHref="/headquarters" onNavigateHome={onNavigateHome} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Página não encontrada' })).toBeVisible()
    const homeLink = screen.getByRole('link', { name: 'Ir ao Quartel-General' })
    fireEvent.click(homeLink, { ctrlKey: true })
    expect(onNavigateHome).not.toHaveBeenCalled()
    fireEvent.click(homeLink)
    expect(onNavigateHome).toHaveBeenCalledTimes(1)
  })

  describe('SessionsPage', () => {
    /** Abre a conta com todas as abas respondendo. */
    function openAccount() {
      setSessionContext({ scope: scopeA, csrfToken: 'csrf-pages' })
      const fetchMock = routeFetch({
        'GET /api/me/preferences': () =>
          Response.json({
            intensity: 'balanced',
            reminders_paused: false,
            quiet_start_hour: null,
            quiet_end_hour: null,
            is_quiet_now: false,
            updated_at: null,
          }),
        'GET /api/progress/cosmetics': () =>
          Response.json({
            equipped_title_code: null,
            equipped_emblem_code: null,
            titles: [],
            emblems: [],
            updated_at: null,
          }),
        'GET /api/me/reminders': () =>
          Response.json({ ...REMINDERS, available: false, public_key: null }),
        'GET /api/auth/sessions': () => Response.json({ sessions: [] }),
        'POST /api/auth/password/change': () =>
          Response.json({ status: 'ok', revoked_sessions: 1, csrf_token: 'csrf-pages-2' }),
      })
      const sessions = renderWithI18n(<SessionsPage scope={scopeA} />)
      const tabProfile = screen.getByTestId('account-tab-profile')
      const tabCoaching = screen.getByTestId('account-tab-coaching')
      const tabCosmetics = screen.getByTestId('account-tab-cosmetics')
      const tabSessions = screen.getByTestId('account-tab-sessions')
      const tabData = screen.getByTestId('account-tab-data')
      return { fetchMock, sessions, tabProfile, tabCoaching, tabCosmetics, tabSessions, tabData }
    }
    afterEach(() => setSessionContext({ scope: null, csrfToken: null }))

    it('abre no perfil, com as cinco abas, sem buscar as sessões', async () => {
      const { fetchMock, sessions, tabProfile, tabCoaching, tabCosmetics, tabSessions, tabData } =
        openAccount()
      expect(screen.getByTestId('sessions-page')).toBeVisible()
      const header = screen
        .getByRole('heading', { level: 1, name: 'Conta e sessões' })
        .closest('header')
      expect(header).toHaveClass('area-hero', 'area-hero--account')
      expect(screen.getAllByRole('tab')).toEqual([
        tabProfile,
        tabCoaching,
        tabCosmetics,
        tabSessions,
        tabData,
      ])
      expect(tabProfile).toHaveAttribute('aria-selected', 'true')
      expect(tabProfile).toHaveClass('min-h-11')
      expect(tabCoaching).toHaveAttribute('aria-selected', 'false')
      expect(tabCosmetics).toHaveAttribute('aria-selected', 'false')
      expect(tabSessions).toHaveAttribute('aria-selected', 'false')
      expect(tabData).toHaveAttribute('aria-selected', 'false')
      expect(tabData).toHaveClass('min-h-11')
      expect(requestsTo(fetchMock, 'GET /api/auth/sessions')).toHaveLength(0)

      const sessionsFooter = within(screen.getByTestId('sessions-page')).getByRole('navigation', {
        name: 'Documentos legais',
      })
      expect(sessionsFooter.closest('footer')).not.toBeNull()
      expect((await axe.run(sessions.container)).violations).toEqual([])
    })

    it('troca a senha sem sair do perfil', async () => {
      const { fetchMock, tabProfile } = openAccount()
      fireEvent.change(screen.getByTestId('security-current-password'), {
        target: { value: 'CurrentPassForte!1' },
      })
      fireEvent.change(screen.getByTestId('security-new-password'), {
        target: { value: 'NewPassForte!1' },
      })
      await act(async () => {
        fireEvent.submit(screen.getByTestId('auth-password-change-form'))
      })
      expect(requestsTo(fetchMock, 'POST /api/auth/password/change')).toHaveLength(1)
      expect(tabProfile).toHaveAttribute('aria-selected', 'true')
    })

    it('o clique abre cada aba, e só a de sessões busca as sessões', async () => {
      const { fetchMock, tabCoaching, tabCosmetics, tabSessions } = openAccount()
      fireEvent.click(tabCoaching)
      expect(tabCoaching).toHaveAttribute('aria-selected', 'true')
      expect(await screen.findByTestId('coaching-preferences-section')).toBeVisible()
      expect(await screen.findByTestId('coaching-prefs-form')).toBeVisible()

      fireEvent.click(tabCosmetics)
      expect(tabCosmetics).toHaveAttribute('aria-selected', 'true')
      expect(await screen.findByTestId('dojo-cosmetics-panel')).toBeVisible()
      expect(await screen.findByTestId('cosmetics-current-loadout')).toBeVisible()

      fireEvent.click(tabSessions)
      expect(tabSessions).toHaveAttribute('aria-selected', 'true')
      expect(await screen.findByText('Nenhuma sessão encontrada.')).toBeVisible()
      expect(requestsTo(fetchMock, 'GET /api/auth/sessions')).toHaveLength(1)
    })

    it('o teclado percorre as abas e dá a volta', async () => {
      const { sessions, tabProfile, tabCoaching, tabSessions, tabData } = openAccount()
      fireEvent.click(tabSessions)
      fireEvent.keyDown(tabSessions, { key: 'Home' })
      expect(tabProfile).toHaveAttribute('aria-selected', 'true')
      expect(tabProfile).toHaveFocus()

      fireEvent.keyDown(tabProfile, { key: 'ArrowRight' })
      expect(tabCoaching).toHaveAttribute('aria-selected', 'true')
      expect(tabCoaching).toHaveFocus()

      fireEvent.keyDown(tabCoaching, { key: 'ArrowLeft' })
      expect(tabProfile).toHaveAttribute('aria-selected', 'true')
      expect(tabProfile).toHaveFocus()

      fireEvent.keyDown(tabProfile, { key: 'ArrowLeft' })
      expect(tabData).toHaveAttribute('aria-selected', 'true')
      expect(tabData).toHaveFocus()
      expect(screen.getByRole('tabpanel', { name: 'Seus dados' })).toContainElement(
        screen.getByTestId('account-data-section'),
      )

      fireEvent.keyDown(tabData, { key: 'ArrowLeft' })
      expect(tabSessions).toHaveAttribute('aria-selected', 'true')
      expect(tabSessions).toHaveFocus()
      expect(await screen.findByText('Nenhuma sessão encontrada.')).toBeVisible()

      fireEvent.keyDown(tabSessions, { key: 'ArrowRight' })
      expect(tabData).toHaveAttribute('aria-selected', 'true')

      fireEvent.keyDown(tabData, { key: 'ArrowRight' })
      expect(tabProfile).toHaveAttribute('aria-selected', 'true')

      fireEvent.keyDown(tabProfile, { key: 'End' })
      expect(tabData).toHaveAttribute('aria-selected', 'true')
      expect(tabData).toHaveFocus()

      fireEvent.keyDown(tabData, { key: 'Escape' })
      expect(tabData).toHaveAttribute('aria-selected', 'true')

      expect((await axe.run(sessions.container)).violations).toEqual([])
    })
  })

  it('SessionsPage mantém um só download ao trocar de aba e o registra como atividade', async () => {
    const scope = { ...scopeA, sessionId: '44444444-4444-4444-8444-444444444444' }
    setSessionContext({ scope, csrfToken: 'csrf-data' })
    const fetchMock = routeFetch({
      'GET /api/me/export': () => new Promise<Response>(() => undefined),
      'GET /api/auth/sessions': () => Response.json({ sessions: [] }),
    })
    const activity = new ActivityCoordinator()
    const view = renderWithI18n(<SessionsPage scope={scope} activity={activity} />)

    fireEvent.click(screen.getByTestId('account-tab-data'))
    fireEvent.click(screen.getByTestId('account-export-download'))
    expect(activity.getSnapshot().busy).toBe(true)

    fireEvent.click(screen.getByTestId('account-tab-sessions'))
    expect(await screen.findByText('Nenhuma sessão encontrada.')).toBeVisible()
    fireEvent.click(screen.getByTestId('account-tab-data'))
    fireEvent.click(screen.getByTestId('account-export-download'))

    expect(requestsTo(fetchMock, 'GET /api/me/export')).toHaveLength(1)
    expect(screen.getByTestId('account-export-download')).toHaveAttribute('aria-busy', 'true')
    setSessionContext({ scope: null, csrfToken: null })
    view.unmount()
  })

  it('SessionsPage leva o e-mail da conta ao pedido de exclusão e não o repete ao trocar de aba', async () => {
    const scope = { ...scopeA, sessionId: '55555555-5555-4555-8555-555555555555' }
    setSessionContext({ scope, csrfToken: 'csrf-data' })
    let answer!: (response: Response) => void
    const fetchMock = routeFetch({
      'POST /api/me/deletion-request': () =>
        new Promise<Response>((resolve) => {
          answer = resolve
        }),
      'GET /api/auth/sessions': () => Response.json({ sessions: [] }),
    })
    const account = {
      display_name: 'Ana',
      locale: 'pt-BR' as const,
      account_id: scope.accountId,
      session_id: scope.sessionId,
      email: 'ana@example.org',
      email_verified: true,
      offline_until: scope.offlineUntil,
    }
    const view = renderWithI18n(<SessionsPage scope={scope} account={account} />)

    fireEvent.click(screen.getByTestId('account-tab-data'))
    fireEvent.click(screen.getByTestId('account-deletion-request'))
    fireEvent.click(screen.getByRole('button', { name: 'Enviar link' }))
    fireEvent.click(screen.getByTestId('account-tab-sessions'))
    expect(await screen.findByText('Nenhuma sessão encontrada.')).toBeVisible()
    await act(async () => {
      answer(Response.json({ status: 'accepted' }, { status: 202 }))
    })
    fireEvent.click(screen.getByTestId('account-tab-data'))

    expect(await screen.findByText(/O link chegará em ana@example\.org e vale/)).toBeVisible()
    expect(requestsTo(fetchMock, 'POST /api/me/deletion-request')).toHaveLength(1)
    setSessionContext({ scope: null, csrfToken: null })
    view.unmount()
  })

  it('Preferências mostra os lembretes acima do formulário, e salvar a pausa atualiza o aviso deles', async () => {
    setSessionContext({ scope: scopeA, csrfToken: 'csrf-pages' })
    const preferences = {
      intensity: 'balanced',
      reminders_paused: false,
      quiet_start_hour: null,
      quiet_end_hour: null,
      is_quiet_now: false,
      updated_at: null,
    }
    let paused = false
    const fetchMock = routeFetch({
      'GET /api/me/preferences': () => Response.json(preferences),
      'PATCH /api/me/preferences': () => {
        paused = true
        return Response.json({ ...preferences, reminders_paused: true })
      },
      'GET /api/me/reminders': () =>
        Response.json({ ...REMINDERS, blocked_by: paused ? 'paused' : null }),
    })
    const view = renderWithI18n(<SessionsPage scope={scopeA} />)
    fireEvent.click(screen.getByTestId('account-tab-coaching'))

    const form = await screen.findByTestId('coaching-prefs-form')
    expect(await screen.findByText('Mac, aberto há', { exact: false })).toBeVisible()
    expect(screen.queryByTestId('reminders-blocked')).toBeNull()
    expect(
      screen
        .getByTestId('reminders-section')
        .compareDocumentPosition(screen.getByTestId('coaching-preferences-section')),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

    fireEvent.click(screen.getByTestId('coaching-prefs-pause-toggle'))
    fireEvent.submit(form)
    expect(await screen.findByTestId('reminders-blocked')).toHaveTextContent(/Lembretes em pausa/)
    expect(requestsTo(fetchMock, 'GET /api/me/reminders')).toHaveLength(2)
    setSessionContext({ scope: null, csrfToken: null })
    view.unmount()
  })

  it('SessionsPage abre na aba pedida', () => {
    routeFetch({})
    const view = renderWithI18n(<SessionsPage scope={scopeA} initialTab="coaching" />)
    expect(screen.getByTestId('account-tab-coaching')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('account-tab-profile')).toHaveAttribute('aria-selected', 'false')
    view.unmount()
  })
})
