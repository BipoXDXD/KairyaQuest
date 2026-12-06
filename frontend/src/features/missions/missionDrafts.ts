import { useEffect, useMemo } from 'react'
import {
  assertSessionContext,
  SessionChangedError,
  type SessionContext,
} from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import {
  DRAFT_TTL_MS,
  canonicalJson,
  invalidLocalData,
  record,
  type DraftCodec,
} from '../../shared/storage/codecs'
import {
  discardDraft,
  listDrafts,
  readDraft,
  saveDraft,
} from '../../shared/storage/draftRepository'
import {
  listOperations,
  prepareOperation,
  settleOperation,
  type PendingOperation,
} from '../../shared/storage/pendingOperations'
import { isoToSaoPauloCivil } from '../../shared/lib/deadline'
import type { EvidenceDraft, OpenReschedule, RescheduleDraft } from './types'

export type MissionOperationAction = 'complete' | 'start' | 'reschedule'
type DraftPayload = EvidenceDraft | OpenReschedule
function evidence(value: unknown): EvidenceDraft {
  const data = record(value)
  if (
    Object.keys(data).length !== 2 ||
    typeof data.text !== 'string' ||
    typeof data.link !== 'string'
  )
    return invalidLocalData()
  return { text: data.text, link: data.link }
}
function reschedule(value: unknown): OpenReschedule {
  const data = record(value)
  const draft = record(data.draft)
  if (
    Object.keys(data).length !== 3 ||
    typeof data.openedFor !== 'string' ||
    !Number.isFinite(Date.parse(data.openedFor)) ||
    typeof data.openedAtMs !== 'number' ||
    !Number.isSafeInteger(data.openedAtMs) ||
    data.openedAtMs < 0 ||
    typeof draft.civil !== 'string' ||
    (draft.reason !== null &&
      draft.reason !== 'dificuldade' &&
      draft.reason !== 'falta_de_tempo' &&
      draft.reason !== 'mudanca_de_prioridade') ||
    (draft.originalDeadline !== undefined &&
      (typeof draft.originalDeadline !== 'string' ||
        !Number.isFinite(Date.parse(draft.originalDeadline)))) ||
    Object.keys(draft).some(
      (key) => key !== 'civil' && key !== 'reason' && key !== 'originalDeadline',
    )
  )
    return invalidLocalData()
  return {
    openedFor: data.openedFor,
    openedAtMs: data.openedAtMs,
    draft: {
      civil: draft.civil,
      reason: draft.reason,
      ...(draft.originalDeadline === undefined ? {} : { originalDeadline: draft.originalDeadline }),
    },
  }
}
export const evidenceDraftCodec: DraftCodec<EvidenceDraft> = { decode: evidence, encode: evidence }
export const rescheduleDraftCodec: DraftCodec<OpenReschedule> = {
  decode: reschedule,
  encode: reschedule,
}
const EMPTY: Readonly<EvidenceDraft> = Object.freeze({ text: '', link: '' })
class MutationLifetime {
  readonly context: SessionContext
  readonly session: MissionDraftSession | undefined
  constructor(context: SessionContext, session: MissionDraftSession | undefined) {
    this.context = context
    this.session = session
  }
  mounted = true
  inFlight = false
  mount(): void {
    this.mounted = true
  }
  unmount(): void {
    this.mounted = false
  }
  start(): void {
    this.inFlight = true
  }
  finish(): void {
    this.inFlight = false
  }
}
export function useMissionMutationLifetime(
  context: SessionContext,
  session: MissionDraftSession | undefined,
): MutationLifetime {
  const lifetime = useMemo(() => new MutationLifetime(context, session), [context, session])
  useEffect(() => {
    lifetime.mount()
    return () => lifetime.unmount()
  }, [lifetime])
  return lifetime
}
const tasks = new Map<string, Promise<unknown>>()
export function withMissionOperation<T>(
  scope: SessionScope,
  operationId: string,
  work: () => Promise<T>,
): Promise<T> {
  const key = JSON.stringify([scope.accountId, operationId])
  const previous = tasks.get(key)
  const pending = previous === undefined ? Promise.resolve().then(work) : previous.then(work, work)
  tasks.set(key, pending)
  const release = () => {
    if (tasks.get(key) === pending) tasks.delete(key)
  }
  void pending.then(release, release)
  return pending
}
function keyFor(id: number, action: MissionOperationAction | 'evidence'): string {
  return `mission:${String(id)}:${action}`
}
function actionOf(operation: PendingOperation): MissionOperationAction {
  const match = /^mission:([1-9]\d*):(complete|start|reschedule)$/.exec(operation.resourceKey)
  if (match === null) return invalidLocalData()
  const action = match[2] as MissionOperationAction
  const body = record(operation.requestBody)
  if (
    canonicalJson(JSON.parse(operation.fingerprint)) !== canonicalJson(body) ||
    body.operation_id !== operation.operationId ||
    operation.kind !== (action === 'reschedule' ? 'reschedule' : 'evidence') ||
    Object.keys(body).some(
      (key) =>
        ![
          'operation_id',
          ...(action === 'complete'
            ? ['evidence']
            : action === 'reschedule'
              ? ['new_deadline', 'reason']
              : []),
        ].includes(key),
    )
  )
    return invalidLocalData()
  if (action === 'complete' && body.evidence !== undefined) {
    const value = record(body.evidence)
    if (
      typeof value.text !== 'string' ||
      (value.link !== undefined && value.link !== null && typeof value.link !== 'string') ||
      Object.keys(value).some((key) => key !== 'text' && key !== 'link')
    )
      return invalidLocalData()
  }
  if (
    action === 'reschedule' &&
    (typeof body.new_deadline !== 'string' ||
      !Number.isFinite(Date.parse(body.new_deadline)) ||
      !['dificuldade', 'falta_de_tempo', 'mudanca_de_prioridade'].includes(String(body.reason)) ||
      Object.keys(body).length !== 3)
  )
    return invalidLocalData()
  return action
}

