import type { SessionScope } from '../shared/types/account'
import type { ActivityPort } from '../shared/types/activity'
import {
  observeWaitingWorker,
  type UpdateRegistrationPort,
  type UpdateContainerPort,
  type UpdateWorkerPort,
} from './registerWorker'

export type UpdateInput = { scope: SessionScope | null; busy: boolean; flush: () => Promise<void> }
export type UpdateResult = 'activated' | 'busy' | 'no-update' | 'save-failed'
export type UpdateControllerOptions = Readonly<{
  registration: UpdateRegistrationPort
  container: UpdateContainerPort
  activity: ActivityPort
  getScope: () => SessionScope | null
  channel?: () => MessageChannel
  reload?: () => void
  timeoutMs?: number
}>
export type UpdateErrorCode =
  | 'disposed'
  | 'message-failed'
  | 'message-timeout'
  | 'invalid-response'
  | 'controller-timeout'
  | 'reload-failed'
  | 'update-failed'
export class UpdateControllerError extends Error {
  readonly code: UpdateErrorCode
  constructor(code: UpdateErrorCode, options?: ErrorOptions) {
    super('Não foi possível preparar a atualização.', options)
    this.name = 'UpdateControllerError'
    this.code = code
  }
}
export type UpdateState = Readonly<{
  status:
    | 'idle'
    | 'available'
    | 'checking'
    | 'saving'
    | 'activating'
    | 'busy'
    | 'save-failed'
    | 'error'
    | 'activated'
  available: boolean
  reason: 'activity' | 'scope' | 'other-windows' | null
  error: UpdateErrorCode | null
}>
type Attempt = {
  worker: UpdateWorkerPort | null
  approved: boolean
  abort: AbortController
  release: (() => void) | null
  changed: (() => void) | null
  reloaded: boolean
}
function sameScope(left: SessionScope | null, right: SessionScope | null): boolean {
  if (left === null || right === null) return left === right
  return (
    left.accountId === right.accountId &&
    left.sessionId === right.sessionId &&
    left.epoch === right.epoch &&
    left.offlineUntil === right.offlineUntil
  )
}
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new UpdateControllerError('invalid-response')
  return value as Record<string, unknown>
}
function buildReply(value: unknown): string {
  const data = object(value)
  if (
    Object.keys(data).length !== 2 ||
    data.type !== 'KAIRYAQUEST_BUILD' ||
    typeof data.buildId !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{0,127}$/.test(data.buildId)
  )
    throw new UpdateControllerError('invalid-response')
  return data.buildId
}
function activationReply(value: unknown, buildId: string): 'activated' | 'busy' {
  const data = object(value)
  if (
    Object.keys(data).length !== 3 ||
    data.type !== 'KAIRYAQUEST_UPDATE_RESULT' ||
    data.buildId !== buildId ||
    (data.result !== 'activated' && data.result !== 'busy')
  )
    throw new UpdateControllerError('invalid-response')
  return data.result
}
export class UpdateController {
  private readonly options: UpdateControllerOptions
  private readonly channel: () => MessageChannel
  private readonly reload: () => void
  private readonly timeoutMs: number
  private readonly listeners = new Set<() => void>()
  private readonly stopWatching: () => void
  private state: UpdateState = Object.freeze({
    status: 'idle',
    available: false,
    reason: null,
    error: null,
  })
  private disposed = false
  private inflight: Promise<UpdateResult> | null = null
  private attempt: Attempt | null = null
  constructor(options: UpdateControllerOptions) {
    this.options = Object.freeze({ ...options })
    this.channel = this.options.channel ?? (() => new MessageChannel())
    this.reload = this.options.reload ?? (() => window.location.reload())
    this.timeoutMs = this.options.timeoutMs ?? 10_000
    this.options.container.addEventListener('controllerchange', this.onControllerChange)
    this.stopWatching = observeWaitingWorker(this.options.registration, () => {
      if (this.inflight === null) this.publish(this.available() ? 'available' : 'idle')
    })
  }
  readonly getSnapshot = (): UpdateState => this.state
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private available(): boolean {
    return this.options.registration.waiting?.state === 'installed'
  }
  private publish(
    status: UpdateState['status'],
    reason: UpdateState['reason'] = null,
    error: UpdateErrorCode | null = null,
  ): void {
    if (this.disposed) return
    this.state = Object.freeze({ status, available: this.available(), reason, error })
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        /* Um observador não autoriza ativação nem desfaz a barreira. */
      }
    }
  }
  private readonly onControllerChange = () => {
    const attempt = this.attempt
    if (attempt?.approved && this.options.container.controller === attempt.worker)
      attempt.changed?.()
  }
  private assertLive(attempt: Attempt): void {
    if (this.disposed || attempt.abort.signal.aborted) throw new UpdateControllerError('disposed')
  }
  private busy(reason: UpdateState['reason']): UpdateResult {
    this.publish('busy', reason)
    return 'busy'
  }
  private noUpdate(): UpdateResult {
    this.publish(this.available() ? 'available' : 'idle')
    return 'no-update'
  }
  private currentScope(scope: SessionScope | null): boolean {
    return sameScope(scope, this.options.getScope())
  }
  private idle(revision: number): boolean {
    const state = this.options.activity.getSnapshot()
    return !state.busy && !state.frozen && state.revision === revision
  }
  requestUpdate(input: UpdateInput): Promise<UpdateResult> {
    if (this.disposed) return Promise.reject(new UpdateControllerError('disposed'))
    if (this.inflight !== null) return this.inflight
    const captured = {
      scope: input.scope === null ? null : Object.freeze({ ...input.scope }),
      busy: input.busy,
      flush: input.flush,
    }
    const attempt: Attempt = {
      worker: null,
      approved: false,
      abort: new AbortController(),
      release: null,
      changed: null,
      reloaded: false,
    }
    this.attempt = attempt
    // Publish only after single-flight exists, including synchronous subscriber reentry.
    this.inflight = Promise.resolve()
      .then(() => this.perform(captured, attempt))
      .finally(() => {
        this.inflight = null
        this.attempt = null
      })
    return this.inflight
  }
  private async perform(input: UpdateInput, attempt: Attempt): Promise<UpdateResult> {
    try {
      this.assertLive(attempt)
      const worker = this.options.registration.waiting
      if (worker === null || worker.state !== 'installed') return this.noUpdate()
      attempt.worker = worker
      const revision = this.options.activity.getSnapshot().revision
      if (input.busy || !this.idle(revision)) return this.busy('activity')
      if (!this.currentScope(input.scope)) return this.busy('scope')
      this.publish('checking')
      this.assertLive(attempt)
      const buildId = buildReply(await this.ask(worker, { type: 'KAIRYAQUEST_GET_BUILD' }, attempt))
      this.assertLive(attempt)
      if (this.options.registration.waiting !== worker || worker.state !== 'installed')
        return this.noUpdate()
      if (!this.currentScope(input.scope)) return this.busy('scope')
      if (!this.idle(revision)) return this.busy('activity')
      this.publish('saving')
      this.assertLive(attempt)
      try {
        await input.flush()
      } catch {
        this.assertLive(attempt)
        this.publish('save-failed')
        return 'save-failed'
      }
      this.assertLive(attempt)
      if (this.options.registration.waiting !== worker || worker.state !== 'installed')
        return this.noUpdate()
      if (!this.currentScope(input.scope)) return this.busy('scope')
      if (!this.idle(revision)) return this.busy('activity')
      attempt.release = this.options.activity.tryFreeze(revision)
      if (attempt.release === null) return this.busy('activity')
      const frozenRevision = this.options.activity.getSnapshot().revision
      if (!this.currentScope(input.scope)) return this.busy('scope')
      this.publish('activating')
      this.assertLive(attempt)
      if (!this.currentScope(input.scope)) return this.busy('scope')
      if (this.options.registration.waiting !== worker || worker.state !== 'installed')
        return this.noUpdate()
      attempt.approved = true
      const result = activationReply(
        await this.ask(worker, { type: 'KAIRYAQUEST_ACTIVATE_UPDATE', buildId }, attempt),
        buildId,
      )
      this.assertLive(attempt)
      if (result === 'busy') {
        attempt.approved = false
        return this.busy('other-windows')
      }
      await this.waitForController(worker, attempt)
      this.assertLive(attempt)
      const activity = this.options.activity.getSnapshot()
      if (!this.currentScope(input.scope)) return this.busy('scope')
      if (!activity.frozen || activity.busy || activity.revision !== frozenRevision)
        return this.busy('activity')
      if (this.options.container.controller !== worker) return this.noUpdate()
      try {
        this.reload()
      } catch (cause) {
        throw new UpdateControllerError('reload-failed', { cause })
      }
      attempt.reloaded = true
      this.publish('activated')
      return 'activated'
    } catch (cause) {
      attempt.approved = false
      const error =
        cause instanceof UpdateControllerError
          ? cause
          : new UpdateControllerError('update-failed', { cause })
      this.publish('error', null, error.code)
      throw error
    } finally {
      attempt.approved = false
      attempt.abort.abort()
      // A successful reload keeps admission closed until the old document leaves.
      if (!attempt.reloaded) this.release(attempt)
    }
  }
  private release(attempt: Attempt): void {
    const release = attempt.release
    attempt.release = null
    release?.()
  }
  private ask(worker: UpdateWorkerPort, message: unknown, attempt: Attempt): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const channel = this.channel()
      const cleanup = () => {
        clearTimeout(timer)
        channel.port1.removeEventListener('message', receive)
        channel.port1.removeEventListener('messageerror', failed)
        attempt.abort.signal.removeEventListener('abort', aborted)
        channel.port1.close()
        channel.port2.close()
      }
      const fail = (error: UpdateControllerError) => {
        cleanup()
        reject(error)
      }
      const receive = (event: Event) => {
        cleanup()
        resolve((event as MessageEvent<unknown>).data)
      }
      const failed = () => fail(new UpdateControllerError('message-failed'))
      const aborted = () => fail(new UpdateControllerError('disposed'))
      const timer = setTimeout(
        () => fail(new UpdateControllerError('message-timeout')),
        this.timeoutMs,
      )
      channel.port1.addEventListener('message', receive)
      channel.port1.addEventListener('messageerror', failed)
      attempt.abort.signal.addEventListener('abort', aborted, { once: true })
      if (attempt.abort.signal.aborted) {
        aborted()
        return
      }
      try {
        channel.port1.start()
        worker.postMessage(message, [channel.port2])
      } catch (cause) {
        fail(new UpdateControllerError('message-failed', { cause }))
      }
    })
  }
  private waitForController(worker: UpdateWorkerPort, attempt: Attempt): Promise<void> {
    if (this.options.container.controller === worker) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        attempt.changed = null
        attempt.abort.signal.removeEventListener('abort', aborted)
      }
      const aborted = () => {
        cleanup()
        reject(new UpdateControllerError('disposed'))
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new UpdateControllerError('controller-timeout'))
      }, this.timeoutMs)
      attempt.changed = () => {
        cleanup()
        resolve()
      }
      attempt.abort.signal.addEventListener('abort', aborted, { once: true })
      if (attempt.abort.signal.aborted) aborted()
    })
  }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stopWatching()
    this.options.container.removeEventListener('controllerchange', this.onControllerChange)
    if (this.attempt !== null) {
      this.attempt.approved = false
      this.attempt.abort.abort()
      if (!this.attempt.reloaded) this.release(this.attempt)
    }
    this.listeners.clear()
  }
}
