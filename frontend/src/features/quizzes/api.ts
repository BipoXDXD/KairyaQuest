import { MUTATION_TIMEOUT_MS, postJson, putJson, requestJson } from '../../shared/api/client'
import type { SessionScope } from '../../shared/types/account'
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
  Quiz,
  QuizCompletion,
  QuizCreate,
  QuizDiscard,
  QuizGrading,
  QuizMarkWrite,
  QuizOptions,
  QuizRequeue,
  QuizResponseSaved,
} from './types'

/** A sessão que abriu a tela. Se ela mudou, o cliente recusa antes e depois da rede. */
type Scope = SessionScope | undefined

const mutation = (scope: Scope) => ({ scope, timeoutMs: MUTATION_TIMEOUT_MS })
const quizPath = (id: number, action: string) => `/quizzes/${String(id)}/${action}`

export const quizApi = {
  async options(scope: Scope, signal?: AbortSignal): Promise<QuizOptions> {
    return parseQuizOptions(await requestJson('/quizzes/options', signal, { scope }))
  },

  /** Repetir com o mesmo `operation_id` devolve o mesmo simulado. */
  async create(scope: Scope, body: QuizCreate): Promise<Quiz> {
    return parseQuiz(await postJson('/quizzes', body, mutation(scope)))
  },

  async read(scope: Scope, id: number): Promise<Quiz> {
    return parseQuiz(await requestJson(`/quizzes/${String(id)}`, undefined, { scope }))
  },

  async saveResponse(
    scope: Scope,
    id: number,
    position: number,
    response: string | null,
  ): Promise<QuizResponseSaved> {
    const path = quizPath(id, `responses/${String(position)}`)
    return parseQuizResponseSaved(await putJson(path, { response }, mutation(scope)))
  },

  async close(scope: Scope, id: number): Promise<QuizGrading> {
    return parseQuizGrading(await postJson(quizPath(id, 'close'), {}, mutation(scope)))
  },

  async setMarks(scope: Scope, id: number, marks: readonly QuizMarkWrite[]): Promise<QuizGrading> {
    return parseQuizGrading(await putJson(quizPath(id, 'marks'), { marks }, mutation(scope)))
  },

  async complete(scope: Scope, id: number): Promise<QuizCompletion> {
    return parseQuizCompletion(await postJson(quizPath(id, 'complete'), {}, mutation(scope)))
  },

  async requeue(scope: Scope, id: number): Promise<QuizRequeue> {
    return parseQuizRequeue(await postJson(quizPath(id, 'requeue'), {}, mutation(scope)))
  },

  async discard(scope: Scope, id: number): Promise<QuizDiscard> {
    return parseQuizDiscard(await postJson(quizPath(id, 'discard'), {}, mutation(scope)))
  },
}
