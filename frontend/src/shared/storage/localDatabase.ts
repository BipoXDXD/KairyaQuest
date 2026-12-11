import type { PendingRevocation, SessionScope } from '../types/account'
import { LocalStorageError, type LocalStorageErrorCode, type LocalStoreName } from './types'

const DATABASE_NAME = 'kairyaquest-local'
const DATABASE_VERSION = 2
const ACTIVE_SESSION_KEY = 'active'
const OWNER_DATA_STORES: readonly LocalStoreName[] = [
  'drafts',
  'pending_operations',
  'downloaded_decks',
  'review_events',
  'cached_snapshots',
]
const STORES: readonly LocalStoreName[] = [
  ...OWNER_DATA_STORES,
  'local_session',
  'pending_revocations',
]

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result), { once: true })
    request.addEventListener('error', () => reject(request.error), { once: true })
  })
}

function sameScope(left: SessionScope, right: SessionScope): boolean {
  return (
    left.accountId === right.accountId &&
    left.sessionId === right.sessionId &&
    left.epoch === right.epoch &&
    left.offlineUntil === right.offlineUntil
  )
}

function readScope(value: unknown): SessionScope {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('schema_version' in value) ||
    value.schema_version !== 1 ||
    !('owner_id' in value) ||
    typeof value.owner_id !== 'string' ||
    value.owner_id.length === 0 ||
    !('session_id' in value) ||
    typeof value.session_id !== 'string' ||
    value.session_id.length === 0 ||
    !('epoch' in value) ||
    typeof value.epoch !== 'number' ||
    !Number.isSafeInteger(value.epoch) ||
    value.epoch < 0 ||
    !('offline_until' in value) ||
    typeof value.offline_until !== 'string' ||
    !Number.isFinite(Date.parse(value.offline_until))
  ) {
    throw new LocalStorageError('invalid_schema', 'Os metadados da sessão local são inválidos.')
  }
  return {
    accountId: value.owner_id,
    sessionId: value.session_id,
    epoch: value.epoch,
    offlineUntil: value.offline_until,
  }
}

async function readStoredScope(tx: IDBTransaction): Promise<SessionScope | null> {
  const cursor = await requestResult(tx.objectStore('local_session').openCursor(ACTIVE_SESSION_KEY))
  return cursor === null ? null : readScope(cursor.value)
}

async function readEpoch(tx: IDBTransaction): Promise<number> {
  const cursor = await requestResult(tx.objectStore('local_session').openCursor('epoch'))
  if (cursor === null) return 0
  const value: unknown = cursor.value
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new LocalStorageError('invalid_schema', 'O contador de sessões local é inválido.')
  }
  return value
}

async function readOwnerEpoch(tx: IDBTransaction, ownerId: string): Promise<number | null> {
  const cursor = await requestResult(
    tx.objectStore('local_session').openCursor([ownerId, 'owner_epoch']),
  )
  if (cursor === null) return null
  const value: unknown = cursor.value
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new LocalStorageError('invalid_schema', 'A época do namespace local é inválida.')
  return value
}

/**
 * O id da última sessão encerrada neste navegador. O cookie dela pode continuar
 * vivo se a saída não chegou ao servidor, então só essa sessão fica barrada: um id
 * diferente só nasce de um login novo, por senha ou pelo Google.
 *
 * Versões anteriores gravavam `true`, sem dizer qual sessão saiu. Essa marca não
 * bloqueia, senão quem saiu de uma conta Google nunca mais entraria neste navegador.
 */
async function readSignedOutSession(tx: IDBTransaction): Promise<string | null> {
  const value = await requestResult<unknown>(tx.objectStore('local_session').get('signed_out'))
  return typeof value === 'string' ? value : null
}

/** Conserva a última época aceita da conta, mesmo quando outra conta assume active. */
async function recordOwnerEpoch(tx: IDBTransaction, scope: SessionScope): Promise<void> {
  const known = await readOwnerEpoch(tx, scope.accountId)
  if (known === null || known < scope.epoch)
    await requestResult(
      tx.objectStore('local_session').put(scope.epoch, [scope.accountId, 'owner_epoch']),
    )
}

