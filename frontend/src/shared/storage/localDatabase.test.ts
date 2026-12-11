import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openLocalDatabase, type LocalDatabase } from './localDatabase'
import type { SessionScope } from '../types/account'
import type { LocalStoreName } from './types'

const scopeA: SessionScope = {
  accountId: 'account-a',
  sessionId: 'session-a',
  epoch: 1,
  offlineUntil: '2035-12-05T00:00:00.000Z',
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result), { once: true })
    request.addEventListener('error', () => reject(request.error), { once: true })
  })
}

async function openRaw(factory: IDBFactory, version = 2, upgrade?: (db: IDBDatabase) => void) {
  const request = factory.open('kairyaquest-local', version)
  if (upgrade) request.addEventListener('upgradeneeded', () => upgrade(request.result))
  return requestResult(request)
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.addEventListener('complete', () => resolve(), { once: true })
    tx.addEventListener('abort', () => reject(tx.error), { once: true })
  })
}

const scopeB: SessionScope = {
  accountId: 'account-b',
  sessionId: 'session-b',
  epoch: 2,
  offlineUntil: '2035-12-06T00:00:00.000Z',
}

describe('banco local: commit e proprietário', () => {
  let factory: IDBFactory

  beforeEach(() => {
    factory = new IDBFactory()
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-04T12:00:00.000Z'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('só resolve o salvamento depois de complete, mesmo com o request concluído', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    const events: string[] = []
    const save = database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', async (tx) => {
      tx.addEventListener('complete', () => events.push('complete'))
      await requestResult(tx.objectStore('drafts').put({ text: 'rascunho' }, ['account-a', 'chat']))
      events.push('request')
      expect(events).toEqual(['request'])
      return 'salvo'
    })
    void save.then(() => events.push('resolved'))

    await expect(save).resolves.toBe('salvo')
    expect(events).toEqual(['request', 'complete', 'resolved'])
    await expect(
      database.withOwnerTransaction(scopeA, ['drafts'], 'readonly', (tx) =>
        requestResult(tx.objectStore('drafts').get(['account-a', 'chat'])),
      ),
    ).resolves.toEqual({ text: 'rascunho' })
    database.close()
  })

  it('aborto após success rejeita e desfaz todas as gravações', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)

    await expect(
      database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', async (tx) => {
        await requestResult(
          tx.objectStore('drafts').put({ text: 'não salvo' }, ['account-a', 'chat']),
        )
        tx.abort()
        return 'request terminou'
      }),
    ).rejects.toMatchObject({ code: 'transaction_aborted' })
    await expect(
      database.withOwnerTransaction(scopeA, ['drafts'], 'readonly', (tx) =>
        requestResult(tx.objectStore('drafts').count()),
      ),
    ).resolves.toBe(0)
    database.close()
  })

  it('recusa transação da época antiga depois de rotação persistida', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    await database.activateSession({ ...scopeA, epoch: 2 })

    await expect(
      database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', (tx) =>
        requestResult(tx.objectStore('drafts').put({ text: 'antigo' }, ['account-a', 'chat'])),
      ),
    ).rejects.toMatchObject({ code: 'stale_session' })
    await expect(database.readActiveSession()).resolves.toEqual({ ...scopeA, epoch: 2 })
    database.close()
  })

  it('uma ativação atrasada de A não substitui B nem após reabrir o banco', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    await database.activateSession(scopeB)
    database.close()
    const reloaded = await openLocalDatabase(factory)

    await expect(reloaded.activateSession(scopeA)).rejects.toMatchObject({ code: 'stale_session' })
    await expect(reloaded.activateSession({ ...scopeA, epoch: 2 })).rejects.toMatchObject({
      code: 'stale_session',
    })
    await expect(reloaded.readActiveSession()).resolves.toEqual(scopeB)
    reloaded.close()
  })

  it('ativação antiga não cancela gravação válida de B numa conexão recém-aberta', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeB)
    database.close()
    const reloaded = await openLocalDatabase(factory)
    const saveB = reloaded.withOwnerTransaction(scopeB, ['drafts'], 'readwrite', (tx) =>
      requestResult(tx.objectStore('drafts').put('texto B', ['account-b', 'chat'])),
    )
    const staleActivation = expect(reloaded.activateSession(scopeA)).rejects.toMatchObject({
      code: 'stale_session',
    })
    await expect(saveB).resolves.toEqual(['account-b', 'chat'])
    await staleActivation
    await expect(reloaded.readActiveSession()).resolves.toEqual(scopeB)
    reloaded.close()
  })

  it('ativação exata é idempotente e a troca de conta conserva os rascunhos de A', async () => {
    const database = await openLocalDatabase(factory)
    await expect(database.readActiveSession()).resolves.toBeNull()
    await database.activateSession(scopeA)
    await database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', (tx) =>
      requestResult(tx.objectStore('drafts').put('texto A', ['account-a', 'chat'])),
    )
    await database.activateSession(scopeA)
    await database.activateSession(scopeB)
    await expect(database.readActiveSession()).resolves.toEqual(scopeB)
    await database.activateSession({ ...scopeA, epoch: 3 })
    await expect(
      database.withOwnerTransaction({ ...scopeA, epoch: 3 }, ['drafts'], 'readonly', (tx) =>
        requestResult(tx.objectStore('drafts').get(['account-a', 'chat'])),
      ),
    ).resolves.toBe('texto A')
    database.close()
  })

  it.each([
    ['conta', { ...scopeA, accountId: 'outra' }],
    ['sessão', { ...scopeA, sessionId: 'outra' }],
    ['época', { ...scopeA, epoch: 9 }],
    ['validade', { ...scopeA, offlineUntil: '2035-12-10T00:00:00.000Z' }],
  ])('rejeita %s diferente sem executar gravação', async (_name, scope) => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    await expect(
      database.withOwnerTransaction(scope, ['drafts'], 'readwrite', async (tx) => {
        await requestResult(tx.objectStore('drafts').put('indevido', ['account-a', 'chat']))
      }),
    ).rejects.toMatchObject({ code: 'stale_session' })
    await expect(
      database.withOwnerTransaction(scopeA, ['drafts'], 'readonly', (tx) =>
        requestResult(tx.objectStore('drafts').count()),
      ),
    ).resolves.toBe(0)
    database.close()
  })

  it('nega dados privados sem sessão ativa', async () => {
    const database = await openLocalDatabase(factory)
    await expect(
      database.withOwnerTransaction(scopeA, ['drafts'], 'readonly', (tx) =>
        requestResult(tx.objectStore('drafts').get(['account-a', 'chat'])),
      ),
    ).rejects.toMatchObject({ code: 'stale_session' })
    database.close()
  })

  it('expiração bloqueia acesso sem apagar metadados ou rascunhos', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    await database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', (tx) =>
      requestResult(tx.objectStore('drafts').put('preservado', ['account-a', 'chat'])),
    )
    const expired = { ...scopeA, epoch: 2, offlineUntil: '2000-01-01T00:00:00.000Z' }
    await database.activateSession(expired)
    await expect(
      database.withOwnerTransaction(expired, ['drafts'], 'readonly', (tx) =>
        requestResult(tx.objectStore('drafts').count()),
      ),
    ).rejects.toMatchObject({ code: 'session_expired' })
    await expect(database.readActiveSession()).resolves.toEqual(expired)
    await database.activateSession({ ...scopeA, epoch: 3 })
    await expect(
      database.withOwnerTransaction({ ...scopeA, epoch: 3 }, ['drafts'], 'readonly', (tx) =>
        requestResult(tx.objectStore('drafts').get(['account-a', 'chat'])),
      ),
    ).resolves.toBe('preservado')
    database.close()
  })

  it('uma segunda conexão troca a época antes de uma transação antiga começar', async () => {
    const database = await openLocalDatabase(factory)
    const other = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    const activation = other.activateSession(scopeB)
    const staleWrite = database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', (tx) =>
      requestResult(tx.objectStore('drafts').put('antigo', ['account-a', 'chat'])),
    )
    await expect(staleWrite).rejects.toMatchObject({ code: 'stale_session' })
    await activation
    await expect(database.readActiveSession()).resolves.toEqual(scopeB)
    database.close()
    other.close()
  })

  it('rotação imediata aborta inclusive a leitura interna de identidade pendente', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    const stale = database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', (tx) =>
      requestResult(tx.objectStore('drafts').put('antigo', ['account-a', 'chat'])),
    )
    const activation = database.activateSession(scopeB)
    await expect(stale).rejects.toMatchObject({ code: 'stale_session' })
    await activation
    await expect(database.readActiveSession()).resolves.toEqual(scopeB)
    database.close()
  })

  it('troca de época durante request aborta a operação antiga na mesma conexão', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    let activation: Promise<void> | undefined
    await expect(
      database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', async (tx) => {
        const write = tx.objectStore('drafts').put('não salvar', ['account-a', 'chat'])
        write.addEventListener('success', () => {
          activation = database.activateSession(scopeB)
        })
        await requestResult(write)
      }),
    ).rejects.toMatchObject({ code: 'stale_session' })
    await activation
    await database.activateSession({ ...scopeA, epoch: 3 })
    await expect(
      database.withOwnerTransaction({ ...scopeA, epoch: 3 }, ['drafts'], 'readonly', (tx) =>
        requestResult(tx.objectStore('drafts').count()),
      ),
    ).resolves.toBe(0)
    database.close()
  })

  it('erro real de request desfaz requests anteriores da mesma transação', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    await expect(
      database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', async (tx) => {
        const store = tx.objectStore('drafts')
        await requestResult(store.add('primeiro', ['account-a', 'chat']))
        await requestResult(store.add('duplicado', ['account-a', 'chat']))
      }),
    ).rejects.toMatchObject({ code: 'transaction_aborted', cause: { name: 'ConstraintError' } })
    await expect(
      database.withOwnerTransaction(scopeA, ['drafts'], 'readonly', (tx) =>
        requestResult(tx.objectStore('drafts').count()),
      ),
    ).resolves.toBe(0)
    database.close()
  })

  it('mantém stale_session quando a rotação aborta um segundo request ainda pendente', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    let activation: Promise<void> | undefined
    await expect(
      database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', async (tx) => {
        const store = tx.objectStore('drafts')
        const first = store.put('primeiro', ['account-a', 'chat'])
        const second = requestResult(store.put('segundo', ['account-a', 'evidência']))
        first.addEventListener('success', () => {
          activation = database.activateSession(scopeB)
        })
        await second
      }),
    ).rejects.toMatchObject({ code: 'stale_session' })
    await activation
    database.close()
  })

  it('revogação não ganha acesso a nenhuma store privada nem precisa de conta ativa', async () => {
    const database = await openLocalDatabase(factory)
    await expect(
      database.withRevocationTransaction(async (tx) => {
        expect(Array.from(tx.objectStoreNames)).toEqual(['pending_revocations'])
        expect(() => tx.objectStore('drafts')).toThrow()
        await requestResult(tx.objectStore('pending_revocations').put({ session_id: 'a' }, 'a'))
      }),
    ).resolves.toBeUndefined()
    await expect(
      database.withRevocationTransaction((tx) =>
        requestResult(tx.objectStore('pending_revocations').get('a')),
      ),
    ).resolves.toEqual({ session_id: 'a' })
    database.close()
  })

  it('erro síncrono do callback também aborta e desfaz a gravação', async () => {
    const database = await openLocalDatabase(factory)
    await expect(
      database.withRevocationTransaction((tx) => {
        tx.objectStore('pending_revocations').put('capacidade', 'a')
        throw new Error('falha da operação')
      }),
    ).rejects.toMatchObject({
      code: 'transaction_aborted',
      cause: { message: 'falha da operação' },
    })
    await expect(
      database.withRevocationTransaction((tx) =>
        requestResult(tx.objectStore('pending_revocations').count()),
      ),
    ).resolves.toBe(0)
    database.close()
  })

  it('quota durante escrita rejeita com causa específica e conserva a versão salva', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    await database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', (tx) =>
      requestResult(tx.objectStore('drafts').put('salvo', ['account-a', 'chat'])),
    )
    await expect(
      database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', async (tx) => {
        const store = tx.objectStore('drafts')
        await requestResult(store.put('não persistir', ['account-a', 'chat']))
        vi.spyOn(store, 'put').mockImplementationOnce(() => {
          throw new DOMException('sem espaço', 'QuotaExceededError')
        })
        await requestResult(store.put('sem espaço', ['account-a', 'evidência']))
      }),
    ).rejects.toMatchObject({ code: 'quota_exceeded' })
    await expect(
      database.withOwnerTransaction(scopeA, ['drafts'], 'readonly', (tx) =>
        requestResult(tx.objectStore('drafts').get(['account-a', 'chat'])),
      ),
    ).resolves.toBe('salvo')
    database.close()
  })

  it('callback que aguarda fora de IDB não anuncia commit como operação concluída', async () => {
    const database = await openLocalDatabase(factory)
    let fail!: (cause: Error) => void
    const pending = new Promise<void>((_resolve, reject) => {
      fail = reject
    })
    await expect(database.withRevocationTransaction(() => pending)).rejects.toMatchObject({
      code: 'transaction_inactive',
    })
    fail(new Error('resposta tardia'))
    await Promise.resolve()
    database.close()
  })
})

