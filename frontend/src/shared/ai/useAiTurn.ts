import { useCallback, useEffect, useRef, useState } from 'react'
import type { SessionScope } from '../types/account'
import { withAiTurn } from './aiQueue'
import { resultMayExist } from './unknownResult'
import { refreshAiQuota } from './useAiQuota'

/** A pessoa cancelou a espera pela vez. O pedido não chegou à Kairya. */
export class AiQueueLeftError extends Error {
  constructor() {
    super('A pessoa saiu da fila.')
    this.name = 'AiQueueLeftError'
  }
}

/**
 * Um pedido à Kairya por vez, com a espera na fila. `waiting` é quantos estão
 * na frente, ou `null` fora da espera. `cancel` só vale na espera: depois que o
 * pedido chega, ele já gastou a cota. Sair da tela ou trocar de conta larga a
 * fila. A cota é relida no fim de todo pedido.
 *
 * `operation` é o que torna a repetição segura (`operation_id` ou a própria
 * missão). `unknownOperation` é a última que terminou sem se saber o resultado:
 * reenviá-la pode só buscar a resposta pronta, e a cota zerada não a segura.
 */
export function useAiTurn(scope: SessionScope | undefined): {
  waiting: number | null
  unknownOperation: string | null
  run: <T>(operation: string, call: () => Promise<T>) => Promise<T>
  cancel: () => void
} {
  const [waiting, setWaiting] = useState<number | null>(null)
  const turn = useRef<AbortController | null>(null)
  const inQueue = useRef(false)
  const [unknownOperation, setUnknownOperation] = useState<string | null>(null)
  const unknown = useRef<string | null>(null)
  const accountId = scope?.accountId
  const epoch = scope?.epoch

  useEffect(() => () => turn.current?.abort(), [accountId, epoch])

  const run = useCallback(
    async <T>(operation: string, call: () => Promise<T>): Promise<T> => {
      const controller = new AbortController()
      turn.current = controller
      const settle = (mayExist: boolean) => {
        unknown.current = mayExist ? operation : null
        setUnknownOperation(unknown.current)
      }
      const leave = () => {
        inQueue.current = false
        setWaiting(null)
      }
      try {
        const result = await withAiTurn(
          () => {
            leave()
            return call()
          },
          {
            scope,
            signal: controller.signal,
            onWaiting: (ahead) => {
              inQueue.current = true
              setWaiting(ahead)
            },
          },
        )
        settle(false)
        return result
      } catch (error) {
        // Só entra na fila quem ouviu do servidor que não há resultado guardado.
        settle(
          !(error instanceof AiQueueLeftError) &&
            resultMayExist(error, unknown.current === operation),
        )
        throw error
      } finally {
        leave()
        refreshAiQuota()
      }
    },
    [scope],
  )
  const cancel = useCallback(() => {
    if (inQueue.current) turn.current!.abort(new AiQueueLeftError())
  }, [])
  return { waiting, unknownOperation, run, cancel }
}
