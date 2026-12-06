import { MUTATION_TIMEOUT_MS, postJson } from '../../shared/api/client'
import type { SessionScope } from '../../shared/types/account'
import type { Mission, MissionCreateInput } from '../../shared/types/mission'

/**
 * Cria uma missão avulsa no servidor com chave `Idempotency-Key` explícita.
 */
export function createMission(
  body: MissionCreateInput,
  idempotencyKey: string,
  scope?: SessionScope,
): Promise<Mission> {
  return postJson<Mission>('/missions', body, {
    timeoutMs: MUTATION_TIMEOUT_MS,
    scope,
    idempotencyKey,
  })
}

/**
 * Pausa o cronômetro de foco da missão de forma idempotente via `operation_id`.
 */
export function pauseMissionFocus(
  missionId: number,
  operationId: string,
  scope?: SessionScope,
): Promise<Mission> {
  return postJson<Mission>(
    `/missions/${String(missionId)}/focus/pause`,
    { operation_id: operationId },
    { timeoutMs: MUTATION_TIMEOUT_MS, scope },
  )
}

/**
 * Retoma o cronômetro de foco da missão de forma idempotente via `operation_id`.
 */
export function resumeMissionFocus(
  missionId: number,
  operationId: string,
  scope?: SessionScope,
): Promise<Mission> {
  return postJson<Mission>(
    `/missions/${String(missionId)}/focus/resume`,
    { operation_id: operationId },
    { timeoutMs: MUTATION_TIMEOUT_MS, scope },
  )
}
