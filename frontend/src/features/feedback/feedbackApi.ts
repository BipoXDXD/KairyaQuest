import type { Area } from '../../app/areas'
import { decodeResponse, instant, object, text } from '../../shared/api/decode'
import { MUTATION_TIMEOUT_MS, postJson } from '../../shared/api/client'
import type { SessionScope } from '../../shared/types/account'

/** O teto do servidor, em pontos de código, como o `len()` do Python. */
export const MAX_FEEDBACK_LENGTH = 1000

export interface FeedbackCreate {
  operation_id: string
  body: string
  screen: Area
}

export interface FeedbackRead {
  id: string
  created_at: string
}

const feedback = object<FeedbackRead>({ id: text, created_at: instant })

/** Envia uma opinião. A mesma `operation_id` não grava nem avisa duas vezes. */
export async function sendFeedback(
  body: FeedbackCreate,
  scope: SessionScope,
): Promise<FeedbackRead> {
  return decodeResponse(
    feedback,
    await postJson('/me/feedback', body, { scope, timeoutMs: MUTATION_TIMEOUT_MS }),
  )
}
