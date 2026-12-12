import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { SessionStore } from './sessionStore'
import { getSessionContext, setSessionContext } from '../../shared/api/sessionContext'
import { DraftRepository, saveDraft, readDraft } from '../../shared/storage/draftRepository'
import { requestResult } from '../../shared/storage/codecs'
import { clearOwnerAndQueueRevocation } from '../../shared/storage/localSessionBridge'
const idA = '00000000-0000-4000-8000-000000000001'
const idB = '00000000-0000-4000-8000-000000000002'
const account = (id: string) => ({
  account_id: id,
  session_id: id,
  display_name: 'Nome',
  locale: 'pt-BR',
  email: 'a@example.test',
  email_verified: true,
  offline_until: '2035-01-01T00:00:00Z',
})
const result = (id: string) => ({
  account: account(id),
  csrf_token: 'csrf-' + id,
  pending_revocation: {
    session_id: id,
    revocation_token: 'cap-' + id,
    expires_at: '2035-01-01T00:00:00Z',
  },
})
let db: LocalDatabase
let store: SessionStore
beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openLocalDatabase()
  store = new SessionStore(() => Promise.resolve(db))
  setSessionContext({ scope: null, csrfToken: null })
})
afterEach(() => {
  db.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
it('bootstrap em duas conexões da mesma sessão conserva o scope e o CAS da primeira aba', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(
        path.endsWith('/csrf')
          ? { csrf_token: 'csrf' }
          : path.endsWith('/login')
            ? result(idA)
            : account(idA),
      ),
    ),
  )
  const firstScope = await store.login({ email: 'a', password: 'x' })
  const otherDb = await openLocalDatabase()
  const otherStore = new SessionStore(() => Promise.resolve(otherDb))
  try {
    expect(await otherStore.bootstrap()).toEqual(firstScope)
    const codec = { decode: (value: unknown) => value, encode: (value: unknown) => value }
    const input = {
      kind: 'tutor-message' as const,
      resourceKey: 'aba-a',
      payload: 'texto A',
      updatedAt: '2026-12-05T00:00:00.000Z',
      expiresAt: '2027-01-04T00:00:00.000Z',
    }
    const first = new DraftRepository(db)
    const second = new DraftRepository(otherDb)
    await first.saveDraft(firstScope, input, null, codec)
    await second.saveDraft(
      firstScope,
      { ...input, resourceKey: 'aba-b', payload: 'texto B' },
      null,
      codec,
    )
    await expect(
      second.saveDraft(firstScope, { ...input, payload: 'sobrescrita' }, null, codec),
    ).rejects.toMatchObject({ code: 'revision_conflict' })
    expect((await first.readDraft(firstScope, 'aba-a', codec))?.payload).toBe('texto A')
    expect((await second.readDraft(firstScope, 'aba-b', codec))?.payload).toBe('texto B')
    expect(await Promise.all([store.bootstrap(), otherStore.bootstrap()])).toEqual([
      firstScope,
      firstScope,
    ])
    expect(await db.readActiveSession()).toEqual(firstScope)
  } finally {
    otherStore.dispose()
    otherDb.close()
  }
})
it('logout local confirmado bloqueia cookie A e retomada offline até login explícito', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(
        path.endsWith('/csrf')
          ? { csrf_token: 'csrf' }
          : path.endsWith('/login')
            ? result(idA)
            : account(idA),
      ),
    ),
  )
  const scope = await store.login({ email: 'a', password: 'x' })
  expect(await store.localLogout(scope)).toEqual({ remoteRevocation: 'pending' })
  expect(store.getSnapshot().status).toBe('anonymous')
  expect(await db.readActiveSession()).toBeNull()
  await expect(store.bootstrap()).rejects.toMatchObject({ code: 'stale_session' })
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
  await expect(store.bootstrap()).rejects.toMatchObject({ kind: 'network' })
  expect(await db.readActiveSession()).toBeNull()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idB)),
    ),
  )
  const b = await store.login({ email: 'b', password: 'x' })
  expect(b.epoch).toBeGreaterThan(scope.epoch)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : account(idB)),
    ),
  )
  expect(await store.bootstrap()).toEqual(b)
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').get(idA)),
    ),
  ).toEqual({ ...result(idA).pending_revocation, state: 'pending' })
})
it('logout A com contexto B não limpa memória ou dados de B; sem capacidade anuncia só saída local', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const a = await store.login({ email: 'a', password: 'x' })
  const other = new SessionStore(() => Promise.resolve(db))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idB)),
    ),
  )
  const b = await other.login({ email: 'b', password: 'x' })
  const context = getSessionContext()
  expect(await store.localLogout(a)).toEqual({ remoteRevocation: 'pending' })
  expect(getSessionContext()).toBe(context)
  expect(await db.readActiveSession()).toEqual(b)
  await clearOwnerAndQueueRevocation(a, null, db)
  await db.withRevocationTransaction(async (tx) => {
    await requestResult(tx.objectStore('pending_revocations').delete(idB))
  })
  expect(await other.localLogout(b)).toEqual({ remoteRevocation: 'unavailable' })
  await expect(other.bootstrap()).rejects.toBeDefined()
  other.dispose()
})
it('confirmação do diálogo A depois de login B limpa somente A', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const a = await store.login({ email: 'a', password: 'x' })
  const summary = await store.getLogoutSummary()
  expect(summary).toMatchObject({ drafts: 0, pendingEditors: 0 })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idB)),
    ),
  )
  const b = await store.login({ email: 'b', password: 'x' })
  const context = getSessionContext()
  await store.localLogout(a)
  expect(await db.readActiveSession()).toEqual(b)
  expect(store.getSnapshot().scope).toEqual(b)
  expect(getSessionContext()).toBe(context)
  expect(summary.scope).toEqual(a)
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').getAll()),
    ),
  ).toEqual([
    { ...result(idA).pending_revocation, state: 'pending' },
    { ...result(idB).pending_revocation, state: 'available' },
  ])
})
it('diálogo A1 não apaga rascunho novo da mesma conta na sessão A2', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const a1 = await store.login({ email: 'a', password: 'x' })
  const confirmation = await store.getLogoutSummary()
  const second = { ...result(idB), account: { ...account(idA), session_id: idB } }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : second),
    ),
  )
  const a2 = await store.login({ email: 'a', password: 'x' })
  await db.withOwnerTransaction(a2, ['drafts'], 'readwrite', async (tx) => {
    await requestResult(tx.objectStore('drafts').put('novo A2', [idA, 'new']))
  })
  await expect(store.localLogout(confirmation.scope)).rejects.toMatchObject({
    code: 'stale_session',
  })
  expect(await db.readActiveSession()).toEqual(a2)
  expect(store.getSnapshot().scope).toEqual(a2)
  expect(
    await db.withOwnerTransaction(a2, ['drafts'], 'readonly', (tx) =>
      requestResult(tx.objectStore('drafts').getAll()),
    ),
  ).toEqual(['novo A2'])
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').get(idA)),
    ),
  ).toEqual({ ...result(idA).pending_revocation, state: 'available' })
  expect(a2.epoch).toBeGreaterThan(a1.epoch)
})
it('diálogo A1 continua obsoleto após A2 criar draft e B se tornar active', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  await store.login({ email: 'a', password: 'x' })
  const confirmation = await store.getLogoutSummary()
  expect(confirmation.drafts).toBe(0)
  const sessionA2 = '00000000-0000-4000-8000-000000000003'
  const second = { ...result(sessionA2), account: { ...account(idA), session_id: sessionA2 } }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : second),
    ),
  )
  const a2 = await store.login({ email: 'a', password: 'x' })
  const codec = { decode: (value: unknown) => value, encode: (value: unknown) => value }
  const input = {
    kind: 'tutor-message' as const,
    resourceKey: 'after-dialog',
    payload: 'texto A2 criado após o diálogo',
    updatedAt: '2026-12-05T00:00:00.000Z',
    expiresAt: '2027-01-04T00:00:00.000Z',
  }
  await saveDraft(a2, input, null, codec)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idB)),
    ),
  )
  const b = await store.login({ email: 'b', password: 'x' })
  await saveDraft(b, { ...input, payload: 'texto B' }, null, codec)
  const contextB = getSessionContext()
  const outcome = await store.localLogout(confirmation.scope).then(
    () => null,
    (error: unknown) => error,
  )
  const raw = await requestResult(indexedDB.open('kairyaquest-local'))
  try {
    expect(
      await requestResult(
        raw.transaction('drafts').objectStore('drafts').get([idA, 'after-dialog']),
      ),
    ).toMatchObject({ payload: 'texto A2 criado após o diálogo', revision: 1 })
    expect(outcome).toMatchObject({ code: 'stale_session' })
    expect(await db.readActiveSession()).toEqual(b)
    expect(store.getSnapshot().scope).toEqual(b)
    expect(getSessionContext()).toBe(contextB)
    expect((await readDraft(b, 'after-dialog', codec))?.payload).toBe('texto B')
    expect(
      await db.withRevocationTransaction((tx) =>
        requestResult(tx.objectStore('pending_revocations').get(idA)),
      ),
    ).toEqual({ ...result(idA).pending_revocation, state: 'available' })
    expect(
      await db.withRevocationTransaction((tx) =>
        requestResult(tx.objectStore('pending_revocations').get(sessionA2)),
      ),
    ).toEqual({ ...result(sessionA2).pending_revocation, state: 'available' })
    const reopened = await openLocalDatabase()
    const otherStore = new SessionStore(() => Promise.resolve(reopened))
    try {
      await expect(otherStore.localLogout(confirmation.scope)).rejects.toMatchObject({
        code: 'stale_session',
      })
      expect(await reopened.readActiveSession()).toEqual(b)
      expect(getSessionContext()).toBe(contextB)
    } finally {
      otherStore.dispose()
      reopened.close()
    }
  } finally {
    raw.close()
  }
})
it('summary anônimo recusa; capacidade alheia recusa antes da limpeza; capacidade expirada não promete revogação', async () => {
  await expect(store.getLogoutSummary()).rejects.toMatchObject({ code: 'session_changed' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const a = await store.login({ email: 'a', password: 'x' })
  await db.withRevocationTransaction(async (tx) => {
    await requestResult(
      tx
        .objectStore('pending_revocations')
        .put({ ...result(idB).pending_revocation, state: 'available' }, idA),
    )
  })
  await expect(store.localLogout(a)).rejects.toMatchObject({ code: 'invalid_schema' })
  expect(await db.readActiveSession()).toEqual(a)
  await db.withRevocationTransaction(async (tx) => {
    await requestResult(
      tx.objectStore('pending_revocations').put(
        {
          ...result(idA).pending_revocation,
          expires_at: '2000-01-01T00:00:00Z',
          state: 'available',
        },
        idA,
      ),
    )
  })
  expect(await store.localLogout(a)).toEqual({ remoteRevocation: 'unavailable' })
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').getAll()),
    ),
  ).toEqual([])
})
it.each(['same', 'generation', 'context'] as const)(
  'falha de commit de logout não anuncia sucesso nem transfere erro para nova sessão: %s',
  async (mode) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) =>
        Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
      ),
    )
    const a = await store.login({ email: 'a', password: 'x' })
    let loginB: Promise<unknown> | undefined
    let other: SessionStore | undefined
    const stop = store.subscribe(() => {
      if (mode === 'same' || store.getSnapshot().status !== 'anonymous') return
      stop()
      vi.stubGlobal(
        'fetch',
        vi.fn(async (path: string) =>
          Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idB)),
        ),
      )
      if (mode === 'generation') loginB = store.login({ email: 'b', password: 'x' })
      else {
        other = new SessionStore(() => Promise.resolve(db))
        loginB = other.login({ email: 'b', password: 'x' })
      }
    })
    const original = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      const request = original.apply(this, args)
      if (this.name === 'pending_revocations' && args[1] === idA)
        request.addEventListener('success', () => this.transaction.abort())
      return request
    })
    await expect(store.localLogout(a)).rejects.toMatchObject({ code: 'transaction_aborted' })
    if (mode === 'same') {
      expect(store.getSnapshot()).toMatchObject({ status: 'error', scope: null })
      expect(await db.readActiveSession()).toEqual(a)
      expect(
        await db.withRevocationTransaction((tx) =>
          requestResult(tx.objectStore('pending_revocations').get(idA)),
        ),
      ).toEqual({ ...result(idA).pending_revocation, state: 'available' })
    } else {
      await loginB
      expect((other ?? store).getSnapshot().scope?.accountId).toBe(idB)
      expect(getSessionContext().scope?.accountId).toBe(idB)
      expect((await db.readActiveSession())?.accountId).toBe(idB)
    }
    stop()
    other?.dispose()
  },
)
it('login em voo anterior à confirmação de logout não reativa o namespace limpo', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const a = await store.login({ email: 'a', password: 'x' })
  let release!: (response: Response) => void
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      path.endsWith('/csrf')
        ? Response.json({ csrf_token: 'csrf' })
        : new Promise<Response>((resolve) => {
            release = resolve
          }),
    ),
  )
  const login = store.login({ email: 'b', password: 'x' })
  const refused = expect(login).rejects.toMatchObject({ code: 'stale_session' })
  await vi.waitFor(() => expect(release).toBeDefined())
  await store.localLogout(a)
  release(Response.json(result(idB)))
  await refused
  expect(await db.readActiveSession()).toBeNull()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : account(idB)),
    ),
  )
  // O servidor aceitou o login de B: a sessão é nova, e só a de A ficou encerrada.
  const b = await store.bootstrap()
  expect(b).toMatchObject({ accountId: idB, sessionId: idB })
  expect(b.epoch).toBeGreaterThan(a.epoch)
  expect(await db.readActiveSession()).toEqual(b)
})

