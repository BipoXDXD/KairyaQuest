import { afterEach, describe, expect, it, vi } from 'vitest'
import { dropPushSubscription } from './pushSubscription'

afterEach(() => vi.unstubAllGlobals())

function stubRegistration(getRegistration: () => Promise<unknown>) {
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration } })
}

describe('dropPushSubscription', () => {
  it('cancela a inscrição do navegador', async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true)
    stubRegistration(async () => ({
      pushManager: { getSubscription: async () => ({ unsubscribe }) },
    }))
    await dropPushSubscription()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it.each([
    ['sem registro', async () => undefined],
    ['sem suporte a push', async () => ({})],
    ['sem inscrição', async () => ({ pushManager: { getSubscription: async () => null } })],
    ['com o registro recusado', () => Promise.reject(new DOMException('x', 'SecurityError'))],
    [
      'com o cancelamento recusado',
      async () => ({
        pushManager: {
          getSubscription: async () => ({ unsubscribe: () => Promise.reject(new Error('x')) }),
        },
      }),
    ],
  ])('não rejeita %s', async (_name, getRegistration) => {
    stubRegistration(getRegistration)
    await expect(dropPushSubscription()).resolves.toBeUndefined()
  })

  it('não rejeita em navegador sem service worker', async () => {
    vi.stubGlobal('navigator', {})
    await expect(dropPushSubscription()).resolves.toBeUndefined()
  })
})
