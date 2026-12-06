import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  getSessionContext,
  assertSessionContext,
  type SessionContext,
} from '../../shared/api/sessionContext'
import { LocalStorageError, type LocalStorageErrorCode } from '../../shared/storage/types'
import type { SessionScope } from '../../shared/types/account'
import { MissionDraftSession } from './missionDrafts'
import { sameDraft } from './rescheduleDraft'
import type { EvidenceDraft, OpenReschedule, RescheduleDraft } from './types'

/**
 * O rascunho vazio, um objeto so para todas as missoes: por isso congelado,
 * no tipo (`Readonly`) e em tempo de execucao (`Object.freeze`). Quem o
 * mutasse contaminaria o rascunho "vazio" de todas as outras.
 */
const EMPTY_DRAFT: Readonly<EvidenceDraft> = Object.freeze({ text: '', link: '' })

class RegistryMemory {
  readonly context: SessionContext
  readonly session: MissionDraftSession | undefined
  constructor(context: SessionContext, session: MissionDraftSession | undefined) {
    this.context = context
    this.session = session
  }
  readonly operationIds = { current: new Map<number, string>() }
  readonly actionKeys = { current: new Map<string, string>() }
  readonly drafts = { current: new Map<number, EvidenceDraft>() }
  readonly sentReschedules = { current: new Map<number, RescheduleDraft>() }
  readonly openReschedules = { current: new Map<number, OpenReschedule>() }
  readonly retryPending = { current: new Set<number>() }
  readonly completedPending = { current: new Set<number>() }
  readonly inFlight = { current: 0 }
  readonly reloadPending = { current: false }
  waiting = false
  startFlight(): void {
    this.inFlight.current += 1
  }
  settleFlight(): void {
    this.inFlight.current -= 1
  }
  setReloadPending(value: boolean): void {
    this.reloadPending.current = value
  }
  setWaiting(value: boolean): void {
    this.waiting = value
  }
}

/**
 * As operacoes de escrita da missao que, alem do Concluir, tem chave no
 * registro (incremento F). O Concluir segue por `operationIdFor`/`release`.
 */
export type MissionAction = 'start' | 'reschedule'

/**
 * O que cada conclusao de missao usa do quadro: a chave, o rascunho da
 * evidencia, a marca de retry pendente e o aviso de voo.
 *
 * E uma interface, e nao o `Map` cru, de proposito: quem conclui so pede a
 * chave, a devolve, guarda ou apaga o rascunho, marca o retry pendente ou avisa
 * que um pedido saiu e terminou. A regra de quando a chave nasce fica num
 * lugar so.
 */
