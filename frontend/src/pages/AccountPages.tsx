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
import { ART, LanguageSwitcher, Panel } from '../shared/ui'
import { shouldInterceptLinkClick } from '../shared/ui/linkNavigation'
import { ACCOUNT_HEADING_ID, NOT_FOUND_HEADING_ID, SESSIONS_HEADING_ID } from './headings'

const HERO_PILLAR_KEYS = ['auth.hero.pillar1', 'auth.hero.pillar2', 'auth.hero.pillar3'] as const

function PublicAuthLayout({ children, testId }: { children: ReactNode; testId: string }) {
  const t = useT()
  return (
    <div
      data-testid={testId}
      className="min-h-screen bg-bg-canvas text-text-primary lg:grid lg:grid-cols-2"
    >
      <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 px-4 py-8 lg:order-2 lg:px-8">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src={ART.kairya.avatar}
              alt=""
              width={48}
              height={48}
              className="size-12 shrink-0 rounded-ui border border-border-subtle bg-bg-surface object-cover lg:hidden"
            />
            <div>
              <h1
                id={ACCOUNT_HEADING_ID}
                tabIndex={-1}
                className="rounded-ui font-display text-2xl text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring lg:text-3xl"
              >
                {t('shell.brand.name')}
              </h1>
              <p className="text-sm text-text-muted lg:hidden">{t('shell.brand.tagline')}</p>
            </div>
          </div>
          <LanguageSwitcher persistToServer={false} />
        </header>
        {children}
      </main>

      <aside
        aria-label={t('auth.hero.eyebrow')}
        data-testid="auth-desktop-showcase"
        className="hidden border-r border-border-subtle bg-bg-surface p-12 lg:order-1 lg:flex lg:flex-col lg:justify-between"
      >
        <div className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-between gap-8">
          <div className="flex items-center gap-3">
            <img
              src={ART.kairya.avatar}
              alt=""
              width={48}
              height={48}
              className="size-12 shrink-0 rounded-ui border border-border-subtle bg-bg-raised object-cover"
            />
            <div>
              <p className="font-display text-xl text-text-primary">{t('shell.brand.name')}</p>
              <p className="text-sm text-text-muted">{t('shell.brand.tagline')}</p>
            </div>
          </div>

          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-3">
              <p className="text-sm font-bold text-action-primary">{t('auth.hero.eyebrow')}</p>
              <h2 className="font-display text-2xl text-text-primary">{t('auth.hero.title')}</h2>
              <p className="text-base text-text-muted">{t('auth.hero.description')}</p>
            </div>

            <div className="overflow-hidden rounded-ui border border-border-subtle bg-bg-raised">
              <img
                src={ART.scenes.hq}
                alt=""
                width={1280}
                height={720}
                className="w-full object-cover"
              />
              <div className="flex items-center gap-4 border-t border-border-subtle bg-bg-surface p-4">
                <img
                  src={ART.kairya.portrait}
                  alt=""
                  width={48}
                  height={48}
                  className="size-12 shrink-0 rounded-ui border border-border-subtle bg-bg-canvas object-cover"
                />
                <p className="text-sm text-text-muted">{t('auth.hero.kairyaNote')}</p>
              </div>
            </div>
          </div>

          <ul className="flex flex-col gap-3 border-t border-border-subtle pt-6">
            {HERO_PILLAR_KEYS.map((key) => (
              <li key={key} className="flex items-center gap-3 text-sm text-text-muted">
                <span aria-hidden="true" className="inline-flex shrink-0 text-action-primary">
                  <svg
                    viewBox="0 0 24 24"
                    width="16"
                    height="16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M5 12.5 10 17.5 19 7" />
                  </svg>
                </span>
                <span>{t(key)}</span>
              </li>
            ))}
          </ul>
        </div>
      </aside>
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
  returnPath,
  loginHref,
  onNavigate,
}: Pick<PublicAccountPageProps, 'returnPath' | 'loginHref' | 'onNavigate'>) {
  return (
    <PublicAuthLayout testId="register-page">
      <RegisterForm returnPath={returnPath} loginHref={loginHref} onNavigate={onNavigate} />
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
