import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionChangedError, setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { readSource } from '../../test/readSource'
import { quizApi } from './api'

function readFixture(name: string): unknown {
  return JSON.parse(readSource(`../tests/fixtures/${name}.json`))
}

const answering = readFixture('quiz_answering')
const completed = readFixture('quiz_completed')
const completion = readFixture('quiz_completion')
const grading = readFixture('quiz_grading')
const options = readFixture('quiz_options')
const requeue = readFixture('quiz_requeue')

const SCOPE: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}
const CREATE = {
  operation_id: '7b0c8c0e-3c59-4d0e-9a55-0d8a4f5f2a11',
  subject_id: 3,
  question_count: 10,
  timed: true,
} as const
const SAVED = { position: 2, saved_at: '2026-12-12T14:03:00Z' }
const DISCARDED = { id: 7, state: 'abandoned' }
const MARKS = [{ position: 1, mark: 'wrong' } as const]

beforeEach(() => {
  setSessionContext({ scope: SCOPE, csrfToken: 'csrf' })
})
afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.unstubAllGlobals()
})

it.each([
  ['GET /api/quizzes/options', () => quizApi.options(SCOPE), options],
  ['GET /api/quizzes/7', () => quizApi.read(SCOPE, 7), completed],
])('%s', async (route, call, body) => {
  routeFetch({ [route]: () => Response.json(body) })
  await expect(call()).resolves.toEqual(body)
})

it.each([
  ['POST /api/quizzes', () => quizApi.create(SCOPE, CREATE), CREATE, answering],
  [
    'PUT /api/quizzes/7/responses/2',
    () => quizApi.saveResponse(SCOPE, 7, 2, 'Liga'),
    { response: 'Liga' },
    SAVED,
  ],
  ['POST /api/quizzes/7/close', () => quizApi.close(SCOPE, 7), {}, grading],
  ['PUT /api/quizzes/7/marks', () => quizApi.setMarks(SCOPE, 7, MARKS), { marks: MARKS }, grading],
  ['POST /api/quizzes/7/complete', () => quizApi.complete(SCOPE, 7), {}, completion],
  ['POST /api/quizzes/7/requeue', () => quizApi.requeue(SCOPE, 7), {}, requeue],
  ['POST /api/quizzes/7/discard', () => quizApi.discard(SCOPE, 7), {}, DISCARDED],
])('%s', async (route, call, sent, received) => {
  const fetchMock = routeFetch({ [route]: () => Response.json(received) })
  await expect(call()).resolves.toEqual(received)
  expect(requestsTo(fetchMock, route).map(jsonBody)).toEqual([sent])
})

it('não envia nada em nome de outra sessão', async () => {
  const fetchMock = routeFetch({})
  setSessionContext({ scope: { ...SCOPE, epoch: 2 }, csrfToken: 'outra' })
  await expect(quizApi.saveResponse(SCOPE, 7, 2, 'texto')).rejects.toThrow(SessionChangedError)
  expect(fetchMock).not.toHaveBeenCalled()
})