export interface CompletionRegistry {
  readonly scope: SessionScope | undefined
  readonly context: SessionContext
  readonly persistence: MissionDraftSession | undefined
  notifyDrafts: () => void
  isCurrent: () => boolean
  /**
   * A chave (`operation_id`) da missao: a que ja existe no registro ou, se nao
   * houver, uma nova, que passa a ser dela ate `release`.
   */
  operationIdFor: (missionId: number) => string
  /**
   * A chave (`operation_id`) da acao `action` da missao: a que ja existe ou uma
   * nova, que passa a ser dela ate `releaseActionKey`. Uma chave por missao E por
   * tipo de operacao (F20): a UNIQUE do banco e sobre a chave sozinha, e a do
   * Concluir gasta num Iniciar faria o Concluir falhar com `operacao_reutilizada`.
   */
  actionKeyFor: (missionId: number, action: MissionAction) => string
  /** Consulta a chave existente sem criar UUID nem modificar o registro. */
  hasActionKey: (missionId: number, action: MissionAction) => boolean
  /**
   * Tira a chave da acao da missao: o proximo pedido dela gera outra. No
   * Reagendar, o ultimo envio sai junto: ele so existe para dizer com que
   * conteudo a chave retida foi usada.
   */
  releaseActionKey: (missionId: number, action: MissionAction) => void
  /**
   * A chave do Reagendar para enviar `draft`. A retida so vale para o MESMO
   * conteudo (F13: mesma chave com outro conteudo e `409 operacao_reutilizada`):
   * com o mesmo rascunho do ultimo envio, devolve-a; com outro, ou sem envio
   * registrado, gera outra ANTES do envio. Registra `draft` como o ultimo envio.
   * Se a chave nova nao puder nascer, lanca sem mudar nada.
   */
  rescheduleKeyFor: (missionId: number, draft: RescheduleDraft) => string
  /**
   * O rascunho do ultimo envio do Reagendar enquanto a chave dele existe, ou
   * `null`. E a fonte unica do "ultimo enviado": a tela compara com ele para
   * oferecer "Tentar de novo", e ele sobrevive a remontagem como a chave.
   */
  sentRescheduleFor: (missionId: number) => RescheduleDraft | null
  /** O reagendamento aberto da missao, ou `null` se nenhum. */
  rescheduleDraftFor: (missionId: number) => OpenReschedule | null
  /** Guarda o reagendamento aberto da missao. */
  saveRescheduleDraft: (missionId: number, open: OpenReschedule) => void
  /**
   * Descarta o rascunho por gesto explícito. No modo privado, fechar o
   * disclosure e receber outro prazo não chamam este método.
   */
  discardRescheduleDraft: (missionId: number) => void
  /**
   * O rascunho da evidencia da missao, ou o vazio. Mora aqui, e nao no
   * formulario, pelo mesmo motivo da chave: o reload remonta os cartoes.
   */
  draftFor: (missionId: number) => Readonly<EvidenceDraft>
  /** Guarda o rascunho da evidencia da missao. */
  saveDraft: (missionId: number, draft: EvidenceDraft) => void
  /**
   * Tira SO a chave da missao do registro: o proximo pedido gera outra. O
   * rascunho fica -- uma falha sem retry tambem libera a chave, e o rascunho
   * nunca se perde numa falha (E17, README §7).
   */
  release: (missionId: number) => void
  /**
   * Apaga o rascunho da missao: o formulario recomeca vazio. So o sucesso da
   * conclusao chama isto.
   */
  discardDraft: (missionId: number) => void
  /**
   * A ultima falha da missao deixou a chave RETIDA (`recovery: 'retry'`): a
   * entrega anterior pode ter chegado, e so a mesma chave, com o mesmo
   * rascunho, torna o reenvio seguro. Mora aqui, e nao no cartao, porque o
   * reload remonta os cartoes e a chave retida sobrevive a ele.
   */
  isRetryPending: (missionId: number) => boolean
  /** Marca a missao como em retry pendente. `release` desmarca. */
  markRetryPending: (missionId: number) => void
  /**
   * IDs explicitamente concluidas numa leitura atual bem-sucedida. O
   * reagendamento aberto delas sai na hora; a chave do Concluir, quando nao
   * houver mais POST em voo.
   */
  reconcileCompleted: (missionIds: readonly number[]) => void
  /** Um POST de conclusao saiu. Chamado ANTES do pedido, no mesmo tick. */
  started: () => void
  /** Um POST de conclusao terminou, com qualquer resultado. */
  settled: () => void
}

export interface UseCompletionRegistryResult {
  registry: CompletionRegistry
  draftReady: boolean
  draftError: LocalStorageErrorCode | null
  flushDraftWrites: () => Promise<void>
  hasPendingDraftWrites: () => boolean
  /** Recarrega o quadro agora, ou assim que nao restar conclusao em voo. */
  reload: () => void
  /** Ha um pedido de recarga esperando uma conclusao em voo terminar. */
  waitingForCompletion: boolean
}

/**
 * O registro das conclusoes do quadro: as chaves e os rascunhos da evidencia
 * por missao, o retry pendente (a chave retida, que trava a edicao da
 * evidencia) e a recarga que espera a conclusao em andamento.
 *
 * Mora no `MissionList`, ACIMA dos cartoes, porque o `reload` do `useMissions`
 * desmonta todos os cartoes -- a lista passa por `loading` -- e monta cartoes
 * novos. Uma chave guardada no cartao morria ali (pendencia 35 do HANDOFF): o
 * proximo Concluir de uma missao com resultado desconhecido saia com chave
 * nova, e a tela diria "ja estava concluida" sobre a conclusao que ela mesma
 * fez. Aqui a chave pertence a MISSAO e so sai do registro quando nao tem mais
 * uso: pelo resultado do POST ou por leitura atual que confirme `concluida`.
 *
 * A recarga espera porque, com um POST em voo, o reload remontaria o cartao
 * dele no meio do pedido. Pedida com conclusao em voo, ela fica pendente e e
 * executada UMA vez, por quem terminar por ultimo.
 *
 * As chaves do Iniciar e do Reagendar (incremento F) moram no mesmo registro,
 * pelo mesmo motivo, num mapa a parte: por missao e por tipo (`actionKeyFor`).
 * O Reagendar guarda aqui tambem o rascunho aberto e o conteudo do ultimo envio
 * (pendencia 112): os dois sobrevivem a remontagem junto com a chave.
 *
 * Contador, chaves e rascunhos pertencem à memória desta sessão: são escritos
 * dentro de callbacks e consultados pelos leitores do registro, sem criar
 * chaves no render. Mudar um deles nao deve renderizar nada.
 * O que a tela mostra -- se ha espera -- e estado. O pedido pendente tem as duas formas porque
 * `settled` precisa le-lo na hora, sem esperar o proximo render.
 */
