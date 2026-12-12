import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { settlesWithin } from './settlesWithin'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it.each([
  ['cumprida', () => Promise.resolve('x')],
  ['rejeitada', () => Promise.reject(new Error('x'))],
])('promessa %s a tempo devolve true e não deixa temporizador', async (_name, make) => {
  await expect(settlesWithin(make(), 1_000)).resolves.toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('promessa que não responde devolve false no prazo', async () => {
  const result = settlesWithin(new Promise(() => undefined), 1_000)
  let answered = false
  void result.then(() => (answered = true))
  await vi.advanceTimersByTimeAsync(999)
  expect(answered).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  await expect(result).resolves.toBe(false)
})
