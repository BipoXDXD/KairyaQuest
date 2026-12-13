import { describe, expect, it } from 'vitest'
import { ApiError } from '../../shared/api/client'
import answering from '../../../../tests/fixtures/quiz_answering.json'
import completed from '../../../../tests/fixtures/quiz_completed.json'
import completion from '../../../../tests/fixtures/quiz_completion.json'
import grading from '../../../../tests/fixtures/quiz_grading.json'
import options from '../../../../tests/fixtures/quiz_options.json'
import requeue from '../../../../tests/fixtures/quiz_requeue.json'
import {
  parseQuiz,
  parseQuizCompletion,
  parseQuizDiscard,
  parseQuizGrading,
  parseQuizOptions,
  parseQuizRequeue,
  parseQuizResponseSaved,
} from './parsers'

const READERS = [
  ['quiz_options', parseQuizOptions, options],
  ['quiz_answering', parseQuiz, answering],
  ['quiz_grading', parseQuiz, grading],
  ['quiz_grading, só a correção', parseQuizGrading, grading],
  ['quiz_completed', parseQuiz, completed],
  ['quiz_completion', parseQuizCompletion, completion],
  ['quiz_requeue', parseQuizRequeue, requeue],
  ['resposta salva', parseQuizResponseSaved, { position: 2, saved_at: '2026-12-12T14:03:00Z' }],
  ['descarte', parseQuizDiscard, { id: 7, state: 'abandoned' }],
] as const

function expectFormatError(read: () => unknown) {
  expect(read).toThrow(ApiError)
  expect(read).toThrow(expect.objectContaining({ kind: 'format' }))
}

describe.each(READERS)('%s', (_name, parse: (value: unknown) => unknown, payload: object) => {
  it('lê o corpo do servidor igual', () => {
    expect(parse(payload)).toEqual(payload)
  })

  it('descarta chave a mais', () => {
    expect(parse({ ...payload, nova_do_servidor: 1 })).toEqual(payload)
  })

  it.each(Object.keys(payload))('sem %s, é erro de formato', (key) => {
    const rest = Object.fromEntries(Object.entries(payload).filter(([name]) => name !== key))
    expectFormatError(() => parse(rest))
  })
})

it.each([null, [], 'texto', { ...answering, state: 'abandoned' }])(
  'recusa o que não é um simulado: %j',
  (value) => {
    expectFormatError(() => parseQuiz(value))
  },
)

it('recusa pergunta fora de ordem', () => {
  expectFormatError(() => parseQuiz({ ...answering, items: answering.items.toReversed() }))
})

it.each([answering, grading, completed])('recusa pergunta faltando em $state', (quiz) => {
  expectFormatError(() => parseQuiz({ ...quiz, items: quiz.items.slice(0, -1) }))
})

it('só o concluído pode vir sem perguntas, quando os textos venceram', () => {
  expect(parseQuiz({ ...completed, items: [] })).toEqual({ ...completed, items: [] })
  expectFormatError(() => parseQuiz({ ...answering, items: [] }))
  expectFormatError(() => parseQuiz({ ...grading, items: [] }))
})

it('não guarda um gabarito que viesse antes da entrega', () => {
  const items = answering.items.map((item) => ({ ...item, answer: 'GABARITO', card_id: 9 }))
  expect(parseQuiz({ ...answering, items })).toEqual(answering)
})

it('lê o cartão trazido e descarta chave a mais nele', () => {
  const cards = requeue.cards.map((card) => ({ ...card, nova: true }))
  expect(parseQuizRequeue({ ...requeue, cards })).toEqual(requeue)
})

it.each([{ cards: [null] }, { cards: [{ ...requeue.cards[0], id: -1 }] }])(
  'cartão trazido inválido é erro de formato: %j',
  (change) => {
    expectFormatError(() => parseQuizRequeue({ ...requeue, ...change }))
  },
)