function sessionRecord(scope: SessionScope) {
  return {
    schema_version: 1,
    owner_id: scope.accountId,
    session_id: scope.sessionId,
    epoch: scope.epoch,
    offline_until: scope.offlineUntil,
  }
}

function storageError(cause: unknown, fallback: LocalStorageErrorCode): LocalStorageError {
  if (cause instanceof LocalStorageError) return cause
  const codes: Readonly<Record<string, LocalStorageErrorCode>> = {
    SecurityError: 'access_denied',
    NotAllowedError: 'access_denied',
    QuotaExceededError: 'quota_exceeded',
    VersionError: 'future_schema',
    NotFoundError: 'invalid_schema',
    InvalidStateError: 'transaction_inactive',
    TransactionInactiveError: 'transaction_inactive',
  }
  const name = typeof cause === 'object' && cause !== null && 'name' in cause ? cause.name : null
  const code = typeof name === 'string' ? (codes[name] ?? fallback) : fallback
  return new LocalStorageError(
    code,
    'Não foi possível concluir a operação no armazenamento local.',
    {
      cause,
    },
  )
}

function validateSchema(connection: IDBDatabase): void {
  if (
    connection.objectStoreNames.length !== STORES.length ||
    STORES.some((name) => !connection.objectStoreNames.contains(name))
  ) {
    throw new LocalStorageError('invalid_schema', 'A estrutura do banco local não é compatível.')
  }
  const tx = connection.transaction([...STORES], 'readonly')
  for (const name of STORES) {
    const store = tx.objectStore(name)
    if (store.keyPath !== null || store.autoIncrement || store.indexNames.length !== 0) {
      throw new LocalStorageError('invalid_schema', 'A estrutura do banco local não é compatível.')
    }
  }
}

export class LocalDatabase {
  private readonly connection: IDBDatabase
  private readonly ownerTransactions = new Map<
    IDBTransaction,
    { epoch: number; cancel: () => void }
  >()

  constructor(connection: IDBDatabase) {
    this.connection = connection
    connection.addEventListener('versionchange', () => this.close())
  }

  close(): void {
    this.connection.close()
  }

  reserveSessionEpoch(): Promise<number> {
    return this.transaction(['local_session'], 'readwrite', async (tx) => {
      const active = await readStoredScope(tx)
      const floor = Math.max(await readEpoch(tx), active?.epoch ?? 0)
      if (floor === Number.MAX_SAFE_INTEGER) {
        throw new LocalStorageError('invalid_schema', 'O contador de sessões local esgotou.')
      }
      const epoch = floor + 1
      await requestResult(tx.objectStore('local_session').put(epoch, 'epoch'))
      return epoch
    })
  }

  async activateSession(scope: SessionScope): Promise<void> {
    readScope(sessionRecord(scope))
    for (const operation of this.ownerTransactions.values()) {
      if (scope.epoch > operation.epoch) operation.cancel()
    }
    await this.transaction(['local_session'], 'readwrite', async (tx) => {
      const store = tx.objectStore('local_session')
      const current = await readStoredScope(tx)
      const floor = await readEpoch(tx)
      if (scope.epoch < floor) {
        throw new LocalStorageError('stale_session', 'Uma sessão mais recente já foi reservada.')
      }
      if (scope.epoch > floor) await requestResult(store.put(scope.epoch, 'epoch'))
      if (current !== null) {
        if (sameScope(current, scope)) {
          await recordOwnerEpoch(tx, scope)
          return
        }
        if (scope.epoch <= current.epoch) {
          throw new LocalStorageError('stale_session', 'Uma sessão mais recente já foi validada.')
        }
        if (current.accountId !== scope.accountId) await recordOwnerEpoch(tx, current)
      }
      await requestResult(store.put(sessionRecord(scope), ACTIVE_SESSION_KEY))
      await recordOwnerEpoch(tx, scope)
      // Só o login por senha passa por aqui; a volta do Google usa confirmSession.
      await requestResult(store.delete('signed_out'))
    })
  }

