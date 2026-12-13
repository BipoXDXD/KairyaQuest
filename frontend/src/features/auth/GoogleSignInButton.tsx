import { useEffect, useState } from 'react'
import { useT } from '../../shared/i18n/useT'
import * as api from './api'
import { buildGoogleStartHref } from './authUi'

export interface GoogleSignInButtonProps {
  returnPath?: string
  disabled?: boolean
  enabled?: boolean
}

/**
 * Botão server-side de acesso via Google OAuth 2.0 + PKCE.
 * Só exibe quando `GET /api/auth/providers` confirma `{ google: true }`.
 */
export function GoogleSignInButton({
  returnPath,
  disabled = false,
  enabled,
}: GoogleSignInButtonProps) {
  const t = useT()
  const [fetchedEnabled, setFetchedEnabled] = useState(false)

  useEffect(() => {
    if (enabled !== undefined) return
    let active = true
    void api
      .getAuthProviders()
      .then((providers) => {
        if (active) setFetchedEnabled(providers.google)
      })
      .catch(() => {
        if (active) setFetchedEnabled(false)
      })
    return () => {
      active = false
    }
  }, [enabled])

  const googleEnabled = enabled ?? fetchedEnabled
  if (!googleEnabled) {
    return null
  }

  return (
    <div className="flex flex-col gap-3" data-testid="auth-google-section">
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="flex-1 border-t border-border-subtle" />
        <span className="text-xs text-text-muted">{t('auth.google.divider')}</span>
        <span aria-hidden="true" className="flex-1 border-t border-border-subtle" />
      </div>
      <a
        href={buildGoogleStartHref(returnPath)}
        aria-disabled={disabled || undefined}
        onClick={(event) => {
          if (disabled) event.preventDefault()
        }}
        data-testid="auth-google-button"
        className="inline-flex min-h-11 w-full items-center justify-center gap-3 rounded-ui border border-border-strong bg-bg-raised px-4 py-2 text-base font-bold text-text-primary hover:bg-bg-canvas focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring aria-disabled:pointer-events-none aria-disabled:opacity-60"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
          <path
            fill="#4285F4"
            d="M21.6 12.23c0-.7-.06-1.37-.18-2.02H12v3.83h5.38a4.6 4.6 0 0 1-2 3.02v2.5h3.23c1.89-1.74 2.99-4.3 2.99-7.33Z"
          />
          <path
            fill="#34A853"
            d="M12 22c2.7 0 4.96-.9 6.61-2.44l-3.23-2.5c-.9.6-2.04.96-3.38.96-2.6 0-4.8-1.76-5.58-4.12H3.08v2.58A10 10 0 0 0 12 22Z"
          />
          <path
            fill="#FBBC05"
            d="M6.42 13.9a6 6 0 0 1 0-3.8V7.52H3.08a10 10 0 0 0 0 8.96l3.34-2.58Z"
          />
          <path
            fill="#EA4335"
            d="M12 5.98c1.47 0 2.79.5 3.83 1.5l2.87-2.87C16.95 2.98 14.7 2 12 2A10 10 0 0 0 3.08 7.52l3.34 2.58C7.2 7.74 9.4 5.98 12 5.98Z"
          />
        </svg>
        <span>{t('auth.google.continue')}</span>
      </a>
    </div>
  )
}
