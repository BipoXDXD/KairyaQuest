import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DeviceTimeoutError,
  OPERATION_LIMIT_MS,
  queueDeviceOperation,
  reminderSyncSettled,
  SETTLE_LIMIT_MS,
} from './deviceQueue'

/** Um `navigator.locks` mínimo: uma fila por nome, e `signal` só vale para quem ainda espera. */
function fakeLocks() {
  const tails = new Map<string, Promise<unknown>>()
  const request = vi.fn(
    (name: string, { signal }: { signal: AbortSignal }, grant: () => Promise<unknown>) => {
      const result = (tails.get(name) ?? Promise.resolve()).then(() => {
        signal.throwIfAborted()
        return grant()
      })
      tails.set(
        name,
        result.catch(() => undefined),
      )
      return result
    },
  )
  return { request }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => (resolve = done))
  return { promise, resolve }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe.each([
  ['com navigator.locks', () => ({ locks: fakeLocks() })],
  ['sem navigator.locks', () => ({})],
])('%s', (_name, navigatorOf) => {
  // Uma cópia do módulo por teste: a fila de um não pode prender o outro.
  async function freshQueue() {
    vi.stubGlobal('navigator', navigatorOf())
    vi.resetModules()
    return import('./deviceQueue')
  }

  it('roda uma operação por vez, na ordem, mesmo depois de uma falha', async () => {
    const queue = await freshQueue()
    const gate = deferred()
    const order: string[] = []
    const first = queue.queueDeviceOperation(async () => {
      order.push('1 começa')
      await gate.promise
      order.push('1 termina')
      throw new Error('falhou')
    })
    const failed = expect(first).rejects.toThrow('falhou')
    const second = queue.queueDeviceOperation(async () => {
      order.push('2')
      return 'ok'
    })
    await vi.advanceTimersByTimeAsync(10)
    expect(order).toEqual(['1 começa'])
    gate.resolve()
    await failed
    await expect(second).resolves.toBe('ok')
    expect(order).toEqual(['1 começa', '1 termina', '2'])
  })

  it('a que passou do prazo avisa, mas segura a vez até terminar de verdade', async () => {
    const queue = await freshQueue()
    const gate = deferred()
    const stuck = queue.queueDeviceOperation(() => gate.promise)
    const timedOut = expect(stuck).rejects.toBeInstanceOf(queue.DeviceTimeoutError)
    await vi.advanceTimersByTimeAsync(OPERATION_LIMIT_MS)
    await timedOut

    const next = vi.fn(async () => undefined)
    const waiting = queue.queueDeviceOperation(next)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(next).not.toHaveBeenCalled()
    gate.resolve()
    await waiting
    expect(next).toHaveBeenCalledOnce()
  })

  it('a que desistiu na espera não roda depois, quando o aluno já seguiu', async () => {
    const queue = await freshQueue()
    const gate = deferred()
    const stuck = queue.queueDeviceOperation(() => gate.promise).catch(() => undefined)
    const late = vi.fn(async () => undefined)
    const gaveUp = expect(queue.queueDeviceOperation(late)).rejects.toBeInstanceOf(
      queue.DeviceTimeoutError,
    )
    await vi.advanceTimersByTimeAsync(OPERATION_LIMIT_MS)
    await gaveUp
    gate.resolve()
    await stuck
    await vi.advanceTimersByTimeAsync(10)
    expect(late).not.toHaveBeenCalled()
  })

  it('a espera na fila não gasta o prazo da própria operação', async () => {
    const queue = await freshQueue()
    const after = (ms: number) => () => new Promise((resolve) => setTimeout(resolve, ms))
    const first = queue.queueDeviceOperation(after(OPERATION_LIMIT_MS - 1_000))
    const second = queue.queueDeviceOperation(after(OPERATION_LIMIT_MS - 1_000))
    let outcome = 'esperando'
    second.then(
      () => (outcome = 'terminou'),
      () => (outcome = 'desistiu'),
    )
    await vi.advanceTimersByTimeAsync(OPERATION_LIMIT_MS - 1_000)
    await first
    await vi.advanceTimersByTimeAsync(OPERATION_LIMIT_MS - 1_001)
    expect(outcome).toBe('esperando')
    await vi.advanceTimersByTimeAsync(1)
    expect(outcome).toBe('terminou')
  })

  it('reminderSyncSettled espera o que está na fila, até o teto', async () => {
    const queue = await freshQueue()
    await queue.reminderSyncSettled()

    void queue.queueDeviceOperation(() => new Promise(() => undefined)).catch(() => undefined)
    let settled = false
    const waiting = queue.reminderSyncSettled().then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS - 1)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await waiting
    expect(settled).toBe(true)
  })
})

it('duas abas usam a mesma trava do navegador', async () => {
  const locks = fakeLocks()
  vi.stubGlobal('navigator', { locks })
  const thisTab = { queueDeviceOperation, reminderSyncSettled, DeviceTimeoutError }
  vi.resetModules()
  const otherTab = await import('./deviceQueue')
  const gate = deferred()
  const activating = thisTab.queueDeviceOperation(() => gate.promise)
  const sync = vi.fn(async () => undefined)
  const syncing = otherTab.queueDeviceOperation(sync)
  await vi.advanceTimersByTimeAsync(10)
  expect(sync).not.toHaveBeenCalled()
  gate.resolve()
  await Promise.all([activating, syncing])
  expect(sync).toHaveBeenCalledOnce()
})