it.each([false, true])(
  'prazo menor confirmado por /me invalida scope antigo antes de CSRF (sucesso=%s)',
  async (success) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) =>
        Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
      ),
    )
    const a = await store.login({ email: 'a', password: 'x' })
    const shorter = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    await db.withOwnerTransaction(a, ['drafts', 'pending_operations'], 'readwrite', async (tx) => {
      await requestResult(tx.objectStore('drafts').put('texto preservado', [idA, 'draft']))
      await requestResult(
        tx
          .objectStore('pending_operations')
          .put({ operationId: 'unknown', requestBody: { text: 'não perder' }, state: 'unknown' }, [
            idA,
            'unknown',
          ]),
      )
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => {
        if (!path.endsWith('/csrf'))
          return Response.json({ ...account(idA), offline_until: shorter })
        if (!success) throw new TypeError('CSRF offline')
        return Response.json({ csrf_token: 'csrf' })
      }),
    )
    if (success) {
      const reduced = await store.bootstrap()
      expect(reduced.epoch).toBeGreaterThan(a.epoch)
      expect(reduced.offlineUntil).toBe(shorter)
    } else {
      await expect(store.bootstrap()).rejects.toMatchObject({ kind: 'network' })
      expect(await db.readActiveSession()).toBeNull()
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
      await expect(new SessionStore(() => Promise.resolve(db)).bootstrap()).rejects.toMatchObject({
        kind: 'network',
      })
    }
    await expect(
      db.withOwnerTransaction(a, [], 'readonly', async () => undefined),
    ).rejects.toMatchObject({ code: 'stale_session' })
    await expect(db.activateSession(a)).rejects.toMatchObject({ code: 'stale_session' })
    const raw = await requestResult(indexedDB.open('kairyaquest-local'))
    expect(await requestResult(raw.transaction('drafts').objectStore('drafts').getAll())).toEqual([
      'texto preservado',
    ])
    expect(
      await requestResult(
        raw.transaction('pending_operations').objectStore('pending_operations').getAll(),
      ),
    ).toEqual([{ operationId: 'unknown', requestBody: { text: 'não perder' }, state: 'unknown' }])
    raw.close()
  },
)
it('login persiste somente metadados e capacidade available, sem envio automático', async () => {
  const paths: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      paths.push(path)
      return Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA))
    }),
  )
  const snapshots: unknown[] = []
  const stop = store.subscribe(() => snapshots.push(store.getSnapshot()))
  const scope = await store.login({ email: 'a', password: 'segredo' })
  expect(scope.accountId).toBe(idA)
  expect(store.getSnapshot()).toMatchObject({ status: 'authenticated', offlineReady: true })
  expect(await db.readActiveSession()).toEqual(scope)
  const revocations = await db.withRevocationTransaction(
    async (tx) =>
      new Promise((resolve) => {
        const r = tx.objectStore('pending_revocations').getAll()
        r.onsuccess = () => resolve(r.result)
      }),
  )
  expect(revocations).toEqual([{ ...result(idA).pending_revocation, state: 'available' }])
  expect(paths).toEqual(['/api/auth/csrf', '/api/auth/login'])
  expect(snapshots).toHaveLength(2)
  stop()
})
it('resposta de login A tardia não substitui B nem grava capacidade A', async () => {
  let releaseA!: (r: Response) => void
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      if (path.endsWith('/csrf')) return Response.json({ csrf_token: 'csrf' })
      if (JSON.parse(init.body as string).email === 'a')
        return new Promise<Response>((resolve) => {
          releaseA = resolve
        })
      return Response.json(result(idB))
    }),
  )
  const a = store.login({ email: 'a', password: 'x' })
  const failedA = a.catch((error) => error as unknown)
  await vi.waitFor(() => expect(releaseA).toBeDefined())
  const b = await store.login({ email: 'b', password: 'x' })
  releaseA(Response.json(result(idA)))
  expect(await failedA).toMatchObject({ code: 'session_changed' })
  expect(store.getSnapshot().scope).toEqual(b)
  expect(getSessionContext().scope).toEqual(b)
  const all = await db.withRevocationTransaction(
    async (tx) =>
      new Promise((resolve) => {
        const r = tx.objectStore('pending_revocations').getAll()
        r.onsuccess = () => resolve(r.result)
      }),
  )
  expect(all).toEqual([{ ...result(idB).pending_revocation, state: 'available' }])
})
it('bootstrap /me sem capacidade local só habilita sessão online', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : account(idA)),
    ),
  )
  await store.bootstrap()
  expect(store.getSnapshot()).toMatchObject({ status: 'authenticated', offlineReady: false })
})
it('falha de persistência não anuncia preparo offline e invalidate recusa respostas tardias', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  vi.spyOn(db, 'withOwnerTransaction').mockRejectedValueOnce(new Error('quota'))
  await expect(store.login({ email: 'a', password: 'x' })).rejects.toThrow('quota')
  expect(store.getSnapshot()).toMatchObject({ status: 'error', scope: null, offlineReady: false })
  store.invalidate()
  expect(store.getSnapshot().status).toBe('anonymous')
})

