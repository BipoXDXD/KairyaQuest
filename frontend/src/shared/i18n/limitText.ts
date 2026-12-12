import { ApiError } from '../api/client'
import type { MessageKey } from './catalog'

/** Os números dos textos são os do backend (`tests/unit/test_tetos_da_conta.py`). */
const LIMIT_KEY_BY_CODE: ReadonlyMap<string | null, MessageKey> = new Map([
  ['limite_de_missoes', 'limits.missions'],
  ['limite_de_baralhos', 'limits.decks'],
  ['limite_de_cartoes', 'limits.cards'],
])

/** O texto do 422 de um teto da conta, ou `null` se a falha é outra. */
export function limitReachedKey(error: unknown): MessageKey | null {
  return error instanceof ApiError ? (LIMIT_KEY_BY_CODE.get(error.code) ?? null) : null
}
