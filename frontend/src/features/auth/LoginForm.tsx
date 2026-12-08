import { useEffect, useId, useState, type FormEvent } from 'react'
import { safeReturnPath } from '../../app/routes'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import type { SessionScope } from '../../shared/types/account'
import { Button, Field, Panel } from '../../shared/ui'
import { AuthLinks, type AuthLinkItem } from './AuthLinks'
import {
  MAX_PASSWORD_LENGTH,
  authErrorKey,
  emailValidationKey,
  loginPasswordValidationKey,
  oauthErrorKey,
} from './authUi'
import { GoogleSignInButton } from './GoogleSignInButton'
import { PasswordField } from './PasswordField'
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
  const [errorKey, setErrorKey] = useState<MessageKey | null>(() => {
    const params = new URLSearchParams(window.location.search)
    return oauthErrorKey(params.get('oauth_error'))
  })

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (!params.has('oauth_error')) return
    params.delete('oauth_error')
    const nextSearch = params.toString()
    const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`
    window.history.replaceState(window.history.state, '', cleanUrl)
  }, [])

  const trimmedEmail = email.trim()
  const emailIssue = emailValidationKey(email)
  const passwordIssue = loginPasswordValidationKey(password)
  const emailError = attempted && emailIssue !== null ? t(emailIssue) : undefined
  const passwordError = attempted && passwordIssue !== null ? t(passwordIssue) : undefined

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    setAttempted(true)
    setErrorKey(null)
    if (emailIssue !== null || passwordIssue !== null) return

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

  const links: AuthLinkItem[] = []
  if (registerHref) links.push({ href: registerHref, labelKey: 'auth.login.toRegister' })
  if (forgotPasswordHref) links.push({ href: forgotPasswordHref, labelKey: 'auth.login.toForgot' })
  if (verifyEmailHref) links.push({ href: verifyEmailHref, labelKey: 'auth.login.toVerify' })

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="auth-login-form">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={titleId} className="font-display text-2xl text-text-primary">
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

          <PasswordField
            label={t('auth.field.password')}
            autoComplete="current-password"
            maxLength={MAX_PASSWORD_LENGTH}
            value={password}
            onChange={setPassword}
            error={passwordError}
          />

          {errorKey !== null && (
            <p role="alert" className="text-sm text-feedback-danger">
              {t(errorKey)}
            </p>
          )}

          <div className="grid">
            <Button type="submit" variant="primary" loading={submitting}>
              {t(submitting ? 'auth.login.submitting' : 'auth.login.submit')}
            </Button>
          </div>
        </form>

        <GoogleSignInButton returnPath={returnPath} disabled={submitting} />

        <AuthLinks items={links} onNavigate={onNavigate} />
      </div>
    </Panel>
  )
}
