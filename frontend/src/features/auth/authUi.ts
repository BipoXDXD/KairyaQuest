import { ApiError } from '../../shared/api/client'
import type { MessageKey } from '../../shared/i18n/catalog'

export const MIN_PASSWORD_LENGTH = 15
export const MAX_PASSWORD_LENGTH = 128

export function passwordValidationKey(password: string): MessageKey | null {
  if (password === '') return 'auth.validation.passwordRequired'
  if (password.length < MIN_PASSWORD_LENGTH) return 'auth.validation.passwordTooShort'
  if (password.length > MAX_PASSWORD_LENGTH) return 'auth.validation.passwordTooLong'
  return null
}

export function authErrorKey(error: unknown, context: 'login' | 'token' | 'generic'): MessageKey {
  if (error instanceof ApiError) {
    if (error.kind === 'network' || error.kind === 'timeout') {
      return 'auth.error.offline'
    }
    if (error.status === 429) {
      return 'auth.error.rateLimited'
    }
    if (context === 'login' && (error.status === 401 || error.status === 403)) {
      return error.code === 'email_not_verified'
        ? 'auth.error.emailNotVerified'
        : 'auth.error.invalidCredentials'
    }
    if (
      context === 'token' &&
      (error.status === 400 || error.status === 401 || error.status === 404 || error.status === 410)
    ) {
      return 'auth.error.invalidToken'
    }
  }
  return 'auth.error.generic'
}

/**
 * Lê `#token=...` apenas na tela de verificação/redefinição e remove o fragmento
 * do histórico antes de qualquer POST para não vazar em referrers, logs ou estado.
 */
export function extractAndStripHashToken(): string | null {
  const hash = window.location.hash
  if (!hash.startsWith('#')) return null
  const params = new URLSearchParams(hash.slice(1))
  const token = params.get('token')
  if (token === null || token.trim() === '') return null
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${window.location.search}`,
  )
  return token
}