it.each([401, 403, 409])(
  'revogação HTTP%s bloqueia identidade persistida na sequência online→fechar→offline',
  async (status) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) =>
        Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
      ),
    )
    const scope = await store.login({ email: 'a', password: 'x' })
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ code: status === 409 ? 'session_changed' : 'unauthorized' }, { status }),
        ),
    )
    await expect(store.bootstrap()).rejects.toMatchObject({ status })
    expect(await db.readActiveSession()).toBeNull()
    await expect(db.activateSession(scope)).rejects.toMatchObject({ code: 'stale_session' })
    const reloaded = new SessionStore(() => Promise.resolve(db))
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
    await expect(reloaded.bootstrap()).rejects.toMatchObject({ kind: 'network' })
    expect(reloaded.getSnapshot().scope).toBeNull()
  },
)
it('somente falha de rede permite retomada dentro das 24h sem reutilizar a época', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const scope = await store.login({ email: 'a', password: 'x' })
  expect(Date.parse(scope.offlineUntil) - Date.now()).toBeLessThanOrEqual(24 * 60 * 60 * 1000)
  const reloaded = new SessionStore(() => Promise.resolve(db))
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
  expect(await reloaded.bootstrap()).toEqual(scope)
  expect(reloaded.getSnapshot()).toMatchObject({
    status: 'offline',
    offlineReady: true,
    account: null,
    scope,
  })
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(scope.offlineUntil))
  await expect(reloaded.bootstrap()).rejects.toMatchObject({ kind: 'network' })
})

