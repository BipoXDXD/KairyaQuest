import { ApiError, requestJson } from '../api/client'
import type { SessionScope } from '../types/account'
import { decodeResponse, flag, instant, integer, object, type Decoder } from '../api/decode'

/** A cota diária da pessoa na Kairya. `limit` 0 quer dizer sem limite por pessoa. */
export interface AiQuota {
  limit: number
  used: number
  remaining: number
  resets_at: string
  service_exhausted: boolean
}

const count: Decoder<number> = (value) => {
  const number = integer(value)
  if (number < 0) {
    throw new ApiError('A cota chegou num formato inesperado.', 200, null, { kind: 'format' })
  }
  return number
}

const quota = object<AiQuota>({
  limit: count,
  used: count,
  remaining: count,
  resets_at: instant,
  service_exhausted: flag,
})

export async function fetchAiQuota(
  scope: SessionScope | undefined,
  signal?: AbortSignal,
): Promise<AiQuota> {
  return decodeResponse(quota, await requestJson('/ai/quota', signal, { scope }))
}

/**
 * A cota impede um pedido novo. Cota não lida nunca bloqueia: o servidor é quem
 * decide, e a tela só evita um pedido que ela SABE que será recusado.
 */
export function quotaBlocks(value: AiQuota | null): boolean {
  return value !== null && (value.service_exhausted || (value.limit > 0 && value.remaining === 0))
}
