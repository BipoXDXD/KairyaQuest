import { describe, expect, it } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { ANSWERING, COMPLETED, COMPLETION, GRADING, OPTIONS, REQUEUE } from '../../test/quizServer'
import { readSource } from '../../test/readSource'
import {
  parseQuiz,
  parseQuizCompletion,
  parseQuizDiscard,
  parseQuizGrading,
  parseQuizOptions,
  parseQuizRequeue,
  parseQuizResponseSaved,
} from './parsers'
import type {
  QuizAnswering,
  QuizCompleted,
  QuizCompletion,
  QuizGrading,
  QuizOptions,
  QuizRequeue,
} from './types'

function readFixture<T>(name: string): T {
  return JSON.parse(readSource(`../tests/fixtures/${name}.json`)) as T
}

const answering = readFixture<QuizAnswering>('quiz_answering')
const completed = readFixture<QuizCompleted>('quiz_completed')
const completion = readFixture<QuizCompletion>('quiz_completion')
const grading = readFixture<QuizGrading>('quiz_grading')
const options = readFixture<QuizOptions>('quiz_options')
const requeue = readFixture<QuizRequeue>('quiz_requeue')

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

it.each([
  ['ANSWERING', ANSWERING, answering],
  ['GRADING', GRADING, grading],
  ['COMPLETED', COMPLETED, completed],
  ['COMPLETION', COMPLETION, completion],
  ['OPTIONS', OPTIONS, options],
  ['REQUEUE', REQUEUE, requeue],
])('quizServer.%s mantém paridade integral com a fixture JSON', (_name, served, fixture) => {
  expect(served).toEqual(fixture)
})

it.each([{ cards: [null] }, { cards: [{ ...requeue.cards[0], id: -1 }] }])(
  'cartão trazido inválido é erro de formato: %j',
  (change) => {
    expectFormatError(() => parseQuizRequeue({ ...requeue, ...change }))
  },
)
