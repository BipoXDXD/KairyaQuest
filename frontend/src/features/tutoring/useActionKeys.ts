import { useEffect, useMemo, useRef } from 'react'
import type { SessionScope } from '../../shared/types/account'
import { ActionDecisions } from './actionDecisions'

export interface ActionKeys {
  /** A chave da acao: a que ja existe ou uma nova, que fica ate `release`. */
  operationIdFor: (actionId: number) => string
  release: (actionId: number) => void
  /** A decisão em andamento de cada ação, que também sobrevive ao cartão. */
  decisions: ActionDecisions
}

/**
 * As chaves de confirmacao por acao, ACIMA dos cartoes.
 *
 * Mesma licao da pendencia 35 (Incremento A): a lista da conversa pode ser
 * recarregada ("Atualizar a conversa"), e a recarga remonta os cartoes. Uma
 * chave guardada no cartao morreria ali, e o reenvio de uma confirmacao com
 * resultado desconhecido sairia com chave nova.
 *
 * Sair da tela ou trocar de conta (`scope`) larga a fila da Kairya.
 */
export function useActionKeys(scope?: SessionScope): ActionKeys {
  const keys = useRef(new Map<number, string>())
  const registry = useMemo<ActionKeys>(
    () => ({
      decisions: new ActionDecisions(),
      operationIdFor: (actionId) => {
        let key = keys.current.get(actionId)
        if (key === undefined) {
          key = crypto.randomUUID()
          keys.current.set(actionId, key)
        }
        return key
      },
      release: (actionId) => {
        keys.current.delete(actionId)
      },
    }),
    [],
  )
  const { decisions } = registry
  const accountId = scope?.accountId
  const epoch = scope?.epoch
  useEffect(() => () => decisions.abandon(), [decisions, accountId, epoch])
  return registry
}
