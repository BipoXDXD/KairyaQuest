import { AiQueueLeftError, refreshAiQuota, withAiTurn } from '../../shared/ai'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import type { ActionFailure } from './actionFailure'
import type { ConfirmRead } from './types'

export type DecisionState =
  | { status: 'idle' }
  | { status: 'confirming' }
  | { status: 'rejecting' }
  | { status: 'failed'; failure: ActionFailure; attempted: 'confirm' | 'reject' }

/** O que o cartão de uma proposta mostra da decisão em andamento ou recém-terminada. */
export interface Decision {
  state: DecisionState
  confirmResult: ConfirmRead | null
  /** Quantos estão na frente na fila da Kairya, ou `null` fora da espera. */
  waiting: number | null
}

const NONE: Decision = { state: { status: 'idle' }, confirmResult: null, waiting: null }

/**
 * As decisões por ação, ACIMA dos cartões: fechar a folha do celular desmonta o
 * cartão, e a espera na fila e o seu desfecho precisam estar lá ao reabrir.
 */
export class ActionDecisions {
  private readonly decisions = new Map<number, Decision>()
  private readonly inFlight = new Set<number>()
  private readonly activities = new Map<number, () => void>()
  private readonly turns = new Map<number, AbortController>()
  private readonly listeners = new Set<() => void>()

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get(actionId: number): Decision {
    return this.decisions.get(actionId) ?? NONE
  }

  update(actionId: number, change: Partial<Decision>): void {
    this.decisions.set(actionId, { ...this.get(actionId), ...change })
    for (const listener of this.listeners) listener()
  }

  /**
   * Segura o "Atualizar o app" enquanto a decisão durar, com o cartão na tela ou
   * não: recarregar perderia o lugar na fila. `false` se o app já está parando.
   */
  holdActivity(actionId: number, port: ActivityPort): boolean {
    if (this.activities.has(actionId)) return true
    const release = port.tryStart()
    if (release === null) return false
    this.activities.set(actionId, release)
    return true
  }

  releaseActivity(actionId: number): void {
    this.activities.get(actionId)?.()
    this.activities.delete(actionId)
  }

  isInFlight(actionId: number): boolean {
    return this.inFlight.has(actionId)
  }

  /** Reserva a ação: uma decisão por vez. */
  begin(actionId: number): void {
    this.inFlight.add(actionId)
  }

  end(actionId: number): void {
    this.inFlight.delete(actionId)
    this.releaseActivity(actionId)
  }

  /** O cartão saiu: o desfecho já mostrado não volta; a decisão em voo fica. */
  leave(actionId: number): void {
    if (!this.inFlight.has(actionId)) this.decisions.delete(actionId)
  }

  /** Uma chamada que usa a Kairya, com a espera na fila se ela estiver ocupada. */
  async runAiTurn<T>(
    actionId: number,
    scope: SessionScope | undefined,
    call: () => Promise<T>,
  ): Promise<T> {
    const turn = new AbortController()
    this.turns.set(actionId, turn)
    try {
      return await withAiTurn(
        () => {
          this.update(actionId, { waiting: null })
          return call()
        },
        {
          scope,
          signal: turn.signal,
          onWaiting: (waiting) => this.update(actionId, { waiting }),
        },
      )
    } finally {
      this.turns.delete(actionId)
      this.update(actionId, { waiting: null })
      refreshAiQuota()
    }
  }

  /** Só vale na espera: depois que o pedido chega, ele já gastou a cota. */
  cancelWaiting(actionId: number): void {
    if (this.get(actionId).waiting !== null) {
      this.turns.get(actionId)!.abort(new AiQueueLeftError())
    }
  }

  /** O painel saiu da tela ou trocou de conta: larga a fila e a atividade. */
  abandon(): void {
    for (const turn of this.turns.values()) turn.abort()
    for (const actionId of [...this.activities.keys()]) this.releaseActivity(actionId)
  }
}