it('reutiliza a conexão própria e tenta abrir novamente após uma falha', async () => {
  const provider = vi.fn().mockRejectedValueOnce(new Error('indisponível')).mockResolvedValue(db)
  const local = new SessionStore(provider)
  await expect(local.bootstrap()).rejects.toThrow('indisponível')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  await local.login({ email: 'a', password: 'x' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : account(idA)),
    ),
  )
  await local.bootstrap()
  expect(provider).toHaveBeenCalledTimes(2)
})

it.each(['pending', 'different'] as const)(
  'capacidade %s não habilita retomada offline',
  async (mode) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) =>
        Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
      ),
    )
    const scope = await store.login({ email: 'a', password: 'x' })
    await db.withRevocationTransaction(async (tx) => {
      tx.objectStore('pending_revocations').put(
        {
          ...result(idA).pending_revocation,
          state: mode === 'pending' ? 'pending' : 'available',
          session_id: mode === 'different' ? idB : idA,
        },
        scope.sessionId,
      )
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) =>
        Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : account(idA)),
      ),
    )
    if (mode === 'pending')
      await expect(store.bootstrap()).rejects.toMatchObject({ code: 'stale_session' })
    else await store.bootstrap()
    expect(store.getSnapshot().offlineReady).toBe(false)
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
    await expect(store.bootstrap()).rejects.toMatchObject({ kind: 'network' })
  },
)
it.each([null, { code: 'failed', status: 500 }])(
  'erro de formato ou HTTP não vira fallback offline %#',
  async (value) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          value === null
            ? new Response('invalid json')
            : Response.json({ code: value.code }, { status: value.status }),
        ),
    )
    await expect(store.bootstrap()).rejects.toBeDefined()
    expect(store.getSnapshot().status).toBe('error')
  },
)
it('não invalida outra sessão quando bootstrap não tinha active anterior', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'unauthorized' }, { status: 401 })),
  )
  await expect(store.bootstrap()).rejects.toMatchObject({ status: 401 })
  expect(await db.readActiveSession()).toBeNull()
})
it('identidade muda durante leitura da capacidade: fallback não aplica dados antigos', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const a = await store.login({ email: 'a', password: 'x' })
  const original = db.withRevocationTransaction.bind(db)
  vi.spyOn(db, 'withRevocationTransaction').mockImplementationOnce(async (run) => {
    const value = await original(run)
    await db.activateSession({ ...a, accountId: idB, sessionId: idB, epoch: a.epoch + 10 })
    return value
  })
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
  await expect(store.bootstrap()).rejects.toMatchObject({ code: 'stale_session' })
  expect(store.getSnapshot().scope).toBeNull()
  expect((await db.readActiveSession())?.accountId).toBe(idB)
})

