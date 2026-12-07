import { useRef, type ReactNode } from 'react'
import {
  CoachingPreferencesSection,
  LoginForm,
  PasswordReset,
  ProfileSecuritySection,
  RegisterForm,
  SessionList,
  type SessionListHandle,
  VerifyEmail,
  type SessionStore,
} from '../features/auth'
import { DojoCosmeticsPanel } from '../features/progression'
import { useT } from '../shared/i18n/useT'
import type { MeRead, SessionScope } from '../shared/types/account'
import type { ActivityPort } from '../shared/types/activity'
import { LanguageSwitcher, Panel } from '../shared/ui'
import { shouldInterceptLinkClick } from '../shared/ui/linkNavigation'
import { ACCOUNT_HEADING_ID, NOT_FOUND_HEADING_ID, SESSIONS_HEADING_ID } from './headings'

function PublicAuthLayout({ children, testId }: { children: ReactNode; testId: string }) {
  const t = useT()
  return (
    <div className="min-h-screen bg-bg-canvas text-text-primary">
      <main
        data-testid={testId}
        className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 px-4 py-8"
      >
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1
              id={ACCOUNT_HEADING_ID}
              tabIndex={-1}
              className="rounded-ui font-display text-2xl text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t('shell.brand.name')}
            </h1>
            <p className="text-sm text-text-muted">{t('shell.brand.tagline')}</p>
          </div>
          <LanguageSwitcher />
        </header>
        {children}
      </main>
    </div>
  )
}

export interface PublicAccountPageProps {
  store?: SessionStore
  returnPath?: string
  loginHref: string
  registerHref: string
  forgotPasswordHref: string
  verifyEmailHref: string
  onNavigate: (path: string) => void
  onAuthenticated?: (scope: SessionScope, returnPath: string) => void
}

export function LoginPage({
  store,
  returnPath,
  registerHref,
  forgotPasswordHref,
  verifyEmailHref,
  onNavigate,
  onAuthenticated,
}: PublicAccountPageProps) {
  return (
    <PublicAuthLayout testId="login-page">
      <LoginForm
        store={store}
        returnPath={returnPath}
        registerHref={registerHref}
        forgotPasswordHref={forgotPasswordHref}
        verifyEmailHref={verifyEmailHref}
        onNavigate={onNavigate}
        onSuccess={onAuthenticated}
      />
    </PublicAuthLayout>
  )
}

export function RegisterPage({
  loginHref,
  onNavigate,
}: Pick<PublicAccountPageProps, 'loginHref' | 'onNavigate'>) {
  return (
    <PublicAuthLayout testId="register-page">
      <RegisterForm loginHref={loginHref} onNavigate={onNavigate} />
    </PublicAuthLayout>
  )
}

export function VerifyEmailPage({
  loginHref,
  onNavigate,
}: Pick<PublicAccountPageProps, 'loginHref' | 'onNavigate'>) {
  return (
    <PublicAuthLayout testId="verify-email-page">
      <VerifyEmail loginHref={loginHref} onNavigate={onNavigate} />
    </PublicAuthLayout>
  )
}

export function ForgotPasswordPage({
  loginHref,
  onNavigate,
}: Pick<PublicAccountPageProps, 'loginHref' | 'onNavigate'>) {
  return (
    <PublicAuthLayout testId="forgot-password-page">
      <PasswordReset mode="request" loginHref={loginHref} onNavigate={onNavigate} />
    </PublicAuthLayout>
  )
}

export function ResetPasswordPage({
  loginHref,
  forgotPasswordHref,
  onNavigate,
}: Pick<PublicAccountPageProps, 'loginHref' | 'forgotPasswordHref' | 'onNavigate'>) {
  return (
    <PublicAuthLayout testId="reset-password-page">
      <PasswordReset
        mode="confirm"
        loginHref={loginHref}
        forgotPasswordHref={forgotPasswordHref}
        onNavigate={onNavigate}
      />
    </PublicAuthLayout>
  )
}

export interface SessionsPageProps {
  scope: SessionScope
  account?: MeRead | null
  offlineReady?: boolean
  activity?: ActivityPort
  store?: SessionStore
  readOnly?: boolean
  onLoggedOut?: () => void
}

export function SessionsPage({
  scope,
  account,
  offlineReady,
  activity,
  store,
  readOnly = false,
  onLoggedOut,
}: SessionsPageProps) {
  const t = useT()
  const sessionListRef = useRef<SessionListHandle>(null)
  return (
    <section data-testid="sessions-page" className="flex min-w-0 flex-col gap-6">
      <header>
        <Panel elevation="surface">
          <h1
            id={SESSIONS_HEADING_ID}
            tabIndex={-1}
            className="rounded-ui text-2xl text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring lg:text-3xl"
          >
            {t('auth.sessions.pageTitle')}
          </h1>
          <p className="mt-2 text-sm text-text-muted">{t('auth.sessions.pageSubtitle')}</p>
        </Panel>
      </header>
      <ProfileSecuritySection
        scope={scope}
        account={account}
        activity={activity}
        store={store}
        readOnly={readOnly}
        onPasswordChanged={() => sessionListRef.current?.reload()}
      />
      <CoachingPreferencesSection scope={scope} activity={activity} readOnly={readOnly} />
      <DojoCosmeticsPanel scope={scope} activity={activity} readOnly={readOnly} />
      <SessionList
        ref={sessionListRef}
        scope={scope}
        account={account}
        offlineReady={offlineReady}
        activity={activity}
        store={store}
        readOnly={readOnly}
        onLoggedOut={onLoggedOut}
      />
    </section>
  )
}

export function NotFoundPage({
  homeHref,
  onNavigateHome,
}: {
  homeHref: string
  onNavigateHome: () => void
}) {
  const t = useT()
  return (
    <section data-testid="not-found-page" className="flex min-w-0 flex-col gap-6">
      <Panel elevation="surface">
        <div className="flex flex-col items-start gap-4">
          <h1
            id={NOT_FOUND_HEADING_ID}
            tabIndex={-1}
            className="rounded-ui text-2xl text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring lg:text-3xl"
          >
            {t('shell.notFound.title')}
          </h1>
          <p className="text-sm text-text-muted">{t('shell.notFound.body')}</p>
          <a
            href={homeHref}
            onClick={(event) => {
              if (shouldInterceptLinkClick(event)) {
                event.preventDefault()
                onNavigateHome()
              }
            }}
            className="inline-flex min-h-11 items-center rounded-ui border border-border-strong px-4 font-bold text-text-primary hover:border-text-primary hover:bg-bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t('shell.notFound.action')}
          </a>
        </div>
      </Panel>
    </section>
  )
}
