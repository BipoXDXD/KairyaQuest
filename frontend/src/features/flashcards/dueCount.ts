import type { SessionScope } from '../../shared/types/account'
import { parseUtcInstant } from './schedule'
import { listDownloadedDecks } from './storage'

/** Conta quantos cartões vencidos existem nos baralhos baixados neste aparelho. */
export async function countLocalDueCards(
  scope: SessionScope,
  nowIso: string = new Date().toISOString(),
): Promise<number> {
  const nowMs = parseUtcInstant(nowIso)
  const decks = await listDownloadedDecks(scope)
  let total = 0
  for (const record of decks) {
    for (const card of record.projected.cards) {
      if (parseUtcInstant(card.due_at) <= nowMs) {
        total += 1
      }
    }
  }
  return total
}