it('timeout também admite retomada local válida, sem aceitar erro HTTP como rede', async () => {
  const { ApiTimeoutError } = await import('../../shared/api/client')
  const authApi = await import('./api')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const scope = await store.login({ email: 'a', password: 'x' })
  vi.spyOn(authApi, 'getMe').mockRejectedValueOnce(new ApiTimeoutError())
  expect(await store.bootstrap()).toEqual(scope)
  expect(store.getSnapshot().status).toBe('offline')
})
it('invalidate impede aplicação de login ainda em voo', async () => {
  let release!: (value: Response) => void
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      path.endsWith('/csrf')
        ? Response.json({ csrf_token: 'csrf' })
        : new Promise<Response>((resolve) => {
            release = resolve
          }),
    ),
  )
  const pending = store.login({ email: 'a', password: 'x' }).catch((error) => error as unknown)
  await vi.waitFor(() => expect(release).toBeDefined())
  store.invalidate()
  release(Response.json(result(idA)))
  expect(await pending).toMatchObject({ code: 'session_changed' })
  expect(store.getSnapshot().status).toBe('anonymous')
  expect(await db.readActiveSession()).toBeNull()
})

it('captura credenciais somente em memória antes dos awaits do login', async () => {
  let body: unknown
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      if (path.endsWith('/csrf')) return Response.json({ csrf_token: 'csrf' })
      body = JSON.parse(init.body as string)
      return Response.json(result(idA))
    }),
  )
  const input = { email: 'original', password: 'original' }
  const login = store.login(input)
  input.email = 'alterado'
  input.password = 'alterado'
  await login
  expect(body).toEqual({ email: 'original', password: 'original' })
})

