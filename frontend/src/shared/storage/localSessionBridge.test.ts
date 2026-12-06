import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openLocalDatabase, type LocalDatabase } from './localDatabase'
import { requestResult } from './codecs'
import { saveDraft, readDraft } from './draftRepository'
import { prepareOperation, readOperation } from './pendingOperations'
import {
  clearOwnerAndQueueRevocation,
  flushLocalWrites,
  getLocalLogoutSummary,
  registerLocalWriteFlusher,
  trackLocalWrite,
} from './localSessionBridge'

const idA = '00000000-0000-4000-8000-000000000001'
const idB = '00000000-0000-4000-8000-000000000002'
let epoch = 100
let a: { accountId: string; sessionId: string; epoch: number; offlineUntil: string }
let db: LocalDatabase
const cap = {
  session_id: idA,
  revocation_token: 'only-revoke-a',
  expires_at: '2035-01-01T00:00:00Z',
}
const codec = { decode: (value: unknown) => value, encode: (value: unknown) => value }
const draft = {
  kind: 'tutor-message' as const,
  resourceKey: 'chat',
  payload: 'texto novo',
  updatedAt: '2026-12-05T00:00:00.000Z',
  expiresAt: '2027-01-04T00:00:00.000Z',
}
beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  a = { accountId: idA, sessionId: idA, epoch: ++epoch, offlineUntil: '2035-01-01T00:00:00Z' }
  db = await openLocalDatabase()
  await db.activateSession(a)
})
afterEach(() => {
  db.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('offline_logout_a_preserves_b_and_minimal_revocation', async () => {
  const stores = ['drafts', 'pending_operations', 'downloaded_decks', 'review_events'] as const
  for (const name of stores)
    await db.withOwnerTransaction(a, [name], 'readwrite', async (tx) => {
      await requestResult(tx.objectStore(name).put('A privado', [idA, 'x']))
      await requestResult(tx.objectStore(name).put('B privado', [idB, 'x']))
    })
  await db.withRevocationTransaction(async (tx) => {
    await requestResult(
      tx.objectStore('pending_revocations').put({ ...cap, state: 'available' }, idA),
    )
  })
  const b = { ...a, accountId: idB, sessionId: idB, epoch: a.epoch + 1 }
  await db.activateSession(b)
  await clearOwnerAndQueueRevocation(a, cap, db)
  expect(await db.readActiveSession()).toEqual(b)
  const raw = await requestResult(indexedDB.open('kairyaquest-local'))
  expect(
    await requestResult(
      raw
        .transaction('local_session')
        .objectStore('local_session')
        .getAllKeys(IDBKeyRange.bound([idA], [idA, []])),
    ),
  ).toEqual([])
  expect(
    await requestResult(
      raw.transaction('local_session').objectStore('local_session').get([idB, 'owner_epoch']),
    ),
  ).toBe(b.epoch)
  raw.close()
  for (const name of stores)
    expect(
      await db.withOwnerTransaction(b, [name], 'readonly', (tx) =>
        requestResult(tx.objectStore(name).getAll()),
      ),
    ).toEqual(['B privado'])
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').getAll()),
    ),
  ).toEqual([{ ...cap, state: 'pending' }])
  await expect(db.activateSession(a)).rejects.toMatchObject({ code: 'stale_session' })
})

