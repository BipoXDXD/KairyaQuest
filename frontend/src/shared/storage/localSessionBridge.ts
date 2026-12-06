import type { PendingRevocation, PendingRevocationRead, SessionScope } from '../types/account'
import {
  nonempty,
  record,
  requestResult,
  snapshotScope,
  timestamp,
  invalidLocalData,
} from './codecs'
import { openLocalDatabase, type LocalDatabase } from './localDatabase'
import { drainLocalWrites, pendingLocalEditors, localWriteVersion } from './localWrites'
export { registerLocalWriteFlusher, trackLocalWrite, type LocalWriteFlusher } from './localWrites'

/** Decodifica também capacidades expiradas para que a fila nunca as apague ou despache como sucesso. */
export function decodeStoredRevocation(value: unknown): PendingRevocation {
  const data = record(value)
  if (Object.keys(data).length !== 4 || (data.state !== 'available' && data.state !== 'pending'))
    return invalidLocalData()
  const sessionId = nonempty(data.session_id)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId))
    return invalidLocalData()
  return {
    session_id: sessionId,
    revocation_token: nonempty(data.revocation_token),
    expires_at: timestamp(data.expires_at),
    state: data.state,
  }
}
async function withDatabase<T>(
  database: LocalDatabase | undefined,
  run: (db: LocalDatabase) => Promise<T>,
): Promise<T> {
  const db = database ?? (await openLocalDatabase())
  try {
    return await run(db)
  } finally {
    if (database === undefined) db.close()
  }
}

/** null significa capacidade ausente/expirada: confirma só a limpeza local, nunca logout remoto. */
export function clearOwnerAndQueueRevocation(
  scope: SessionScope,
  intent: PendingRevocationRead | null,
  database?: LocalDatabase,
): Promise<void> {
  const captured = snapshotScope(scope)
  const capability =
    intent === null
      ? null
      : decodeStoredRevocation({
          session_id: intent.session_id,
          revocation_token: intent.revocation_token,
          expires_at: intent.expires_at,
          state: 'pending',
        })
  if (
    capability !== null &&
    (capability.session_id !== captured.sessionId ||
      Date.parse(capability.expires_at) <= Date.now())
  )
    return Promise.reject(new Error('A capacidade de saída está inválida ou expirada.'))
  return withDatabase(database, (db) => db.clearOwnerAndQueueRevocation(captured, capability))
}

/** Só libera a ação após abertura, filas, transações e commits reais da conta/época. */
export async function flushLocalWrites(
  scope: SessionScope,
  database?: LocalDatabase,
): Promise<void> {
  const captured = snapshotScope(scope)
  await withDatabase(database, async (db) => {
    await db.withOwnerTransaction(captured, [], 'readonly', async () => undefined)
    let version: number
    do {
      version = await drainLocalWrites(captured)
      await db.withOwnerTransaction(captured, [], 'readonly', async () => undefined)
    } while (version !== localWriteVersion(captured) || pendingLocalEditors(captured) > 0)
  })
}

export type LocalLogoutSummary = Readonly<{
  drafts: number
  pendingOperations: number
  downloadedDecks: number
  reviewEvents: number
  pendingEditors: number
}>
/** Dados de domínio para P2 compor confirmação; nenhum payload privado vai para o diálogo. */
export function getLocalLogoutSummary(
  scope: SessionScope,
  database?: LocalDatabase,
): Promise<LocalLogoutSummary> {
  const captured = snapshotScope(scope)
  return withDatabase(database, (db) =>
    db.withOwnerTransaction(
      captured,
      ['drafts', 'pending_operations', 'downloaded_decks', 'review_events'],
      'readonly',
      async (tx) => {
        const range = IDBKeyRange.bound([captured.accountId], [captured.accountId, []])
        const [drafts, pendingOperations, downloadedDecks, reviewEvents] = await Promise.all(
          ['drafts', 'pending_operations', 'downloaded_decks', 'review_events'].map((name) =>
            requestResult(tx.objectStore(name).count(range)),
          ),
        )
        return {
          drafts,
          pendingOperations,
          downloadedDecks,
          reviewEvents,
          pendingEditors: pendingLocalEditors(captured),
        }
      },
    ),
  )
}
