import { useEffect, useId, useState, type SyntheticEvent } from 'react'
import { useLocale } from '../../shared/i18n/useLocale'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { Button, Field, Panel, StatusLine } from '../../shared/ui'
import * as api from './api'
import { AuthLinks } from './AuthLinks'
import {
  MAX_DISPLAY_NAME_LENGTH,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  authErrorKey,
  displayNameValidationKey,
  emailValidationKey,
  passwordValidationKey,
} from './authUi'
import { GoogleSignInButton } from './GoogleSignInButton'
import { PasswordField } from './PasswordField'
import { PasswordRequirements } from './PasswordRequirements'
import { TurnstileWidget } from './TurnstileWidget'

export interface RegisterFormProps {
  returnPath?: string
  loginHref?: string
  onNavigate?: (path: string) => void
}

export function RegisterForm({ returnPath, loginHref, onNavigate }: RegisterFormProps) {
  const t = useT()
  const { locale } = useLocale()
  const titleId = useId()
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [providers, setProviders] = useState<api.AuthProvidersRead>({
    google: false,
    turnstile_site_key: null,
  })
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null)
  const [turnstileResetSignal, setTurnstileResetSignal] = useState(0)
  const [attempted, setAttempted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null)

  useEffect(() => {
    let active = true
    void api
      .getAuthProviders()
      .then((data) => {
        if (active) setProviders(data)
      })
      .catch(() => {
        if (active) setProviders({ google: false, turnstile_site_key: null })
      })
    return () => {
      active = false
    }
  }, [])

  const trimmedName = displayName.trim()
  const trimmedEmail = email.trim()
  const nameIssue = displayNameValidationKey(displayName)
  const emailIssue = emailValidationKey(email)
  const passwordIssue = passwordValidationKey(password)

  const nameError = attempted && nameIssue !== null ? t(nameIssue) : undefined
  const emailError = attempted && emailIssue !== null ? t(emailIssue) : undefined
  const passwordError = attempted && passwordIssue !== null ? t(passwordIssue) : undefined

  function handleTurnstileToken(token: string | null) {
    setTurnstileToken(token)
    if (token !== null) {
      setErrorKey((prev) =>
        prev === 'auth.register.turnstileRequired' || prev === 'auth.error.turnstileFailed'
          ? null
          : prev,
      )
    }
  }

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    setAttempted(true)
    setErrorKey(null)
    setAccepted(false)
    if (nameIssue !== null || emailIssue !== null || passwordIssue !== null) {
      return
    }
    if (providers.turnstile_site_key !== null && turnstileToken === null) {
      setErrorKey('auth.register.turnstileRequired')
      return
    }

    setSubmitting(true)
    try {
      const csrf = await api.getCsrf()
      await api.register(
        {
          display_name: trimmedName,
          email: trimmedEmail,
          password,
          ...(turnstileToken !== null ? { turnstile_token: turnstileToken } : {}),
        },
        csrf,
      )
      setPassword('')
      setAttempted(false)
      setAccepted(true)
    } catch (error) {
      setErrorKey(authErrorKey(error, 'generic'))
    } finally {
      if (providers.turnstile_site_key !== null) {
        setTurnstileToken(null)
        setTurnstileResetSignal((count) => count + 1)
      }
      setSubmitting(false)
    }
  }

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="auth-register-form">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={titleId} className="font-display text-2xl text-text-primary">
            {t('auth.register.title')}
          </h2>
          <p className="text-sm text-text-muted">{t('auth.register.subtitle')}</p>
        </div>

        <form noValidate onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
          <Field label={t('auth.field.displayName')} error={nameError}>
            {(control) => (
              <input
                {...control}
                type="text"
                autoComplete="name"
                maxLength={MAX_DISPLAY_NAME_LENGTH}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            )}
          </Field>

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

          <div className="flex flex-col gap-2">
            <PasswordField
              label={t('auth.field.password')}
              autoComplete="new-password"
              minLength={MIN_PASSWORD_LENGTH}
              maxLength={MAX_PASSWORD_LENGTH}
              value={password}
              onChange={setPassword}
              error={passwordError}
            />
            <PasswordRequirements password={password} />
          </div>

          {providers.turnstile_site_key !== null && (
            <TurnstileWidget
              key={`${providers.turnstile_site_key}:${locale}`}
              siteKey={providers.turnstile_site_key}
              resetSignal={turnstileResetSignal}
              onToken={handleTurnstileToken}
            />
          )}

          {errorKey !== null && (
            <p role="alert" className="text-sm text-feedback-danger">
              {t(errorKey)}
            </p>
          )}

          <div className={accepted ? undefined : 'sr-only'}>
            <StatusLine tone={accepted ? 'success' : 'neutral'}>
              {accepted ? t('auth.register.accepted') : ''}
            </StatusLine>
          </div>

          <div className="grid">
            <Button type="submit" variant="primary" loading={submitting}>
              {t(submitting ? 'auth.register.submitting' : 'auth.register.submit')}
            </Button>
          </div>
        </form>

        <GoogleSignInButton
          returnPath={returnPath}
          disabled={submitting}
          enabled={providers.google}
        />

        <AuthLinks
          items={loginHref ? [{ href: loginHref, labelKey: 'auth.register.toLogin' }] : []}
          onNavigate={onNavigate}
        />
      </div>
    </Panel>
  )
}
