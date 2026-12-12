import { MUTATION_TIMEOUT_MS, postJson } from '../../shared/api/client'
import { decodeResponse } from '../../shared/api/decode'
import { mission } from '../../shared/api/missionDecoders'
import type { SessionScope } from '../../shared/types/account'
import type { Mission, MissionCreateInput } from '../../shared/types/mission'

/**
 * Cria uma missão avulsa no servidor com chave `Idempotency-Key` explícita.
 */
export async function createMission(
  body: MissionCreateInput,
  idempotencyKey: string,
  scope?: SessionScope,
): Promise<Mission> {
  const response = await postJson('/missions', body, {
    timeoutMs: MUTATION_TIMEOUT_MS,
    scope,
    idempotencyKey,
  })
  return decodeResponse(mission, response)
}

async function changeFocus(
  action: 'pause' | 'resume',
  missionId: number,
  operationId: string,
  scope?: SessionScope,
): Promise<Mission> {
  const response = await postJson(
    `/missions/${String(missionId)}/focus/${action}`,
    { operation_id: operationId },
    { timeoutMs: MUTATION_TIMEOUT_MS, scope },
  )
  return decodeResponse(mission, response)
}

/**
 * Pausa o cronômetro de foco da missão de forma idempotente via `operation_id`.
 */
export function pauseMissionFocus(
  missionId: number,
  operationId: string,
  scope?: SessionScope,
): Promise<Mission> {
  return changeFocus('pause', missionId, operationId, scope)
}

/**
 * Retoma o cronômetro de foco da missão de forma idempotente via `operation_id`.
 */
export function resumeMissionFocus(
  missionId: number,
  operationId: string,
  scope?: SessionScope,
): Promise<Mission> {
  return changeFocus('resume', missionId, operationId, scope)
}
