import { IDBFactory } from 'fake-indexeddb'
import { expect, it } from 'vitest'
import {
  canonicalJson,
  draftKind,
  nonempty,
  record,
  requestResult,
  revision,
  timestamp,
} from './codecs'
import { openLocalDatabase } from './localDatabase'
it.each([undefined, null, [], 1])('recusa registro incompatível %s', (value) => {
  expect(() => record(value)).toThrow()
})
it.each(['', undefined, 1])('recusa chave vazia ou não textual %s', (value) => {
  expect(() => nonempty(value)).toThrow()
})
it.each(['hoje', '2035-99-99T00:00:00Z'])('recusa instante não UTC válido %s', (value) => {
  expect(() => timestamp(value)).toThrow()
})
it('aceita instante UTC com precisão de microssegundos', () => {
  expect(timestamp('2035-01-01T00:00:00.123456Z')).toBe('2035-01-01T00:00:00.123456Z')
})
it.each([
  'tutor-message',
  'evidence',
  'reschedule',
  'weekly-plan',
  'card-editor',
  'card-suggestion',
  'create-mission',
])('aceita tipo de editor registrado %s', (value) => expect(draftKind(value)).toBe(value))
it('recusa editor desconhecido', () => expect(() => draftKind('outro')).toThrow())
it.each([undefined, 1.1, 0])('recusa revisão inválida %s', (value) =>
  expect(() => revision(value)).toThrow(),
)
it('JSON conserva valores e compara corpos sem depender da ordem das chaves', () => {
  expect(canonicalJson({ z: [true, null, 2, 'texto'], a: { b: false } })).toBe(
    '{"a":{"b":false},"z":[true,null,2,"texto"]}',
  )
})
it.each([undefined, NaN, new Date()])('JSON recusa conteúdo que perderia informação %s', (value) =>
  expect(() => canonicalJson(value)).toThrow(),
)
it('erro real do request reverte a transação do consumidor', async () => {
  const db = await openLocalDatabase(new IDBFactory())
  const scope = { accountId: 'a', sessionId: 's', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' }
  await db.activateSession(scope)
  await expect(
    db.withOwnerTransaction(scope, ['drafts'], 'readwrite', async (tx) => {
      const store = tx.objectStore('drafts')
      await requestResult(store.add(1, ['a', 'key']))
      await requestResult(store.add(2, ['a', 'key']))
    }),
  ).rejects.toMatchObject({ code: 'transaction_aborted' })
  expect(
    await db.withOwnerTransaction(scope, ['drafts'], 'readonly', (tx) =>
      requestResult(tx.objectStore('drafts').get(['a', 'key'])),
    ),
  ).toBeUndefined()
  db.close()
})

it('corpo circular ou array esparso não vira JSON parcial', () => {
  const circular: Record<string, unknown> = {}
  circular.self = circular
  expect(() => canonicalJson(circular)).toThrow(expect.objectContaining({ code: 'invalid_schema' }))
  expect(() => canonicalJson(new Array(1))).toThrow(
    expect.objectContaining({ code: 'invalid_schema' }),
  )
})