it('flush aguarda abertura de save e prepare, commit e filas de edição sem enviar operações', async () => {
  const original = indexedDB.open.bind(indexedDB)
  const opens: (() => void)[] = []
  vi.spyOn(indexedDB, 'open').mockImplementation((...args) => {
    const request = original(...args)
    const add = request.addEventListener.bind(request)
    vi.spyOn(request, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'success')
        add(
          type,
          () => opens.push(() => (listener as EventListener)(new Event('success'))),
          options,
        )
      else add(type, listener, options)
    })
    return request
  })
  const save = saveDraft(a, draft, null, codec)
  const operation = {
    ownerId: idA,
    kind: 'evidence' as const,
    resourceKey: 'm',
    operationId: 'unknown-id',
    requestBody: { evidence: 'literal' },
    fingerprint: 'fp',
    state: 'unknown' as const,
    createdAt: draft.updatedAt,
  }
  const prepare = prepareOperation(a, operation)
  let complete = false
  const flush = flushLocalWrites(a, db).then(() => {
    complete = true
  })
  await vi.waitFor(() => expect(opens).toHaveLength(2))
  expect(complete).toBe(false)
  opens.forEach((release) => release())
  await Promise.all([save, prepare, flush])
  vi.restoreAllMocks()
  expect((await readDraft(a, 'chat', codec))?.payload).toBe('texto novo')
  expect(await readOperation(a, 'unknown-id')).toEqual(operation)
  let queued = true
  const stop = registerLocalWriteFlusher(a, {
    hasPendingWrites: () => queued,
    flush: async () => {
      await saveDraft(a, { ...draft, payload: 'timer drenado' }, 1, codec)
      queued = false
    },
  })
  expect(await getLocalLogoutSummary(a, db)).toMatchObject({
    drafts: 1,
    pendingOperations: 1,
    pendingEditors: 1,
  })
  await flushLocalWrites(a, db)
  expect((await readDraft(a, 'chat', codec))?.payload).toBe('timer drenado')
  stop()
})

it('aborto depois de request rejeita write e flush, com rollback real', async () => {
  const write = trackLocalWrite(a, 'abort', () =>
    db.withOwnerTransaction(a, ['drafts'], 'readwrite', async (tx) => {
      await requestResult(tx.objectStore('drafts').put('perdido', [idA, 'x']))
      tx.abort()
    }),
  )
  const rejected = expect(write).rejects.toMatchObject({ code: 'transaction_aborted' })
  await expect(flushLocalWrites(a, db)).rejects.toMatchObject({ code: 'transaction_aborted' })
  await rejected
  expect(
    await db.withOwnerTransaction(a, ['drafts'], 'readonly', (tx) =>
      requestResult(tx.objectStore('drafts').count()),
    ),
  ).toBe(0)
  await expect(flushLocalWrites(a, db)).rejects.toMatchObject({ code: 'transaction_aborted' })
})

it('flush espera escrita iniciada durante sua última validação', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let late: Promise<unknown> | undefined
  let checks = 0
  const original = db.withOwnerTransaction.bind(db)
  vi.spyOn(db, 'withOwnerTransaction').mockImplementation(async (...args) => {
    const value = await original(...args)
    if (++checks === 2)
      late = trackLocalWrite(a, 'late', async () => {
        await gate
        await saveDraft(a, draft, null, codec)
      })
    return value
  })
  let complete = false
  const flush = flushLocalWrites(a, db).then(() => {
    complete = true
  })
  await vi.waitFor(() => expect(late).toBeDefined())
  expect(complete).toBe(false)
  release()
  await Promise.all([flush, late])
  expect((await readDraft(a, 'chat', codec))?.payload).toBe('texto novo')
})

it.each(['commit', 'abort'] as const)(
  'flush aguarda write externo entre drain e baseline, incluindo seu %s real',
  async (outcome) => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let started!: () => void
    const start = new Promise<void>((resolve) => {
      started = resolve
    })
    let write!: Promise<unknown>
    const original = db.withOwnerTransaction.bind(db)
    let validations = 0
    vi.spyOn(db, 'withOwnerTransaction').mockImplementation(async (...args) => {
      const value = await original(...args)
      if (++validations === 1) {
        const step = (remaining: number) =>
          queueMicrotask(() => {
            if (remaining > 1) step(remaining - 1)
            else
              write = trackLocalWrite(a, 'external-gap', async () => {
                started()
                await gate
                if (outcome === 'commit') return saveDraft(a, draft, null, codec)
                return db.withOwnerTransaction(a, ['drafts'], 'readwrite', async (tx) => {
                  await requestResult(
                    tx.objectStore('drafts').put('não persistir', [idA, 'aborted']),
                  )
                  tx.abort()
                })
              })
          })
        step(3)
      }
      return value
    })
    let completed = false
    let failure: unknown
    const flush = flushLocalWrites(a, db).then(
      () => {
        completed = true
      },
      (error) => {
        failure = error
        completed = true
      },
    )
    await start
    await db.readActiveSession()
    await db.readActiveSession()
    await db.readActiveSession()
    try {
      expect(completed).toBe(false)
      expect(await readDraft(a, 'chat', codec)).toBeNull()
    } finally {
      release()
      await Promise.allSettled([write, flush])
    }
    if (outcome === 'commit') {
      expect(failure).toBeUndefined()
      expect((await readDraft(a, 'chat', codec))?.payload).toBe('texto novo')
    } else {
      expect(failure).toMatchObject({ code: 'transaction_aborted' })
      expect(
        await db.withOwnerTransaction(a, ['drafts'], 'readonly', (tx) =>
          requestResult(tx.objectStore('drafts').count()),
        ),
      ).toBe(0)
      await expect(flushLocalWrites(a, db)).rejects.toMatchObject({ code: 'transaction_aborted' })
    }
  },
)

