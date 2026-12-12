import { useCallback, useState } from 'react'
import { useMissionMutationLifetime } from './missionDrafts'
import { MUTATION_TIMEOUT_MS, postJson } from '../../shared/api/client'
import { deadlineForDraft } from './rescheduleDraft'
import { decodeResponse } from '../../shared/api/decode'
import { mission as missionDecoder } from '../../shared/api/missionDecoders'
import type { Mission } from '../../shared/types/mission'
import { describeRescheduleFailure, type RescheduleFailure } from './rescheduleFailure'
import type { RescheduleDraft } from './types'
import type { CompletionRegistry } from './useCompletionRegistry'

/**
 * Os estados do Reagendar de UMA missao, como uniao discriminada (mesmo desenho
 * de `StartState`).
 *
 * `rescheduled` carrega a missao que a API devolveu, com o prazo novo e o
 * historico: e ela que a tela passa a mostrar.
 */
export type RescheduleState =
  | { status: 'idle' }
  | { status: 'submitting' }
  | { status: 'rescheduled'; mission: Mission }
  | { status: 'failed'; failure: RescheduleFailure }

export interface UseRescheduleMissionResult {
  state: RescheduleState
  /**
   * Envia o reagendamento do rascunho. Depois de uma falha, e tambem o "tentar de
   * novo". Um rascunho que nao pode ser enviado -- sem motivo, sem data ou com uma
   * hora que nao existe em Sao Paulo -- nao envia nada e nao muda o estado: a tela
   * ja o barra no botao. Com um envio em voo, nao faz nada.
   */
  reschedule: (draft: RescheduleDraft) => void
  /**
   * A missao do ultimo reagendamento que DEU CERTO, ou `null`. O `state`
   * descreve a tentativa corrente e deixa de ser `rescheduled` assim que um
   * segundo envio sai; sem isto, o cartao voltava ao prazo listado (e sumia
   * com o historico) durante o voo ou a falha do segundo reagendamento.
   */
  lastRescheduled: Mission | null
}

/**
 * Com scope, o registro hidrata antes de editar e prepara o corpo imutável
 * antes do POST. Retry retém a identidade original; somente confirmação
 * correspondente encerra a operação. O modo sem scope mantém o fluxo legado.
 */
/**
 * Reagenda o prazo da missao `missionId` pela API, de forma idempotente (F13).
 *
 * A hora que a pessoa escolhe e a civil de Sao Paulo (`datetime-local`); vira o
 * instante pelo `Intl` com `America/Sao_Paulo`, nunca por deslocamento fixo
 * (F21), e vai como UTC. Sem alterar a hora civil, conserva o ISO original,
 * incluindo segundos, fracao e offset.
 *
 * A chave (`operation_id`) mora no `registry`, por missao E por tipo, pelo mesmo
 * motivo do Iniciar, junto com o conteudo do ultimo envio feito com ela
 * (`rescheduleKeyFor`). A chave retida so vale para o MESMO conteudo (F13): se o
 * rascunho mudou desde o ultimo envio, o registro troca a chave ANTES do POST, e
 * o pedido nao cai num `operacao_reutilizada` evitavel -- tambem depois de uma
 * remontagem do cartao, porque o registro sobrevive a ela (pendencia 112). Quando
 * a chave sai, este hook decide pelo resultado:
 *
 * - **falha que se repete com a mesma chave** (`action: 'retry'`): a chave
 *   FICA; nao se sabe se o prazo mudou;
 * - **sucesso e qualquer outra falha** (`edit`, `refresh`,
 *   `retry-with-new-operation`): a chave SAI. Em `edit` o servidor leu e recusou
 *   o pedido, nada foi gravado, e a correcao da pessoa e outro conteudo -- com a
 *   mesma chave seria `operacao_reutilizada`.
 *
 * So o sucesso apaga o reagendamento aberto do registro (o disclosure fecha com o
 * prazo novo); qualquer falha o deixa, como o rascunho da evidencia.
 *
 * O POST tem prazo (`MUTATION_TIMEOUT_MS`), com o mesmo efeito do Iniciar: falha
 * `retry`, chave mantida, botao de volta.
 *
 * O hook tambem avisa o registro de que um POST saiu e terminou.
 */
