import { IDBFactory } from 'fake-indexeddb'
import { afterEach, expect, it, vi } from 'vitest'
import { openLocalDatabase } from '../../shared/storage/localDatabase'
import { requestResult } from '../../shared/storage/codecs'
import { setSessionContext, getSessionContext } from '../../shared/api/sessionContext'
import { dispatchPendingRevocations } from './pendingRevocations'
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setSessionContext({ scope: null, csrfToken: null })
})
it('revocation_failure_does_not_claim_success e confirmação apaga somente pending, sem cookie/CSRF/header B', async () => {
  const db = await openLocalDatabase(new IDBFactory())
  const pending = {
    session_id: '00000000-0000-4000-8000-000000000001',
    revocation_token: 'cap-a',
    expires_at: '2035-01-01T00:00:00Z',
    state: 'pending',
  }
  const available = {
    ...pending,
    session_id: '00000000-0000-4000-8000-000000000002',
    state: 'available',
  }
  const b = {
    accountId: 'b',
    sessionId: available.session_id,
    epoch: 10,
    offlineUntil: pending.expires_at,
  }
  setSessionContext({ scope: b, csrfToken: 'csrf-b' })
  const contextB = getSessionContext()
  await db.withRevocationTransaction(async (tx) => {
    await requestResult(tx.objectStore('pending_revocations').put(pending, pending.session_id))
    await requestResult(tx.objectStore('pending_revocations').put(available, available.session_id))
  })
  const requests: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      requests.push({
        path,
        credentials: init.credentials,
        headers: Object.fromEntries(new Headers(init.headers)),
        body: JSON.parse(init.body as string),
      })
      return Response.json({ code: 'unavailable' }, { status: 503 })
    }),
  )
  expect(await dispatchPendingRevocations(db)).toMatchObject([
    { sessionId: pending.session_id, status: 'failed' },
  ])
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').getAll()),
    ),
  ).toEqual([pending, available])
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ status: 'ok' })),
  )
  expect(await dispatchPendingRevocations(db)).toEqual([
    { sessionId: pending.session_id, status: 'revoked' },
  ])
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').getAll()),
    ),
  ).toEqual([available])
  expect(getSessionContext()).toBe(contextB)
  expect(requests).toEqual([
    {
      path: '/api/auth/pending-logout',
      credentials: 'omit',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: { session_id: pending.session_id, revocation_token: 'cap-a' },
    },
  ])
  db.close()
})
it('capacidade expirada permanece pendente sem chamada HTTP, available não é enviada', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  const db = await openLocalDatabase()
  const value = {
    session_id: '00000000-0000-4000-8000-000000000001',
    revocation_token: 'expired',
    expires_at: '2000-01-01T00:00:00Z',
    state: 'pending',
  }
  await db.withRevocationTransaction(async (tx) => {
    await requestResult(tx.objectStore('pending_revocations').put(value, value.session_id))
  })
  vi.stubGlobal('fetch', async () => {
    throw new Error('não deve chamar a rede')
  })
  expect(await dispatchPendingRevocations()).toEqual([
    { sessionId: value.session_id, status: 'expired' },
  ])
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').getAll()),
    ),
  ).toEqual([value])
  db.close()
})
it.each([
  null,
  { session_id: 'x', revocation_token: 'cap', expires_at: '2035-01-01T00:00:00Z', state: 'other' },
  {
    session_id: '00000000-0000-4000-8000-000000000003',
    revocation_token: 'cap',
    expires_at: '2035-01-01T00:00:00Z',
    state: 'pending',
  },
])('fila malformada não é enviada nem apagada %#', async (value) => {
  const db = await openLocalDatabase(new IDBFactory())
  await db.withRevocationTransaction(async (tx) => {
    await requestResult(tx.objectStore('pending_revocations').put(value, 'x'))
  })
  await expect(dispatchPendingRevocations(db)).rejects.toThrow()
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').getAll()),
    ),
  ).toEqual([value])
  db.close()
})
it.each(['removed', 'available', 'token', 'expiry'] as const)(
  'ACK tardio não apaga capacidade substituída: %s',
  async (mode) => {
    const db = await openLocalDatabase(new IDBFactory())
    const value = {
      session_id: '00000000-0000-4000-8000-000000000001',
      revocation_token: 'cap-a',
      expires_at: '2035-01-01T00:00:00Z',
      state: 'pending',
    }
    await db.withRevocationTransaction(async (tx) => {
      await requestResult(tx.objectStore('pending_revocations').put(value, value.session_id))
    })
    const replacement = {
      ...value,
      ...(mode === 'available'
        ? { state: 'available' }
        : mode === 'token'
          ? { revocation_token: 'new-cap' }
          : { expires_at: '2036-01-01T00:00:00Z' }),
    }
    vi.stubGlobal('fetch', async () => {
      await db.withRevocationTransaction(async (tx) => {
        const store = tx.objectStore('pending_revocations')
        if (mode === 'removed') await requestResult(store.delete(value.session_id))
        else await requestResult(store.put(replacement, value.session_id))
      })
      return Response.json({ status: 'ok' })
    })
    expect(await dispatchPendingRevocations(db)).toEqual([
      { sessionId: value.session_id, status: 'revoked' },
    ])
    expect(
      await db.withRevocationTransaction((tx) =>
        requestResult(tx.objectStore('pending_revocations').getAll()),
      ),
    ).toEqual(mode === 'removed' ? [] : [replacement])
    db.close()
  },
)

it('sessão fora do schema UUID é recusada mesmo com capacidade expirada', async () => {
  const db = await openLocalDatabase(new IDBFactory())
  const value = {
    session_id: 'not-a-uuid',
    revocation_token: 'limited',
    expires_at: '2000-01-01T00:00:00Z',
    state: 'pending',
  }
  await db.withRevocationTransaction(async (tx) => {
    await requestResult(tx.objectStore('pending_revocations').put(value, value.session_id))
  })
  await expect(dispatchPendingRevocations(db)).rejects.toThrow()
  expect(
    await db.withRevocationTransaction((tx) =>
      requestResult(tx.objectStore('pending_revocations').getAll()),
    ),
  ).toEqual([value])
  db.close()
})
