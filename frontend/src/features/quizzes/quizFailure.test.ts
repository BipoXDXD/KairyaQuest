import { expect, it } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { SERVER_BUSY_TEXT, apiErrorText } from '../../shared/i18n/failureText'
import { describeQuizFailure } from './quizFailure'

it.each([
  ['quiz_already_open', 'quiz.error.alreadyOpen'],
  ['quiz_not_enough_cards', 'quiz.error.notEnoughCards'],
  ['quiz_not_found', 'quiz.error.notFound'],
  ['quiz_operation_reused', 'quiz.error.operationReused'],
  ['quiz_texts_expired', 'quiz.error.textsExpired'],
])('%s tem texto próprio', (code, key) => {
  expect(describeQuizFailure(new ApiError('x', 409, code))).toEqual({
    message: `${key}.message`,
    recovery: `${key}.recovery`,
  })
})

it('código desconhecido ou herdado do objeto cai no texto geral', () => {
  for (const code of ['novo', 'toString', null]) {
    const error = new ApiError('x', 500, code)
    expect(describeQuizFailure(error)).toEqual(apiErrorText(error))
  }
})

it('banco ocupado usa o texto comum', () => {
  expect(describeQuizFailure(new ApiError('x', 503, 'banco_ocupado'))).toEqual(SERVER_BUSY_TEXT)
})

it('defeito nosso não vira texto de rede', () => {
  expect(describeQuizFailure(new Error('defeito')).message).toBe('quiz.error.unexpected.message')
})
