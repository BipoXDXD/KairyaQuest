import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { SessionStore, sessionStore } from './sessionStore'
import { useSession } from './useSession'
it('useSession reflete mudanças reais, mantém snapshots estáveis e remove assinatura ao desmontar', async () => {
  const store = new SessionStore(async () => {
    throw new Error('Armazenamento negado')
  })
  const hook = renderHook(() => useSession(store))
  const first = hook.result.current
  hook.rerender()
  expect(hook.result.current).toBe(first)
  await act(async () => {
    await expect(store.bootstrap()).rejects.toThrow('Armazenamento negado')
  })
  expect(hook.result.current.status).toBe('error')
  act(() => store.invalidate())
  expect(hook.result.current.status).toBe('anonymous')
  hook.unmount()
  store.invalidate()
  const fallback = renderHook(() => useSession())
  expect(fallback.result.current).toBe(sessionStore.getSnapshot())
  fallback.unmount()
})
