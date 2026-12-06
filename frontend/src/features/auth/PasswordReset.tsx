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
  extractAndStripHashToken,
  passwordValidationKey,
} from './authUi'

export interface PasswordResetProps {
  mode: 'request' | 'confirm'
  loginHref?: string
  forgotPasswordHref?: string
  onNavigate?: (path: string) => void
}

export function PasswordReset({
  mode,
  loginHref,
  forgotPasswordHref,
  onNavigate,
}: PasswordResetProps) {
  const t = useT()
  const titleId = useId()
  const [token] = useState<string | null>(() =>
    mode === 'confirm' ? extractAndStripHashToken() : null,
  )
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [requested, setRequested] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null)

  const trimmedEmail = email.trim()
  const passwordIssue = passwordValidationKey(password)
  const emailError =
    attempted && trimmedEmail === '' ? t('auth.validation.emailRequired') : undefined
  const passwordError = attempted && passwordIssue !== null ? t(passwordIssue) : undefined

  async function handleRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    setAttempted(true)
    setErrorKey(null)
    setRequested(false)
    if (trimmedEmail === '') return

    setSubmitting(true)
    try {
      const csrf = await api.getCsrf()
      await api.requestPasswordReset(trimmedEmail, csrf)
      setAttempted(false)
      setRequested(true)
    } catch (error) {
      setErrorKey(authErrorKey(error, 'generic'))
    } finally {
      setSubmitting(false)
    }
  }

  async function handleConfirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || token === null || confirmed) return
    setAttempted(true)
    setErrorKey(null)
    if (passwordIssue !== null) return

    setSubmitting(true)
    try {
      const csrf = await api.getCsrf()
      await api.confirmPasswordReset(token, password, csrf)
      setPassword('')
      setAttempted(false)
      setConfirmed(true)
    } catch (error) {
      setPassword('')
      setErrorKey(authErrorKey(error, 'token'))
    } finally {
      setSubmitting(false)
    }
  }

  const linkItems: { href: string; labelKey: MessageKey }[] = []
  if (loginHref) linkItems.push({ href: loginHref, labelKey: 'auth.reset.toLogin' })
  if (mode === 'confirm' && forgotPasswordHref) {
    linkItems.push({ href: forgotPasswordHref, labelKey: 'auth.reset.toRequest' })
  }

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="auth-password-reset">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={titleId} className="text-xl text-text-primary">
            {t(mode === 'confirm' ? 'auth.reset.confirmTitle' : 'auth.reset.requestTitle')}
          </h2>
          <p className="text-sm text-text-muted">
            {t(mode === 'confirm' ? 'auth.reset.confirmSubtitle' : 'auth.reset.requestSubtitle')}
          </p>
        </div>

        {mode === 'request' ? (
          <form noValidate onSubmit={(e) => void handleRequest(e)} className="flex flex-col gap-4">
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

            {errorKey !== null && (
              <p role="alert" className="text-sm text-feedback-danger">
                {t(errorKey)}
              </p>
            )}

            <StatusLine tone={requested ? 'success' : 'neutral'}>
              {requested ? t('auth.reset.requested') : ''}
            </StatusLine>

            <div>
              <Button type="submit" variant="primary" loading={submitting}>
                {t(submitting ? 'auth.reset.requesting' : 'auth.reset.requestAction')}
              </Button>
            </div>
          </form>
        ) : token === null ? (
          <p role="alert" className="text-sm text-feedback-danger">
            {t('auth.reset.missingToken')}
          </p>
        ) : (
          <form noValidate onSubmit={(e) => void handleConfirm(e)} className="flex flex-col gap-4">
            <Field label={t('auth.field.newPassword')} error={passwordError}>
              {(control) => (
                <input
                  {...control}
                  type="password"
                  autoComplete="new-password"
                  minLength={MIN_PASSWORD_LENGTH}
                  maxLength={MAX_PASSWORD_LENGTH}
                  readOnly={confirmed}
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

            <StatusLine tone={confirmed ? 'success' : 'neutral'}>
              {confirmed ? t('auth.reset.confirmed') : ''}
            </StatusLine>

            {!confirmed && (
              <div>
                <Button type="submit" variant="primary" loading={submitting}>
                  {t(submitting ? 'auth.reset.confirming' : 'auth.reset.confirmAction')}
                </Button>
              </div>
            )}
          </form>
        )}

        {linkItems.length > 0 && (
          <div className="flex flex-wrap gap-3 border-t border-border-subtle pt-4">
            {linkItems.map((item) => (
              <a
                key={item.href}
                href={item.href}
                onClick={(event) => {
                  if (onNavigate !== undefined && shouldInterceptLinkClick(event)) {
                    event.preventDefault()
                    onNavigate(item.href)
                  }
                }}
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
