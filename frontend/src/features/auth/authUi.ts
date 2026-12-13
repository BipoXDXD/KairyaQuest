import { safeReturnPath } from '../../app/routes'
import { API_BASE_URL, ApiError } from '../../shared/api/client'
import type { MessageKey } from '../../shared/i18n/catalog'

export const MIN_PASSWORD_LENGTH = 8
export const MAX_PASSWORD_LENGTH = 128
export const MAX_DISPLAY_NAME_LENGTH = 80

export interface PasswordCheckState {
  length: boolean
  capitalLetter: boolean
  number: boolean
  special: boolean
  asciiOnly: boolean
}

/** Aceita apenas caracteres ASCII imprimíveis sem espaços (0x21..0x7E). */
export function isAsciiPrintableNoSpace(value: string): boolean {
  if (value.length === 0) return false
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x21 || code > 0x7e) {
      return false
    }
  }
  return true
}

function hasControlCharacter(value: string): boolean {
  for (const ch of value) {
    const code = ch.charCodeAt(0)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true
    }
  }
  return false
}

export function displayNameValidationKey(displayName: string): MessageKey | null {
  if (hasControlCharacter(displayName)) return 'auth.validation.displayNameInvalidChars'
  const trimmed = displayName.trim()
  if (trimmed === '') return 'auth.validation.displayNameRequired'
  if (trimmed.length > MAX_DISPLAY_NAME_LENGTH) return 'auth.validation.displayNameTooLong'
  return null
}

export function emailValidationKey(email: string): MessageKey | null {
  const trimmed = email.trim()
  if (trimmed === '') return 'auth.validation.emailRequired'
  if (!isAsciiPrintableNoSpace(trimmed)) return 'auth.validation.emailInvalidChars'
  return null
}

export function passwordChecks(password: string): PasswordCheckState {
  const asciiOnly = isAsciiPrintableNoSpace(password)
  return {
    length: password.length >= MIN_PASSWORD_LENGTH && password.length <= MAX_PASSWORD_LENGTH,
    capitalLetter: /[A-Z]/.test(password),
    number: /[0-9]/.test(password),
    special: /[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/.test(password),
    asciiOnly,
  }
}

export function loginPasswordValidationKey(password: string): MessageKey | null {
  if (password === '') return 'auth.validation.passwordRequired'
  if (!isAsciiPrintableNoSpace(password)) return 'auth.validation.passwordInvalidChars'
  if (password.length < MIN_PASSWORD_LENGTH) return 'auth.validation.passwordTooShort'
  if (password.length > MAX_PASSWORD_LENGTH) return 'auth.validation.passwordTooLong'
  return null
}

export function passwordValidationKey(password: string): MessageKey | null {
  const basic = loginPasswordValidationKey(password)
  if (basic !== null) return basic
  const checks = passwordChecks(password)
  if (!checks.capitalLetter) return 'auth.validation.passwordMissingCapital'
  if (!checks.number) return 'auth.validation.passwordMissingNumber'
  if (!checks.special) return 'auth.validation.passwordMissingSpecial'
  return null
}

export function oauthErrorKey(reason: string | null): MessageKey | null {
  if (!reason) return null
  if (reason === 'cancelled') return 'auth.google.error.cancelled'
  if (reason === 'unavailable') return 'auth.google.error.unavailable'
  return 'auth.google.error.failed'
}

export function buildGoogleStartHref(returnPath?: string): string {
  const safe = safeReturnPath(returnPath)
  return `${API_BASE_URL}/auth/google/start?return_to=${encodeURIComponent(safe)}`
}

export function authErrorKey(error: unknown, context: 'login' | 'token' | 'generic'): MessageKey {
  if (error instanceof ApiError) {
    if (error.kind === 'network' || error.kind === 'timeout') {
      return 'auth.error.offline'
    }
    if (error.status === 429) {
      return 'auth.error.rateLimited'
    }
    if (error.code === 'turnstile_failed') {
      return 'auth.error.turnstileFailed'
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