it.each([401, 403, 409])(
  'erro privado HTTP%s bloqueia memória e reabertura offline preservando pendências',
  async (status) => {
    const { requestJson } = await import('../../shared/api/client')
    const { requestResult } = await import('../../shared/storage/codecs')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) =>
        Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
      ),
    )
    const scope = await store.login({ email: 'a', password: 'x' })
    await db.withOwnerTransaction(
      scope,
      ['drafts', 'pending_operations'],
      'readwrite',
      async (tx) => {
        tx.objectStore('drafts').put({ text: 'preservar' }, [idA, 'tutor:composer'])
        tx.objectStore('pending_operations').put(
          { operationId: 'unknown', requestBody: { text: 'exato' } },
          [idA, 'unknown'],
        )
      },
    )
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ code: status === 409 ? 'session_changed' : 'unauthorized' }, { status }),
        ),
    )
    await expect(requestJson('/missions', undefined, { scope })).rejects.toMatchObject({ status })
    expect(store.getSnapshot().scope).toBeNull()
    expect(await db.readActiveSession()).toBeNull()
    await expect(db.activateSession(scope)).rejects.toMatchObject({ code: 'stale_session' })
    const raw = await requestResult(indexedDB.open('kairyaquest-local'))
    const tx = raw.transaction(['drafts', 'pending_operations'], 'readonly')
    expect(await requestResult(tx.objectStore('drafts').get([idA, 'tutor:composer']))).toEqual({
      text: 'preservar',
    })
    expect(await requestResult(tx.objectStore('pending_operations').get([idA, 'unknown']))).toEqual(
      { operationId: 'unknown', requestBody: { text: 'exato' } },
    )
    raw.close()
    const reloaded = new SessionStore(() => Promise.resolve(db))
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
    await expect(reloaded.bootstrap()).rejects.toMatchObject({ kind: 'network' })
    expect(reloaded.getSnapshot().scope).toBeNull()
  },
)
it('uma resposta privada A tardia não invalida o contexto nem o metadado de B', async () => {
  const { requestJson } = await import('../../shared/api/client')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const a = await store.login({ email: 'a', password: 'x' })
  let release!: (response: Response) => void
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      path === '/api/missions'
        ? new Promise<Response>((resolve) => {
            release = resolve
          })
        : Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idB)),
    ),
  )
  const pending = requestJson('/missions', undefined, { scope: a }).catch(
    (error) => error as unknown,
  )
  await vi.waitFor(() => expect(release).toBeDefined())
  const b = await store.login({ email: 'b', password: 'x' })
  release(Response.json({ code: 'unauthorized' }, { status: 401 }))
  expect(await pending).toMatchObject({ code: 'session_changed' })
  expect(store.getSnapshot().scope).toEqual(b)
  expect(await db.readActiveSession()).toEqual(b)
})
it('erros de auth públicos e capability alheia não invalidam B', async () => {
  const api = await import('./api')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idB)),
    ),
  )
  const b = await store.login({ email: 'b', password: 'x' })
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(async () => Response.json({ code: 'invalid' }, { status: 403 })),
  )
  const calls = [
    () => api.login({ email: 'a', password: 'wrong' }, 'csrf'),
    () => api.register({ email: 'a', password: 'wrong', display_name: 'Nome' }, 'csrf'),
    () => api.requestEmailVerification('a', 'csrf'),
    () => api.confirmEmailVerification('token', 'csrf'),
    () => api.requestPasswordReset('a', 'csrf'),
    () => api.confirmPasswordReset('token', 'wrong', 'csrf'),
    () =>
      api.dispatchPendingLogout({ ...result(idA).pending_revocation, state: 'pending' as const }),
  ]
  for (const call of calls) {
    await expect(call()).rejects.toMatchObject({ status: 403 })
    expect(store.getSnapshot().scope).toEqual(b)
    expect(await db.readActiveSession()).toEqual(b)
  }
})
it('o erro privado espera o CAS persistido e revalidações não duplicam handlers', async () => {
  const { requestJson } = await import('../../shared/api/client')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  await store.login({ email: 'a', password: 'x' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : account(idA)),
    ),
  )
  await store.bootstrap()
  const scope = await store.bootstrap()
  let release!: () => void
  const barrier = new Promise<void>((resolve) => {
    release = resolve
  })
  const original = db.invalidateSession.bind(db)
  const invalidations = vi.spyOn(db, 'invalidateSession').mockImplementation(async (scope) => {
    await barrier
    return original(scope)
  })
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'unauthorized' }, { status: 401 })),
  )
  let settled = false
  const pending = requestJson('/missions', undefined, { scope }).catch((error) => {
    settled = true
    return error as unknown
  })
  await vi.waitFor(() => expect(store.getSnapshot().scope).toBeNull())
  expect(settled).toBe(false)
  expect(await db.readActiveSession()).toEqual(scope)
  release()
  expect(await pending).toMatchObject({ status: 401 })
  expect(await db.readActiveSession()).toBeNull()
  expect(invalidations).toHaveBeenCalledTimes(1)
})

it('falha do assinante de UI não impede o bloqueio persistido', async () => {
  const diagnostic = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const { requestJson } = await import('../../shared/api/client')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const scope = await store.login({ email: 'a', password: 'x' })
  const stop = store.subscribe(() => {
    throw new Error('UI falhou')
  })
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'unauthorized' }, { status: 401 })),
  )
  await expect(requestJson('/missions', undefined, { scope })).rejects.toMatchObject({
    status: 401,
  })
  expect(await db.readActiveSession()).toBeNull()
  expect(store.getSnapshot().scope).toBeNull()
  expect(diagnostic.mock.calls).toEqual([['Um observador da sessão não pôde ser atualizado.']])
  stop()
})
it('dispose encerra assinatura e memória próprias sem limpar outra instância ativa', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  await store.login({ email: 'a', password: 'x' })
  store.dispose()
  store.dispose()
  expect(getSessionContext().scope).toBeNull()
  expect(store.getSnapshot().scope).toBeNull()
  await store.login({ email: 'a', password: 'x' })
  const other = new SessionStore(() => Promise.resolve(db))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idB)),
    ),
  )
  const b = await other.login({ email: 'b', password: 'x' })
  store.dispose()
  expect(getSessionContext().scope).toEqual(b)
  expect(await db.readActiveSession()).toEqual(b)
  other.dispose()
})
it('CAS A atrasado não publica falha nem remove B enquanto login B prossegue', async () => {
  const { requestJson } = await import('../../shared/api/client')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const a = await store.login({ email: 'a', password: 'x' })
  let release!: () => void
  const barrier = new Promise<void>((resolve) => {
    release = resolve
  })
  const original = db.invalidateSession.bind(db)
  vi.spyOn(db, 'invalidateSession').mockImplementationOnce(async (scope) => {
    await barrier
    return original(scope)
  })
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'unauthorized' }, { status: 401 })),
  )
  const pending = requestJson('/missions', undefined, { scope: a }).catch(
    (error) => error as unknown,
  )
  await vi.waitFor(() => expect(store.getSnapshot().scope).toBeNull())
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idB)),
    ),
  )
  const b = await store.login({ email: 'b', password: 'x' })
  release()
  expect(await pending).toMatchObject({ code: 'stale_session' })
  expect(store.getSnapshot().scope).toEqual(b)
  expect(await db.readActiveSession()).toEqual(b)
})
it('falha real de persistência fica explícita em vez de anunciar bloqueio confirmado', async () => {
  const { requestJson } = await import('../../shared/api/client')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const a = await store.login({ email: 'a', password: 'x' })
  vi.spyOn(db, 'invalidateSession').mockRejectedValueOnce(new Error('armazenamento negado'))
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ code: 'unauthorized' }, { status: 401 })),
  )
  await expect(requestJson('/missions', undefined, { scope: a })).rejects.toThrow(
    'armazenamento negado',
  )
  expect(store.getSnapshot()).toMatchObject({ status: 'error', scope: null, offlineReady: false })
  expect(await db.readActiveSession()).toEqual(a)
})