/** Uma montagem privada. A fila de edição não espera operações de rede. */
export class MissionDraftSession {
  readonly scope: SessionScope
  readonly context: SessionContext
  ready = false
  error: unknown = null
  private active = true
  private readonly cancelled = new Set<() => void>()
  private readonly drafts = new Map<string, DraftPayload>()
  private readonly revisions = new Map<string, number>()
  private readonly edits = new Map<string, number>()
  private readonly operations = new Map<string, PendingOperation>()
  private readonly reservedIds = new Map<string, string>()
  private tail: Promise<void> = Promise.resolve()
  private pending = 0
  private hydration: Promise<void> | undefined
  private readonly writeErrors = new Map<string, unknown>()
  constructor(scope: SessionScope, context: SessionContext) {
    this.scope = Object.freeze({ ...scope })
    this.context = context
  }
  mount(): void {
    this.active = true
  }
  unmount(): void {
    this.active = false
    for (const cancel of this.cancelled) cancel()
    this.cancelled.clear()
  }
  current(): boolean {
    if (!this.active) return false
    try {
      assertSessionContext(this.context, this.scope)
      return true
    } catch {
      return false
    }
  }
  assertCurrent(): void {
    if (!this.current()) throw new SessionChangedError()
  }
  hydrate(): Promise<void> {
    // StrictMode repete setup/cleanup/setup com a mesma sessão. Reativá-la
    // não permite que outro snapshot volte a aplicar payload/revisão antigos.
    this.hydration ??= this.load()
    return this.hydration
  }
  private async load(): Promise<void> {
    const summaries = await listDrafts(this.scope)
    for (const summary of summaries) {
      if (!/^mission:[1-9]\d*:(evidence|reschedule)$/.test(summary.resourceKey)) continue
      const codec: DraftCodec<DraftPayload> = summary.resourceKey.endsWith(':evidence')
        ? evidenceDraftCodec
        : rescheduleDraftCodec
      const saved = await readDraft(this.scope, summary.resourceKey, codec)
      this.assertCurrent()
      if (saved !== null) {
        if (saved.kind !== (summary.resourceKey.endsWith(':evidence') ? 'evidence' : 'reschedule'))
          return invalidLocalData()
        this.drafts.set(summary.resourceKey, saved.payload)
        this.revisions.set(summary.resourceKey, saved.revision)
      }
    }
    const operations = await listOperations(this.scope)
    this.assertCurrent()
    for (const operation of operations.sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
    )) {
      if (!operation.resourceKey.startsWith('mission:')) continue
      actionOf(operation)
      this.operations.set(operation.operationId, operation)
    }
    this.ready = true
  }
  failed(error: unknown): void {
    this.error = error
  }
  draftFor(id: number): Readonly<EvidenceDraft> {
    return (this.drafts.get(keyFor(id, 'evidence')) as EvidenceDraft | undefined) ?? EMPTY
  }
  rescheduleFor(id: number): OpenReschedule | null {
    return (this.drafts.get(keyFor(id, 'reschedule')) as OpenReschedule | undefined) ?? null
  }
  sentRescheduleFor(id: number): RescheduleDraft | null {
    const operation = this.operationFor(id, 'reschedule')
    if (operation === undefined) return null
    const body = record(operation.requestBody)
    return {
      civil: isoToSaoPauloCivil(body.new_deadline as string),
      reason: body.reason as RescheduleDraft['reason'],
      originalDeadline: body.new_deadline as string,
    }
  }
  operationFor(id: number, action: MissionOperationAction): PendingOperation | undefined {
    const key = keyFor(id, action)
    let latest: PendingOperation | undefined
    // Hidratação insere por criação. Um retry atualiza sua própria linha,
    // sem mudar essa ordem; remover um ID torna o anterior recuperável.
    for (const operation of this.operations.values()) {
      if (operation.resourceKey === key) latest = operation
    }
    return latest
  }
  idFor(id: number, action: MissionOperationAction): string {
    const key = keyFor(id, action)
    const prepared = this.operationFor(id, action)
    if (prepared !== undefined) return prepared.operationId
    let operationId = this.reservedIds.get(key)
    if (operationId === undefined) {
      operationId = crypto.randomUUID()
      this.reservedIds.set(key, operationId)
    }
    return operationId
  }
  editVersion(id: number, action: 'evidence' | 'reschedule'): number {
    return this.edits.get(keyFor(id, action)) ?? 0
  }
  private enqueue(key: string, work: () => Promise<void>, notify: () => void): void {
    this.pending += 1
    this.tail = this.tail
      .then(work)
      .then(
        () => {
          this.writeErrors.delete(key)
          this.error = this.writeErrors.values().next().value ?? null
        },
        (error: unknown) => {
          this.writeErrors.set(key, error)
          this.error = error
        },
      )
      .finally(() => {
        this.pending -= 1
        if (this.current()) notify()
      })
  }
  save(
    id: number,
    action: 'evidence' | 'reschedule',
    payload: DraftPayload,
    notify: () => void,
  ): void {
    if (!this.ready || !this.current()) return
    const codec: DraftCodec<DraftPayload> =
      action === 'evidence' ? evidenceDraftCodec : rescheduleDraftCodec
    const captured = codec.decode(codec.encode(payload))
    const key = keyFor(id, action)
    this.drafts.set(key, captured)
    this.edits.set(key, (this.edits.get(key) ?? 0) + 1)
    const now = Date.now()
    this.enqueue(
      key,
      async () => {
        this.assertCurrent()
        const saved = await saveDraft(
          this.scope,
          {
            kind: action,
            resourceKey: key,
            payload: captured,
            updatedAt: new Date(now).toISOString(),
            expiresAt: new Date(now + DRAFT_TTL_MS).toISOString(),
          },
          this.revisions.get(key) ?? null,
          codec,
        )
        this.revisions.set(key, saved.revision)
      },
      notify,
    )
  }
  discard(
    id: number,
    action: 'evidence' | 'reschedule',
    notify: () => void,
    expectedEdit?: number,
  ): void {
    if (
      !this.ready ||
      !this.current() ||
      (expectedEdit !== undefined && this.editVersion(id, action) !== expectedEdit)
    )
      return
    const key = keyFor(id, action)
    this.drafts.delete(key)
    this.edits.set(key, (this.edits.get(key) ?? 0) + 1)
    this.enqueue(
      key,
      async () => {
        this.assertCurrent()
        const revision = this.revisions.get(key)
        if (revision === undefined) return
        await discardDraft(this.scope, key, revision)
        this.revisions.delete(key)
      },
      notify,
    )
  }
  hasPendingDraftWrites(): boolean {
    return this.pending > 0 || this.writeErrors.size > 0
  }
  async flushDraftWrites(): Promise<void> {
    let pending: Promise<void>
    do {
      pending = this.tail
      await pending
    } while (pending !== this.tail)
    if (this.writeErrors.size > 0) throw this.writeErrors.values().next().value
  }
  private whileMounted<T>(pending: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const cancel = () => {
        this.cancelled.delete(cancel)
        reject(new SessionChangedError())
      }
      this.cancelled.add(cancel)
      void pending.then(
        (value) => {
          this.cancelled.delete(cancel)
          resolve(value)
        },
        (error: unknown) => {
          this.cancelled.delete(cancel)
          reject(error)
        },
      )
    })
  }
  async run<T>(
    id: number,
    action: MissionOperationAction,
    body: Record<string, unknown>,
    send: (body: unknown, scope: SessionScope) => Promise<T>,
    accepted: (value: T) => void,
    rejected: (error: unknown) => boolean,
    notify: () => void,
  ): Promise<void> {
    if (!this.ready || !this.current()) return
    const key = keyFor(id, action)
    const retained = this.operationFor(id, action)
    let captured: PendingOperation
    try {
      const request =
        retained ??
        (() => {
          const requestBody = { operation_id: this.idFor(id, action), ...body }
          return {
            ownerId: this.scope.accountId,
            kind: action === 'reschedule' ? ('reschedule' as const) : ('evidence' as const),
            resourceKey: key,
            operationId: requestBody.operation_id,
            requestBody,
            fingerprint: JSON.stringify(requestBody),
            state: 'unknown' as const,
            createdAt: new Date().toISOString(),
          }
        })()
      captured = JSON.parse(JSON.stringify(request)) as PendingOperation
    } catch (error) {
      this.failed(error)
      rejected(error)
      notify()
      return
    }
    const edit = this.editVersion(id, action === 'reschedule' ? 'reschedule' : 'evidence')
    await withMissionOperation(this.scope, captured.operationId, async () => {
      let sent = false
      try {
        await this.flushDraftWrites()
        this.assertCurrent()
        await prepareOperation(this.scope, { ...captured, state: 'unknown' })
        this.assertCurrent()
        this.operations.set(captured.operationId, captured)
        sent = true
        const value = await this.whileMounted(send(captured.requestBody, this.scope))
        this.assertCurrent()
        await settleOperation(this.scope, captured.operationId)
        this.operations.delete(captured.operationId)
        this.reservedIds.delete(key)
        this.assertCurrent()
        if (action !== 'start' && retained === undefined) {
          this.discard(id, action === 'complete' ? 'evidence' : 'reschedule', notify, edit)
          await this.flushDraftWrites()
        }
        accepted(value)
      } catch (error) {
        if (!this.current()) return
        const knownRefusal = rejected(error)
        // Uma recusa da tentativa atual não confirma o resultado do envio antigo.
        if (sent && retained === undefined && knownRefusal) {
          try {
            await settleOperation(this.scope, captured.operationId)
            this.operations.delete(captured.operationId)
            this.reservedIds.delete(key)
          } catch (settleError) {
            this.failed(settleError)
          }
        } else if (!sent) this.failed(error)
      }
    })
  }
}
