import type { SessionScope } from '../types/account'
import { record, requestResult, snapshotJson, timestamp } from './codecs'
import { withLocalDatabase } from './draftRepository'
import type { LocalDatabase } from './localDatabase'

export type SnapshotKey =
  'headquarters' | 'campaigns' | 'subjects' | 'journal' | 'week-current' | 'week-previous'

export interface StoredSnapshot<T> {
  payload: T
  syncedAt: string
}

const MAX_SNAPSHOT_BYTES = 512 * 1024
const CIVIL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u

export function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isValidIsoDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

export function isValidCivilDate(value: unknown): value is string {
  return typeof value === 'string' && CIVIL_DATE_PATTERN.test(value)
}

export function formatSnapshotTime(syncedAt: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(syncedAt))
}

function byteLength(serialized: string): number {
  return new TextEncoder().encode(serialized).byteLength
}

/**
 * Grava snapshot privado somente leitura no IndexedDB v2, escopado por `[accountId, key]`.
 * Falhas de storage/quota não interrompem o fluxo principal da tela.
 */
export async function saveSnapshot<T>(
  scope: SessionScope,
  key: SnapshotKey,
  payload: T,
  syncedAt: string = new Date().toISOString(),
  database?: LocalDatabase,
): Promise<boolean> {
  try {
    const validTimestamp = timestamp(syncedAt)
    const cloned = snapshotJson(payload)
    const serialized = JSON.stringify(cloned)
    if (byteLength(serialized) > MAX_SNAPSHOT_BYTES) {
      return false
    }
    const entry = {
      schema_version: 1,
      owner_id: scope.accountId,
      key,
      synced_at: validTimestamp,
      payload: cloned,
    }
    const run = (db: LocalDatabase) =>
      db.withOwnerTransaction(scope, ['cached_snapshots'], 'readwrite', async (tx) => {
        await requestResult(tx.objectStore('cached_snapshots').put(entry, [scope.accountId, key]))
      })
    if (database !== undefined) {
      await run(database)
    } else {
      await withLocalDatabase(run)
    }
    return true
  } catch {
    return false
  }
}

/**
 * Lê snapshot privado salvo no IndexedDB v2 para a conta ativa, validando dono e formato.
 * Retorna `null` se ausente, corrompido ou rejeitado pelo validador.
 */
export async function loadSnapshot<T>(
  scope: SessionScope,
  key: SnapshotKey,
  validator: (value: unknown) => T | null,
  database?: LocalDatabase,
): Promise<StoredSnapshot<T> | null> {
  try {
    const run = (db: LocalDatabase) =>
      db.withOwnerTransaction(scope, ['cached_snapshots'], 'readonly', async (tx) => {
        const cursor = await requestResult(
          tx.objectStore('cached_snapshots').openCursor([scope.accountId, key]),
        )
        return cursor === null ? null : (cursor.value as unknown)
      })
    let raw: unknown
    if (database !== undefined) {
      raw = await run(database)
    } else {
      raw = await withLocalDatabase(run)
    }
    if (raw === null) {
      return null
    }
    const data = record(raw)
    if (data.schema_version !== 1 || data.owner_id !== scope.accountId || data.key !== key) {
      return null
    }
    const syncedAt = timestamp(data.synced_at)
    const validated = validator(data.payload)
    if (validated === null) return null
    return { payload: validated, syncedAt }
  } catch {
    return null
  }
}