describe('abertura e schema sem perda de dados', () => {
  let factory: IDBFactory

  beforeEach(() => {
    factory = new IDBFactory()
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-04T12:00:00.000Z'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('cria as sete stores sem chaves geradas e sem índices implícitos', async () => {
    const database = await openLocalDatabase(factory)
    const raw = await openRaw(factory)
    expect(Array.from(raw.objectStoreNames)).toEqual([
      'cached_snapshots',
      'downloaded_decks',
      'drafts',
      'local_session',
      'pending_operations',
      'pending_revocations',
      'review_events',
    ])
    const tx = raw.transaction(Array.from(raw.objectStoreNames))
    for (const name of Array.from(raw.objectStoreNames)) {
      const store = tx.objectStore(name)
      expect(store.keyPath).toBeNull()
      expect(store.autoIncrement).toBe(false)
      expect(Array.from(store.indexNames)).toEqual([])
    }
    await finished(tx)
    raw.close()
    database.close()
  })

  it('schema futuro rejeita sem apagar versão ou registros', async () => {
    const raw = await openRaw(factory, 3, (db) => db.createObjectStore('drafts'))
    const tx = raw.transaction('drafts', 'readwrite')
    tx.objectStore('drafts').put('futuro', ['account-a', 'chat'])
    await finished(tx)
    raw.close()

    await expect(openLocalDatabase(factory)).rejects.toMatchObject({ code: 'future_schema' })
    const preserved = await openRaw(factory, 3)
    expect(preserved.version).toBe(3)
    await expect(
      requestResult(
        preserved.transaction('drafts').objectStore('drafts').get(['account-a', 'chat']),
      ),
    ).resolves.toBe('futuro')
    preserved.close()
  })

  it('upgrade de v1 para v2 adiciona cached_snapshots preservando dados v1', async () => {
    const raw = await openRaw(factory, 1, (db) => {
      for (const name of [
        'drafts',
        'pending_operations',
        'downloaded_decks',
        'review_events',
        'local_session',
        'pending_revocations',
      ]) {
        db.createObjectStore(name)
      }
    })
    const tx = raw.transaction('drafts', 'readwrite')
    tx.objectStore('drafts').put({ text: 'preservado-v1' }, ['account-a', 'chat'])
    await finished(tx)
    raw.close()

    const upgraded = await openLocalDatabase(factory)
    await upgraded.activateSession(scopeA)
    await expect(
      upgraded.withOwnerTransaction(scopeA, ['drafts'], 'readonly', (readTx) =>
        requestResult(readTx.objectStore('drafts').get(['account-a', 'chat'])),
      ),
    ).resolves.toEqual({ text: 'preservado-v1' })
    upgraded.close()
  })

  it('store ausente no schema atual rejeita sem recriar o banco', async () => {
    const raw = await openRaw(factory, 2, (db) => db.createObjectStore('drafts'))
    const tx = raw.transaction('drafts', 'readwrite')
    tx.objectStore('drafts').put('preservado', ['account-a', 'chat'])
    await finished(tx)
    raw.close()

    await expect(openLocalDatabase(factory)).rejects.toMatchObject({ code: 'invalid_schema' })
    const preserved = await openRaw(factory)
    expect(Array.from(preserved.objectStoreNames)).toEqual(['drafts'])
    await expect(
      requestResult(
        preserved.transaction('drafts').objectStore('drafts').get(['account-a', 'chat']),
      ),
    ).resolves.toBe('preservado')
    preserved.close()
  })

  it.each(['keyPath', 'autoIncrement', 'index'])(
    'recusa store com %s incompatível sem apagar dados',
    async (change) => {
      const raw = await openRaw(factory, 2, (db) => {
        for (const name of [
          'drafts',
          'pending_operations',
          'downloaded_decks',
          'review_events',
          'cached_snapshots',
          'local_session',
          'pending_revocations',
        ]) {
          const store = db.createObjectStore(
            name,
            name === 'drafts'
              ? {
                  keyPath: change === 'keyPath' ? 'id' : null,
                  autoIncrement: change === 'autoIncrement',
                }
              : undefined,
          )
          if (name === 'drafts' && change === 'index') store.createIndex('unexpected', 'id')
        }
      })
      raw.close()
      await expect(openLocalDatabase(factory)).rejects.toMatchObject({ code: 'invalid_schema' })
      const preserved = await openRaw(factory)
      expect(preserved.version).toBe(2)
      expect(preserved.objectStoreNames.length).toBe(7)
      preserved.close()
    },
  )

  const validRecord = {
    schema_version: 1,
    owner_id: 'account-a',
    session_id: 'session-a',
    epoch: 1,
    offline_until: '2035-12-05T00:00:00.000Z',
  }

  it.each(['leitura', 'ativação', 'acesso privado'])(
    'registro active com undefined rejeita %s e preserva chave e valor',
    async (operation) => {
      const database = await openLocalDatabase(factory)
      const raw = await openRaw(factory)
      const seed = raw.transaction('local_session', 'readwrite')
      seed.objectStore('local_session').put(undefined, 'active')
      await finished(seed)
      await expect(
        requestResult(
          raw.transaction('local_session').objectStore('local_session').getKey('active'),
        ),
      ).resolves.toBe('active')

      const result =
        operation === 'leitura'
          ? database.readActiveSession()
          : operation === 'ativação'
            ? database.activateSession(scopeA)
            : database.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', (tx) =>
                requestResult(tx.objectStore('drafts').put('indevido', ['account-a', 'chat'])),
              )
      await expect(result).rejects.toMatchObject({ code: 'invalid_schema' })

      await expect(
        requestResult(raw.transaction('local_session').objectStore('local_session').getAllKeys()),
      ).resolves.toEqual(['active'])
      await expect(
        requestResult(raw.transaction('local_session').objectStore('local_session').get('active')),
      ).resolves.toBeUndefined()
      await expect(
        requestResult(raw.transaction('drafts').objectStore('drafts').count()),
      ).resolves.toBe(0)
      raw.close()
      database.close()
    },
  )

  it.each([
    ['nulo', null],
    ['primitivo', 'sessão'],
    ['sem versão', {}],
    ['versão futura', { ...validRecord, schema_version: 2 }],
    ['sem conta', { schema_version: 1 }],
    ['conta inválida', { ...validRecord, owner_id: 7 }],
    ['conta vazia', { ...validRecord, owner_id: '' }],
    ['sem sessão', { schema_version: 1, owner_id: 'account-a' }],
    ['sessão inválida', { ...validRecord, session_id: 7 }],
    ['sessão vazia', { ...validRecord, session_id: '' }],
    ['sem época', { schema_version: 1, owner_id: 'account-a', session_id: 'session-a' }],
    ['época inválida', { ...validRecord, epoch: '1' }],
    ['época fracionária', { ...validRecord, epoch: 1.5 }],
    ['época negativa', { ...validRecord, epoch: -1 }],
    [
      'sem validade',
      { schema_version: 1, owner_id: 'account-a', session_id: 'session-a', epoch: 1 },
    ],
    ['validade inválida', { ...validRecord, offline_until: 7 }],
    ['data inválida', { ...validRecord, offline_until: 'ontem' }],
  ])('metadado %s não autoriza acesso nem é silenciosamente substituído', async (_name, value) => {
    const database = await openLocalDatabase(factory)
    const raw = await openRaw(factory)
    const tx = raw.transaction('local_session', 'readwrite')
    tx.objectStore('local_session').put(value, 'active')
    await finished(tx)
    await expect(database.readActiveSession()).rejects.toMatchObject({ code: 'invalid_schema' })
    await expect(database.activateSession(scopeA)).rejects.toMatchObject({ code: 'invalid_schema' })
    await expect(
      requestResult(raw.transaction('local_session').objectStore('local_session').get('active')),
    ).resolves.toEqual(value)
    raw.close()
    database.close()
  })

  it.each([
    ['SecurityError', 'access_denied'],
    ['NotAllowedError', 'access_denied'],
    ['QuotaExceededError', 'quota_exceeded'],
    ['UnknownError', 'open_failed'],
  ])('abertura com %s tem erro próprio e conserva o banco', async (name, code) => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    database.close()
    vi.spyOn(factory, 'open').mockImplementationOnce(() => {
      throw new DOMException('falha nativa', name)
    })
    await expect(openLocalDatabase(factory)).rejects.toMatchObject({ code })
    const preserved = await openLocalDatabase(factory)
    await expect(preserved.readActiveSession()).resolves.toEqual(scopeA)
    preserved.close()
  })

  it('sem IndexedDB disponível a falha é explícita', async () => {
    await expect(openLocalDatabase()).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('fecha em versionchange para permitir upgrade por outra aba', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    const upgraded = await openRaw(factory, 3)
    expect(upgraded.version).toBe(3)
    await expect(database.readActiveSession()).rejects.toMatchObject({
      code: 'transaction_inactive',
    })
    upgraded.close()
  })

  it('upgrade bloqueado rejeita e uma liberação tardia não altera dados/schema', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    database.close()
    const blocker = await openRaw(factory)
    const nativeOpen = factory.open.bind(factory)
    vi.spyOn(factory, 'open').mockImplementationOnce((name) => nativeOpen(name, 3))
    await expect(openLocalDatabase(factory)).rejects.toMatchObject({ code: 'upgrade_blocked' })
    blocker.close()
    const preserved = await openLocalDatabase(factory)
    await expect(preserved.readActiveSession()).resolves.toEqual(scopeA)
    preserved.close()
    const raw = await openRaw(factory)
    expect(raw.version).toBe(2)
    raw.close()
  })

  it('recusa transação com store não cadastrada sem modificar a sessão', async () => {
    const database = await openLocalDatabase(factory)
    await database.activateSession(scopeA)
    await expect(
      database.withOwnerTransaction(
        scopeA,
        ['unknown' as LocalStoreName],
        'readwrite',
        async () => undefined,
      ),
    ).rejects.toMatchObject({ code: 'invalid_schema' })
    await expect(database.readActiveSession()).resolves.toEqual(scopeA)
    database.close()
  })
})

