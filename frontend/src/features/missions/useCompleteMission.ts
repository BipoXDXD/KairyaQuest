import { useCallback, useState } from 'react'
import { useMissionMutationLifetime } from './missionDrafts'
import { MUTATION_TIMEOUT_MS, postJson } from '../../shared/api/client'
import { decodeResponse } from '../../shared/api/decode'
import { missionCompletion } from '../../shared/api/missionDecoders'
import type { Mission } from '../../shared/types/mission'
import type { MissionCompletion, Reward } from '../../shared/types/reward'
import { describeCompletionFailure, type CompletionFailure } from './completionFailure'
import { describeEvidence } from './evidenceLimit'
import type { EvidenceDraft } from './types'
import type { CompletionRegistry } from './useCompletionRegistry'

/** O que a conclusao entrega a quem reage a ela: a missao (sem `reward`) e a recompensa. */
export interface CompletionOutcome {
  mission: Mission
  reward: Reward | null | undefined
}

/**
 * Os estados da conclusao de UMA missao, como uniao discriminada.
 *
 * `completed` carrega a missao que a API devolveu, e nao so um "deu certo": e
 * ela que a tela passa a mostrar, com o estado e o `completed_at` do servidor.
 * O `reward` vem A PARTE, e nao dentro de `mission`: e o `RewardAnnouncement`
 * quem le, e a missao guardada aqui NAO leva a chave `reward` (D16) -- ela e
 * um `Mission` de verdade, e nao o `MissionCompletion` cru da resposta.
 * `reward` pode faltar ou vir `null` (deploy defasado ou contrato violado,
 * ver `MissionCompletion`): a conclusao vale do mesmo jeito, so nao ha
 * anuncio.
 * `failed` carrega a traducao da falha -- mensagem e acao --, e nao o erro cru.
 */
export type CompletionState =
  | { status: 'idle' }
  | { status: 'submitting' }
  | { status: 'completed'; mission: Mission; reward: Reward | null | undefined }
  | { status: 'failed'; failure: CompletionFailure }

export interface UseCompleteMissionResult {
  state: CompletionState
  /**
   * Envia a conclusao, com evidencia se houver rascunho. Depois de uma falha,
   * e tambem o "tentar de novo". Um rascunho que nao pode ser enviado (texto
   * vazio, link ruim) nao envia nada: a tela ja o barra no botao, e mandar a
   * conclusao SEM a evidencia que a pessoa quis dar seria trocar a entrega.
   */
  complete: (evidence?: EvidenceDraft) => void
}

/**
 * Com scope, o registro hidrata antes de editar e prepara o corpo imutável
 * antes do POST. Retry retém a identidade original; somente confirmação
 * correspondente encerra a operação. O modo sem scope mantém o fluxo legado.
 */
/**
 * Conclui a missao `missionId` pela API, de forma idempotente.
 *
 * O `operation_id` nasce no PRIMEIRO envio e e mantido entre as tentativas: e
 * o que torna seguro repetir depois de uma falha de rede (README §7). Uma
 * chave nova a cada clique transformaria o reenvio numa conclusao nova -- a
 * segunda receberia `transicao_ilegal`, e a tela diria "ja estava concluida"
 * sobre uma conclusao que ela mesma acabou de fazer.
 *
 * A chave NAO mora aqui: mora no `registry`, que o quadro mantem acima dos
 * cartoes. Este hook e instanciado por cartao, e o "Atualizar o quadro"
 * remonta os cartoes; guardada aqui, a chave de uma tentativa com resultado
 * desconhecido morria na remontagem (pendencia 35 do HANDOFF). Por isso o
 * registro e argumento: o dono da chave e a missao, e a missao sobrevive ao
 * cartao.
 *
 * Quando a chave sai do registro, este hook decide pelo resultado:
 *
 * - **falha que se repete com a mesma chave** (`action: 'retry'` -- rede,
 *   5xx, `code` desconhecido): a chave FICA, e o registro marca o retry
 *   pendente (a tela trava a edicao da evidencia). Nao se sabe se o servidor
 *   concluiu, e so a mesma chave torna o reenvio seguro;
 * - **422** (evidencia recusada): a chave SAI. O servidor leu o pedido e
 *   recusou, nada foi gravado, e repetir daria o mesmo 422;
 * - **`operacao_reutilizada`**: a chave sai, e o proximo envio gera outra. Com
 *   ela, toda tentativa seria recusada, e trocar e seguro porque a missao nao
 *   foi concluida por ela;
 * - **sucesso, `transicao_ilegal`, `missao_nao_encontrada`,
 *   `missao_expirada`**: a chave sai, porque nao tem mais uso. Mante-la so
 *   faria o registro crescer.
 *
 * A chave e o rascunho saem por caminhos diferentes: so o SUCESSO apaga o
 * rascunho da evidencia (a entrega foi feita). Qualquer falha o deixa, para a
 * pessoa nao perder o que escreveu (E17).
 *
 * O hook tambem avisa o registro de que um POST saiu e terminou: e isso que
 * faz o "Atualizar o quadro" esperar a conclusao em andamento.
 *
 * O POST tem prazo (`MUTATION_TIMEOUT_MS`): um pedido que o navegador manteve
 * aberto sem resposta vira falha `retry` -- resultado desconhecido, chave e
 * rascunho mantidos --, o cartao volta a oferecer o Concluir em vez de ficar
 * em "Concluindo..." para sempre, e a recarga que esperava o voo acontece.
 *
 * Quem precisa reagir ao sucesso -- a secao do ciclo atualiza a sequencia --
 * passa `onCompleted`, que recebe a missao e a recompensa; o quadro de avulsas
 * nao passa nada.
 */
