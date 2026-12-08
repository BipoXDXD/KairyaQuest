import { useId, useState, type FormEvent } from 'react'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { Button, Field, Panel, StatusLine } from '../../shared/ui'
import * as api from './api'
import { AuthLinks } from './AuthLinks'
import { authErrorKey, emailValidationKey, extractAndStripHashToken } from './authUi'

export interface VerifyEmailProps {
  loginHref?: string
  onNavigate?: (path: string) => void
}

export function VerifyEmail({ loginHref, onNavigate }: VerifyEmailProps) {
  const t = useT()
  const titleId = useId()
  const [token] = useState<string | null>(() => extractAndStripHashToken())
  const [email, setEmail] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [requested, setRequested] = useState(false)
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null)

  const trimmedEmail = email.trim()
  const emailIssue = emailValidationKey(email)
  const emailError = attempted && emailIssue !== null ? t(emailIssue) : undefined

  async function handleConfirm(activeToken: string) {
    setSubmitting(true)
    setErrorKey(null)
    try {
      const csrf = await api.getCsrf()
      await api.confirmEmailVerification(activeToken, csrf)
      setConfirmed(true)
    } catch (error) {
      setErrorKey(authErrorKey(error, 'token'))
    } finally {
      setSubmitting(false)
    }
  }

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
      await api.requestEmailVerification(trimmedEmail, csrf)
      setAttempted(false)
      setRequested(true)
    } catch (error) {
      setErrorKey(authErrorKey(error, 'generic'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="auth-verify-email">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={titleId} className="font-display text-2xl text-text-primary">
            {t('auth.verify.title')}
          </h2>
          <p className="text-sm text-text-muted">
            {t(token !== null ? 'auth.verify.confirmPrompt' : 'auth.verify.requestSubtitle')}
          </p>
        </div>

        {token !== null ? (
          <div className="flex flex-col gap-4">
            {errorKey !== null && (
              <p role="alert" className="text-sm text-feedback-danger">
                {t(errorKey)}
              </p>
            )}
            <div className={confirmed ? undefined : 'sr-only'}>
              <StatusLine tone={confirmed ? 'success' : 'neutral'}>
                {confirmed ? t('auth.verify.confirmed') : ''}
              </StatusLine>
            </div>
            {!confirmed && (
              <div>
                <Button
                  variant="primary"
                  loading={submitting}
                  onClick={() => void handleConfirm(token)}
                >
                  {t(submitting ? 'auth.verify.confirming' : 'auth.verify.confirmAction')}
                </Button>
              </div>
            )}
          </div>
        ) : (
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
                {requested ? t('auth.verify.requested') : ''}
              </StatusLine>
            </div>
            <div>
              <Button type="submit" variant="primary" loading={submitting}>
                {t(submitting ? 'auth.verify.requesting' : 'auth.verify.requestAction')}
              </Button>
            </div>
          </form>
        )}

        <AuthLinks
          items={loginHref ? [{ href: loginHref, labelKey: 'auth.verify.toLogin' }] : []}
          onNavigate={onNavigate}
        />
      </div>
    </Panel>
  )
}
