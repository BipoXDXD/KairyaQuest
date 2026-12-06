import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { requestResult } from '../../shared/storage/codecs'
import { decodeStoredRevocation } from '../../shared/storage/localSessionBridge'
import { dispatchPendingLogout } from './api'

export type RevocationDispatchResult =
  | Readonly<{ sessionId: string; status: 'revoked' | 'expired' }>
  | Readonly<{ sessionId: string; status: 'failed'; error: unknown }>
/** Reconnect may dispatch only pending capabilities, independently of the current cookie/account. */
export async function dispatchPendingRevocations(
  database?: LocalDatabase,
): Promise<RevocationDispatchResult[]> {
  const db = database ?? (await openLocalDatabase())
  try {
    const pending = await db.withRevocationTransaction(async (tx) => {
      const store = tx.objectStore('pending_revocations')
      const [keys, values] = await Promise.all([
        requestResult(store.getAllKeys()),
        requestResult<unknown[]>(store.getAll()),
      ])
      return values
        .map((value, index) => {
          const capability = decodeStoredRevocation(value)
          if (capability.session_id !== keys[index])
            throw new Error('A capacidade de saída não corresponde à sessão.')
          return capability
        })
        .filter((value) => value.state === 'pending')
    })
    const results: RevocationDispatchResult[] = []
    for (const capability of pending) {
      const sessionId = capability.session_id
      if (Date.parse(capability.expires_at) <= Date.now()) {
        results.push({ sessionId, status: 'expired' })
        continue
      }
      try {
        await dispatchPendingLogout(capability)
        await db.withRevocationTransaction(async (tx) => {
          const store = tx.objectStore('pending_revocations')
          const cursor = await requestResult(store.openCursor(sessionId))
          if (cursor === null) return
          const current = decodeStoredRevocation(cursor.value)
          if (
            current.state === 'pending' &&
            current.revocation_token === capability.revocation_token &&
            current.expires_at === capability.expires_at
          )
            await requestResult(store.delete(sessionId))
        })
        results.push({ sessionId, status: 'revoked' })
      } catch (error) {
        results.push({ sessionId, status: 'failed', error })
      }
    }
    return results
  } finally {
    if (database === undefined) db.close()
  }
}
