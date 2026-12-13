import answeringJson from '../../../tests/fixtures/quiz_answering.json'
import completedJson from '../../../tests/fixtures/quiz_completed.json'
import completionJson from '../../../tests/fixtures/quiz_completion.json'
import gradingJson from '../../../tests/fixtures/quiz_grading.json'
import optionsJson from '../../../tests/fixtures/quiz_options.json'
import requeueJson from '../../../tests/fixtures/quiz_requeue.json'
import type {
  QuizAnswering,
  QuizCompleted,
  QuizCompletion,
  QuizGrading,
  QuizOptions,
  QuizRequeue,
} from '../features/quizzes'
import type { SessionScope } from '../shared/types/account'

// O simulado 7 das fixtures do contrato: 5 perguntas, com tempo. Quem confere a
// forma delas é `parsers.test.ts`; aqui elas só ganham o tipo.
export const ANSWERING = answeringJson as QuizAnswering
export const GRADING = gradingJson as QuizGrading
export const COMPLETED = completedJson as QuizCompleted
export const COMPLETION = completionJson as QuizCompletion
export const OPTIONS = optionsJson as QuizOptions
export const REQUEUE = requeueJson as QuizRequeue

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