it.each(['open', 'quota'] as const)(
  'falha de %s bloqueia flush até retry confirmado na mesma chave',
  async (mode) => {
    const original = IDBObjectStore.prototype.put
    if (mode === 'open')
      vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
        throw new DOMException('acesso recusado', 'SecurityError')
      })
    else
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
        this: IDBObjectStore,
        ...args
      ) {
        if (this.name === 'drafts') throw new DOMException('sem espaço', 'QuotaExceededError')
        return original.apply(this, args)
      })
    const code = mode === 'open' ? 'access_denied' : 'quota_exceeded'
    await expect(saveDraft(a, draft, null, codec)).rejects.toMatchObject({ code })
    await expect(flushLocalWrites(a, db)).rejects.toMatchObject({ code })
    vi.restoreAllMocks()
    await saveDraft(a, draft, null, codec)
    await flushLocalWrites(a, db)
    expect((await readDraft(a, 'chat', codec))?.payload).toBe('texto novo')
  },
)

it('scope muda durante fila e flush recusa liberação; fila de B não interfere em A', async () => {
  const b = { ...a, accountId: idB, sessionId: idB, epoch: a.epoch + 1 }
  const stopB = registerLocalWriteFlusher(b, {
    hasPendingWrites: () => true,
    flush: async () => {
      throw new Error('fila B não pode ser drenada')
    },
  })
  await flushLocalWrites(a, db)
  const stopA = registerLocalWriteFlusher(a, {
    hasPendingWrites: () => false,
    flush: async () => {
      await db.activateSession(b)
    },
  })
  await expect(flushLocalWrites(a, db)).rejects.toMatchObject({ code: 'stale_session' })
  expect(await db.readActiveSession()).toEqual(b)
  stopA()
  stopB()
})

it('erro síncrono e falha de flusher não viram salvamento; retry de outra chave não esconde erro', async () => {
  const failed = trackLocalWrite(a, 'texto', () => {
    throw new Error('texto não salvo')
  })
  await expect(failed).rejects.toThrow('texto não salvo')
  await trackLocalWrite(a, 'outra-chave', async () => undefined)
  await expect(flushLocalWrites(a, db)).rejects.toThrow('texto não salvo')
  await trackLocalWrite(a, 'texto', async () => undefined)
  const stop = registerLocalWriteFlusher(a, {
    hasPendingWrites: () => true,
    flush: async () => {
      throw new Error('timer falhou')
    },
  })
  await expect(flushLocalWrites(a, db)).rejects.toThrow('timer falhou')
  stop()
  await flushLocalWrites(a, db)
})

it('limpeza que aborta após request reverte namespace, epoch, marker e queue juntos', async () => {
  await saveDraft(a, draft, null, codec)
  await db.withRevocationTransaction(async (tx) => {
    await requestResult(
      tx.objectStore('pending_revocations').put({ ...cap, state: 'available' }, idA),
    )
  })
  const original = IDBObjectStore.prototype.put
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    const request = original.apply(this, args)
    if (this.name === 'pending_revocations')
      request.addEventListener('success', () => this.transaction.abort())
    return request
  })
  await expect(clearOwnerAndQueueRevocation(a, cap, db)).rejects.toMatchObject({
    code: 'transaction_aborted',
  })
  vi.restoreAllMocks()
  expect(await db.readActiveSession()).toEqual(a)
  expect((await readDraft(a, 'chat', codec))?.payload).toBe('texto novo')
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').get(idA)),
    ),
  ).toEqual({ ...cap, state: 'available' })
  expect(await db.confirmSession({ ...a, epoch: a.epoch + 1 })).toEqual(a)
  expect(await db.reserveSessionEpoch()).toBe(a.epoch + 1)
})