export function useRescheduleMission(
  missionId: number,
  registry: CompletionRegistry,
): UseRescheduleMissionResult {
  const lifetime = useMissionMutationLifetime(registry.context, registry.persistence)
  const [result, setResult] = useState<{ owner: typeof lifetime; state: RescheduleState }>({
    owner: lifetime,
    state: { status: 'idle' },
  })
  const state: RescheduleState = result.owner === lifetime ? result.state : { status: 'idle' }
  const setState = useCallback(
    (next: RescheduleState) => {
      if (lifetime.mounted && registry.isCurrent()) setResult({ owner: lifetime, state: next })
    },
    [lifetime, registry],
  )
  const [lastResult, setLastResult] = useState<{ owner: typeof lifetime; mission: Mission } | null>(
    null,
  )
  const lastRescheduled = lastResult?.owner === lifetime ? lastResult.mission : null
  const setLastRescheduled = useCallback(
    (mission: Mission) => setLastResult({ owner: lifetime, mission }),
    [lifetime],
  )
  // A trava síncrona da montagem impede dois cliques no mesmo tick.

  const reschedule = useCallback(
    (draft: RescheduleDraft) => {
      if (draft.reason === null) {
        return
      }
      const newDeadline = deadlineForDraft(draft)
      if (newDeadline === null || lifetime.inFlight) {
        return
      }
      if (!lifetime.mounted || !registry.isCurrent()) return
      if (registry.persistence !== undefined) {
        if (!registry.persistence.ready) return
        lifetime.start()
        setState({ status: 'submitting' })
        registry.started()
        void registry.persistence
          .run<Mission>(
            missionId,
            'reschedule',
            { new_deadline: newDeadline, reason: draft.reason },
            async (body, scope) =>
              decodeResponse(
                missionDecoder,
                await postJson(`/missions/${String(missionId)}/reschedule`, body, {
                  timeoutMs: MUTATION_TIMEOUT_MS,
                  scope,
                }),
              ),
            (mission) => {
              setState({ status: 'rescheduled', mission })
              if (lifetime.mounted && registry.isCurrent()) setLastRescheduled(mission)
            },
            (error) => {
              const failure = describeRescheduleFailure(error)
              setState({ status: 'failed', failure })
              return failure.action !== 'retry'
            },
            registry.notifyDrafts,
          )
          .finally(() => {
            registry.settled()
            lifetime.finish()
            registry.notifyDrafts()
          })
        return
      }
      // Primeiro, e antes de qualquer mudanca de estado (ver `useStartMission`).
      const operationId = registry.rescheduleKeyFor(missionId, draft)
      lifetime.start()
      setState({ status: 'submitting' })
      registry.started()

      postJson(
        `/missions/${String(missionId)}/reschedule`,
        {
          operation_id: operationId,
          new_deadline: newDeadline,
          reason: draft.reason,
        },
        { timeoutMs: MUTATION_TIMEOUT_MS, scope: registry.scope },
      )
        .then((response) => decodeResponse(missionDecoder, response))
        .then((mission) => {
          if (!lifetime.mounted || !registry.isCurrent()) return
          registry.releaseActionKey(missionId, 'reschedule')
          registry.discardRescheduleDraft(missionId)
          setState({ status: 'rescheduled', mission })
          setLastRescheduled(mission)
        })
        .catch((error: unknown) => {
          if (!lifetime.mounted || !registry.isCurrent()) return
          const failure = describeRescheduleFailure(error)
          if (failure.action !== 'retry') {
            registry.releaseActionKey(missionId, 'reschedule')
          }
          setState({ status: 'failed', failure })
        })
        .finally(() => {
          lifetime.finish()
          registry.settled()
        })
    },
    [missionId, registry, lifetime, setState, setLastRescheduled],
  )

  return { state, reschedule, lastRescheduled }
}
