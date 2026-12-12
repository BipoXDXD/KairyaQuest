import { useEffect } from 'react'
import type { SessionScope } from '../../shared/types/account'
import { queueDeviceOperation } from './deviceQueue'
import { syncThisDevice } from './reminderDevice'

/**
 * Confere o lembrete deste aparelho ao abrir o app e ao voltar à aba, que pode
 * ficar aberta por dias. Só a primeira vez do dia chama a API. Monte só com a sessão
 * confirmada pela API: é ela que diz de quem este navegador é agora.
 */
export function ReminderDeviceSync({ scope }: { scope: SessionScope }) {
  useEffect(() => {
    let mounted = true
    const sync = () =>
      void queueDeviceOperation(async () => {
        // O `StrictMode` desmonta antes de a fila andar, e só a segunda montagem trabalha.
        if (mounted) await syncThisDevice(scope)
      }).catch(() => undefined) // Sem rede ou com o servidor fora, a próxima volta tenta de novo.
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') sync()
    }
    sync()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      mounted = false
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [scope])
  return null
}