it('logout antigo não apaga nova sessão da mesma conta nem aceita capacidade alheia/expirada', async () => {
  await saveDraft(a, draft, null, codec)
  await expect(clearOwnerAndQueueRevocation(a, { ...cap, session_id: idB }, db)).rejects.toThrow(
    'inválida',
  )
  await expect(
    clearOwnerAndQueueRevocation(a, { ...cap, expires_at: '2000-01-01T00:00:00Z' }, db),
  ).rejects.toThrow('expirada')
  const newer = { ...a, sessionId: idB, epoch: a.epoch + 1 }
  await db.activateSession(newer)
  await expect(clearOwnerAndQueueRevocation(a, cap, db)).rejects.toMatchObject({
    code: 'stale_session',
  })
  expect((await readDraft(newer, 'chat', codec))?.payload).toBe('texto novo')
})

it('expired_offline_access_preserves_pending e logout sem capacidade não inventa revogação', async () => {
  await prepareOperation(a, {
    ownerId: idA,
    kind: 'evidence',
    resourceKey: 'm',
    operationId: 'unknown',
    requestBody: { text: 'não perder' },
    fingerprint: 'fp',
    state: 'unknown',
    createdAt: draft.updatedAt,
  })
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(a.offlineUntil))
  await expect(flushLocalWrites(a, db)).rejects.toMatchObject({ code: 'session_expired' })
  const raw = await requestResult(indexedDB.open('kairyaquest-local'))
  expect(
    await requestResult(
      raw.transaction('pending_operations').objectStore('pending_operations').getAll(),
    ),
  ).toMatchObject([{ operationId: 'unknown', requestBody: { text: 'não perder' } }])
  raw.close()
  await clearOwnerAndQueueRevocation(a, null)
  expect(await db.readActiveSession()).toBeNull()
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').getAll()),
    ),
  ).toEqual([])
  await expect(
    db.confirmSession({
      ...a,
      epoch: await db.reserveSessionEpoch(),
      offlineUntil: '2040-01-01T00:00:00Z',
    }),
  ).rejects.toMatchObject({ code: 'stale_session' })
})

it.each([undefined, false, {}])(
  'marker existente inválido é recusado por presença e preservado %#',
  async (value) => {
    const raw = await requestResult(indexedDB.open('kairyaquest-local'))
    const tx = raw.transaction('local_session', 'readwrite')
    await new Promise<void>((resolve, reject) => {
      tx.addEventListener('complete', () => resolve())
      tx.addEventListener('abort', () => reject(tx.error))
      tx.objectStore('local_session').put(value, 'signed_out')
    })
    await expect(db.confirmSession(a)).rejects.toMatchObject({ code: 'invalid_schema' })
    expect(
      await requestResult(
        raw.transaction('local_session').objectStore('local_session').getKey('signed_out'),
      ),
    ).toBe('signed_out')
    expect(
      await requestResult(
        raw.transaction('local_session').objectStore('local_session').get('signed_out'),
      ),
    ).toEqual(value)
    raw.close()
  },
)

it.each([null, {}, { state: 'bad' }])(
  'bootstrap recusa registro de capacidade corrompido %#',
  async (value) => {
    await db.withRevocationTransaction(async (tx) => {
      await requestResult(tx.objectStore('pending_revocations').put(value, a.sessionId))
    })
    await expect(db.confirmSession(a)).rejects.toMatchObject({ code: 'invalid_schema' })
    expect(await db.readActiveSession()).toEqual(a)
  },
)

it('limpeza sem active conserva intenção pending e eleva piso; época esgotada recusa atomicamente', async () => {
  await clearOwnerAndQueueRevocation(a, cap, db)
  await clearOwnerAndQueueRevocation(a, null, db)
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').get(idA)),
    ),
  ).toEqual({ ...cap, state: 'pending' })
  await db.activateSession({ ...a, epoch: Number.MAX_SAFE_INTEGER })
  await expect(
    clearOwnerAndQueueRevocation({ ...a, epoch: Number.MAX_SAFE_INTEGER }, cap, db),
  ).rejects.toMatchObject({ code: 'invalid_schema' })
  expect(await db.readActiveSession()).toEqual({ ...a, epoch: Number.MAX_SAFE_INTEGER })
})