export function useCompletionRegistry(
  reload: () => void,
  scope?: SessionScope,
): UseCompletionRegistryResult {
  const context = getSessionContext()
  const accountId = scope?.accountId
  const sessionId = scope?.sessionId
  const epoch = scope?.epoch
  const offlineUntil = scope?.offlineUntil
  const persistence = useMemo(
    () =>
      accountId === undefined ||
      sessionId === undefined ||
      epoch === undefined ||
      offlineUntil === undefined
        ? undefined
        : new MissionDraftSession({ accountId, sessionId, epoch, offlineUntil }, context),
    [accountId, sessionId, epoch, offlineUntil, context],
  )
  const [, updateDrafts] = useState(0)
  const notify = useCallback(() => updateDrafts((value) => value + 1), [])
  useEffect(() => {
    if (persistence === undefined) return
    persistence.mount()
    void persistence.hydrate().then(
      () => {
        if (persistence.current()) notify()
      },
      (error: unknown) => {
        if (persistence.current()) {
          persistence.failed(error)
          notify()
        }
      },
    )
    return () => persistence.unmount()
  }, [persistence, notify])
  const memory = useMemo(() => new RegistryMemory(context, persistence), [context, persistence])
  const {
    operationIds,
    actionKeys,
    drafts,
    sentReschedules,
    openReschedules,
    retryPending,
    completedPending,
    inFlight,
    reloadPending,
  } = memory
  const setWaitingForCompletion = useCallback(
    (value: boolean) => {
      memory.setWaiting(value)
      notify()
    },
    [memory, notify],
  )

  const registry = useMemo<CompletionRegistry>(() => {
    const pruneCompleted = () => {
      // Conservador: qualquer POST em voo adia todas as candidatas.
      if (inFlight.current !== 0) return
      for (const missionId of completedPending.current) {
        operationIds.current.delete(missionId)
        retryPending.current.delete(missionId)
      }
      completedPending.current.clear()
    }
    const base: CompletionRegistry = {
      scope: persistence?.scope ?? context.scope ?? undefined,
      context,
      persistence,
      notifyDrafts: notify,
      isCurrent: () => {
        if (persistence !== undefined) return persistence.current()
        try {
          assertSessionContext(context)
          return true
        } catch {
          return false
        }
      },
      operationIdFor: (missionId) => {
        let operationId = operationIds.current.get(missionId)
        if (operationId === undefined) {
          operationId = crypto.randomUUID()
          operationIds.current.set(missionId, operationId)
        }
        return operationId
      },
      actionKeyFor: (missionId, action) => {
        const slot = `${action}:${String(missionId)}`
        let operationId = actionKeys.current.get(slot)
        if (operationId === undefined) {
          operationId = crypto.randomUUID()
          actionKeys.current.set(slot, operationId)
        }
        return operationId
      },
      hasActionKey: (missionId, action) => actionKeys.current.has(`${action}:${String(missionId)}`),
      releaseActionKey: (missionId, action) => {
        actionKeys.current.delete(`${action}:${String(missionId)}`)
        if (action === 'reschedule') {
          sentReschedules.current.delete(missionId)
        }
      },
      rescheduleKeyFor: (missionId, draft) => {
        const slot = `reschedule:${String(missionId)}`
        const retained = actionKeys.current.get(slot)
        const sent = sentReschedules.current.get(missionId)
        if (retained !== undefined && sent !== undefined && sameDraft(sent, draft)) {
          return retained
        }
        // Primeiro o UUID: se ele lancar, a chave retida e o envio ficam.
        const operationId = crypto.randomUUID()
        actionKeys.current.set(slot, operationId)
        sentReschedules.current.set(missionId, draft)
        return operationId
      },
      sentRescheduleFor: (missionId) => sentReschedules.current.get(missionId) ?? null,
      rescheduleDraftFor: (missionId) => openReschedules.current.get(missionId) ?? null,
      saveRescheduleDraft: (missionId, open) => {
        openReschedules.current.set(missionId, open)
      },
      discardRescheduleDraft: (missionId) => {
        openReschedules.current.delete(missionId)
      },
      draftFor: (missionId) => drafts.current.get(missionId) ?? EMPTY_DRAFT,
      saveDraft: (missionId, draft) => {
        drafts.current.set(missionId, draft)
      },
      release: (missionId) => {
        operationIds.current.delete(missionId)
        retryPending.current.delete(missionId)
        completedPending.current.delete(missionId)
      },
      isRetryPending: (missionId) => retryPending.current.has(missionId),
      markRetryPending: (missionId) => {
        retryPending.current.add(missionId)
      },
      discardDraft: (missionId) => {
        drafts.current.delete(missionId)
      },
      reconcileCompleted: (missionIds) => {
        for (const missionId of missionIds) {
          // Missao concluida nao se reagenda, e o formulario dela nao monta
          // mais para descartar o reagendamento aberto: sai aqui, na hora.
          openReschedules.current.delete(missionId)
          if (operationIds.current.has(missionId)) {
            completedPending.current.add(missionId)
          }
        }
        pruneCompleted()
      },
      started: () => {
        memory.startFlight()
      },
      settled: () => {
        memory.settleFlight()
        const shouldReload = inFlight.current === 0 && reloadPending.current
        if (shouldReload) {
          memory.setReloadPending(false)
          setWaitingForCompletion(false)
        }
        // Nenhum voo nem pedido de recarga pendente antes de liberar chaves.
        pruneCompleted()
        if (shouldReload && base.isCurrent()) reload()
      },
    }
    if (persistence === undefined) return base
    return {
      ...base,
      operationIdFor: (id) => persistence.idFor(id, 'complete'),
      actionKeyFor: (id, action) => persistence.idFor(id, action),
      rescheduleKeyFor: (id) => persistence.idFor(id, 'reschedule'),
      hasActionKey: (id, action) => persistence.operationFor(id, action) !== undefined,
      isRetryPending: (id) => persistence.operationFor(id, 'complete') !== undefined,
      sentRescheduleFor: (id) => persistence.sentRescheduleFor(id),
      draftFor: (id) => persistence.draftFor(id),
      rescheduleDraftFor: (id) => persistence.rescheduleFor(id),
      saveDraft: (id, draft) => persistence.save(id, 'evidence', draft, notify),
      saveRescheduleDraft: (id, draft) => persistence.save(id, 'reschedule', draft, notify),
      discardDraft: (id) => persistence.discard(id, 'evidence', notify),
      discardRescheduleDraft: (id) => persistence.discard(id, 'reschedule', notify),
      // Um GET de missão concluída não identifica qual operação foi confirmada.
      reconcileCompleted: () => {},
    }
  }, [
    reload,
    context,
    persistence,
    notify,
    operationIds,
    actionKeys,
    drafts,
    sentReschedules,
    openReschedules,
    retryPending,
    completedPending,
    inFlight,
    reloadPending,
    setWaitingForCompletion,
    memory,
  ])

  const requestReload = useCallback(() => {
    if (!registry.isCurrent()) return
    if (inFlight.current > 0) {
      memory.setReloadPending(true)
      setWaitingForCompletion(true)
      return
    }
    reload()
  }, [reload, registry, inFlight, setWaitingForCompletion, memory])

  return {
    registry,
    reload: requestReload,
    waitingForCompletion: memory.waiting,
    draftReady: persistence?.ready ?? true,
    draftError:
      persistence?.error == null
        ? null
        : persistence.error instanceof LocalStorageError
          ? persistence.error.code
          : 'unavailable',
    flushDraftWrites: useCallback(
      () => persistence?.flushDraftWrites() ?? Promise.resolve(),
      [persistence],
    ),
    hasPendingDraftWrites: useCallback(
      () => persistence?.hasPendingDraftWrites() ?? false,
      [persistence],
    ),
  }
}