  /** Adota apenas a mesma identidade válida, sem ampliar sua janela offline. */
  async confirmSession(scope: SessionScope): Promise<SessionScope> {
    const reusable = await this.transaction(
      ['local_session', 'pending_revocations'],
      'readonly',
      async (tx) => {
        if ((await readSignedOutSession(tx)) === scope.sessionId)
          throw new LocalStorageError(
            'stale_session',
            'Entre novamente para reabrir os dados locais.',
          )
        const pending = await requestResult(
          tx.objectStore('pending_revocations').openCursor(scope.sessionId),
        )
        if (pending !== null) {
          const value: unknown = pending.value
          if (
            typeof value !== 'object' ||
            value === null ||
            !('state' in value) ||
            (value.state !== 'available' && value.state !== 'pending')
          )
            throw new LocalStorageError('invalid_schema', 'A capacidade de saída local é inválida.')
          if (value.state === 'pending')
            throw new LocalStorageError(
              'stale_session',
              'A saída desta sessão ainda está pendente.',
            )
        }
        const current = await readStoredScope(tx)
        return current !== null &&
          current.accountId === scope.accountId &&
          current.sessionId === scope.sessionId &&
          Date.parse(current.offlineUntil) > Date.now() &&
          Date.parse(current.offlineUntil) <= Date.parse(scope.offlineUntil)
          ? current
          : null
      },
    )
    if (reusable !== null) return reusable
    // activateSession retains reservation fencing. Check the marker and activation atomically.
    await this.activateBootstrapSession(scope)
    return scope
  }

  private activateBootstrapSession(scope: SessionScope): Promise<void> {
    return this.transaction(['local_session', 'pending_revocations'], 'readwrite', async (tx) => {
      const store = tx.objectStore('local_session')
      const signedOut = await readSignedOutSession(tx)
      const pending = await requestResult(
        tx.objectStore('pending_revocations').openCursor(scope.sessionId),
      )
      if (
        signedOut === scope.sessionId ||
        (pending !== null && (pending.value as PendingRevocation).state === 'pending')
      )
        throw new LocalStorageError(
          'stale_session',
          'Entre novamente para reabrir os dados locais.',
        )
      const floor = await readEpoch(tx)
      const current = await readStoredScope(tx)
      if (scope.epoch < floor || (current !== null && scope.epoch <= current.epoch))
        throw new LocalStorageError('stale_session', 'Uma sessão mais recente já foi validada.')
      if (current !== null && current.accountId !== scope.accountId)
        await recordOwnerEpoch(tx, current)
      await requestResult(store.put(sessionRecord(scope), ACTIVE_SESSION_KEY))
      await recordOwnerEpoch(tx, scope)
      await requestResult(store.delete('signed_out'))
    })
  }