it.each(['marker', 'pending'] as const)(
  'logout entre leitura e ativação de bootstrap é cercado por %s',
  async (mode) => {
    const other = await openLocalDatabase()
    if (mode === 'pending')
      await db.activateSession({ ...a, accountId: idB, sessionId: idB, epoch: a.epoch + 1 })
    const confirmation = db.confirmSession({
      ...a,
      epoch: a.epoch + 2,
      offlineUntil: '2030-01-01T00:00:00Z',
    })
    const refusal = expect(confirmation).rejects.toMatchObject({ code: 'stale_session' })
    await other.clearOwnerAndQueueRevocation(a, { ...cap, state: 'pending' })
    await refusal
    expect(await db.readActiveSession()).toEqual(
      mode === 'marker' ? null : { ...a, accountId: idB, sessionId: idB, epoch: a.epoch + 1 },
    )
    other.close()
  },
)

it('bootstrap não reutiliza prazo encurtado nem scope abaixo do piso/época atual', async () => {
  await expect(
    db.confirmSession({ ...a, accountId: idB, epoch: a.epoch - 1 }),
  ).rejects.toMatchObject({ code: 'stale_session' })
  await expect(
    db.confirmSession({ ...a, offlineUntil: '2030-01-01T00:00:00Z' }),
  ).rejects.toMatchObject({ code: 'stale_session' })
  const newer = {
    ...a,
    epoch: await db.reserveSessionEpoch(),
    offlineUntil: '2030-01-01T00:00:00Z',
  }
  expect(await db.confirmSession(newer)).toEqual(newer)
  await expect(
    db.withOwnerTransaction(a, [], 'readonly', async () => undefined),
  ).rejects.toMatchObject({ code: 'stale_session' })
})

it('falha antiga não substitui sucesso posterior da mesma chave', async () => {
  let reject!: (error: Error) => void
  const first = trackLocalWrite(
    a,
    'chat',
    () =>
      new Promise<void>((_resolve, fail) => {
        reject = fail
      }),
  )
  const failure = expect(first).rejects.toThrow('antiga')
  await trackLocalWrite(a, 'chat', () => saveDraft(a, draft, null, codec).then(() => undefined))
  reject(new Error('antiga'))
  await failure
  await flushLocalWrites(a, db)
  expect((await readDraft(a, 'chat', codec))?.payload).toBe('texto novo')
})

it('capacidade que expira antes da transação não limpa nem anuncia preparo', async () => {
  const expires = Date.now() + 1000
  const clearing = clearOwnerAndQueueRevocation(
    a,
    { ...cap, expires_at: new Date(expires).toISOString() },
    db,
  )
  const refusal = expect(clearing).rejects.toThrow('expirada')
  vi.spyOn(Date, 'now').mockReturnValue(expires)
  await refusal
  expect(await db.readActiveSession()).toEqual(a)
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').getAll()),
    ),
  ).toEqual([])
})

it('aborto reverte piso, marker, queue e fences de A/B; cleanup confirmado remove só fence A', async () => {
  const b = { ...a, accountId: idB, sessionId: idB, epoch: a.epoch + 1 }
  await db.activateSession(b)
  const current = { ...a, epoch: a.epoch + 2 }
  await db.activateSession(current)
  await saveDraft(current, draft, null, codec)
  await db.withRevocationTransaction(async (tx) => {
    await requestResult(
      tx.objectStore('pending_revocations').put({ ...cap, state: 'available' }, idA),
    )
  })
  const original = IDBObjectStore.prototype.put
  const abort = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    const request = original.apply(this, args)
    if (this.name === 'pending_revocations')
      request.addEventListener('success', () => this.transaction.abort())
    return request
  })
  await expect(clearOwnerAndQueueRevocation(current, cap, db)).rejects.toMatchObject({
    code: 'transaction_aborted',
  })
  abort.mockRestore()
  const raw = await requestResult(indexedDB.open('kairyaquest-local'))
  const read = (key: IDBValidKey) =>
    requestResult(raw.transaction('local_session').objectStore('local_session').get(key))
  try {
    expect(await db.readActiveSession()).toEqual(current)
    expect(await read('epoch')).toBe(current.epoch)
    expect(await read([idA, 'owner_epoch'])).toBe(current.epoch)
    expect(await read([idB, 'owner_epoch'])).toBe(b.epoch)
    expect(
      await requestResult(
        raw.transaction('local_session').objectStore('local_session').getKey('signed_out'),
      ),
    ).toBeUndefined()
    expect((await readDraft(current, 'chat', codec))?.payload).toBe('texto novo')
    expect(
      await db.withRevocationTransaction((tx) =>
        requestResult(tx.objectStore('pending_revocations').get(idA)),
      ),
    ).toEqual({ ...cap, state: 'available' })
    await clearOwnerAndQueueRevocation(current, cap, db)
    expect(await db.readActiveSession()).toBeNull()
    expect(await read('epoch')).toBe(current.epoch + 1)
    expect(await read('signed_out')).toBe(true)
    expect(
      await requestResult(
        raw.transaction('local_session').objectStore('local_session').getKey([idA, 'owner_epoch']),
      ),
    ).toBeUndefined()
    expect(await read([idB, 'owner_epoch'])).toBe(b.epoch)
    expect(
      await db.withRevocationTransaction((tx) =>
        requestResult(tx.objectStore('pending_revocations').get(idA)),
      ),
    ).toEqual({ ...cap, state: 'pending' })
  } finally {
    raw.close()
  }
})