describe('contador persistente de épocas', () => {
  it('reserva épocas distintas entre conexões e conserva o piso sem active', async () => {
    const factory = new IDBFactory()
    const first = await openLocalDatabase(factory)
    const second = await openLocalDatabase(factory)
    expect(await Promise.all([first.reserveSessionEpoch(), second.reserveSessionEpoch()])).toEqual([
      1, 2,
    ])
    await second.activateSession({ ...scopeB, epoch: 2 })
    const raw = await openRaw(factory)
    const tx = raw.transaction('local_session', 'readwrite')
    tx.objectStore('local_session').delete('active')
    await finished(tx)
    await expect(first.activateSession(scopeA)).rejects.toMatchObject({ code: 'stale_session' })
    expect(await first.readActiveSession()).toBeNull()
    expect(await second.reserveSessionEpoch()).toBe(3)
    first.close()
    second.close()
    raw.close()
  })

  it('usa a época ativa como piso e não dá wrap quando esgota', async () => {
    const factory = new IDBFactory()
    const database = await openLocalDatabase(factory)
    await database.activateSession({ ...scopeA, epoch: Number.MAX_SAFE_INTEGER })
    await expect(database.reserveSessionEpoch()).rejects.toMatchObject({ code: 'invalid_schema' })
    expect(await database.readActiveSession()).toEqual({
      ...scopeA,
      epoch: Number.MAX_SAFE_INTEGER,
    })
    database.close()
  })

  it.each([undefined, -1, 1.5, '2'])('recusa piso inválido %s sem apagá-lo', async (value) => {
    const factory = new IDBFactory()
    const database = await openLocalDatabase(factory)
    const raw = await openRaw(factory)
    const tx = raw.transaction('local_session', 'readwrite')
    tx.objectStore('local_session').put(value, 'epoch')
    await finished(tx)
    await expect(database.reserveSessionEpoch()).rejects.toMatchObject({ code: 'invalid_schema' })
    await expect(database.activateSession(scopeA)).rejects.toMatchObject({ code: 'invalid_schema' })
    database.close()
    raw.close()
  })
})

