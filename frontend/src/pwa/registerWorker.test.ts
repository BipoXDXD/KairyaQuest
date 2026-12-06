import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  registerWorker,
  observeWaitingWorker,
  type UpdateWorkerPort,
  type UpdateRegistrationPort,
} from './registerWorker'
afterEach(() => vi.unstubAllGlobals())
describe('registerWorker', () => {
  it('registra o módulo público com escopo raiz, sem ativar nem recarregar', async () => {
    const registration = {
      waiting: { postMessage: vi.fn() },
    } as unknown as ServiceWorkerRegistration
    const register = vi.fn().mockResolvedValue(registration)
    vi.stubGlobal('navigator', { serviceWorker: { register } })
    expect(await registerWorker()).toEqual({ status: 'registered', registration })
    expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js', {
      scope: '/',
      type: 'module',
      updateViaCache: 'none',
    })
    expect(registration.waiting!.postMessage).not.toHaveBeenCalled()
  })
  it('expõe ausência de suporte sem impedir o site', async () => {
    vi.stubGlobal('navigator', {})
    expect(await registerWorker()).toEqual({ status: 'unsupported' })
  })
  it('expõe falha assíncrona e síncrona sem rejeição não tratada', async () => {
    for (const register of [
      () => Promise.reject(new Error('denied')),
      () => {
        throw new Error('denied')
      },
    ]) {
      vi.stubGlobal('navigator', { serviceWorker: { register } })
      expect(await registerWorker()).toEqual({ status: 'failed' })
    }
  })
})

class WaitingWorker extends EventTarget implements UpdateWorkerPort {
  state: ServiceWorkerState = 'installed'
  postMessage(): void {
    throw new Error('Descoberta não pode enviar ativação.')
  }
}
class Registration extends EventTarget implements UpdateRegistrationPort {
  waiting: WaitingWorker | null = null
  installing: WaitingWorker | null = null
}
it('observa waiting existente uma vez e para de notificar após unsubscribe', () => {
  const registration = new Registration()
  const worker = new WaitingWorker()
  registration.waiting = worker
  const observed: (UpdateWorkerPort | null)[] = []
  const stop = observeWaitingWorker(registration, (value) => observed.push(value))
  registration.dispatchEvent(new Event('updatefound'))
  registration.dispatchEvent(new Event('updatefound'))
  expect(observed).toEqual([worker])
  registration.waiting = null
  worker.state = 'activated'
  worker.dispatchEvent(new Event('statechange'))
  expect(observed).toEqual([worker, null])
  stop()
  stop()
  registration.waiting = new WaitingWorker()
  registration.dispatchEvent(new Event('updatefound'))
  expect(observed).toEqual([worker, null])
})
it('updatefound acompanha instalação, ignora progresso e substitui candidatos obsoletos', () => {
  const registration = new Registration()
  const observed: (UpdateWorkerPort | null)[] = []
  const stop = observeWaitingWorker(registration, (value) => observed.push(value))
  const first = new WaitingWorker()
  first.state = 'installing'
  registration.installing = first
  registration.dispatchEvent(new Event('updatefound'))
  first.dispatchEvent(new Event('statechange'))
  expect(observed).toEqual([])
  first.state = 'installed'
  registration.waiting = first
  first.dispatchEvent(new Event('statechange'))
  const second = new WaitingWorker()
  second.state = 'installing'
  registration.installing = second
  registration.waiting = null
  registration.dispatchEvent(new Event('updatefound'))
  first.state = 'redundant'
  first.dispatchEvent(new Event('statechange'))
  second.state = 'installed'
  registration.waiting = second
  second.dispatchEvent(new Event('statechange'))
  expect(observed).toEqual([first, null, second])
  stop()
})
