import { useId, useState, type FormEvent } from 'react'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { Button, Field, Panel, StatusLine } from '../../shared/ui'
import * as api from './api'
import { AuthLinks, type AuthLinkItem } from './AuthLinks'
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  authErrorKey,
  emailValidationKey,
  extractAndStripHashToken,
  passwordValidationKey,
} from './authUi'
import { PasswordField } from './PasswordField'
import { PasswordRequirements } from './PasswordRequirements'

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
  const emailIssue = emailValidationKey(email)
  const passwordIssue = passwordValidationKey(password)
  const emailError = attempted && emailIssue !== null ? t(emailIssue) : undefined
  const passwordError = attempted && passwordIssue !== null ? t(passwordIssue) : undefined

  async function handleRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    setAttempted(true)
    setErrorKey(null)
    setRequested(false)
    if (emailIssue !== null) return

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

  const linkItems: AuthLinkItem[] = []
  if (loginHref) linkItems.push({ href: loginHref, labelKey: 'auth.reset.toLogin' })
  if (mode === 'confirm' && forgotPasswordHref) {
    linkItems.push({ href: forgotPasswordHref, labelKey: 'auth.reset.toRequest' })
  }

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="auth-password-reset">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={titleId} className="font-display text-2xl text-text-primary">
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

            <div className={requested ? undefined : 'sr-only'}>
              <StatusLine tone={requested ? 'success' : 'neutral'}>
                {requested ? t('auth.reset.requested') : ''}
              </StatusLine>
            </div>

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
            <div className="flex flex-col gap-2">
              <PasswordField
                label={t('auth.field.newPassword')}
                autoComplete="new-password"
                minLength={MIN_PASSWORD_LENGTH}
                maxLength={MAX_PASSWORD_LENGTH}
                readOnly={confirmed}
                value={password}
                onChange={setPassword}
                error={passwordError}
              />
              <PasswordRequirements password={password} />
            </div>

            {errorKey !== null && (
              <p role="alert" className="text-sm text-feedback-danger">
                {t(errorKey)}
              </p>
            )}

            <div className={confirmed ? undefined : 'sr-only'}>
              <StatusLine tone={confirmed ? 'success' : 'neutral'}>
                {confirmed ? t('auth.reset.confirmed') : ''}
              </StatusLine>
            </div>

            {!confirmed && (
              <div>
                <Button type="submit" variant="primary" loading={submitting}>
                  {t(submitting ? 'auth.reset.confirming' : 'auth.reset.confirmAction')}
                </Button>
              </div>
            )}
          </form>
        )}

        <AuthLinks items={linkItems} onNavigate={onNavigate} />
      </div>
    </Panel>
  )
}
