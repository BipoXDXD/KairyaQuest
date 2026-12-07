import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useWakeLock, type WakeLockSentinelLike } from './useWakeLock'

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  })
}

function stubWakeLock(requestImpl: () => Promise<WakeLockSentinelLike>) {
  const request = vi.fn(requestImpl)
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: { request },
  })
  return request
}

function removeWakeLock() {
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: undefined,
  })
}

afterEach(() => {
  setVisibility('visible')
  removeWakeLock()
  vi.restoreAllMocks()
})

describe('useWakeLock', () => {
  it('nao falha quando navegador nao suporta wakeLock ou active e false', () => {
    removeWakeLock()
    const { rerender, unmount } = renderHook(({ active }) => useWakeLock(active), {
      initialProps: { active: false },
    })
    rerender({ active: true })
    unmount()
  })

  it('adquire screen wake lock quando ativo, libera ao desativar e ao desmontar', async () => {
    const release = vi.fn().mockResolvedValue(undefined)
    const request = stubWakeLock(async () => ({ release }))

    const { rerender, unmount } = renderHook(({ active }) => useWakeLock(active), {
      initialProps: { active: true },
    })
    expect(request).toHaveBeenCalledWith('screen')
    await act(async () => {
      await Promise.resolve()
    })

    rerender({ active: false })
    expect(release).toHaveBeenCalledTimes(1)

    rerender({ active: true })
    await act(async () => {
      await Promise.resolve()
    })
    unmount()
    expect(release).toHaveBeenCalledTimes(2)
  })

  it('reage a visibilitychange liberando ao ocultar e re-adquirindo ao voltar visivel', async () => {
    const releaseA = vi.fn().mockRejectedValue(new Error('already released'))
    const releaseB = vi.fn().mockResolvedValue(undefined)
    let call = 0
    const request = stubWakeLock(async () => {
      call += 1
      return { release: call === 1 ? releaseA : releaseB }
    })

    setVisibility('hidden')
    const { unmount } = renderHook(() => useWakeLock(true))
    expect(request).not.toHaveBeenCalled()

    act(() => {
      setVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(request).toHaveBeenCalledTimes(1)
    await act(async () => {
      await Promise.resolve()
    })

    act(() => {
      setVisibility('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(releaseA).toHaveBeenCalledTimes(1)

    act(() => {
      setVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(request).toHaveBeenCalledTimes(2)
    await act(async () => {
      await Promise.resolve()
    })
    unmount()
    expect(releaseB).toHaveBeenCalledTimes(1)
  })

  it('libera sentinel tardio se desmontar ou ocultar enquanto request estava pendente e ignora rejeicao', async () => {
    const lateRelease = vi.fn().mockRejectedValue(new Error('release failed'))
    let resolvePending!: (s: WakeLockSentinelLike) => void
    const request = stubWakeLock(
      () =>
        new Promise<WakeLockSentinelLike>((resolve) => {
          resolvePending = resolve
        }),
    )

    const { unmount } = renderHook(() => useWakeLock(true))
    expect(request).toHaveBeenCalledTimes(1)
    unmount()

    await act(async () => {
      resolvePending({ release: lateRelease })
      await Promise.resolve()
    })
    expect(lateRelease).toHaveBeenCalledTimes(1)

    // Ocultar enquanto request esta em voo libera imediatamente ao resolver
    const hiddenRelease = vi.fn().mockResolvedValue(undefined)
    let resolveHidden!: (s: WakeLockSentinelLike) => void
    stubWakeLock(
      () =>
        new Promise<WakeLockSentinelLike>((resolve) => {
          resolveHidden = resolve
        }),
    )
    const hookHidden = renderHook(() => useWakeLock(true))
    setVisibility('hidden')
    await act(async () => {
      resolveHidden({ release: hiddenRelease })
      await Promise.resolve()
    })
    expect(hiddenRelease).toHaveBeenCalledTimes(1)
    hookHidden.unmount()

    // Rejeicao de request('screen') (ex: NotAllowedError) e ignorada sem erro nao tratado
    setVisibility('visible')
    stubWakeLock(() => Promise.reject(new DOMException('denied', 'NotAllowedError')))
    const hookRejected = renderHook(() => useWakeLock(true))
    await act(async () => {
      await Promise.resolve()
    })
    hookRejected.unmount()
  })
})
