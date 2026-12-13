import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { SessionChangedError } from '../../shared/api/sessionContext'
import { createWriteQueue, isTransient, type WriteStatus } from './writeQueue'

const offline = () => new ApiError('rede', null, null)
const http = (status: number, retryAfterSeconds: number | null = null) =>
  new ApiError('http', status, null, { retryAfterSeconds })

function setup(batch: 'one' | 'all' = 'one') {
  const sends: { batch: [number, string][]; resolve: () => void; reject: (e: unknown) => void }[] =
    []
  const status: WriteStatus[] = []
  const onRefused = vi.fn()
  const queue = createWriteQueue<string>({
    batch,
    send: (entries) =>
      new Promise((resolve, reject) => {
        sends.push({ batch: entries, resolve: () => resolve(undefined), reject })
      }),
    onStatus: (next) => status.push(next),
    onRefused,
  })
  return { queue, sends, status, onRefused, sent: () => sends.map((send) => send.batch) }
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('dez letras viram um envio, 2 s depois da última', async () => {
  const { queue, sent } = setup()
  for (let n = 1; n <= 10; n++) {
    queue.set(1, 'a'.repeat(n), 2000)
    await wait(100)
  }
  await wait(1899)
  expect(sent()).toEqual([])
  await wait(1)
  expect(sent()).toEqual([[[1, 'a'.repeat(10)]]])
})

it('um envio por vez, e o último texto vence', async () => {
  const { queue, sends, sent, status } = setup()
  queue.set(1, 'a', 0)
  queue.set(1, 'ab', 2000)
  await wait(5000)
  expect(sent()).toEqual([[[1, 'a']]])
  sends[0].resolve()
  await wait(0)
  expect(sent()).toEqual([[[1, 'a']], [[1, 'ab']]])
  expect(queue.hasPending()).toBe(true)
  sends[1].resolve()
  await wait(0)
  expect(queue.hasPending()).toBe(false)
  expect(status.at(-1)).toBe('saved')
})

it('o que foi digitado durante o envio ainda espera a pausa', async () => {
  const { queue, sends, sent, status } = setup()
  queue.set(1, 'a', 0)
  await wait(500)
  queue.set(1, 'ab', 2000)
  sends[0].resolve()
  await wait(1999)
  expect(sent()).toHaveLength(1)
  expect(status).not.toContain('saved')
  await wait(1)
  expect(sent()).toHaveLength(2)
})

it('em lote, o que foi tocado durante um envio vai junto no próximo', async () => {
  const { queue, sends, sent } = setup('all')
  queue.set(1, 'x', 0)
  queue.set(2, 'y', 0)
  queue.set(3, 'z', 0)
  sends[0].resolve()
  await wait(0)
  expect(sent()).toEqual([
    [[1, 'x']],
    [
      [2, 'y'],
      [3, 'z'],
    ],
  ])
})

it('falha passageira tenta de novo em 2, 4 e 8 s, sem perder o texto', async () => {
  const { queue, sends, status } = setup()
  queue.set(1, 'texto', 0)
  for (const [n, seconds] of [2, 4, 8, 8].entries()) {
    sends[n].reject(offline())
    await wait(seconds * 1000 - 1)
    expect(status.at(-1)).toBe('retrying')
    expect(queue.hasPending()).toBe(true)
    expect(sends).toHaveLength(n + 1)
    await wait(1)
    expect(sends).toHaveLength(n + 2)
  }
  expect(sends.at(-1)?.batch).toEqual([[1, 'texto']])
})

it('respeita o Retry-After, mesmo digitando mais', async () => {
  const { queue, sends } = setup()
  queue.set(1, 'a', 0)
  sends[0].reject(http(429, 5))
  await wait(0)
  queue.set(1, 'ab', 0)
  await wait(4999)
  expect(sends).toHaveLength(1)
  await wait(1)
  expect(sends[1].batch).toEqual([[1, 'ab']])
})

it('depois de um sucesso, a espera volta a 2 s', async () => {
  const { queue, sends } = setup()
  queue.set(1, 'a', 0)
  sends[0].reject(http(503))
  await wait(2000)
  sends[1].resolve()
  await wait(0)
  queue.set(1, 'b', 0)
  sends[2].reject(http(503))
  await wait(2000)
  expect(sends).toHaveLength(4)
})

it('recusa definitiva avisa, guarda o texto e não insiste sozinha', async () => {
  const { queue, sends, onRefused, status } = setup()
  queue.set(1, 'a', 0)
  const refusal = http(422)
  sends[0].reject(refusal)
  await wait(60_000)
  expect(onRefused).toHaveBeenCalledExactlyOnceWith(refusal)
  expect(sends).toHaveLength(1)
  expect(status.at(-1)).toBe('idle')
  expect(queue.hasPending()).toBe(true)
})

it('flush envia tudo agora, uma posição por vez', async () => {
  const { queue, sends, sent } = setup()
  queue.set(1, 'a', 2000)
  queue.set(2, 'b', 2000)
  const done = vi.fn()
  void queue.flush().then(done)
  await wait(0)
  expect(sent()).toEqual([[[1, 'a']]])
  sends[0].resolve()
  await wait(0)
  expect(done).not.toHaveBeenCalled()
  sends[1].resolve()
  await wait(0)
  expect(done).toHaveBeenCalled()
  await wait(10_000)
  expect(sends).toHaveLength(2)
})

it('flush leva também o que entrou durante o envio', async () => {
  const { queue, sends } = setup()
  queue.set(1, 'a', 0)
  const done = vi.fn()
  void queue.flush().then(done)
  queue.set(1, 'ab', 2000)
  sends[0].resolve()
  await wait(0)
  expect(sends[1].batch).toEqual([[1, 'ab']])
  expect(done).not.toHaveBeenCalled()
  sends[1].resolve()
  await wait(0)
  expect(done).toHaveBeenCalled()
})

it('flush rejeita na falha, e a nova tentativa continua marcada', async () => {
  const { queue, sends } = setup()
  queue.set(1, 'a', 2000)
  const flushed = queue.flush()
  const failure = offline()
  sends[0].reject(failure)
  await expect(flushed).rejects.toBe(failure)
  await wait(2000)
  expect(sends).toHaveLength(2)
})

it('hurry envia sem esperar a pausa, mas não fura a espera de uma falha', async () => {
  const { queue, sends } = setup()
  queue.set(1, 'a', 2000)
  queue.hurry()
  expect(sends).toHaveLength(1)
  sends[0].reject(http(429, 5))
  await wait(0)
  queue.hurry()
  await wait(4999)
  expect(sends).toHaveLength(1)
})

it('hurry sem nada pendente não atrapalha o texto que vem logo depois', () => {
  const { queue, sent } = setup()
  queue.hurry()
  queue.set(1, 'a', 2000)
  queue.hurry()
  expect(sent()).toEqual([[[1, 'a']]])
})

it('flush sem nada a enviar resolve', async () => {
  const { queue, sends } = setup()
  await queue.flush()
  expect(sends).toHaveLength(0)
})

it('clear esquece o que faltava, até o envio em andamento', async () => {
  const { queue, sends, status } = setup()
  queue.set(1, 'a', 0)
  queue.clear()
  sends[0].reject(offline())
  await wait(60_000)
  expect(queue.hasPending()).toBe(false)
  expect(sends).toHaveLength(1)
  expect(status.at(-1)).toBe('idle')
})

it('depois de clear, um envio que ainda chega não diz que salvou', async () => {
  const { queue, sends, status } = setup()
  queue.set(1, 'a', 0)
  queue.clear()
  sends[0].resolve()
  await wait(0)
  expect(status.at(-1)).toBe('idle')
})

it('suspensa, faz uma última tentativa e para; retomada, volta a enviar', async () => {
  const { queue, sends } = setup()
  queue.set(1, 'a', 2000)
  queue.suspend()
  expect(sends).toHaveLength(1)
  sends[0].reject(offline())
  await wait(60_000)
  expect(sends).toHaveLength(1)
  queue.resume()
  expect(sends).toHaveLength(2)
})

it.each([
  [offline(), true],
  [http(429), true],
  [http(500), true],
  [http(503), true],
  [http(409), false],
  [http(422), false],
  [new ApiError('formato', 200, null, { kind: 'format' }), false],
  [new ApiError('cortada', 200, null, { kind: 'interrupted' }), true],
  [new SessionChangedError(), false],
])('%s é passageira: %s', (error, expected) => {
  expect(isTransient(error)).toBe(expected)
})
