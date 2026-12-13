import { act, renderHook } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useQuizClock } from './useQuizClock'

const SERVER_NOW = '2026-12-12T14:00:00Z'

/** O fim, `seconds` depois da hora do servidor. */
function inSeconds(seconds: number): string {
  return new Date(Date.parse(SERVER_NOW) + seconds * 1000).toISOString()
}

function renderClock(
  deadlineAt: string | null,
  options: { serverNow?: string; strict?: boolean } = {},
) {
  const onExpire = vi.fn()
  const hook = renderHook((input) => useQuizClock({ ...input, onExpire }), {
    initialProps: { deadlineAt, serverNow: options.serverNow ?? SERVER_NOW },
    wrapper: options.strict === true ? StrictMode : undefined,
  })
  return { ...hook, onExpire }
}

function pass(seconds: number) {
  act(() => {
    vi.advanceTimersByTime(seconds * 1000)
  })
}

/** O aparelho dormiu: a hora andou e nenhum timer rodou. */
function sleepAndWake(seconds: number) {
  vi.setSystemTime(Date.now() + seconds * 1000)
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime('2026-12-12T15:00:00Z') // aparelho 1 h adiantado
})
afterEach(() => {
  vi.useRealTimers()
})

it('usa a hora do servidor, não a do aparelho', () => {
  const { result } = renderClock(inSeconds(600))
  expect(result.current.remainingSeconds).toBe(600)
  pass(1)
  expect(result.current.remainingSeconds).toBe(599)
})

it('sem tempo, não conta nem entrega', () => {
  const { result, onExpire } = renderClock(null)
  pass(3600)
  expect(result.current).toEqual({ remainingSeconds: null, milestone: null })
  expect(onExpire).not.toHaveBeenCalled()
})

it('anuncia cada marco só ao cruzar', () => {
  const { result } = renderClock(inSeconds(302))
  pass(1)
  expect(result.current.milestone).toBeNull()
  pass(1)
  expect(result.current.milestone).toBe('five')
  pass(239)
  expect(result.current.milestone).toBe('five')
  pass(1)
  expect(result.current.milestone).toBe('one')
})

it('simulado de 5 minutos não anuncia 5 minutos ao abrir', () => {
  const { result } = renderClock(inSeconds(300))
  pass(30)
  expect(result.current.milestone).toBeNull()
})

it('ao voltar, recalcula na hora e diz só o marco mais próximo do fim', () => {
  const { result } = renderClock(inSeconds(600))
  sleepAndWake(570)
  expect(result.current).toEqual({ remainingSeconds: 30, milestone: 'one' })
})

it('ao voltar depois do fim, entrega uma vez só', () => {
  const { result, onExpire } = renderClock(inSeconds(600))
  sleepAndWake(3600)
  sleepAndWake(1)
  pass(10)
  expect(result.current.remainingSeconds).toBe(0)
  expect(onExpire).toHaveBeenCalledTimes(1)
})

it('aberto já no fim, entrega uma vez, também em StrictMode', () => {
  const { onExpire } = renderClock(inSeconds(0), { strict: true })
  pass(3)
  expect(onExpire).toHaveBeenCalledTimes(1)
})

it('outro simulado recomeça a conta e os marcos', () => {
  const { result, rerender, onExpire } = renderClock(inSeconds(61))
  pass(1)
  expect(result.current.milestone).toBe('one')
  rerender({ deadlineAt: inSeconds(1200), serverNow: SERVER_NOW })
  expect(result.current).toEqual({ remainingSeconds: 1200, milestone: null })
  pass(60)
  expect(onExpire).not.toHaveBeenCalled()
})

it('para ao desmontar', () => {
  const { unmount, onExpire } = renderClock(inSeconds(2))
  unmount()
  pass(5)
  expect(onExpire).not.toHaveBeenCalled()
})
