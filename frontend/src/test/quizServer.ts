import type {
  QuizAnswering,
  QuizCompleted,
  QuizCompletion,
  QuizGrading,
  QuizOptions,
  QuizRequeue,
} from '../features/quizzes'
import type { SessionScope } from '../shared/types/account'

// O simulado 7 das fixtures do contrato (`tests/fixtures/quiz_*.json`): 5 perguntas,
// com tempo. Definidos inline (sem import estático fora de `frontend/`) porque a
// galeria do navegador importa este módulo e o Docker build não inclui `tests/fixtures/`.
// `parsers.test.ts` garante paridade integral com os JSONs do contrato.
export const ANSWERING: QuizAnswering = {
  id: 7,
  state: 'answering',
  subject_id: 3,
  subject_title: 'Banco de dados',
  question_count: 5,
  started_at: '2026-12-12T14:00:00Z',
  deadline_at: '2026-12-12T14:05:00Z',
  server_now: '2026-12-12T14:02:30Z',
  items: [
    {
      position: 1,
      question: 'O que é uma chave primária?',
      response: 'Identifica cada linha',
    },
    {
      position: 2,
      question: 'Para que serve uma chave estrangeira?',
      response: 'Liga duas tabelas',
    },
    {
      position: 3,
      question: 'O que faz um INNER JOIN?',
      response: null,
    },
    {
      position: 4,
      question: 'O que é uma transação?',
      response: 'Tudo ou nada',
    },
    {
      position: 5,
      question: 'Para que serve um índice?',
      response: 'Deixa o INSERT mais rápido',
    },
  ],
}

export const GRADING: QuizGrading = {
  id: 7,
  state: 'grading',
  subject_id: 3,
  subject_title: 'Banco de dados',
  question_count: 5,
  started_at: '2026-12-12T14:00:00Z',
  deadline_at: '2026-12-12T14:05:00Z',
  server_now: '2026-12-12T14:06:00Z',
  items: [
    {
      position: 1,
      question: 'O que é uma chave primária?',
      response: 'Identifica cada linha',
      answer: 'A coluna, ou o conjunto de colunas, que identifica cada linha.',
      mark: 'correct',
    },
    {
      position: 2,
      question: 'Para que serve uma chave estrangeira?',
      response: 'Liga duas tabelas',
      answer: 'Garante que a linha apontada existe na outra tabela.',
      mark: 'partial',
    },
    {
      position: 3,
      question: 'O que faz um INNER JOIN?',
      response: null,
      answer: 'Devolve só as linhas com par nas duas tabelas.',
      mark: null,
    },
    {
      position: 4,
      question: 'O que é uma transação?',
      response: 'Tudo ou nada',
      answer: 'Um grupo de comandos que vale por inteiro\nou não vale.',
      mark: null,
    },
    {
      position: 5,
      question: 'Para que serve um índice?',
      response: 'Deixa o INSERT mais rápido',
      answer: 'Acha linhas sem ler a tabela inteira.',
      mark: null,
    },
  ],
}

export const COMPLETED: QuizCompleted = {
  id: 7,
  state: 'completed',
  subject_id: 3,
  subject_title: 'Banco de dados',
  question_count: 5,
  started_at: '2026-12-12T14:00:00Z',
  deadline_at: '2026-12-12T14:05:00Z',
  server_now: '2026-12-12T14:08:00Z',
  items: [
    {
      position: 1,
      question: 'O que é uma chave primária?',
      response: 'Identifica cada linha',
      answer: 'A coluna, ou o conjunto de colunas, que identifica cada linha.',
      mark: 'correct',
    },
    {
      position: 2,
      question: 'Para que serve uma chave estrangeira?',
      response: 'Liga duas tabelas',
      answer: 'Garante que a linha apontada existe na outra tabela.',
      mark: 'partial',
    },
    {
      position: 3,
      question: 'O que faz um INNER JOIN?',
      response: null,
      answer: 'Devolve só as linhas com par nas duas tabelas.',
      mark: 'wrong',
    },
    {
      position: 4,
      question: 'O que é uma transação?',
      response: 'Tudo ou nada',
      answer: 'Um grupo de comandos que vale por inteiro\nou não vale.',
      mark: 'correct',
    },
    {
      position: 5,
      question: 'Para que serve um índice?',
      response: 'Deixa o INSERT mais rápido',
      answer: 'Acha linhas sem ler a tabela inteira.',
      mark: 'wrong',
    },
  ],
  completed_at: '2026-12-12T14:08:00Z',
  requeued_at: null,
  counts: {
    correct: 2,
    partial: 1,
    wrong: 2,
  },
}

