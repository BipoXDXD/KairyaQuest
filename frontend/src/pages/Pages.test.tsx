import { act, fireEvent, screen } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

  it('AccountPages renderizam paginas publicas de conta, SessionsPage e NotFoundPage com acessibilidade', async () => {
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
      'GET /api/auth/sessions': () => Response.json({ sessions: [] }),
      'POST /api/auth/password/change': () =>
        Response.json({ status: 'ok', revoked_sessions: 1, csrf_token: 'csrf-pages-2' }),
    })

    const onNavigate = vi.fn()
    const baseProps = {
      loginHref: '/account/login',
      registerHref: '/account/register',
      forgotPasswordHref: '/account/forgot-password',
      verifyEmailHref: '/account/verify-email',
      onNavigate,
    }

    const login = renderWithI18n(<LoginPage {...baseProps} onAuthenticated={vi.fn()} />)
    expect(screen.getByTestId('login-page')).toBeVisible()
    expect(screen.getByRole('heading', { level: 1, name: 'KairyaQuest' })).toBeVisible()
    expect((await axe.run(login.container)).violations).toEqual([])
    login.unmount()

    const reg = renderWithI18n(
      <RegisterPage
        returnPath="/journal"
        loginHref={baseProps.loginHref}
        onNavigate={onNavigate}
      />,
    )
    expect(screen.getByTestId('register-page')).toBeVisible()
    expect(screen.getByTestId('auth-desktop-showcase')).toBeInTheDocument()
    reg.unmount()

    const ver = renderWithI18n(
      <VerifyEmailPage loginHref={baseProps.loginHref} onNavigate={onNavigate} />,
    )
    expect(screen.getByTestId('verify-email-page')).toBeVisible()
    ver.unmount()

    const forgot = renderWithI18n(
      <ForgotPasswordPage loginHref={baseProps.loginHref} onNavigate={onNavigate} />,
    )
    expect(screen.getByTestId('forgot-password-page')).toBeVisible()
    forgot.unmount()

    const reset = renderWithI18n(
      <ResetPasswordPage
        loginHref={baseProps.loginHref}
        forgotPasswordHref={baseProps.forgotPasswordHref}
        onNavigate={onNavigate}
      />,
    )
    expect(screen.getByTestId('reset-password-page')).toBeVisible()
    reset.unmount()

    const sessions = renderWithI18n(<SessionsPage scope={scopeA} />)
    expect(screen.getByTestId('sessions-page')).toBeVisible()
    expect(await screen.findByText('Nenhuma sessão encontrada.')).toBeVisible()
    expect(await screen.findByTestId('coaching-preferences-section')).toBeVisible()
    expect(await screen.findByTestId('coaching-prefs-form')).toBeVisible()
    expect((await axe.run(sessions.container)).violations).toEqual([])
    fireEvent.change(screen.getByTestId('security-current-password'), {
      target: { value: 'CurrentPassForte!1' },
    })
    fireEvent.change(screen.getByTestId('security-new-password'), {
      target: { value: 'NewPassForte!1' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('auth-password-change-form'))
    })
    expect(requestsTo(fetchMock, 'GET /api/auth/sessions').length).toBeGreaterThanOrEqual(2)
    setSessionContext({ scope: null, csrfToken: null })
    sessions.unmount()

    const onNavigateHome = vi.fn()
    const notFound = renderWithI18n(
      <NotFoundPage homeHref="/headquarters" onNavigateHome={onNavigateHome} />,
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Página não encontrada' })).toBeVisible()
    const homeLink = screen.getByRole('link', { name: 'Ir ao Quartel-General' })
    fireEvent.click(homeLink, { ctrlKey: true })
    expect(onNavigateHome).not.toHaveBeenCalled()
    fireEvent.click(homeLink)
    expect(onNavigateHome).toHaveBeenCalledTimes(1)
    notFound.unmount()
  })
})
