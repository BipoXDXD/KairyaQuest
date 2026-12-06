import { renderHook, act } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ActivityCoordinator } from '../../pwa/activityCoordinator'
import { runSyncActivity, useFlightActivity } from './useActivity'

describe('useActivity helpers', () => {
  it('runSyncActivity bloqueia acao quando ActivityCoordinator esta congelado', () => {
    const port = new ActivityCoordinator()
    const unfreeze = port.tryFreeze(port.getSnapshot().revision)
    expect(unfreeze).not.toBeNull()
    const action = vi.fn()

    expect(runSyncActivity(port, action)).toBe(false)
    expect(action).not.toHaveBeenCalled()
    unfreeze?.()
  })

  it('useFlightActivity bloqueia begin quando congelado e e idempotente enquanto ativo', () => {
    const port = new ActivityCoordinator()
    const { result } = renderHook(({ inFlight }) => useFlightActivity(port, inFlight), {
      initialProps: { inFlight: false },
    })

    const unfreeze = port.tryFreeze(port.getSnapshot().revision)
    expect(unfreeze).not.toBeNull()
    let started = true
    act(() => {
      started = result.current.begin()
    })
    expect(started).toBe(false)
    unfreeze?.()

    let first = false
    let second = false
    act(() => {
      first = result.current.begin()
      second = result.current.begin()
    })
    expect(first).toBe(true)
    expect(second).toBe(true)
    expect(port.getSnapshot().busy).toBe(true)

    act(() => {
      result.current.abort()
    })
    expect(port.getSnapshot().busy).toBe(false)
  })
})