  /** Limpeza de namespace, piso, bloqueio de reabertura e capacidade na MESMA transação. */
  clearOwnerAndQueueRevocation(
    scope: SessionScope,
    intent: PendingRevocation | null,
  ): Promise<void> {
    return this.transaction(STORES, 'readwrite', async (tx) => {
      const active = await readStoredScope(tx)
      if (active !== null && active.accountId === scope.accountId && !sameScope(active, scope))
        throw new LocalStorageError('stale_session', 'Outra sessão desta conta já foi validada.')
      const ownerEpoch = await readOwnerEpoch(tx, scope.accountId)
      if (ownerEpoch !== null && ownerEpoch !== scope.epoch)
        throw new LocalStorageError(
          'stale_session',
          'Outra sessão já alterou o namespace desta conta.',
        )
      const range = IDBKeyRange.bound([scope.accountId], [scope.accountId, []])
      if (ownerEpoch === null && (active === null || active.accountId !== scope.accountId)) {
        const counts = await Promise.all(
          OWNER_DATA_STORES.map((name) => requestResult(tx.objectStore(name).count(range))),
        )
        if (counts.some((count) => count > 0))
          throw new LocalStorageError(
            'stale_session',
            'Valide esta conta para confirmar o descarte dos dados locais.',
          )
      }
      const floor = Math.max(await readEpoch(tx), active?.epoch ?? 0, scope.epoch)
      if (floor === Number.MAX_SAFE_INTEGER)
        throw new LocalStorageError('invalid_schema', 'O contador de sessões local esgotou.')
      const local = tx.objectStore('local_session')
      await requestResult(local.put(floor + 1, 'epoch'))
      if (active === null || sameScope(active, scope)) {
        await requestResult(local.delete(ACTIVE_SESSION_KEY))
        // Sem sessão ativa, quem pede é uma aba antiga: a marca que já existe é a da
        // última sessão, dona do cookie que ainda pode estar vivo.
        if (active !== null || (await readSignedOutSession(tx)) === null)
          await requestResult(local.put(scope.sessionId, 'signed_out'))
      }
      await requestResult(local.delete(range))
      for (const name of OWNER_DATA_STORES) await requestResult(tx.objectStore(name).delete(range))
      const store = tx.objectStore('pending_revocations')
      if (intent !== null) {
        if (Date.parse(intent.expires_at) <= Date.now())
          throw new LocalStorageError('session_expired', 'A capacidade de saída está expirada.')
        await requestResult(store.put(intent, scope.sessionId))
      } else {
        const cursor = await requestResult(store.openCursor(scope.sessionId))
        if (cursor !== null && (cursor.value as PendingRevocation).state === 'available')
          await requestResult(cursor.delete())
      }
    })
  }

  /**
   * Apaga tudo o que o aparelho guarda de uma conta excluída no servidor. Não
   * exige sessão: o link pode ser aberto com a sessão vencida, ou com outra conta
   * ativa, que fica intacta. A época avança para barrar validações já em voo.
   */
  purgeAccount(accountId: string): Promise<void> {
    return this.transaction(STORES, 'readwrite', async (tx) => {
      const active = await readStoredScope(tx)
      const floor = Math.max(await readEpoch(tx), active?.epoch ?? 0)
      if (floor === Number.MAX_SAFE_INTEGER)
        throw new LocalStorageError('invalid_schema', 'O contador de sessões local esgotou.')
      const local = tx.objectStore('local_session')
      await requestResult(local.put(floor + 1, 'epoch'))
      if (active !== null && active.accountId === accountId) {
        await requestResult(local.delete(ACTIVE_SESSION_KEY))
        await requestResult(local.put(active.sessionId, 'signed_out'))
        await requestResult(tx.objectStore('pending_revocations').delete(active.sessionId))
      }
      const range = IDBKeyRange.bound([accountId], [accountId, []])
      await requestResult(local.delete(range))
      for (const name of OWNER_DATA_STORES) await requestResult(tx.objectStore(name).delete(range))
    })
  }

  /** Bloqueia uma identidade revogada sem apagar rascunhos nem operações. */
  invalidateSession(scope: SessionScope): Promise<void> {
    return this.transaction(['local_session'], 'readwrite', async (tx) => {
      const active = await readStoredScope(tx)
      if (active === null) return
      if (!sameScope(active, scope)) {
        throw new LocalStorageError('stale_session', 'Outra sessão já foi validada.')
      }
      const floor = Math.max(await readEpoch(tx), active.epoch)
      if (floor === Number.MAX_SAFE_INTEGER) {
        throw new LocalStorageError('invalid_schema', 'O contador de sessões local esgotou.')
      }
      const store = tx.objectStore('local_session')
      await recordOwnerEpoch(tx, active)
      await requestResult(store.put(floor + 1, 'epoch'))
      await requestResult(store.delete(ACTIVE_SESSION_KEY))
    })
  }

  readActiveSession(): Promise<SessionScope | null> {
    return this.transaction(['local_session'], 'readonly', readStoredScope)
  }