it('invalidação conserva epoch aceita, sem copiar o novo piso para o fence', async () => {
  await saveDraft(a, draft, null, codec)
  const raw = await requestResult(indexedDB.open('kairyaquest-local'))
  await requestResult(
    raw
      .transaction('local_session', 'readwrite')
      .objectStore('local_session')
      .delete([idA, 'owner_epoch']),
  )
  await db.invalidateSession(a)
  expect(
    await requestResult(
      raw.transaction('local_session').objectStore('local_session').get([idA, 'owner_epoch']),
    ),
  ).toBe(a.epoch)
  expect(
    await requestResult(raw.transaction('local_session').objectStore('local_session').get('epoch')),
  ).toBe(a.epoch + 1)
  const b = { ...a, accountId: idB, sessionId: idB, epoch: await db.reserveSessionEpoch() }
  await db.activateSession(b)
  await clearOwnerAndQueueRevocation(a, cap, db)
  expect(await db.readActiveSession()).toEqual(b)
  expect(
    await requestResult(
      raw
        .transaction('local_session')
        .objectStore('local_session')
        .getAllKeys(IDBKeyRange.bound([idA], [idA, []])),
    ),
  ).toEqual([])
  raw.close()
})

it.each(['drafts', 'pending_operations', 'downloaded_decks', 'review_events'] as const)(
  'namespace inativo legado sem fence e com %s exige validação nova',
  async (name) => {
    await db.withOwnerTransaction(a, [name], 'readwrite', async (tx) => {
      await requestResult(tx.objectStore(name).put('conteúdo A preservado', [idA, 'x']))
    })
    const b = { ...a, accountId: idB, sessionId: idB, epoch: a.epoch + 1 }
    await db.activateSession(b)
    const raw = await requestResult(indexedDB.open('kairyaquest-local'))
    await requestResult(
      raw
        .transaction('local_session', 'readwrite')
        .objectStore('local_session')
        .delete([idA, 'owner_epoch']),
    )
    await expect(clearOwnerAndQueueRevocation(a, cap, db)).rejects.toMatchObject({
      code: 'stale_session',
    })
    expect(await db.readActiveSession()).toEqual(b)
    expect(await requestResult(raw.transaction(name).objectStore(name).getAll())).toEqual([
      'conteúdo A preservado',
    ])
    expect(
      await requestResult(
        raw.transaction('local_session').objectStore('local_session').get('epoch'),
      ),
    ).toBe(b.epoch)
    expect(
      await db.withRevocationTransaction((tx) =>
        requestResult(tx.objectStore('pending_revocations').getAll()),
      ),
    ).toEqual([])
    raw.close()
  },
)

