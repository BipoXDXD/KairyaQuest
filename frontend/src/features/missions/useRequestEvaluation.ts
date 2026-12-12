import { useCallback, useRef, useState } from 'react'
import { useAiTurn } from '../../shared/ai'
import { object, decodeResponse, nullable } from '../../shared/api/decode'
import { evaluationSummary, optional, reward } from '../../shared/ai/evaluation'
import { EVALUATION_TIMEOUT_MS, postJson } from '../../shared/api/client'
import type { SessionScope } from '../../shared/types/account'
import { describeEvaluationFailure, type EvaluationFailure } from './evaluationFailure'
import type { EvaluationResult } from './types'

const evaluationResult = object<EvaluationResult>({
  evaluation: evaluationSummary,
  reward: optional(nullable(reward)),
})

/** Os estados do pedido de avaliacao de UMA missao, como uniao discriminada. */
export type EvaluationRequestState =
  | { status: 'idle' }
  | { status: 'requesting' }
  | { status: 'done'; result: EvaluationResult }
  | { status: 'failed'; failure: EvaluationFailure }

export interface UseRequestEvaluationResult {
  state: EvaluationRequestState
  /** Pede a avaliacao. Depois de uma falha, e tambem o "tentar de novo". */
  request: () => void
  /** Quantos estão na frente na fila da Kairya, ou `null` fora da espera. */
  waiting: number | null
  /** O último pedido terminou sem se saber se o servidor tem o veredito. */
  resultUnknown: boolean
  /** Sai da fila. A entrega continua guardada. */
  cancelWaiting: () => void
}

/**
 * Pede a avaliacao da Kairya para a missao `missionId`.
 *
 * A guarda de voo mora AQUI, num `useRef`, alem do `disabled` do botao: o
 * `state` so muda no proximo render, e dois cliques no mesmo tick leriam
 * ambos `idle`. Um POST duplicado gastaria uma chamada do modelo a toa (o
 * bonus, esse, nunca e concedido duas vezes: o backend e idempotente).
 *
 * O POST tem prazo proprio (`EVALUATION_TIMEOUT_MS`, derivado do corte do
 * orfao no backend): uma avaliacao que nenhuma camada responde vira falha
 * `retry`, em vez de prender o botao em "avaliando" para sempre.
 *
 * `onRewarded` so e chamado quando a resposta traz `reward` (nem ausente, nem
 * `null`) -- o quadro
 * recarrega o XP; sem bonus, nada mudou de tela. `onResult` e chamado em todo
 * sucesso, com ou sem bonus (a Kairya reage ao veredito); falha nao o chama.
 */
export function useRequestEvaluation(
  missionId: number,
  onRewarded?: () => void,
  onResult?: (result: EvaluationResult) => void,
  scope?: SessionScope,
): UseRequestEvaluationResult {
  const [state, setState] = useState<EvaluationRequestState>({ status: 'idle' })
  const inFlight = useRef(false)
  const { waiting, unknownOperation, run, cancel } = useAiTurn(scope)

  const request = useCallback(() => {
    if (inFlight.current) {
      return
    }
    inFlight.current = true
    setState({ status: 'requesting' })

    // O prazo é de cada POST: a espera na fila não o consome.
    const path = `/missions/${String(missionId)}/evaluation`
    run(path, () =>
      postJson(path, {}, { timeoutMs: EVALUATION_TIMEOUT_MS }).then((value) =>
        decodeResponse(evaluationResult, value),
      ),
    )
      .then((result) => {
        setState({ status: 'done', result })
        try {
          onResult?.(result)
        } catch (error) {
          console.error('onResult lancou depois da avaliacao:', error)
        }
        if (result.reward != null) {
          // O estado de sucesso ja esta gravado, e o bonus ja foi concedido no
          // servidor: um callback do chamador que lance nao pode cair no
          // `.catch` abaixo e virar "falhou". Fica registrado, sem mexer no estado.
          try {
            onRewarded?.()
          } catch (error) {
            console.error('onRewarded lancou depois do bonus concedido:', error)
          }
        }
      })
      .catch((error: unknown) => {
        setState({ status: 'failed', failure: describeEvaluationFailure(error) })
      })
      .finally(() => {
        inFlight.current = false
      })
  }, [missionId, onRewarded, onResult, run])

  return {
    state,
    request,
    waiting,
    resultUnknown: unknownOperation !== null,
    cancelWaiting: cancel,
  }
}
