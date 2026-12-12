import type { SessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import type { PendingOperation } from '../../shared/storage/pendingOperations'
import type { DraftEnvelope } from '../../shared/storage/draftRepository'
import type { DraftCodec } from '../../shared/storage/draftRepository'
import { invalidLocalData, record } from '../../shared/storage/codecs'

export type TutorDraft = { content: string; revision: number }

function decode(value: unknown): TutorDraft {
  const data = record(value)
  if (
    Object.keys(data).length !== 2 ||
    typeof data.content !== 'string' ||
    typeof data.revision !== 'number' ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 0
  )
    return invalidLocalData()
  return { content: data.content, revision: data.revision }
}

export const tutorDraftCodec: DraftCodec<TutorDraft> = { decode, encode: decode }

/** Estado isolado de uma montagem; as conclusões só são publicadas pelo hook vivo. */
export class TutorDraftSession {
  readonly scope: SessionScope | undefined
  readonly context: SessionContext
  ready: boolean
  content = ''
  editRevision = 0
  storedRevision: number | null = null
  tail: Promise<void> = Promise.resolve()
  error = false
  private writeError: unknown
  private pendingDraftWrites = 0
  sending = false
  /** Frase pronta pedida antes da carga; morre com a sessão, na troca de conta. */
  pendingOffer: string | null = null
  readonly operations = new Map<string, PendingOperation>()
  edit(text: string): number {
    this.content = text
    this.editRevision += 1
    return this.editRevision
  }
  holdOffer(text: string): void {
    this.pendingOffer = text
  }
  enqueue(work: () => Promise<void>, failed: (error: unknown) => void): void {
    this.pendingDraftWrites += 1
    this.tail = this.tail
      .then(work)
      .catch(failed)
      .finally(() => {
        this.pendingDraftWrites -= 1
      })
  }
  saved(revision: number): void {
    this.storedRevision = revision
    this.error = false
    this.writeError = undefined
  }
  failed(error: unknown): void {
    this.error = true
    this.writeError = error
  }
  hasPendingDraftWrites(): boolean {
    return this.pendingDraftWrites > 0 || this.error
  }
  async flushDraftWrites(): Promise<void> {
    let pending: Promise<void>
    do {
      pending = this.tail
      await pending
    } while (pending !== this.tail)
    if (this.error) throw this.writeError
  }
  start(): void {
    this.sending = true
  }
  finish(): void {
    this.sending = false
  }
  hydrate(saved: DraftEnvelope<TutorDraft> | null): void {
    this.storedRevision = saved?.revision ?? null
    this.content = saved?.payload.content ?? ''
    this.editRevision = saved?.payload.revision ?? 0
    this.ready = true
    this.error = false
  }
  constructor(scope: SessionScope | undefined, context: SessionContext) {
    this.scope = scope
    this.context = context
    this.ready = scope === undefined
  }
}

// A linha persistida é [conta, operação]. A fila conserva a mesma identidade
// entre remontagens deste contexto JS e engloba prepare, stream, settle e Map.
const operationTasks = new Map<string, Promise<unknown>>()
export function withTutorOperation<T>(
  scope: SessionScope,
  operationId: string,
  work: () => Promise<T>,
): Promise<T> {
  const key = JSON.stringify([scope.accountId, operationId])
  const previous = operationTasks.get(key)
  // A falha anterior é entregue ao seu chamador; não envenena a próxima ação.
  const pending = previous === undefined ? Promise.resolve().then(work) : previous.then(work, work)
  operationTasks.set(key, pending)
  const release = () => {
    if (operationTasks.get(key) === pending) operationTasks.delete(key)
  }
  void pending.then(release, release)
  return pending
}