export const COMPLETION: QuizCompletion = {
  quiz: {
    id: 7,
    state: 'completed',
    subject_id: 3,
    subject_title: 'Banco de dados',
    question_count: 5,
    started_at: '2026-12-12T14:00:00Z',
    deadline_at: '2026-12-12T14:05:00Z',
    server_now: '2026-12-12T14:08:00Z',
    items: [
      {
        position: 1,
        question: 'O que é uma chave primária?',
        response: 'Identifica cada linha',
        answer: 'A coluna, ou o conjunto de colunas, que identifica cada linha.',
        mark: 'correct',
      },
      {
        position: 2,
        question: 'Para que serve uma chave estrangeira?',
        response: 'Liga duas tabelas',
        answer: 'Garante que a linha apontada existe na outra tabela.',
        mark: 'partial',
      },
      {
        position: 3,
        question: 'O que faz um INNER JOIN?',
        response: null,
        answer: 'Devolve só as linhas com par nas duas tabelas.',
        mark: 'wrong',
      },
      {
        position: 4,
        question: 'O que é uma transação?',
        response: 'Tudo ou nada',
        answer: 'Um grupo de comandos que vale por inteiro\nou não vale.',
        mark: 'correct',
      },
      {
        position: 5,
        question: 'Para que serve um índice?',
        response: 'Deixa o INSERT mais rápido',
        answer: 'Acha linhas sem ler a tabela inteira.',
        mark: 'wrong',
      },
    ],
    completed_at: '2026-12-12T14:08:00Z',
    requeued_at: null,
    counts: {
      correct: 2,
      partial: 1,
      wrong: 2,
    },
  },
  reward: {
    xp_awarded: 20,
    xp_total: 340,
    level_before: 3,
    level_after: 3,
    achievements_unlocked: [],
  },
}

export const OPTIONS: QuizOptions = {
  subjects: [
    {
      id: 3,
      title: 'Banco de dados',
      available_cards: 14,
      has_deck: true,
    },
    {
      id: 4,
      title: 'Redes',
      available_cards: 3,
      has_deck: true,
    },
    {
      id: 5,
      title: 'Cálculo',
      available_cards: 0,
      has_deck: false,
    },
  ],
  open: {
    id: 8,
    subject_title: 'Banco de dados',
    state: 'answering',
    question_count: 10,
    deadline_at: '2026-12-12T14:20:00Z',
  },
  latest: {
    id: 7,
    subject_title: 'Banco de dados',
    completed_at: '2026-12-12T14:08:00Z',
    counts: {
      correct: 2,
      partial: 1,
      wrong: 2,
    },
  },
}

export const REQUEUE: QuizRequeue = {
  requeued: 1,
  skipped: 1,
  generated_at: '2026-12-12T14:09:00Z',
  cards: [
    {
      question: 'O que faz um INNER JOIN?',
      answer: 'Devolve só as linhas com par nas duas tabelas.',
      subject: 'SQL',
      id: 103,
      deck_id: 12,
      content_version: 1,
      review_version: 4,
      step: 3,
      due_at: '2026-12-12T14:09:00Z',
      created_at: '2026-11-01T12:00:00Z',
      last_reviewed_at: '2026-12-10T12:00:00Z',
    },
  ],
}

export const QUIZ_SCOPE: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

export function quizError(
  status: number,
  code: string | null = null,
  headers: Record<string, string> = {},
): Response {
  return Response.json({ code }, { status, headers })
}