export function useCompleteMission(
  missionId: number,
  registry: CompletionRegistry,
  onCompleted?: (outcome: CompletionOutcome) => void,
): UseCompleteMissionResult {
  const lifetime = useMissionMutationLifetime(registry.context, registry.persistence)
  const [result, setResult] = useState<{ owner: typeof lifetime; state: CompletionState }>({
    owner: lifetime,
    state: { status: 'idle' },
  })
  const state: CompletionState = result.owner === lifetime ? result.state : { status: 'idle' }
  const setState = useCallback(
    (next: CompletionState) => {
      if (lifetime.mounted && registry.isCurrent()) setResult({ owner: lifetime, state: next })
    },
    [lifetime, registry],
  )

  const complete = useCallback(
    (evidence?: EvidenceDraft) => {
      if (lifetime.inFlight) return
      const retained = registry.persistence?.operationFor(missionId, 'complete')
      const described =
        evidence === undefined || retained !== undefined ? undefined : describeEvidence(evidence)
      if (described !== undefined && described.body === null) {
        return
      }

      if (!lifetime.mounted || !registry.isCurrent()) return
      if (registry.persistence !== undefined) {
        if (!registry.persistence.ready) return
        lifetime.start()
        setState({ status: 'submitting' })
        registry.started()
        void registry.persistence
          .run<MissionCompletion>(
            missionId,
            'complete',
            described === undefined ? {} : { evidence: described.body },
            async (body, scope) =>
              decodeResponse(
                missionCompletion,
                await postJson(`/missions/${String(missionId)}/complete`, body, {
                  timeoutMs: MUTATION_TIMEOUT_MS,
                  scope,
                }),
              ),
            (completion) => {
              if (!lifetime.mounted || !registry.isCurrent()) return
              const { reward, ...mission } = completion
              setState({ status: 'completed', mission, reward })
              try {
                onCompleted?.({ mission, reward })
              } catch {
                console.error('onCompleted lançou após a conclusão.')
              }
            },
            (error) => {
              const failure = describeCompletionFailure(error)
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

      // Primeiro, e antes de qualquer mudanca de estado: se `operationIdFor`
      // lancar (crypto.randomUUID pode lancar em contexto inseguro), nada muda
      // -- nem o cartao vai para "Concluindo...", nem o registro conta um voo
      // que nunca vai settle. Com a ordem inversa, uma excecao aqui deixaria o
      // contador do registro preso em 1 para sempre.
      const operationId = registry.operationIdFor(missionId)
      lifetime.start()
      setState({ status: 'submitting' })
      // Antes do POST, no mesmo tick: uma recarga pedida logo depois do clique
      // ja encontra esta conclusao em voo.
      registry.started()

      postJson(
        `/missions/${String(missionId)}/complete`,
        {
          operation_id: operationId,
          ...(described === undefined ? {} : { evidence: described.body }),
        },
        { timeoutMs: MUTATION_TIMEOUT_MS, scope: registry.scope },
      )
        .then((response) => decodeResponse(missionCompletion, response))
        .then((completion) => {
          if (!lifetime.mounted || !registry.isCurrent()) return
          // So o sucesso apaga o rascunho: a entrega foi feita. O reagendamento
          // aberto vai junto -- missao concluida nao se reagenda.
          registry.release(missionId)
          registry.discardDraft(missionId)
          registry.discardRescheduleDraft(missionId)
          const { reward, ...mission } = completion
          setState({ status: 'completed', mission, reward })
          // A conclusao ja esta gravada no servidor e no estado: um callback do
          // chamador que lance nao pode cair no `.catch` abaixo e virar
          // "falhou". Fica registrado, sem mexer no estado.
          try {
            onCompleted?.({ mission, reward })
          } catch (error) {
            console.error('onCompleted lancou depois da conclusao:', error)
          }
        })
        .catch((error: unknown) => {
          if (!lifetime.mounted || !registry.isCurrent()) return
          const failure = describeCompletionFailure(error)
          if (failure.action === 'retry') {
            registry.markRetryPending(missionId)
          } else {
            registry.release(missionId)
          }
          setState({ status: 'failed', failure })
        })
        .finally(() => {
          // Por ultimo, depois do estado final: se havia recarga esperando, ela
          // acontece aqui, e o cartao que ela remonta ja nao tem nada em voo.
          try {
            registry.settled()
          } finally {
            lifetime.finish()
          }
        })
    },
    [missionId, registry, onCompleted, lifetime, setState],
  )

  return { state, complete }
}
