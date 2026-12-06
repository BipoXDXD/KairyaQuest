import { useId, useState, type FormEvent, type MouseEvent } from 'react'
import { safeReturnPath } from '../../app/routes'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import type { SessionScope } from '../../shared/types/account'
import { Button, Field, Panel } from '../../shared/ui'
import { shouldInterceptLinkClick } from '../../shared/ui/linkNavigation'
import { authErrorKey } from './authUi'
import { sessionStore, type SessionStore } from './sessionStore'

export interface LoginFormProps {
  store?: SessionStore
  returnPath?: string
  onSuccess?: (scope: SessionScope, returnPath: string) => void
  registerHref?: string
  forgotPasswordHref?: string
  verifyEmailHref?: string
  onNavigate?: (path: string) => void
}

export function LoginForm({
  store = sessionStore,
  returnPath,
  onSuccess,
  registerHref,
  forgotPasswordHref,
  verifyEmailHref,
  onNavigate,
}: LoginFormProps) {
  const t = useT()
  const titleId = useId()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null)

  const trimmedEmail = email.trim()
  const emailError =
    attempted && trimmedEmail === '' ? t('auth.validation.emailRequired') : undefined
  const passwordError =
    attempted && password === '' ? t('auth.validation.passwordRequired') : undefined

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    setAttempted(true)
    setErrorKey(null)
    if (trimmedEmail === '' || password === '') return

    setSubmitting(true)
    try {
      const scope = await store.login({ email: trimmedEmail, password })
      setPassword('')
      setAttempted(false)
      onSuccess?.(scope, safeReturnPath(returnPath))
    } catch (error) {
      setErrorKey(authErrorKey(error, 'login'))
    } finally {
      setSubmitting(false)
    }
  }

  function handleLinkClick(href: string) {
    return (event: MouseEvent<HTMLAnchorElement>) => {
      if (onNavigate !== undefined && shouldInterceptLinkClick(event)) {
        event.preventDefault()
        onNavigate(href)
      }
    }
  }

  const links: { href: string; labelKey: MessageKey }[] = []
  if (registerHref) links.push({ href: registerHref, labelKey: 'auth.login.toRegister' })
  if (forgotPasswordHref) links.push({ href: forgotPasswordHref, labelKey: 'auth.login.toForgot' })
  if (verifyEmailHref) links.push({ href: verifyEmailHref, labelKey: 'auth.login.toVerify' })

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="auth-login-form">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={titleId} className="text-xl text-text-primary">
            {t('auth.login.title')}
          </h2>
          <p className="text-sm text-text-muted">{t('auth.login.subtitle')}</p>
        </div>

        <form noValidate onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
          <Field label={t('auth.field.email')} error={emailError}>
            {(control) => (
              <input
                {...control}
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            )}
          </Field>

          <Field label={t('auth.field.password')} error={passwordError}>
            {(control) => (
              <input
                {...control}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            )}
          </Field>

          {errorKey !== null && (
            <p role="alert" className="text-sm text-feedback-danger">
              {t(errorKey)}
            </p>
          )}

          <div>
            <Button type="submit" variant="primary" loading={submitting}>
              {t(submitting ? 'auth.login.submitting' : 'auth.login.submit')}
            </Button>
          </div>
        </form>

        {links.length > 0 && (
          <div className="flex flex-wrap gap-3 border-t border-border-subtle pt-4">
            {links.map((item) => (
              <a
                key={item.href}
                href={item.href}
                onClick={handleLinkClick(item.href)}
                className="inline-flex min-h-11 items-center rounded-ui px-2 text-sm font-bold text-action-primary underline underline-offset-4 hover:text-action-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                {t(item.labelKey)}
              </a>
            ))}
          </div>
        )}
      </div>
    </Panel>
  )
}
