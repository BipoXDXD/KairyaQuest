import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { EVALUATION_TIMEOUT_MS, MUTATION_TIMEOUT_MS, postJson } from '../../shared/api/client'
import { getSessionContext } from '../../shared/api/sessionContext'
import type { DecisionState } from './actionDecisions'
import { describeActionFailure, recordedErrorCode } from './actionFailure'
import { readConfirm, readReject } from './responses'
import type { ActionRead, ConfirmRead } from './types'
import type { ActionKeys } from './useActionKeys'

export type { DecisionState } from './actionDecisions'

/**
 * Confirma ou recusa UMA proposta.
 *
 * O clique vai direto ao backend, sem passar pelo modelo (decisao D2 da spec):
 * o "sim" e deterministico. A chave segue o Concluir do Incremento A: nasce no
 * primeiro clique, FICA depois de falha que se repete (rede, 5xx, sem code),
 * e SAI no sucesso e em toda falha que nao se repete com ela.
 *
 * `prazo_expirado`, `reagendamento_invalido` e os limites da avulsa
 * (`estimativa_fora_do_limite`, `prazo_fora_do_limite`): o backend GRAVOU a
 * acao como `falhou` com aquele code antes do 422/409 (spec do 1b, "Confirmar
 * e recusar"; F17 do F; pendencia 26). A tela espelha isso sem outra ida a
 * rede (`recordedErrorCode`).
 *
 * Os dois POSTs tem prazo (`MUTATION_TIMEOUT_MS`): um pedido pendurado vira falha
 * `retry`, e a chave da confirmacao FICA -- a confirmacao pode ter executado no
 * servidor, e so a mesma chave torna o reenvio seguro.
 *
 * `missionCreated` e chamado em toda confirmacao bem-sucedida, de qualquer
 * `kind`: significa "o quadro mudou" (F22). O nome ficou para nao mexer em
 * testes que nao mudam de comportamento.
 *
 * Só `request_reward_evaluation` usa a Kairya na confirmação: ela espera a vez na
 * fila (`waiting`), com a mesma chave em cada repetição, e tem o prazo da
 * avaliação. As outras confirmações seguem diretas.
 *
 * O andamento mora em `keys.decisions`, acima do cartão: fechar a folha do
 * celular no meio da espera não larga a fila, e reabrir mostra onde ela está.
 *
 * A guarda sincrona e compartilhada por confirmar/recusar nesta instancia:
 * enquanto a cadeia nao terminou, outro callback (mesmo tick) nao envia.
 * O `disabled` continua sendo feedback na tela; chaves/backend protegem
 * instancias distintas e remontagens.
 */
export function useDecideAction(
  action: ActionRead,
  keys: ActionKeys,
  on: { changed: (action: ActionRead) => void; missionCreated: () => void },
): {
  state: DecisionState
  confirm: () => void
  reject: () => void
  confirmResult: ConfirmRead | null
  /** Quantos estão na frente na fila da Kairya, ou `null` fora da espera. */
  waiting: number | null
  cancelWaiting: () => void
} {
  const { decisions } = keys
  const { state, confirmResult, waiting } = useSyncExternalStore(decisions.subscribe, () =>
    decisions.get(action.id),
  )
  const { changed, missionCreated } = on
  useEffect(() => () => decisions.leave(action.id), [decisions, action.id])

  const confirm = useCallback(() => {
    if (decisions.isInFlight(action.id)) return
    // Se gerar a chave lancar, estado e guarda continuam livres.
    const operationId = keys.operationIdFor(action.id)
    decisions.begin(action.id)
    decisions.update(action.id, { state: { status: 'confirming' } })
    const usesAi = action.kind === 'request_reward_evaluation'
    const send = () =>
      postJson(
        `/tutoring/actions/${String(action.id)}/confirm`,
        { operation_id: operationId },
        { timeoutMs: usesAi ? EVALUATION_TIMEOUT_MS : MUTATION_TIMEOUT_MS },
      ).then(readConfirm)
    const confirmation = usesAi
      ? decisions.runAiTurn(action.id, getSessionContext().scope ?? undefined, send)
      : send()
    confirmation
      .then((result) => {
        keys.release(action.id)
        decisions.update(action.id, { state: { status: 'idle' }, confirmResult: result })
        changed(result.action)
        missionCreated()
      })
      .catch((error: unknown) => {
        const failure = describeActionFailure(error, 'confirm', action.kind)
        if (failure.action !== 'retry') {
          keys.release(action.id)
        }
        const recorded = recordedErrorCode(error)
        if (recorded !== null) {
          changed({ ...action, state: 'falhou', error_code: recorded })
        }
        decisions.update(action.id, {
          state: { status: 'failed', failure, attempted: 'confirm' },
        })
      })
      .finally(() => {
        decisions.end(action.id)
      })
  }, [action, keys, decisions, changed, missionCreated])

  const reject = useCallback(() => {
    if (decisions.isInFlight(action.id)) return
    decisions.begin(action.id)
    decisions.update(action.id, { state: { status: 'rejecting' } })
    postJson(
      `/tutoring/actions/${String(action.id)}/reject`,
      {},
      { timeoutMs: MUTATION_TIMEOUT_MS },
    )
      .then(readReject)
      .then((result) => {
        decisions.update(action.id, { state: { status: 'idle' } })
        changed(result.action)
      })
      .catch((error: unknown) => {
        decisions.update(action.id, {
          state: {
            status: 'failed',
            failure: describeActionFailure(error, 'reject', action.kind),
            attempted: 'reject',
          },
        })
      })
      .finally(() => {
        decisions.end(action.id)
      })
  }, [action, decisions, changed])

  const cancelWaiting = useCallback(
    () => decisions.cancelWaiting(action.id),
    [decisions, action.id],
  )

  return { state, confirm, reject, confirmResult, waiting, cancelWaiting }
}
