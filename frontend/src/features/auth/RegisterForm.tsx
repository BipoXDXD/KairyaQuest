import { useId, useState, type FormEvent } from 'react'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { Button, Field, Panel, StatusLine } from '../../shared/ui'
import { shouldInterceptLinkClick } from '../../shared/ui/linkNavigation'
import * as api from './api'
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  authErrorKey,
  passwordValidationKey,
} from './authUi'

export interface RegisterFormProps {
  loginHref?: string
  onNavigate?: (path: string) => void
}

export function RegisterForm({ loginHref, onNavigate }: RegisterFormProps) {
  const t = useT()
  const titleId = useId()
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null)

  const trimmedName = displayName.trim()
  const trimmedEmail = email.trim()
  const passwordIssue = passwordValidationKey(password)

  const nameError =
    attempted && trimmedName === '' ? t('auth.validation.displayNameRequired') : undefined
  const emailError =
    attempted && trimmedEmail === '' ? t('auth.validation.emailRequired') : undefined
  const passwordError = attempted && passwordIssue !== null ? t(passwordIssue) : undefined

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    setAttempted(true)
    setErrorKey(null)
    setAccepted(false)
    if (trimmedName === '' || trimmedEmail === '' || passwordIssue !== null) {
      return
    }

    setSubmitting(true)
    try {
      const csrf = await api.getCsrf()
      await api.register({ display_name: trimmedName, email: trimmedEmail, password }, csrf)
      setPassword('')
      setAttempted(false)
      setAccepted(true)
    } catch (error) {
      setErrorKey(authErrorKey(error, 'generic'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="auth-register-form">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={titleId} className="text-xl text-text-primary">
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

          <Field label={t('auth.field.password')} error={passwordError}>
            {(control) => (
              <input
                {...control}
                type="password"
                autoComplete="new-password"
                minLength={MIN_PASSWORD_LENGTH}
                maxLength={MAX_PASSWORD_LENGTH}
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

          <StatusLine tone={accepted ? 'success' : 'neutral'}>
            {accepted ? t('auth.register.accepted') : ''}
          </StatusLine>

          <div>
            <Button type="submit" variant="primary" loading={submitting}>
              {t(submitting ? 'auth.register.submitting' : 'auth.register.submit')}
            </Button>
          </div>
        </form>

        {loginHref && (
          <div className="border-t border-border-subtle pt-4">
            <a
              href={loginHref}
              onClick={(event) => {
                if (onNavigate !== undefined && shouldInterceptLinkClick(event)) {
                  event.preventDefault()
                  onNavigate(loginHref)
                }
              }}
              className="inline-flex min-h-11 items-center rounded-ui px-2 text-sm font-bold text-action-primary underline underline-offset-4 hover:text-action-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t('auth.register.toLogin')}
            </a>
          </div>
        )}
      </div>
    </Panel>
  )
}
