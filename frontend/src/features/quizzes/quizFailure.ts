import { ApiError } from '../../shared/api/client'
import { apiErrorText, type FailureText } from '../../shared/i18n/failureText'

/** Os códigos que a pessoa resolve. Os de etapa errada não chegam aqui: a tela relê. */
const FAILURE_BY_CODE = {
  quiz_already_open: {
    message: 'quiz.error.alreadyOpen.message',
    recovery: 'quiz.error.alreadyOpen.recovery',
  },
  quiz_not_enough_cards: {
    message: 'quiz.error.notEnoughCards.message',
    recovery: 'quiz.error.notEnoughCards.recovery',
  },
  quiz_not_found: {
    message: 'quiz.error.notFound.message',
    recovery: 'quiz.error.notFound.recovery',
  },
  quiz_operation_reused: {
    message: 'quiz.error.operationReused.message',
    recovery: 'quiz.error.operationReused.recovery',
  },
  quiz_texts_expired: {
    message: 'quiz.error.textsExpired.message',
    recovery: 'quiz.error.textsExpired.recovery',
  },
} as const satisfies Record<string, FailureText>

const UNEXPECTED: FailureText = {
  message: 'quiz.error.unexpected.message',
  recovery: 'quiz.error.unexpected.recovery',
}

/** O 422 de uma resposta: o tamanho é limitado na tela, então sobra o caractere inválido. */
export const RESPONSE_REJECTED: FailureText = {
  message: 'quiz.error.response.message',
  recovery: 'quiz.error.response.recovery',
}

function isKnownCode(code: string): code is keyof typeof FAILURE_BY_CODE {
  return Object.hasOwn(FAILURE_BY_CODE, code)
}

export function describeQuizFailure(error: unknown): FailureText {
  if (!(error instanceof ApiError)) return UNEXPECTED
  if (error.code !== null && isKnownCode(error.code)) return FAILURE_BY_CODE[error.code]
  return apiErrorText(error)
}