describe('invalidação persistente de identidade', () => {
  it('preserva dados privados e piso e impede reabertura após revogação', async () => {
    const factory = new IDBFactory()
    const db = await openLocalDatabase(factory)
    await db.activateSession(scopeA)
    await db.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', async (tx) => {
      await requestResult(tx.objectStore('drafts').put('conservar', ['account-a', 'draft']))
    })
    await db.invalidateSession(scopeA)
    expect(await db.readActiveSession()).toBeNull()
    await expect(db.activateSession(scopeA)).rejects.toMatchObject({ code: 'stale_session' })
    const raw = await openRaw(factory)
    expect(
      await requestResult(
        raw.transaction('drafts').objectStore('drafts').get(['account-a', 'draft']),
      ),
    ).toBe('conservar')
    expect(await db.reserveSessionEpoch()).toBe(3)
    await db.invalidateSession(scopeA)
    await db.activateSession({ ...scopeB, epoch: 3 })
    await expect(db.invalidateSession(scopeA)).rejects.toMatchObject({ code: 'stale_session' })
    expect(await db.readActiveSession()).toEqual({ ...scopeB, epoch: 3 })
    raw.close()
    db.close()
  })
  it('não remove active se o contador já esgotou', async () => {
    const db = await openLocalDatabase(new IDBFactory())
    const scope = { ...scopeA, epoch: Number.MAX_SAFE_INTEGER }
    await db.activateSession(scope)
    await expect(db.invalidateSession(scope)).rejects.toMatchObject({ code: 'invalid_schema' })
    expect(await db.readActiveSession()).toEqual(scope)
    db.close()
  })
})

