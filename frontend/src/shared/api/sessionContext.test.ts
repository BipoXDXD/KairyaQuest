import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  assertSessionContext,
  getSessionContext,
  setSessionContext,
  subscribeSessionInvalidation,
  notifySessionInvalidation,
  updateCsrfToken,
} from './sessionContext'
const scope = {
  accountId: 'a',
  sessionId: 'public-a',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
beforeEach(() => setSessionContext({ scope, csrfToken: 'não pode aparecer no evento' }))
it('entrega somente scope e motivo e não duplica a mesma assinatura', async () => {
  const seen: unknown[] = []
  const listener = (event: unknown) => {
    seen.push(event)
  }
  const stop = subscribeSessionInvalidation(listener)
  const stopAgain = subscribeSessionInvalidation(listener)
  await notifySessionInvalidation(getSessionContext(), 'unauthorized')
  expect(seen).toEqual([{ scope, reason: 'unauthorized' }])
  stop()
  stopAgain()
  stop()
  await notifySessionInvalidation(getSessionContext(), 'forbidden')
  expect(seen).toHaveLength(1)
})
it('trocar contexto encerra a entrega antiga e evento atrasado não chega a B', async () => {
  const a = getSessionContext()
  const seen: unknown[] = []
  subscribeSessionInvalidation((event) => {
    seen.push(event)
  })
  const b = { ...scope, accountId: 'b', sessionId: 'public-b', epoch: 2 }
  setSessionContext({ scope: b, csrfToken: 'b' })
  await expect(notifySessionInvalidation(a, 'unauthorized')).rejects.toMatchObject({
    code: 'session_changed',
  })
  await notifySessionInvalidation(getSessionContext(), 'forbidden')
  expect(seen).toEqual([])
  setSessionContext({ scope: null, csrfToken: null })
  await expect(
    notifySessionInvalidation(getSessionContext(), 'unauthorized'),
  ).rejects.toMatchObject({ code: 'session_changed' })
})
it('isola observador com diagnóstico seguro e aguarda consumidor obrigatório antes do HTTP', async () => {
  const diagnostic = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  subscribeSessionInvalidation(() => {
    throw new Error('segredo que não pode aparecer no diagnóstico')
  })
  let committed = false
  subscribeSessionInvalidation(
    async () => {
      await pending
      committed = true
    },
    { requiredForBlocking: true },
  )
  let settled = false
  const notification = notifySessionInvalidation(getSessionContext(), 'session_changed').catch(
    (error) => {
      settled = true
      return error as unknown
    },
  )
  await Promise.resolve()
  await Promise.resolve()
  expect(settled).toBe(false)
  expect(committed).toBe(false)
  release()
  expect(await notification).toBeUndefined()
  expect(diagnostic.mock.calls).toEqual([['Um observador da sessão não pôde ser atualizado.']])
  expect(committed).toBe(true)
})

it('observador opcional que nunca termina não prende o erro HTTP após o bloqueio obrigatório', async () => {
  const stop = subscribeSessionInvalidation(() => new Promise<void>(() => undefined))
  let committed = false
  subscribeSessionInvalidation(
    async () => {
      committed = true
    },
    { requiredForBlocking: true },
  )
  let settled = false
  const notification = notifySessionInvalidation(getSessionContext(), 'unauthorized').then(() => {
    settled = true
  })
  await vi.waitFor(() => expect(settled).toBe(true), { timeout: 100 })
  await notification
  expect(committed).toBe(true)
  stop()
})

it.each([
  { status: 401, code: 'unauthorized', reason: 'unauthorized' },
  { status: 403, code: 'forbidden', reason: 'forbidden' },
  { status: 409, code: 'session_changed', reason: 'session_changed' },
])(
  'cliente envia o motivo correto sem segredos no HTTP$status',
  async ({ status, code, reason }) => {
    const { requestJson } = await import('./client')
    const seen: unknown[] = []
    subscribeSessionInvalidation((event) => {
      seen.push(event)
    })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ code, detail: 'corpo privado' }, { status })),
    )
    await expect(requestJson('/private')).rejects.toMatchObject({ status, code })
    expect(seen).toEqual([{ scope, reason }])
  },
)

it('updateCsrfToken atualiza o CSRF sem invalidar observadores da mesma sessão', () => {
  const captured = getSessionContext()
  updateCsrfToken('csrf-rotated', scope)
  expect(getSessionContext()).toBe(captured)
  expect(getSessionContext().csrfToken).toBe('csrf-rotated')
  expect(() => assertSessionContext(captured, scope)).not.toThrow()
  expect(() => updateCsrfToken('x', { ...scope, epoch: 99 })).toThrow()
  setSessionContext({ scope: null, csrfToken: null })
  expect(() => updateCsrfToken('x')).toThrow()
})