it('sessão legada active pode confirmar descarte sem fence; vazio inativo permite repetição', async () => {
  await saveDraft(a, draft, null, codec)
  const raw = await requestResult(indexedDB.open('kairyaquest-local'))
  await requestResult(
    raw
      .transaction('local_session', 'readwrite')
      .objectStore('local_session')
      .delete([idA, 'owner_epoch']),
  )
  await clearOwnerAndQueueRevocation(a, cap, db)
  await clearOwnerAndQueueRevocation(a, null, db)
  expect(await requestResult(raw.transaction('drafts').objectStore('drafts').getAll())).toEqual([])
  expect(
    await requestResult(
      raw
        .transaction('local_session')
        .objectStore('local_session')
        .getAllKeys(IDBKeyRange.bound([idA], [idA, []])),
    ),
  ).toEqual([])
  raw.close()
})

it.each([undefined, -1, 0.5, '1'])(
  'fence existente inválido recusa ativação/invalidação/cleanup atomicamente %#',
  async (value) => {
    const raw = await requestResult(indexedDB.open('kairyaquest-local'))
    await requestResult(
      raw
        .transaction('local_session', 'readwrite')
        .objectStore('local_session')
        .put(value, [idA, 'owner_epoch']),
    )
    await expect(db.activateSession(a)).rejects.toMatchObject({ code: 'invalid_schema' })
    await expect(db.invalidateSession(a)).rejects.toMatchObject({ code: 'invalid_schema' })
    await expect(clearOwnerAndQueueRevocation(a, cap, db)).rejects.toMatchObject({
      code: 'invalid_schema',
    })
    expect(await db.readActiveSession()).toEqual(a)
    expect(
      await requestResult(
        raw.transaction('local_session').objectStore('local_session').getKey([idA, 'owner_epoch']),
      ),
    ).toEqual([idA, 'owner_epoch'])
    expect(
      await requestResult(
        raw.transaction('local_session').objectStore('local_session').get([idA, 'owner_epoch']),
      ),
    ).toEqual(value)
    expect(
      await requestResult(
        raw.transaction('local_session').objectStore('local_session').get('epoch'),
      ),
    ).toBe(a.epoch)
    raw.close()
  },
)

it('bootstrap que substitui conta legada conserva sua última epoch aceita', async () => {
  await saveDraft(a, draft, null, codec)
  const raw = await requestResult(indexedDB.open('kairyaquest-local'))
  await requestResult(
    raw
      .transaction('local_session', 'readwrite')
      .objectStore('local_session')
      .delete([idA, 'owner_epoch']),
  )
  const b = { ...a, accountId: idB, sessionId: idB, epoch: await db.reserveSessionEpoch() }
  expect(await db.confirmSession(b)).toEqual(b)
  expect(
    await requestResult(
      raw.transaction('local_session').objectStore('local_session').get([idA, 'owner_epoch']),
    ),
  ).toBe(a.epoch)
  expect(
    await requestResult(
      raw.transaction('local_session').objectStore('local_session').get([idB, 'owner_epoch']),
    ),
  ).toBe(b.epoch)
  await clearOwnerAndQueueRevocation(a, cap, db)
  expect(await db.readActiveSession()).toEqual(b)
  raw.close()
})

it.each(['login', 'bootstrap'] as const)(
  'quota ao gravar fence reverte nova aceitação por %s',
  async (mode) => {
    await saveDraft(a, draft, null, codec)
    const newer = { ...a, epoch: a.epoch + 1, offlineUntil: '2030-01-01T00:00:00Z' }
    const original = IDBObjectStore.prototype.put
    const quota = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      if (
        this.name === 'local_session' &&
        Array.isArray(args[1]) &&
        args[1][1] === 'owner_epoch' &&
        args[0] === newer.epoch
      )
        throw new DOMException('sem espaço para fence', 'QuotaExceededError')
      return original.apply(this, args)
    })
    await expect(
      mode === 'login' ? db.activateSession(newer) : db.confirmSession(newer),
    ).rejects.toMatchObject({ code: 'quota_exceeded' })
    quota.mockRestore()
    const raw = await requestResult(indexedDB.open('kairyaquest-local'))
    expect(await db.readActiveSession()).toEqual(a)
    expect((await readDraft(a, 'chat', codec))?.payload).toBe('texto novo')
    expect(
      await requestResult(
        raw.transaction('local_session').objectStore('local_session').get([idA, 'owner_epoch']),
      ),
    ).toBe(a.epoch)
    expect(
      await requestResult(
        raw.transaction('local_session').objectStore('local_session').get('epoch'),
      ),
    ).toBe(a.epoch)
    raw.close()
  },
)