describe('marca de saída local', () => {
  const EXPIRES = '2035-01-01T00:00:00.000Z'
  let factory: IDBFactory
  let db: LocalDatabase
  let raw: IDBDatabase

  beforeEach(async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    factory = new IDBFactory()
    db = await openLocalDatabase(factory)
    raw = await openRaw(factory)
  })

  afterEach(() => {
    raw.close()
    db.close()
    vi.unstubAllGlobals()
  })

  const readMark = () =>
    requestResult<unknown>(
      raw.transaction('local_session').objectStore('local_session').get('signed_out'),
    )

  async function writeMark(value: unknown) {
    const tx = raw.transaction('local_session', 'readwrite')
    tx.objectStore('local_session').put(value, 'signed_out')
    await finished(tx)
  }

  /** A confirmação que o `bootstrap` faz depois de `/api/me`: época nova, mesmo id ou outro. */
  async function confirm(scope: SessionScope): Promise<SessionScope> {
    return db.confirmSession({ ...scope, epoch: await db.reserveSessionEpoch() })
  }

  it('a saída guarda o id da sessão e recusa só ela, mesmo com época nova', async () => {
    await db.activateSession(scopeA)
    await db.clearOwnerAndQueueRevocation(scopeA, null)

    expect(await readMark()).toBe(scopeA.sessionId)
    await expect(confirm(scopeA)).rejects.toMatchObject({ code: 'stale_session' })
    expect(await db.readActiveSession()).toBeNull()
    expect(await readMark()).toBe(scopeA.sessionId)
  })

  it.each([
    ['da mesma conta', { ...scopeA, sessionId: 'session-a2' }],
    ['de outra conta', scopeB],
  ])('uma sessão nova %s entra e apaga a marca', async (_name, next) => {
    await db.activateSession(scopeA)
    await db.clearOwnerAndQueueRevocation(scopeA, null)

    const confirmed = await confirm(next)

    expect(await db.readActiveSession()).toEqual(confirmed)
    expect(confirmed.sessionId).toBe(next.sessionId)
    expect(await readMark()).toBeUndefined()
  })

  it('uma sessão nova recusada pela época não apaga a marca', async () => {
    await db.activateSession(scopeA)
    const staleEpoch = await db.reserveSessionEpoch()
    await db.clearOwnerAndQueueRevocation(scopeA, null)

    await expect(db.confirmSession({ ...scopeB, epoch: staleEpoch })).rejects.toMatchObject({
      code: 'stale_session',
    })

    expect(await db.readActiveSession()).toBeNull()
    expect(await readMark()).toBe(scopeA.sessionId)
  })

  it.each([true, false, null, 7, {}])(
    'a marca antiga, sem id (%j), não bloqueia, e a confirmação a apaga',
    async (legacy) => {
      await writeMark(legacy)

      const confirmed = await confirm(scopeA)

      expect(await db.readActiveSession()).toEqual(confirmed)
      expect(await readMark()).toBeUndefined()
    },
  )

  it.each([true, 'session-b'])(
    'com a marca %j, a revogação pendente da própria sessão ainda bloqueia',
    async (mark) => {
      await db.activateSession(scopeA)
      await db.clearOwnerAndQueueRevocation(scopeA, {
        session_id: scopeA.sessionId,
        revocation_token: 'revoga-a',
        expires_at: EXPIRES,
        state: 'pending',
      })
      await writeMark(mark)

      await expect(confirm(scopeA)).rejects.toMatchObject({ code: 'stale_session' })
      expect(await db.readActiveSession()).toBeNull()
      expect(await readMark()).toBe(mark)
    },
  )

  it('uma aba antiga que confirma outra saída não troca a marca da última sessão', async () => {
    await db.activateSession(scopeA)
    await db.activateSession(scopeB)
    await db.clearOwnerAndQueueRevocation(scopeB, null)

    await db.clearOwnerAndQueueRevocation(scopeA, null)

    expect(await readMark()).toBe(scopeB.sessionId)
    await expect(confirm(scopeB)).rejects.toMatchObject({ code: 'stale_session' })
    expect(await db.readActiveSession()).toBeNull()
  })

  it('sem sessão ativa, a saída substitui a marca antiga, sem id', async () => {
    await db.activateSession(scopeA)
    await db.invalidateSession(scopeA)
    await writeMark(true)

    await db.clearOwnerAndQueueRevocation(scopeA, null)

    expect(await readMark()).toBe(scopeA.sessionId)
  })

  it('com outra conta ativa, a saída da aba antiga não marca nem derruba a ativa', async () => {
    await db.activateSession(scopeA)
    await db.activateSession(scopeB)

    await db.clearOwnerAndQueueRevocation(scopeA, null)

    expect(await readMark()).toBeUndefined()
    expect(await db.readActiveSession()).toEqual(scopeB)
    await expect(db.confirmSession(scopeB)).resolves.toEqual(scopeB)

    // E a saída da ativa continua valendo, com o id dela.
    await db.clearOwnerAndQueueRevocation(scopeB, null)
    expect(await readMark()).toBe(scopeB.sessionId)
  })

  it('com outra sessão da mesma conta ativa, a saída da aba antiga é recusada sem marcar', async () => {
    const newer = { ...scopeA, sessionId: 'session-a2', epoch: 2 }
    await db.activateSession(scopeA)
    await db.activateSession(newer)

    await expect(db.clearOwnerAndQueueRevocation(scopeA, null)).rejects.toMatchObject({
      code: 'stale_session',
    })

    expect(await readMark()).toBeUndefined()
    expect(await db.readActiveSession()).toEqual(newer)
  })
})

