import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openLocalDatabase, type LocalDatabase } from './localDatabase'
import {
  PendingOperations,
  prepareOperation,
  settleOperation,
  readOperation,
  listOperations,
} from './pendingOperations'
const scope = { accountId: 'a', sessionId: 's', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' }
const operation = {
  ownerId: 'a',
  kind: 'evidence' as const,
  resourceKey: 'evidence:1',
  operationId: 'op-1',
  requestBody: { evidence: 'texto', operation_id: 'op-1' },
  fingerprint: 'body-1',
  state: 'unknown' as const,
  createdAt: '2020-01-01T00:00:00Z',
}
let db: LocalDatabase
let repo: PendingOperations
beforeEach(async () => {
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  vi.stubGlobal('indexedDB', new IDBFactory())
  db = await openLocalDatabase()
  await db.activateSession(scope)
  repo = new PendingOperations(db)
})
afterEach(() => {
  db.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
it('unknown_operation_has_no_ttl e não reutiliza ID com outro corpo', async () => {
  await repo.prepareOperation(scope, operation)
  const restored = await repo.readOperation(scope, 'op-1')
  expect(restored?.operationId).toBe(operation.operationId)
  expect(restored?.requestBody).toEqual(operation.requestBody)
  await repo.prepareOperation(scope, { ...operation, state: 'prepared' })
  expect((await repo.readOperation(scope, 'op-1'))?.state).toBe('unknown')
  await expect(
    repo.prepareOperation(scope, { ...operation, requestBody: { evidence: 'outro' } }),
  ).rejects.toMatchObject({ code: 'operation_conflict' })
  await expect(
    repo.prepareOperation(scope, { ...operation, fingerprint: 'outra' }),
  ).rejects.toMatchObject({ code: 'operation_conflict' })
  expect(await repo.listOperations(scope)).toEqual([operation])
  await repo.settleOperation(scope, 'op-1')
  await repo.settleOperation(scope, 'op-1')
  expect(await repo.readOperation(scope, 'op-1')).toBeNull()
})
it('não admite corpo não JSON ou proprietário divergente', async () => {
  await expect(repo.prepareOperation(scope, { ...operation, ownerId: 'b' })).rejects.toMatchObject({
    code: 'invalid_schema',
  })
  await expect(
    repo.prepareOperation(scope, { ...operation, requestBody: { password: undefined } }),
  ).rejects.toMatchObject({ code: 'invalid_schema' })
  expect(await repo.listOperations(scope)).toEqual([])
})
it('wrappers restauram e liquidam o pedido preparado', async () => {
  await prepareOperation(scope, { ...operation, state: 'prepared' })
  expect((await readOperation(scope, 'op-1'))?.state).toBe('prepared')
  expect(await listOperations(scope)).toHaveLength(1)
  await settleOperation(scope, 'op-1')
  expect(await listOperations(scope)).toEqual([])
})

it('prepared pode virar unknown preservando corpo; chave ou schema inválidos não hidratam', async () => {
  await repo.prepareOperation(scope, { ...operation, state: 'prepared' })
  await repo.prepareOperation(scope, operation)
  expect((await repo.readOperation(scope, 'op-1'))?.state).toBe('unknown')
  await db.withOwnerTransaction(scope, ['pending_operations'], 'readwrite', async (tx) => {
    tx.objectStore('pending_operations').put({ ...operation, operationId: 'different' }, [
      'a',
      'wrong',
    ])
    tx.objectStore('pending_operations').put({ ...operation, state: 'expired' }, ['a', 'invalid'])
  })
  await expect(repo.readOperation(scope, 'wrong')).rejects.toMatchObject({ code: 'invalid_schema' })
  await expect(repo.readOperation(scope, 'invalid')).rejects.toMatchObject({
    code: 'invalid_schema',
  })
})

it('captura corpo exato antes de await, sem conservar referência mutável do chamador', async () => {
  const body = { evidence: 'original' }
  const prepared = repo.prepareOperation(scope, { ...operation, requestBody: body })
  body.evidence = 'alterado durante await'
  await prepared
  expect((await repo.readOperation(scope, 'op-1'))?.requestBody).toEqual({ evidence: 'original' })
})

it('listagem não oculta operação desconhecida cujo envelope diverge da chave', async () => {
  await db.withOwnerTransaction(scope, ['pending_operations'], 'readwrite', async (tx) => {
    tx.objectStore('pending_operations').put({ ...operation, operationId: 'other' }, ['a', 'op-1'])
  })
  await expect(repo.listOperations(scope)).rejects.toMatchObject({ code: 'invalid_schema' })
})

it.each([{ key: ['a'] }, { key: ['a', 'op-1', 'extra'] }, { key: ['a', 1] }])(
  'recusa chave privada fora do formato composto exato %#',
  async ({ key }) => {
    await db.withOwnerTransaction(scope, ['pending_operations'], 'readwrite', async (tx) => {
      tx.objectStore('pending_operations').put(operation, key)
    })
    await expect(repo.listOperations(scope)).rejects.toMatchObject({ code: 'invalid_schema' })
  },
)

it('wrapper captura ID, corpo e fingerprint antes da abertura deliberadamente atrasada', async () => {
  const module = await import('./localDatabase')
  const originalOpen = module.openLocalDatabase
  let release!: () => void
  const opening = new Promise<void>((resolve) => {
    release = resolve
  })
  vi.spyOn(module, 'openLocalDatabase').mockImplementationOnce(async () => {
    await opening
    return originalOpen()
  })
  const mutable = { ...operation, requestBody: { evidence: 'original', operation_id: 'op-1' } }
  const pending = prepareOperation(scope, mutable)
  mutable.operationId = 'changed-id'
  mutable.resourceKey = 'changed-resource'
  mutable.kind = 'reschedule' as typeof mutable.kind
  mutable.requestBody.evidence = 'changed'
  mutable.fingerprint = 'changed-fingerprint'
  mutable.createdAt = '2026-12-05T00:00:00Z'
  release()
  await pending
  expect(await repo.readOperation(scope, 'op-1')).toEqual({
    ...operation,
    requestBody: { evidence: 'original', operation_id: 'op-1' },
  })
  expect(await repo.readOperation(scope, 'changed-id')).toBeNull()
})

it('fencing durável impede que settle atrasado apague tentativa mais nova e preserva unknown', async () => {
  await repo.prepareOperation(scope, operation, 'fence-1')
  expect(await repo.readOperation(scope, 'op-1')).toEqual(operation)

  // Tentativa com state prepared não rebaixa unknown existente mesmo com nova cerca.
  await repo.prepareOperation(scope, { ...operation, state: 'prepared' }, 'fence-2')
  expect(await repo.readOperation(scope, 'op-1')).toEqual(operation)

  // Nova tentativa em unknown assume a cerca e sobrevive ao settle da cerca antiga.
  await repo.prepareOperation(scope, operation, 'fence-3')
  await repo.settleOperation(scope, 'op-1', 'fence-1')
  expect(await repo.readOperation(scope, 'op-1')).toEqual(operation)

  // Settle com cerca vazia rejeita e registro inexistente com cerca é idempotente.
  await expect(repo.settleOperation(scope, 'op-1', '')).rejects.toMatchObject({
    code: 'invalid_schema',
  })
  await expect(repo.prepareOperation(scope, operation, '')).rejects.toMatchObject({
    code: 'invalid_schema',
  })
  await repo.settleOperation(scope, 'inexistente', 'fence-3')

  // Somente o dono da cerca vigente consegue encerrar a operação pendente.
  await repo.settleOperation(scope, 'op-1', 'fence-3')
  expect(await repo.readOperation(scope, 'op-1')).toBeNull()

  // Wrapper exportado também repassa cerca opcional para prepare/settle.
  await prepareOperation(scope, operation, 'fence-wrap')
  await settleOperation(scope, 'op-1', 'fence-old')
  expect(await repo.readOperation(scope, 'op-1')).toEqual(operation)
  await settleOperation(scope, 'op-1', 'fence-wrap')
  expect(await repo.readOperation(scope, 'op-1')).toBeNull()
})