it('login B iniciado no mesmo turno da emissão A não é cancelado por callback adiado', async () => {
  const { notifySessionInvalidation } = await import('../../shared/api/sessionContext')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  await store.login({ email: 'a', password: 'x' })
  const a = getSessionContext()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idB)),
    ),
  )
  const invalidating = notifySessionInvalidation(a, 'unauthorized')
  const loginB = store.login({ email: 'b', password: 'x' })
  await invalidating
  const b = await loginB
  expect(store.getSnapshot().scope).toEqual(b)
  expect(await db.readActiveSession()).toEqual(b)
})

it('me confirma B e CSRF falha: não restaura A nem após fechar e reabrir sem rede', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const a = await store.login({ email: 'a', password: 'x' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path.endsWith('/csrf')) throw new TypeError('offline depois de me')
      return Response.json(account(idB))
    }),
  )
  await expect(store.bootstrap()).rejects.toMatchObject({ kind: 'network' })
  expect(store.getSnapshot().scope).toBeNull()
  expect(await db.readActiveSession()).toBeNull()
  await expect(db.activateSession(a)).rejects.toMatchObject({ code: 'stale_session' })
  db.close()
  db = await openLocalDatabase()
  const reloaded = new SessionStore(() => Promise.resolve(db))
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
  await expect(reloaded.bootstrap()).rejects.toMatchObject({ kind: 'network' })
  expect(reloaded.getSnapshot().scope).toBeNull()
  expect(await db.readActiveSession()).toBeNull()
})
it('me confirma B: bloqueio de A não impede aceitar B com época posterior ao piso', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const a = await store.login({ email: 'a', password: 'x' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : account(idB)),
    ),
  )
  const b = await store.bootstrap()
  expect(b.accountId).toBe(idB)
  expect(b.epoch).toBeGreaterThan(a.epoch)
  expect(store.getSnapshot().scope).toEqual(b)
  expect(await db.readActiveSession()).toEqual(b)
})

it('assinante reentrante inicia B antes do CAS A terminar sem receber erro antigo sobre B', async () => {
  const { requestJson } = await import('../../shared/api/client')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const a = await store.login({ email: 'a', password: 'x' })
  let release!: () => void
  const barrier = new Promise<void>((resolve) => {
    release = resolve
  })
  const original = db.invalidateSession.bind(db)
  vi.spyOn(db, 'invalidateSession').mockImplementationOnce(async (scope) => {
    await barrier
    return original(scope)
  })
  let loginB: ReturnType<SessionStore['login']> | undefined
  const stop = store.subscribe(() => {
    if (store.getSnapshot().status === 'anonymous' && loginB === undefined)
      loginB = store.login({ email: 'b', password: 'x' })
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      path === '/api/missions'
        ? Response.json({ code: 'unauthorized' }, { status: 401 })
        : Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idB)),
    ),
  )
  const pending = requestJson('/missions', undefined, { scope: a }).catch(
    (error) => error as unknown,
  )
  await vi.waitFor(() => expect(loginB).toBeDefined())
  const b = await loginB!
  expect(store.getSnapshot()).toMatchObject({ status: 'authenticated', scope: b })
  release()
  expect(await pending).toMatchObject({ code: 'stale_session' })
  expect(store.getSnapshot()).toMatchObject({ status: 'authenticated', scope: b, error: null })
  expect(getSessionContext().scope).toEqual(b)
  expect(await db.readActiveSession()).toEqual(b)
  stop()
})

it('updateAccountDisplayName exige escopo ativo correspondente, aceita expectedScope omitido e ignora offline sem account', async () => {
  expect(() => store.updateAccountDisplayName('Sem Sessão')).toThrow()
  expect(() => store.rotateCsrfToken('csrf-anon')).toThrow()

  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(idA)),
    ),
  )
  const scope = await store.login({ email: 'a', password: 'x' })
  expect(() => store.updateAccountDisplayName('X', { ...scope, accountId: idB })).toThrow()
  expect(() =>
    store.updateAccountDisplayName('X', { ...scope, sessionId: 'other-session' }),
  ).toThrow()
  expect(() => store.updateAccountDisplayName('X', { ...scope, epoch: scope.epoch + 1 })).toThrow()
  expect(() =>
    store.updateAccountDisplayName('X', { ...scope, offlineUntil: '2099-01-01T00:00:00Z' }),
  ).toThrow()

  store.updateAccountDisplayName('Novo Nome')
  expect(store.getSnapshot().account?.display_name).toBe('Novo Nome')
  store.rotateCsrfToken('csrf-rotated-direct')
  expect(getSessionContext().csrfToken).toBe('csrf-rotated-direct')

  // Estado offline tem scope mas account === null -> no-op seguro
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
  const offlineStore = new SessionStore(() => Promise.resolve(db))
  await offlineStore.bootstrap()
  expect(offlineStore.getSnapshot()).toMatchObject({ status: 'offline', account: null })
  offlineStore.updateAccountDisplayName('Ignorado')
  expect(offlineStore.getSnapshot().account).toBeNull()
})

