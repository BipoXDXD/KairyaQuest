import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { dispatchPendingRevocations, sessionStore, type SessionStore } from '../features/auth'
import { ReminderDeviceSync } from '../features/reminders'
import {
  DeleteAccountPage,
  ForgotPasswordPage,
  LoginPage,
  RegisterPage,
  ResetPasswordPage,
  VerifyEmailPage,
} from '../pages/AccountPages'
import { PrivacyPolicyPage, TermsOfUsePage } from '../pages/LegalPages'
import { ACCOUNT_HEADING_ID, LEGAL_HEADING_ID } from '../pages/headings'
import type { WorkerRegistrationResult } from '../pwa/registerWorker'
import { ApiError } from '../shared/api/client'
import { ServerLocaleSync } from '../shared/i18n/ServerLocaleSync'
import { useT } from '../shared/i18n/useT'
import { LocalStorageError } from '../shared/storage/types'
import { Button, LanguageSwitcher, Panel } from '../shared/ui'
import type { Area } from './areas'
import { navigate } from './navigationStore'
import {
  APP_PATHS,
  canonicalLegalAlias,
  parseAppRoute,
  safeReturnPath,
  type AppRoute,
} from './routes'
import { useAppRoute } from './useAppRoute'

const LazyAppShell = lazy(() => import('./AppShell').then((m) => ({ default: m.AppShell })))
const ignoreAsyncError = () => undefined

export interface AccountGateProps {
  store?: SessionStore
  workerRegistration?: Promise<WorkerRegistrationResult> | WorkerRegistrationResult | null
}

function isAuthRoute(route: AppRoute): boolean {
  return (
    route.kind === 'login' ||
    route.kind === 'register' ||
    route.kind === 'verify-email' ||
    route.kind === 'forgot-password' ||
    route.kind === 'reset-password' ||
    route.kind === 'delete-account'
  )
}

function isLegalRoute(route: AppRoute): boolean {
  return route.kind === 'privacy' || route.kind === 'terms'
}

function isUnauthenticatedError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === 401 || error.status === 403 || error.code === 'session_changed'
  }
  return error instanceof LocalStorageError && error.code === 'stale_session'
}

function isOfflineOrNetworkFailure(error: unknown): boolean {
  if (!navigator.onLine) return true
  if (error instanceof ApiError) {
    return error.kind === 'network' || error.kind === 'timeout'
  }
  return false
}

/**
 * Portão de autenticação da aplicação:
 * - Bootstrap único seguro em React StrictMode.
 * - Conserva `safeReturnPath` em memória (nunca na URL).
 * - Revalida em `pageshow.persisted` (BFCache) desmontando estado privado antes.
 * - Monta `ServerLocaleSync` e `ReminderDeviceSync` somente quando autenticado online, e chaveia
 *   `<AppShell>` por `accountId + epoch` para isolar contas.
 */