describe('limpeza da conta excluída', () => {
  const PRIVATE_STORES: readonly LocalStoreName[] = [
    'drafts',
    'pending_operations',
    'downloaded_decks',
    'review_events',
    'cached_snapshots',
  ]
  let factory: IDBFactory
  let raw: IDBDatabase

  beforeEach(() => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    factory = new IDBFactory()
  })

  afterEach(() => {
    raw.close()
    vi.unstubAllGlobals()
  })

  /** Ativa a conta e grava um registro dela em cada store privada e a sua capacidade de saída. */
  async function seed(scope: SessionScope, state: 'available' | 'pending' = 'available') {
    const db = await openLocalDatabase(factory)
    await db.activateSession(scope)
    db.close()
    raw = await openRaw(factory)
    const tx = raw.transaction([...PRIVATE_STORES, 'pending_revocations'], 'readwrite')
    for (const name of PRIVATE_STORES) tx.objectStore(name).put('privado', [scope.accountId, name])
    tx.objectStore('pending_revocations').put({ state }, scope.sessionId)
    await finished(tx)
    raw.close()
  }

  async function countOwned(accountId: string): Promise<number> {
    const range = IDBKeyRange.bound([accountId], [accountId, []])
    const tx = raw.transaction(PRIVATE_STORES)
    const counts = await Promise.all(
      PRIVATE_STORES.map((name) => requestResult(tx.objectStore(name).count(range))),
    )
    return counts.reduce((total, count) => total + count, 0)
  }

  const sessionEntry = (key: IDBValidKey) =>
    requestResult<unknown>(raw.transaction('local_session').objectStore('local_session').get(key))
  const capabilities = () =>
    requestResult(
      raw.transaction('pending_revocations').objectStore('pending_revocations').getAllKeys(),
    )

  it('limpa a conta excluída e preserva a outra que está ativa', async () => {
    await seed(scopeA)
    await seed(scopeB)
    const db = await openLocalDatabase(factory)
    raw = await openRaw(factory)

    await db.purgeAccount(scopeA.accountId)

    expect(await countOwned(scopeA.accountId)).toBe(0)
    expect(await sessionEntry([scopeA.accountId, 'owner_epoch'])).toBeUndefined()
    expect(await countOwned(scopeB.accountId)).toBe(5)
    expect(await sessionEntry([scopeB.accountId, 'owner_epoch'])).toBe(scopeB.epoch)
    expect(await sessionEntry('signed_out')).toBeUndefined()
    expect(await sessionEntry('epoch')).toBe(scopeB.epoch + 1)
    expect(await capabilities()).toContain(scopeB.sessionId)
    expect(await db.readActiveSession()).toEqual(scopeB)
    await expect(
      db.withOwnerTransaction(scopeB, ['drafts'], 'readonly', async () => undefined),
    ).resolves.toBeUndefined()
    await expect(db.confirmSession(scopeB)).resolves.toEqual(scopeB)
    db.close()
  })

  it.each(['available', 'pending'] as const)(
    'com a conta ativa, encerra a sessão dela, apaga a capacidade %s e marca a saída',
    async (state) => {
      await seed(scopeA, state)
      const db = await openLocalDatabase(factory)
      const otherTab = await openLocalDatabase(factory)
      raw = await openRaw(factory)

      await db.purgeAccount(scopeA.accountId)

      expect(await countOwned(scopeA.accountId)).toBe(0)
      expect(await db.readActiveSession()).toBeNull()
      expect(await capabilities()).toEqual([])
      expect(await sessionEntry('signed_out')).toBe(scopeA.sessionId)
      expect(await sessionEntry('epoch')).toBe(scopeA.epoch + 1)
      await expect(
        otherTab.withOwnerTransaction(scopeA, ['drafts'], 'readwrite', async () => undefined),
      ).rejects.toMatchObject({ code: 'stale_session' })
      await expect(otherTab.activateSession(scopeA)).rejects.toMatchObject({
        code: 'stale_session',
      })
      await expect(otherTab.confirmSession({ ...scopeA, epoch: 9 })).rejects.toMatchObject({
        code: 'stale_session',
      })
      otherTab.close()
      db.close()
    },
  )

  it('funciona com a sessão vencida', async () => {
    const expired = { ...scopeA, offlineUntil: '2020-01-01T00:00:00.000Z' }
    await seed(expired)
    const db = await openLocalDatabase(factory)
    raw = await openRaw(factory)

    await db.purgeAccount(expired.accountId)

    expect(await countOwned(expired.accountId)).toBe(0)
    expect(await db.readActiveSession()).toBeNull()
    db.close()
  })

  it('funciona sem sessão ativa, sem marcar saída de ninguém', async () => {
    await seed(scopeA)
    const db = await openLocalDatabase(factory)
    raw = await openRaw(factory)
    await db.invalidateSession(scopeA)

    await db.purgeAccount(scopeA.accountId)

    expect(await countOwned(scopeA.accountId)).toBe(0)
    expect(await sessionEntry([scopeA.accountId, 'owner_epoch'])).toBeUndefined()
    expect(await sessionEntry('signed_out')).toBeUndefined()
    expect(await sessionEntry('epoch')).toBe(scopeA.epoch + 2)
    db.close()
  })

  it('não apaga nada se o contador de sessões esgotou', async () => {
    const last = { ...scopeA, epoch: Number.MAX_SAFE_INTEGER }
    await seed(last)
    const db = await openLocalDatabase(factory)
    raw = await openRaw(factory)

    await expect(db.purgeAccount(last.accountId)).rejects.toMatchObject({ code: 'invalid_schema' })

    expect(await countOwned(last.accountId)).toBe(5)
    expect(await db.readActiveSession()).toEqual(last)
    db.close()
  })
})
