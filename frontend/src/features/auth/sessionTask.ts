import { useSyncExternalStore } from 'react'
import type { MessageKey } from '../../shared/i18n/catalog'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'

export type SessionTaskState<Result> =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'done'; result: Result }
  | { status: 'failed'; errorKey: MessageKey }

export interface SessionTask<Result> {
  /**
   * Executa a tarefa, uma por vez em cada sessão. Segura a atualização do app
   * até terminar; se ela já começou, não faz nada, e a tela explica a pausa.
   */
  start: (scope: SessionScope, activity: ActivityPort) => Promise<void>
  useTask: (sessionId: string) => SessionTaskState<Result>
}

const IDLE = { status: 'idle' } as const

/**
 * Uma tarefa da aba "Seus dados", fora da árvore do React.
 *
 * A aba desmonta quando o aluno troca de aba ou de área, e o pedido continua.
 * Se a guarda morasse nela, a volta mostraria o botão livre, e outro clique
 * gastaria mais uma das poucas tentativas por hora.
 */
export function createSessionTask<Result>(
  run: (scope: SessionScope) => Promise<Result>,
  errorKeyOf: (error: unknown) => MessageKey,
): SessionTask<Result> {
  // Só a sessão atual importa: a tarefa de outra nunca aparece para esta.
  let current: { sessionId: string; state: SessionTaskState<Result> } | null = null
  const listeners = new Set<() => void>()

  function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  function stateOf(sessionId: string): SessionTaskState<Result> {
    return current?.sessionId === sessionId ? current.state : IDLE
  }

  function publish(sessionId: string, state: SessionTaskState<Result>): void {
    current = { sessionId, state }
    for (const listener of listeners) listener()
  }

  async function settle(scope: SessionScope): Promise<SessionTaskState<Result>> {
    try {
      return { status: 'done', result: await run(scope) }
    } catch (error) {
      return { status: 'failed', errorKey: errorKeyOf(error) }
    }
  }

  async function start(scope: SessionScope, activity: ActivityPort): Promise<void> {
    const { sessionId } = scope
    if (stateOf(sessionId).status === 'running') return
    const release = activity.tryStart()
    if (release === null) return
    publish(sessionId, { status: 'running' })
    const outcome = await settle(scope)
    release()
    // Outra sessão pode ter começado a própria tarefa nesse meio-tempo.
    if (current?.sessionId === sessionId) publish(sessionId, outcome)
  }

  function useTask(sessionId: string): SessionTaskState<Result> {
    return useSyncExternalStore(subscribe, () => stateOf(sessionId))
  }

  return { start, useTask }
}
