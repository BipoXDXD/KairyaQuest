import type { QuizQuestionCount } from './types'

/** Os mesmos números de `quizzes/domain.py`; quem decide é o servidor. */
export const MIN_QUIZ_CARDS = 5
const QUESTION_COUNTS: readonly QuizQuestionCount[] = [10, 20, 30]

export interface SizeChoice {
  /** O que vai no pedido. */
  requested: QuizQuestionCount
  /** Quantas perguntas o simulado terá: nunca mais que os cartões. */
  actual: number
}

/** Os tamanhos a oferecer. Entra no máximo um maior que o total, que vira "todos". */
export function sizeChoices(available: number): SizeChoice[] {
  if (available < MIN_QUIZ_CARDS) return []
  return QUESTION_COUNTS.filter((_, n) => n === 0 || available > QUESTION_COUNTS[n - 1]).map(
    (requested) => ({ requested, actual: Math.min(requested, available) }),
  )
}
