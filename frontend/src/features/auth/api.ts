import {
  ApiError,
  deleteJson,
  MUTATION_TIMEOUT_MS,
  patchJson,
  postJson,
  requestJson,
  type PostOptions,
} from '../../shared/api/client'
import type {
  LoginRead,
  MeRead,
  PendingRevocation,
  PendingRevocationRead,
  SessionRead,
  SessionScope,
} from '../../shared/types/account'
export type LoginInput = { email: string; password: string }
export type RegisterInput = LoginInput & { display_name: string; turnstile_token?: string }
export type ProfileRead = { display_name: string; locale: 'pt-BR' | 'en' | null }
export type PasswordChangeInput = { current_password: string; new_password: string }
export type AuthProvidersRead = { google: boolean; turnstile_site_key: string | null }
export type PasswordChangeRead = { status: 'ok'; revoked_sessions: number; csrf_token: string }
type AcceptedRead = { status: 'accepted' }
type OkRead = { status: 'ok' }
export function invalid(): never {
  throw new ApiError('A resposta de acesso chegou num formato inesperado.', 200, null, {
    kind: 'format',
  })
}
export function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid()
  return value as Record<string, unknown>
}
function text(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return invalid()
  return value
}
export function uuid(value: unknown): string {
  const result = text(value)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result))
    return invalid()
  return result
}
function utc(value: unknown): string {
  const result = text(value)
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(result) ||
    !Number.isFinite(Date.parse(result))
  )
    return invalid()
  return result
}
export function decodeMe(value: unknown): MeRead {
  const data = object(value)
  if (
    (data.locale !== 'pt-BR' && data.locale !== 'en' && data.locale !== null) ||
    typeof data.email_verified !== 'boolean'
  )
    return invalid()
  return {
    display_name: text(data.display_name),
    locale: data.locale,
    account_id: uuid(data.account_id),
    session_id: uuid(data.session_id),
    email: text(data.email),
    email_verified: data.email_verified,
    offline_until: utc(data.offline_until),
  }
}
function decodeCapability(value: unknown): PendingRevocationRead {
  const data = object(value)
  const capability = {
    session_id: uuid(data.session_id),
    revocation_token: text(data.revocation_token),
    expires_at: utc(data.expires_at),
  }
  if (Date.parse(capability.expires_at) <= Date.now()) return invalid()
  return capability
}
export function decodePendingRevocation(value: unknown): PendingRevocation {
  const data = object(value)
  if ((data.state !== 'available' && data.state !== 'pending') || Object.keys(data).length !== 4)
    return invalid()
  return { ...decodeCapability(data), state: data.state }
}
function status<T extends 'accepted' | 'ok'>(value: unknown, wanted: T): { status: T } {
  if (object(value).status !== wanted) return invalid()
  return { status: wanted }
}
export const publicOptions = (csrfToken: string): PostOptions => ({
  auth: 'bootstrap',
  csrfToken,
  timeoutMs: MUTATION_TIMEOUT_MS,
})
export async function getCsrf(): Promise<string> {
  return text(object(await requestJson('/auth/csrf', undefined, { auth: 'bootstrap' })).csrf_token)
}
export async function getAuthProviders(): Promise<AuthProvidersRead> {
  const data = object(await requestJson('/auth/providers', undefined, { auth: 'bootstrap' }))
  if (typeof data.google !== 'boolean') return invalid()
  const siteKey = data.turnstile_site_key
  if (siteKey !== null && (typeof siteKey !== 'string' || siteKey.length === 0)) {
    return invalid()
  }
  return { google: data.google, turnstile_site_key: siteKey }
}
/** Somente o bootstrap explícito descobre a identidade sem X-Session-ID. */
export async function getMe(): Promise<MeRead> {
  return decodeMe(await requestJson('/me', undefined, { auth: 'bootstrap' }))
}
export async function login(input: LoginInput, csrfToken: string): Promise<LoginRead> {
  const data = object(
    await postJson(
      '/auth/login',
      { email: input.email, password: input.password },
      publicOptions(csrfToken),
    ),
  )
  const account = decodeMe(data.account)
  const pending_revocation = decodeCapability(data.pending_revocation)
  if (account.session_id !== pending_revocation.session_id) return invalid()
  return { account, csrf_token: text(data.csrf_token), pending_revocation }
}
export async function register(input: RegisterInput, csrfToken: string): Promise<AcceptedRead> {
  const payload: Record<string, string> = {
    email: input.email,
    password: input.password,
    display_name: input.display_name,
  }
  if (input.turnstile_token !== undefined) {
    payload.turnstile_token = input.turnstile_token
  }
  return status(await postJson('/auth/register', payload, publicOptions(csrfToken)), 'accepted')
}
export async function requestEmailVerification(
  email: string,
  csrfToken: string,
): Promise<AcceptedRead> {
  return status(
    await postJson('/auth/email-verification/request', { email }, publicOptions(csrfToken)),
    'accepted',
  )
}
export async function confirmEmailVerification(token: string, csrfToken: string): Promise<OkRead> {
  return status(
    await postJson('/auth/email-verification/confirm', { token }, publicOptions(csrfToken)),
    'ok',
  )
}
export async function requestPasswordReset(
  email: string,
  csrfToken: string,
): Promise<AcceptedRead> {
  return status(
    await postJson('/auth/password-reset/request', { email }, publicOptions(csrfToken)),
    'accepted',
  )
}
export async function confirmPasswordReset(
  token: string,
  password: string,
  csrfToken: string,
): Promise<OkRead> {
  return status(
    await postJson('/auth/password-reset/confirm', { token, password }, publicOptions(csrfToken)),
    'ok',
  )
}
export async function logout(): Promise<OkRead> {
  return status(await postJson('/auth/logout', {}, { timeoutMs: MUTATION_TIMEOUT_MS }), 'ok')
}
export async function logoutAll(): Promise<OkRead> {
  return status(await postJson('/auth/logout-all', {}, { timeoutMs: MUTATION_TIMEOUT_MS }), 'ok')
}
export async function revokeSession(sessionId: string): Promise<OkRead> {
  return status(
    await deleteJson('/auth/sessions/' + encodeURIComponent(uuid(sessionId)), {
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
    'ok',
  )
}
export async function getSessions(): Promise<SessionRead[]> {
  const data = object(await requestJson('/auth/sessions'))
  if (!Array.isArray(data.sessions)) return invalid()
  return data.sessions.map((value: unknown) => {
    const session = object(value)
    if (typeof session.current !== 'boolean') return invalid()
    return {
      session_id: uuid(session.session_id),
      created_at: utc(session.created_at),
      last_seen_at: utc(session.last_seen_at),
      idle_expires_at: utc(session.idle_expires_at),
      expires_at: utc(session.expires_at),
      current: session.current,
    }
  })
}
export async function dispatchPendingLogout(value: PendingRevocation): Promise<OkRead> {
  const capability = decodePendingRevocation(value)
  if (capability.state !== 'pending') return invalid()
  return status(
    await postJson(
      '/auth/pending-logout',
      { session_id: capability.session_id, revocation_token: capability.revocation_token },
      { auth: 'capability', timeoutMs: MUTATION_TIMEOUT_MS },
    ),
    'ok',
  )
}
export async function updateProfileDisplayName(
  displayName: string,
  scope?: SessionScope,
): Promise<ProfileRead> {
  const data = object(
    await patchJson(
      '/me',
      { display_name: displayName },
      { timeoutMs: MUTATION_TIMEOUT_MS, scope },
    ),
  )
  if (data.locale !== 'pt-BR' && data.locale !== 'en' && data.locale !== null) return invalid()
  return {
    display_name: text(data.display_name),
    locale: data.locale,
  }
}
export async function changePassword(
  input: PasswordChangeInput,
  scope?: SessionScope,
): Promise<PasswordChangeRead> {
  const data = object(
    await postJson(
      '/auth/password/change',
      { current_password: input.current_password, new_password: input.new_password },
      { timeoutMs: MUTATION_TIMEOUT_MS, scope, skipUnauthorizedInvalidation: true },
    ),
  )
  if (
    data.status !== 'ok' ||
    typeof data.revoked_sessions !== 'number' ||
    !Number.isSafeInteger(data.revoked_sessions) ||
    data.revoked_sessions < 0
  ) {
    return invalid()
  }
  return {
    status: 'ok',
    revoked_sessions: data.revoked_sessions,
    csrf_token: text(data.csrf_token),
  }
}
