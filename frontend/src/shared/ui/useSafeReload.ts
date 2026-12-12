import { useEffect, useRef, useState } from 'react'
import { getSessionContext } from '../api/sessionContext'
import { flushLocalWrites } from '../storage/localSessionBridge'
import type { SessionScope } from '../types/account'

const SAVE_TIMEOUT_MS = 10_000

type ReloadStatus = 'idle' | 'saving' | 'save-failed'

async function saveInTime(scope: SessionScope): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('local writes did not finish')), SAVE_TIMEOUT_MS)
  })
  try {
    await Promise.race([flushLocalWrites(scope), deadline])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Recarrega só depois de gravar o que está neste aparelho, como a atualização do
 * app. Sem sessão não há o que gravar, e recarrega na hora. Não usa provedor
 * nenhum, porque a tela de falha geral também depende dele.
 */
export function useSafeReload(reload: () => void): {
  status: ReloadStatus
  request: () => Promise<void>
} {
  const [status, setStatus] = useState<ReloadStatus>('idle')
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  async function request(): Promise<void> {
    const { scope } = getSessionContext()
    if (scope === null) {
      reload()
      return
    }
    setStatus('saving')
    try {
      await saveInTime(scope)
    } catch {
      setStatus('save-failed')
      return
    }
    // Quem já saiu desta tela não quer mais recarregar.
    if (mounted.current) reload()
  }

  return { status, request }
}
