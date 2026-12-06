import type { SessionScope } from '../types/account'
export type SessionContext = Readonly<{ scope: SessionScope | null; csrfToken: string | null }>
export type SessionInvalidationReason = 'unauthorized' | 'forbidden' | 'session_changed'
export type SessionInvalidation = Readonly<{
  scope: SessionScope
  reason: SessionInvalidationReason
}>
type InvalidationListener = (event: SessionInvalidation) => void | Promise<void>
export type SessionInvalidationOptions = { requiredForBlocking?: boolean }
const invalidations = new WeakMap<SessionContext, Map<InvalidationListener, boolean>>()
let currentCsrfToken: string | null = null
let current: SessionContext = Object.freeze({
  scope: null,
  get csrfToken() {
    return currentCsrfToken
  },
})
export function getSessionContext(): SessionContext {
  return current
}
export function setSessionContext(context: SessionContext): void {
  invalidations.delete(current)
  const nextScope = context.scope === null ? null : Object.freeze({ ...context.scope })
  currentCsrfToken = context.csrfToken
  current = Object.freeze({
    scope: nextScope,
    get csrfToken() {
      return currentCsrfToken
    },
  })
}
/** Atualiza o token CSRF da sessão ativa sem invalidar observadores já montados no mesmo escopo. */
export function updateCsrfToken(csrfToken: string, expectedScope?: SessionScope): void {
  if (current.scope === null) throw new SessionChangedError()
  assertSessionContext(current, expectedScope)
  currentCsrfToken = csrfToken
}
export class SessionChangedError extends Error {
  readonly code = 'session_changed'
  constructor() {
    super('A sessão mudou. Valide a conta novamente.')
    this.name = 'SessionChangedError'
  }
}
export function assertSessionContext(expected: SessionContext, scope?: SessionScope): void {
  if (
    current !== expected ||
    (scope !== undefined &&
      (current.scope === null ||
        scope.accountId !== current.scope.accountId ||
        scope.sessionId !== current.scope.sessionId ||
        scope.epoch !== current.scope.epoch ||
        scope.offlineUntil !== current.scope.offlineUntil))
  )
    throw new SessionChangedError()
}

/** A assinatura pertence ao contexto atual; trocar contexto encerra sua entrega. */
export function subscribeSessionInvalidation(
  listener: InvalidationListener,
  options: SessionInvalidationOptions = {},
): () => void {
  const context = current
  let listeners = invalidations.get(context)
  if (listeners === undefined) {
    listeners = new Map()
    invalidations.set(context, listeners)
  }
  listeners.set(listener, options.requiredForBlocking ?? false)
  return () => {
    listeners.delete(listener)
  }
}
/** Aguarda o consumidor persistir o bloqueio; nunca entrega um evento de A para B. */
export async function notifySessionInvalidation(
  expected: SessionContext,
  reason: SessionInvalidationReason,
): Promise<void> {
  assertSessionContext(expected)
  if (expected.scope === null) throw new SessionChangedError()
  const listeners = invalidations.get(expected)
  if (listeners === undefined) return
  const event: SessionInvalidation = Object.freeze({ scope: expected.scope, reason })
  const required: Promise<void>[] = []
  for (const [listener, requiredForBlocking] of listeners) {
    let delivery: Promise<void>
    try {
      delivery = Promise.resolve(listener(event))
    } catch (error) {
      delivery = Promise.reject(error)
    }
    if (requiredForBlocking) required.push(delivery)
    else void delivery.catch(() => reportSessionObserverFailure())
  }
  const results = await Promise.allSettled(required)
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason
  }
}

/** Diagnóstico fixo: nunca serializa a exceção, o contexto ou dados da requisição. */
export function reportSessionObserverFailure(): void {
  console.warn('Um observador da sessão não pôde ser atualizado.')
}