export function AccountGate({
  store = sessionStore,
  workerRegistration = null,
}: AccountGateProps = {}) {
  const t = useT()
  const route = useAppRoute()
  const session = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [bootstrapped, setBootstrapped] = useState(() => store.getSnapshot().status !== 'anonymous')
  const [returnPath, setReturnPath] = useState<string>(() =>
    safeReturnPath(window.location.pathname),
  )
  const mountedRef = useRef(true)
  const [shellFocus, setShellFocus] = useState<Area | null>(null)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const navigateIfMounted = (path: string, resetReturn = false) => {
    if (!mountedRef.current) return
    if (resetReturn) setReturnPath(APP_PATHS.headquarters)
    navigate(path, { replace: true })
  }

  useEffect(() => {
    let active = true
    const runBootstrap = () => {
      void store
        .bootstrap()
        .catch(ignoreAsyncError)
        .finally(() => {
          if (active) setBootstrapped(true)
        })
      if (navigator.onLine) {
        void dispatchPendingRevocations().catch(ignoreAsyncError)
      }
    }
    void Promise.resolve().then(() => {
      if (!active) return
      if (store.getSnapshot().status === 'anonymous') {
        runBootstrap()
      } else {
        setBootstrapped(true)
      }
    })
    const onOnline = () => {
      void dispatchPendingRevocations().catch(ignoreAsyncError)
      if (store.getSnapshot().status === 'offline') {
        void store.bootstrap().catch(ignoreAsyncError)
      }
    }
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        runBootstrap()
      }
    }
    window.addEventListener('online', onOnline)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      active = false
      window.removeEventListener('online', onOnline)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [store])

  const publicRoute = isAuthRoute(route) || isLegalRoute(route)
  const waitingInitialBootstrap = !bootstrapped && session.status === 'anonymous'
  const authenticated =
    (session.status === 'authenticated' || session.status === 'offline') && session.scope !== null
  const rejectedToLogin =
    !waitingInitialBootstrap &&
    (session.status === 'anonymous' ||
      (session.status === 'error' && isUnauthenticatedError(session.error)))

  useEffect(() => {
    const canonical = canonicalLegalAlias(window.location.pathname)
    if (canonical !== null) {
      navigate(canonical, { replace: true })
    }
  }, [route])

  useEffect(() => {
    let cancelled = false
    if (!publicRoute && rejectedToLogin) {
      const candidate = safeReturnPath(window.location.pathname)
      void Promise.resolve().then(() => {
        if (cancelled) return
        setReturnPath(candidate)
        navigate(APP_PATHS.login, { replace: true })
      })
    } else if (authenticated && (route.kind === 'login' || route.kind === 'register')) {
      navigate(safeReturnPath(returnPath), { replace: true })
    }
    return () => {
      cancelled = true
    }
  }, [authenticated, publicRoute, rejectedToLogin, returnPath, route.kind])

  const navigatePublic = (path: string) => {
    navigate(path)
    document.getElementById(ACCOUNT_HEADING_ID)?.focus()
  }

  const navigateWithFocus = (path: string) => {
    const targetRoute = parseAppRoute(path)
    // O app chega por `lazy`: o título só existe depois, e é o `AppShell` que o foca.
    const area =
      authenticated && (targetRoute.kind === 'headquarters' || targetRoute.kind === 'sessions')
        ? targetRoute.kind
        : null
    flushSync(() => {
      setShellFocus(area)
      navigate(path)
    })
    if (area !== null) return
    const headingId = isLegalRoute(targetRoute) ? LEGAL_HEADING_ID : ACCOUNT_HEADING_ID
    document.getElementById(headingId)?.focus()
  }

  const publicProps = {
    store,
    returnPath,
    loginHref: APP_PATHS.login,
    registerHref: APP_PATHS.register,
    forgotPasswordHref: APP_PATHS.forgotPassword,
    verifyEmailHref: APP_PATHS.verifyEmail,
    onNavigate: navigatePublic,
  }

  const checkingFallback = (
    <div className="min-h-screen bg-bg-canvas text-text-primary">
      <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-4 px-4 py-8">
        <Panel>
          <p role="status" className="text-sm text-text-muted">
            {t('auth.gate.checking')}
          </p>
        </Panel>
      </main>
    </div>
  )

  if (route.kind === 'privacy') {
    return <PrivacyPolicyPage authenticated={authenticated} onNavigate={navigateWithFocus} />
  }
  if (route.kind === 'terms') {
    return <TermsOfUsePage authenticated={authenticated} onNavigate={navigateWithFocus} />
  }
  if (route.kind === 'register' && !authenticated) return <RegisterPage {...publicProps} />
  if (route.kind === 'verify-email') return <VerifyEmailPage {...publicProps} />
  if (route.kind === 'forgot-password') return <ForgotPasswordPage {...publicProps} />
  if (route.kind === 'reset-password') return <ResetPasswordPage {...publicProps} />
  if (route.kind === 'delete-account') {
    return (
      <DeleteAccountPage
        store={store}
        homeHref={APP_PATHS.headquarters}
        loginHref={APP_PATHS.login}
        accountHref={APP_PATHS.sessions}
        onNavigate={navigateWithFocus}
      />
    )
  }

  if (authenticated && session.scope !== null) {
    return (
      <>
        {session.status === 'authenticated' && (
          <>
            <ServerLocaleSync />
            <ReminderDeviceSync scope={session.scope} />
          </>
        )}
        <Suspense fallback={checkingFallback}>
          <LazyAppShell
            key={`${session.scope.accountId}:${String(session.scope.epoch)}`}
            scope={session.scope}
            account={session.account}
            offlineReady={session.offlineReady}
            offline={session.status === 'offline'}
            store={store}
            workerRegistration={workerRegistration}
            initialFocus={shellFocus}
            onLoggedOut={() => navigateIfMounted(APP_PATHS.login, true)}
          />
        </Suspense>
      </>
    )
  }

  if (waitingInitialBootstrap || (session.status === 'loading' && route.kind !== 'login')) {
    return checkingFallback
  }

  if (rejectedToLogin || route.kind === 'login') {
    return (
      <LoginPage
        {...publicProps}
        onAuthenticated={(_scope, validatedReturn) =>
          navigateIfMounted(safeReturnPath(validatedReturn))
        }
      />
    )
  }

  const offlineError = isOfflineOrNetworkFailure(session.error)
  return (
    <div className="min-h-screen bg-bg-canvas text-text-primary">
      <main
        data-testid="account-gate-error"
        className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 px-4 py-8"
      >
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-display text-2xl text-text-primary">{t('shell.brand.name')}</h1>
          <LanguageSwitcher persistToServer={false} />
        </header>
        <Panel>
          <div className="flex flex-col items-start gap-4">
            <p role="alert" className="text-sm text-feedback-danger">
              {t(offlineError ? 'auth.gate.offlineExpired' : 'auth.gate.bootstrapError')}
            </p>
            <div className="flex flex-wrap gap-3">
              <Button
                variant="primary"
                onClick={() => void store.bootstrap().catch(ignoreAsyncError)}
              >
                {t('auth.gate.retry')}
              </Button>
              <Button variant="secondary" onClick={() => navigatePublic(APP_PATHS.login)}>
                {t('auth.gate.goToLogin')}
              </Button>
            </div>
          </div>
        </Panel>
      </main>
    </div>
  )
}