function stubLogin(id: string): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      Response.json(path.endsWith('/csrf') ? { csrf_token: 'csrf' } : result(id)),
    ),
  )
}
const DEVICE_MARKS = [
  'kairyaquest.lastGreeting',
  'kairyaquest.lastStreak',
  'kairyaquest.lanternRevealSeen',
  'kairyaquest.reminderDevice',
]
function seedDeviceMarks(): void {
  for (const key of DEVICE_MARKS) localStorage.setItem(key, '1')
  localStorage.setItem('kairyaquest.sound', 'conservar')
}
const remainingMarks = () => DEVICE_MARKS.filter((key) => localStorage.getItem(key) !== null)
it('purgeDeletedAccount encerra a conta excluída na memória, no banco e nas marcas do aparelho', async () => {
  stubLogin(idA)
  await store.login({ email: 'a', password: 'x' })
  seedDeviceMarks()
  await store.purgeDeletedAccount(idA)
  expect(store.getSnapshot()).toMatchObject({ status: 'anonymous', scope: null })
  expect(getSessionContext().scope).toBeNull()
  expect(await db.readActiveSession()).toBeNull()
  expect(remainingMarks()).toEqual([])
  expect(localStorage.getItem('kairyaquest.sound')).toBe('conservar')
})
it('purgeDeletedAccount de A não altera a sessão, o contexto nem as marcas de B ativa', async () => {
  stubLogin(idB)
  const b = await store.login({ email: 'b', password: 'x' })
  const contextB = getSessionContext()
  const stateB = store.getSnapshot()
  seedDeviceMarks()
  await store.purgeDeletedAccount(idA)
  expect(store.getSnapshot()).toBe(stateB)
  expect(getSessionContext()).toBe(contextB)
  expect(await db.readActiveSession()).toEqual(b)
  expect(remainingMarks()).toEqual(DEVICE_MARKS)
})
it('purgeDeletedAccount de A conserva as marcas quando B entrou por outra aba', async () => {
  stubLogin(idA)
  await store.login({ email: 'a', password: 'x' })
  const otherDb = await openLocalDatabase()
  const epoch = await otherDb.reserveSessionEpoch()
  const b = { accountId: idB, sessionId: idB, epoch, offlineUntil: '2035-01-01T00:00:00.000Z' }
  await otherDb.activateSession(b)
  seedDeviceMarks()
  await store.purgeDeletedAccount(idA)
  expect(store.getSnapshot().scope).toBeNull()
  expect(await otherDb.readActiveSession()).toEqual(b)
  expect(remainingMarks()).toEqual(DEVICE_MARKS)
  otherDb.close()
})
it('purgeDeletedAccount limpa as marcas quando outra aba já bloqueou a sessão de A', async () => {
  stubLogin(idA)
  const a = await store.login({ email: 'a', password: 'x' })
  await db.invalidateSession(a)
  seedDeviceMarks()
  await store.purgeDeletedAccount(idA)
  expect(remainingMarks()).toEqual([])
})
it('purgeDeletedAccount sem conta ativa limpa o banco e as marcas, que podem ser da conta excluída', async () => {
  seedDeviceMarks()
  await store.purgeDeletedAccount(idA)
  expect(remainingMarks()).toEqual([])
  expect(localStorage.getItem('kairyaquest.sound')).toBe('conservar')
  expect(await db.reserveSessionEpoch()).toBe(2)
})
it('purgeDeletedAccount com o banco indisponível avisa a falha e ainda encerra a memória', async () => {
  stubLogin(idA)
  await store.login({ email: 'a', password: 'x' })
  db.close()
  await expect(store.purgeDeletedAccount(idA)).rejects.toMatchObject({
    code: 'transaction_inactive',
  })
  expect(store.getSnapshot()).toMatchObject({ status: 'anonymous', scope: null })
  expect(getSessionContext().scope).toBeNull()
})
it('purgeDeletedAccount também encerra a sessão de A publicada durante a limpeza', async () => {
  stubLogin(idA)
  const purge = db.purgeAccount.bind(db)
  vi.spyOn(db, 'purgeAccount').mockImplementation(async (accountId) => {
    await store.login({ email: 'a', password: 'x' })
    await purge(accountId)
  })
  await store.purgeDeletedAccount(idA)
  expect(store.getSnapshot()).toMatchObject({ status: 'anonymous', scope: null })
  expect(await db.readActiveSession()).toBeNull()
})
it('purgeDeletedAccount de A conserva as marcas de B aberta, mesmo com a sessão de B já bloqueada no banco', async () => {
  stubLogin(idB)
  const b = await store.login({ email: 'b', password: 'x' })
  await db.invalidateSession(b)
  seedDeviceMarks()
  await store.purgeDeletedAccount(idA)
  expect(store.getSnapshot().scope).toEqual(b)
  expect(remainingMarks()).toEqual(DEVICE_MARKS)
})
it('purgeDeletedAccount tira a conta da memória mesmo se o banco nunca responder', async () => {
  stubLogin(idA)
  await store.login({ email: 'a', password: 'x' })
  vi.spyOn(db, 'readActiveSession').mockReturnValue(new Promise(() => undefined))
  void store.purgeDeletedAccount(idA)
  expect(store.getSnapshot()).toMatchObject({ status: 'anonymous', scope: null })
  expect(getSessionContext().scope).toBeNull()
})
