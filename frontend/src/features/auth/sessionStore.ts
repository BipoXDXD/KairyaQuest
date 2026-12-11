import { ApiError } from '../../shared/api/client'
import {
  setSessionContext,
  getSessionContext,
  subscribeSessionInvalidation,
  reportSessionObserverFailure,
  updateCsrfToken,
  SessionChangedError,
  type SessionContext,
} from '../../shared/api/sessionContext'
import { openStorage } from '../../shared/i18n/locale'
import { clearDeviceMarks } from '../../shared/storage/deviceMarks'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { requestResult } from '../../shared/storage/codecs'
import { LocalStorageError } from '../../shared/storage/types'
import {
  clearOwnerAndQueueRevocation,
  decodeStoredRevocation,
  getLocalLogoutSummary,
  type LocalLogoutSummary,
} from '../../shared/storage/localSessionBridge'
import type { MeRead, PendingRevocationRead, SessionScope } from '../../shared/types/account'
import * as api from './api'
export type SessionState = Readonly<{
  status: 'anonymous' | 'loading' | 'authenticated' | 'offline' | 'error'
  account: MeRead | null
  scope: SessionScope | null
  offlineReady: boolean
  error: unknown
}>
const anonymous: SessionState = Object.freeze({
  status: 'anonymous',
  account: null,
  scope: null,
  offlineReady: false,
  error: null,
})
export class SessionStore {
  private state: SessionState = anonymous
  private generation = 0
  private unsubscribeInvalidation: (() => void) | null = null
  private context: SessionContext | null = null
  private connection: Promise<LocalDatabase> | null = null
  private readonly listeners = new Set<() => void>()
  private readonly database: () => Promise<LocalDatabase>
  constructor(database: () => Promise<LocalDatabase> = openLocalDatabase) {
    this.database = database
  }
  private getDatabase(): Promise<LocalDatabase> {
    if (this.connection === null) {
      this.connection = this.database().catch((error: unknown) => {
        this.connection = null
        throw error
      })
    }
    return this.connection
  }
  readonly getSnapshot = (): SessionState => this.state
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private publish(state: SessionState): void {
    this.state = Object.freeze(state)
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        reportSessionObserverFailure()
      }
    }
  }
  private assertAttempt(attempt: number): void {
    if (attempt !== this.generation) throw new SessionChangedError()
  }
  private releaseInvalidation(): void {
    this.unsubscribeInvalidation?.()
    this.unsubscribeInvalidation = null
    this.context = null
  }
  private bindContext(
    database: LocalDatabase,
    scope: SessionScope,
    csrfToken: string | null,
  ): void {
    this.releaseInvalidation()
    setSessionContext({ scope, csrfToken })
    this.context = getSessionContext()
    this.unsubscribeInvalidation = subscribeSessionInvalidation(
      async (event) => {
        const invalidation = this.invalidateMemory()
        try {
          await database.invalidateSession(event.scope)
        } catch (error) {
          if (
            invalidation.generation === this.generation &&
            invalidation.context === getSessionContext()
          )
            this.publish({ ...anonymous, status: 'error', error })
          throw error
        }
      },
      { requiredForBlocking: true },
    )
  }
  /** Encerra assinaturas e estado em memória; o dono do provider conserva a conexão. */
  dispose(): void {
    const ownsContext = getSessionContext() === this.context
    this.generation++
    this.releaseInvalidation()
    if (ownsContext) setSessionContext({ scope: null, csrfToken: null })
    this.publish(anonymous)
    this.listeners.clear()
  }
  private invalidateMemory(): Readonly<{ generation: number; context: SessionContext }> {
    this.releaseInvalidation()
    const generation = ++this.generation
    setSessionContext({ scope: null, csrfToken: null })
    const context = getSessionContext()
    this.publish(anonymous)
    return { generation, context }
  }
  invalidate(): void {
    this.invalidateMemory()
  }
  /** Atualiza `display_name` em memória na conta autenticada sem reiniciar a sessão. */
  updateAccountDisplayName(displayName: string, expectedScope?: SessionScope): void {
    const scope = this.state.scope
    if (
      scope === null ||
      (expectedScope !== undefined &&
        (scope.accountId !== expectedScope.accountId ||
          scope.sessionId !== expectedScope.sessionId ||
          scope.epoch !== expectedScope.epoch ||
          scope.offlineUntil !== expectedScope.offlineUntil))
    ) {
      throw new SessionChangedError()
    }
    if (this.state.account === null) return
    this.publish({
      ...this.state,
      account: Object.freeze({ ...this.state.account, display_name: displayName }),
    })
  }
  /** Atualiza o token CSRF em memória após troca de senha sem invalidar a sessão corrente. */
  rotateCsrfToken(csrfToken: string, expectedScope?: SessionScope): void {
    const targetScope = expectedScope ?? this.state.scope ?? undefined
    updateCsrfToken(csrfToken, targetScope)
  }
  async getLogoutSummary(): Promise<LocalLogoutSummary & Readonly<{ scope: SessionScope }>> {
    const scope = this.state.scope
    const attempt = this.generation
    if (scope === null) throw new SessionChangedError()
    const summary = await getLocalLogoutSummary(scope, await this.getDatabase())
    this.assertAttempt(attempt)
    return Object.freeze({ ...summary, scope })
  }
  /** P2 chama somente depois de confirmar o descarte informado. Não confirma revogação remota. */
  async localLogout(
    expectedScope: SessionScope,
  ): Promise<Readonly<{ remoteRevocation: 'pending' | 'unavailable' }>> {
    const scope = Object.freeze({ ...expectedScope })
    const database = await this.getDatabase()
    const intent = await database.withRevocationTransaction(async (tx) => {
      const cursor = await requestResult(
        tx.objectStore('pending_revocations').openCursor(scope.sessionId),
      )
      if (cursor === null) return null
      const value = decodeStoredRevocation(cursor.value)
      if (value.session_id !== scope.sessionId)
        throw new LocalStorageError('invalid_schema', 'A capacidade local pertence a outra sessão.')
      return Date.parse(value.expires_at) > Date.now() ? value : null
    })
    let failureOwner: Readonly<{ generation: number; context: SessionContext }> | null = null
    const current = this.state.scope
    if (
      current !== null &&
      current.accountId === scope.accountId &&
      current.sessionId === scope.sessionId &&
      current.epoch === scope.epoch &&
      current.offlineUntil === scope.offlineUntil
    ) {
      const ownsContext = getSessionContext() === this.context
      this.releaseInvalidation()
      const generation = ++this.generation
      if (ownsContext) setSessionContext({ scope: null, csrfToken: null })
      failureOwner = { generation, context: getSessionContext() }
      this.publish(anonymous)
    }
    try {
      await clearOwnerAndQueueRevocation(scope, intent, database)
      return { remoteRevocation: intent === null ? 'unavailable' : 'pending' }
    } catch (error) {
      if (
        failureOwner !== null &&
        failureOwner.generation === this.generation &&
        failureOwner.context === getSessionContext()
      )
        this.publish({ ...anonymous, status: 'error', error })
      throw error
    }
  }
  /**
   * Limpa o aparelho depois que o servidor confirmou a exclusão da conta. Outra
   * conta ativa não é afetada: nem a memória, nem os dados, nem as marcas.
   */
  async purgeDeletedAccount(accountId: string): Promise<void> {
    const remembered = this.state.scope
    // Antes do banco: se ele nunca responder, a conta excluída não fica aberta na tela.
    if (remembered?.accountId === accountId) this.invalidateMemory()
    try {
      const database = await this.getDatabase()
      // Outra aba pode já ter bloqueado a sessão no banco; a memória ainda sabe de quem era.
      const current = (await database.readActiveSession()) ?? remembered
      // Sem conta ativa (sessão vencida), as marcas podem ser da excluída e também saem.
      if (current === null || current.accountId === accountId)
        clearDeviceMarks(openStorage(() => window.localStorage))
      await database.purgeAccount(accountId)
    } finally {
      // De novo no fim, e mesmo com falha: um bootstrap em voo pode ter publicado a conta no meio.
      if (this.state.scope?.accountId === accountId) this.invalidateMemory()
    }
  }
  private begin(): number {
    this.releaseInvalidation()
    const attempt = ++this.generation
    setSessionContext({ scope: null, csrfToken: null })
    this.publish({ ...anonymous, status: 'loading' })
    return attempt
  }
  private failed(attempt: number, error: unknown): void {
    if (attempt === this.generation) {
      this.releaseInvalidation()
      setSessionContext({ scope: null, csrfToken: null })
      this.publish({ ...anonymous, status: 'error', error })
    }
  }
  private async capability(database: LocalDatabase, scope: SessionScope): Promise<boolean> {
    return database.withRevocationTransaction(async (tx) => {
      const cursor = await requestResult(
        tx.objectStore('pending_revocations').openCursor(scope.sessionId),
      )
      if (cursor === null) return false
      const value = api.decodePendingRevocation(cursor.value)
      return value.session_id === scope.sessionId && value.state === 'available'
    })
  }
  private async accept(
    database: LocalDatabase,
    attempt: number,
    epoch: number,
    account: MeRead,
    csrfToken: string,
    capability?: PendingRevocationRead,
  ): Promise<SessionScope> {
    this.assertAttempt(attempt)
    let scope: SessionScope = Object.freeze({
      accountId: account.account_id,
      sessionId: account.session_id,
      epoch,
      offlineUntil: new Date(
        Math.min(Date.parse(account.offline_until), Date.now() + 24 * 60 * 60 * 1000),
      ).toISOString(),
    })
    if (capability === undefined) scope = Object.freeze(await database.confirmSession(scope))
    else await database.activateSession(scope)
    this.assertAttempt(attempt)
    if (capability !== undefined) {
      await database.withOwnerTransaction(
        scope,
        ['pending_revocations'],
        'readwrite',
        async (tx) => {
          await requestResult(
            tx
              .objectStore('pending_revocations')
              .put({ ...capability, state: 'available' }, scope.sessionId),
          )
        },
      )
      this.assertAttempt(attempt)
    }
    const offlineReady = await this.capability(database, scope)
    this.assertAttempt(attempt)
    await database.withOwnerTransaction(scope, [], 'readonly', async () =>
      this.assertAttempt(attempt),
    )
    this.assertAttempt(attempt)
    this.bindContext(database, scope, csrfToken)
    this.publish({
      status: 'authenticated',
      account: Object.freeze({ ...account }),
      scope,
      offlineReady,
      error: null,
    })
    return scope
  }
  async login(input: api.LoginInput): Promise<SessionScope> {
    const credentials = { email: input.email, password: input.password }
    const attempt = this.begin()
    try {
      const database = await this.getDatabase()
      const epoch = await database.reserveSessionEpoch()
      this.assertAttempt(attempt)
      const csrf = await api.getCsrf()
      this.assertAttempt(attempt)
      const result = await api.login(credentials, csrf)
      this.assertAttempt(attempt)
      return await this.accept(
        database,
        attempt,
        epoch,
        result.account,
        result.csrf_token,
        result.pending_revocation,
      )
    } catch (error) {
      this.failed(attempt, error)
      throw error
    }
  }
  async bootstrap(): Promise<SessionScope> {
    const attempt = this.begin()
    try {
      const database = await this.getDatabase()
      const previous = await database.readActiveSession()
      this.assertAttempt(attempt)
      let epoch = await database.reserveSessionEpoch()
      this.assertAttempt(attempt)
      let identityConfirmed = false
      try {
        const account = await api.getMe()
        this.assertAttempt(attempt)
        identityConfirmed = true
        if (
          previous !== null &&
          (previous.accountId !== account.account_id ||
            previous.sessionId !== account.session_id ||
            Date.parse(account.offline_until) < Date.parse(previous.offlineUntil))
        ) {
          await database.invalidateSession(previous)
          this.assertAttempt(attempt)
          epoch = await database.reserveSessionEpoch()
          this.assertAttempt(attempt)
        }
        const csrf = await api.getCsrf()
        this.assertAttempt(attempt)
        return await this.accept(database, attempt, epoch, account, csrf)
      } catch (error) {
        this.assertAttempt(attempt)
        if (
          error instanceof ApiError &&
          (error.status === 401 || error.status === 403 || error.code === 'session_changed')
        ) {
          if (previous !== null) await database.invalidateSession(previous)
          this.assertAttempt(attempt)
          throw error
        }
        if (
          identityConfirmed ||
          !(error instanceof ApiError) ||
          (error.kind !== 'network' && error.kind !== 'timeout')
        )
          throw error
        const scope = await database.readActiveSession()
        this.assertAttempt(attempt)
        if (
          scope === null ||
          Date.parse(scope.offlineUntil) <= Date.now() ||
          !(await this.capability(database, scope))
        )
          throw error
        await database.withOwnerTransaction(scope, [], 'readonly', async () =>
          this.assertAttempt(attempt),
        )
        this.assertAttempt(attempt)
        this.bindContext(database, scope, null)
        this.publish({ status: 'offline', account: null, scope, offlineReady: true, error: null })
        return scope
      }
    } catch (error) {
      this.failed(attempt, error)
      throw error
    }
  }
}
export const sessionStore = new SessionStore()
