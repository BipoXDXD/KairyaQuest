import { useId, useState, type FormEvent } from 'react'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { Button, Field, Panel, StatusLine } from '../../shared/ui'
import { shouldInterceptLinkClick } from '../../shared/ui/linkNavigation'
import * as api from './api'
import { authErrorKey, extractAndStripHashToken } from './authUi'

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
  const emailError =
    attempted && trimmedEmail === '' ? t('auth.validation.emailRequired') : undefined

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
    if (trimmedEmail === '') return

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
          <h2 id={titleId} className="text-xl text-text-primary">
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
            <StatusLine tone={confirmed ? 'success' : 'neutral'}>
              {confirmed ? t('auth.verify.confirmed') : ''}
            </StatusLine>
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
            <StatusLine tone={requested ? 'success' : 'neutral'}>
              {requested ? t('auth.verify.requested') : ''}
            </StatusLine>
            <div>
              <Button type="submit" variant="primary" loading={submitting}>
                {t(submitting ? 'auth.verify.requesting' : 'auth.verify.requestAction')}
              </Button>
            </div>
          </form>
        )}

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
              {t('auth.verify.toLogin')}
            </a>
          </div>
        )}
      </div>
    </Panel>
  )
}
