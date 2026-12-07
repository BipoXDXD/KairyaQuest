import { useEffect } from 'react'

export interface WakeLockSentinelLike {
  release: () => Promise<void>
}

export interface WakeLockLike {
  request: (type: 'screen') => Promise<WakeLockSentinelLike>
}

/**
 * Mantém a tela acesa via Screen Wake Lock API enquanto `active` for verdadeiro,
 * liberando ao desativar ou desmontar e re-adquirindo ao voltar para aba visível.
 * Ignora silenciosamente ausência de suporte ou rejeições do navegador.
 */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const wakeLock = (navigator as { wakeLock?: WakeLockLike }).wakeLock
    if (typeof wakeLock?.request !== 'function') return

    let disposed = false
    let sentinel: WakeLockSentinelLike | null = null

    const releaseCurrent = () => {
      const current = sentinel
      sentinel = null
      if (current !== null) {
        void Promise.resolve(current.release()).catch(() => undefined)
      }
    }

    const acquire = () => {
      if (document.visibilityState === 'hidden') return
      void wakeLock
        .request('screen')
        .then((nextSentinel) => {
          if (disposed || document.visibilityState === 'hidden') {
            void Promise.resolve(nextSentinel.release()).catch(() => undefined)
            return
          }
          releaseCurrent()
          sentinel = nextSentinel
        })
        .catch(() => undefined)
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        acquire()
      } else {
        releaseCurrent()
      }
    }

    acquire()
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      releaseCurrent()
    }
  }, [active])
}
