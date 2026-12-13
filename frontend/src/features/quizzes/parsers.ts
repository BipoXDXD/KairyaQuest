import { reward } from '../../shared/ai/evaluation'
import { ApiError } from '../../shared/api/client'
import {
  flag,
  instant,
  integer,
  listOf,
  nullable,
  object,
  oneOf,
  text,
  type Decoder,
} from '../../shared/api/decode'
import { decodeCardRead, type CardRead } from '../flashcards'
import type {
  LatestQuiz,
  OpenQuiz,
  Quiz,
  QuizAnswering,
  QuizAnsweringItem,
  QuizCompleted,
  QuizCompletion,
  QuizCounts,
  QuizDiscard,
  QuizGradedItem,
  QuizGrading,
  QuizOptions,
  QuizRequeue,
  QuizResponseSaved,
  QuizSubjectOption,
} from './types'

function invalidFormat(): never {
  throw new ApiError('A resposta chegou num formato inesperado.', 200, null, { kind: 'format' })
}

/** As perguntas são achadas pela posição: ela precisa ser 1, 2, 3... */
function inOrder<T extends { position: number }>(item: Decoder<T>): Decoder<T[]> {
  const list = listOf(item)
  return (value) => {
    const items = list(value)
    return items.every(({ position }, n) => position === n + 1) ? items : invalidFormat()
  }
}

function withEveryQuestion<T extends Quiz>(decode: Decoder<T>): Decoder<T> {
  return (value) => {
    const quiz = decode(value)
    const expired = quiz.state === 'completed' && quiz.items.length === 0
    return expired || quiz.items.length === quiz.question_count ? quiz : invalidFormat()
  }
}

const counts = object<QuizCounts>({ correct: integer, partial: integer, wrong: integer })

const BASE_SHAPE = {
  id: integer,
  subject_id: integer,
  subject_title: text,
  question_count: integer,
  started_at: instant,
  deadline_at: nullable(instant),
  server_now: instant,
}
const ITEM_SHAPE = { position: integer, question: text, response: nullable(text) }

const gradedItems = inOrder(
  object<QuizGradedItem>({
    ...ITEM_SHAPE,
    answer: text,
    mark: nullable(oneOf('correct', 'partial', 'wrong')),
  }),
)

const answering = withEveryQuestion(
  object<QuizAnswering>({
    ...BASE_SHAPE,
    state: oneOf('answering'),
    items: inOrder(object<QuizAnsweringItem>(ITEM_SHAPE)),
  }),
)

export const parseQuizGrading = withEveryQuestion(
  object<QuizGrading>({ ...BASE_SHAPE, state: oneOf('grading'), items: gradedItems }),
)

const completed = withEveryQuestion(
  object<QuizCompleted>({
    ...BASE_SHAPE,
    state: oneOf('completed'),
    items: gradedItems,
    completed_at: instant,
    requeued_at: nullable(instant),
    counts,
  }),
)

const anyState = object<Pick<Quiz, 'state'>>({ state: oneOf('answering', 'grading', 'completed') })

const BY_STATE: Record<Quiz['state'], Decoder<Quiz>> = {
  answering,
  grading: parseQuizGrading,
  completed,
}

export function parseQuiz(value: unknown): Quiz {
  return BY_STATE[anyState(value).state](value)
}

export const parseQuizOptions = object<QuizOptions>({
  subjects: listOf(
    object<QuizSubjectOption>({
      id: integer,
      title: text,
      available_cards: integer,
      has_deck: flag,
    }),
  ),
  open: nullable(
    object<OpenQuiz>({
      id: integer,
      subject_title: text,
      state: oneOf('answering', 'grading'),
      question_count: integer,
      deadline_at: nullable(instant),
    }),
  ),
  latest: nullable(
    object<LatestQuiz>({ id: integer, subject_title: text, completed_at: instant, counts }),
  ),
})

export const parseQuizResponseSaved = object<QuizResponseSaved>({
  position: integer,
  saved_at: instant,
})

export const parseQuizCompletion = object<QuizCompletion>({
  quiz: completed,
  reward: nullable(reward),
})

const passThrough: Decoder<never> = (value) => value as never

/** Só separa as chaves conhecidas: o `decodeCardRead` recusa chave a mais. */
const cardKeys = object<CardRead>({
  id: passThrough,
  deck_id: passThrough,
  question: passThrough,
  answer: passThrough,
  subject: passThrough,
  content_version: passThrough,
  review_version: passThrough,
  step: passThrough,
  due_at: passThrough,
  created_at: passThrough,
  last_reviewed_at: passThrough,
})

const card: Decoder<CardRead> = (value) => {
  const known = cardKeys(value)
  try {
    return decodeCardRead(known)
  } catch {
    return invalidFormat()
  }
}

export const parseQuizRequeue = object<QuizRequeue>({
  requeued: integer,
  skipped: integer,
  generated_at: instant,
  cards: listOf(card),
})

export const parseQuizDiscard = object<QuizDiscard>({ id: integer, state: oneOf('abandoned') })