  /**
   * O callback só pode encadear requests IDB: rede, hash e timers ficam fora dele.
   * As stores usam chaves externas; consumidores privados usam [accountId, resourceKey].
   * A validação de identidade e o callback compartilham a mesma transação.
   */
  withOwnerTransaction<T>(
    scope: SessionScope,
    stores: readonly LocalStoreName[],
    mode: IDBTransactionMode,
    run: (tx: IDBTransaction) => Promise<T>,
  ): Promise<T> {
    return this.transaction(
      [...new Set([...stores, 'local_session' as const])],
      mode,
      async (tx) => {
        const current = await readStoredScope(tx)
        if (current === null || !sameScope(current, scope)) {
          throw new LocalStorageError(
            'stale_session',
            'A sessão local mudou. Valide a conta novamente.',
          )
        }
        if (Date.parse(current.offlineUntil) <= Date.now()) {
          throw new LocalStorageError(
            'session_expired',
            'Valide a conta online para acessar os dados locais.',
          )
        }
        return run(tx)
      },
      scope.epoch,
    )
  }

  withRevocationTransaction<T>(run: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    return this.transaction(['pending_revocations'], 'readwrite', run)
  }

  private transaction<T>(
    stores: readonly LocalStoreName[],
    mode: IDBTransactionMode,
    run: (tx: IDBTransaction) => Promise<T>,
    ownerEpoch?: number,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      let tx: IDBTransaction
      try {
        tx = this.connection.transaction([...stores], mode)
      } catch (cause) {
        reject(storageError(cause, 'transaction_aborted'))
        return
      }
      let result: T
      let callbackFinished = false
      let failure: unknown
      const abort = (cause: unknown) => {
        failure ??= cause
        try {
          tx.abort()
        } catch {
          // Request errors can abort natively before the promise rejection runs.
          // If already finished, the complete/abort listener owns settlement.
        }
      }
      if (ownerEpoch !== undefined) {
        this.ownerTransactions.set(tx, {
          epoch: ownerEpoch,
          cancel: () => {
            abort(
              new LocalStorageError('stale_session', 'A sessão mudou durante a operação local.'),
            )
          },
        })
      }
      tx.addEventListener('complete', () => {
        this.ownerTransactions.delete(tx)
        if (!callbackFinished) {
          reject(
            new LocalStorageError(
              'transaction_inactive',
              'A transação terminou antes da operação.',
            ),
          )
          return
        }
        resolve(result)
      })
      tx.addEventListener('abort', () => {
        this.ownerTransactions.delete(tx)
        reject(storageError(failure ?? tx.error, 'transaction_aborted'))
      })
      try {
        void run(tx).then((value) => {
          result = value
          callbackFinished = true
        }, abort)
      } catch (cause) {
        abort(cause)
      }
    })
  }
}

export function openLocalDatabase(
  factory: IDBFactory = globalThis.indexedDB,
): Promise<LocalDatabase> {
  return new Promise((resolve, reject) => {
    if (!factory) {
      reject(
        new LocalStorageError('unavailable', 'Este navegador não oferece armazenamento local.'),
      )
      return
    }
    let request: IDBOpenDBRequest
    try {
      request = factory.open(DATABASE_NAME, DATABASE_VERSION)
    } catch (cause) {
      reject(storageError(cause, 'open_failed'))
      return
    }
    let abandoned = false
    request.addEventListener('blocked', () => {
      abandoned = true
      reject(
        new LocalStorageError(
          'upgrade_blocked',
          'Feche as outras abas para atualizar o banco local.',
        ),
      )
    })
    request.addEventListener('upgradeneeded', () => {
      if (abandoned) {
        request.transaction!.abort()
        return
      }
      for (const name of STORES) {
        if (!request.result.objectStoreNames.contains(name)) {
          request.result.createObjectStore(name)
        }
      }
    })
    request.addEventListener('error', () => reject(storageError(request.error, 'open_failed')))
    request.addEventListener('success', () => {
      try {
        validateSchema(request.result)
        resolve(new LocalDatabase(request.result))
      } catch (cause) {
        request.result.close()
        reject(storageError(cause, 'open_failed'))
      }
    })
  })
}
