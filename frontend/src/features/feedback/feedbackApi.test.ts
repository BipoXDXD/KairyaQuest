import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import fixture from './contract.fixture.json'
import { sendFeedback, type FeedbackCreate } from './feedbackApi'

const KEY = 'POST /api/me/feedback'
const scope: SessionScope = {
  accountId: 'a',
  sessionId: 's',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.unstubAllGlobals()
})

describe('sendFeedback', () => {
  it('segue o contrato, com CSRF', async () => {
    setSessionContext({ scope, csrfToken: 'csrf-a' })
    const fetchMock = routeFetch({ [KEY]: () => Response.json(fixture.response, { status: 201 }) })
    await expect(sendFeedback(fixture.request as FeedbackCreate, scope)).resolves.toEqual(
      fixture.response,
    )
    const [init] = requestsTo(fetchMock, KEY)
    expect(jsonBody(init!)).toEqual(fixture.request)
    expect(new Headers(init!.headers).get('X-CSRF-Token')).toBe('csrf-a')
  })

  it('resposta fora do contrato vira erro de formato', async () => {
    setSessionContext({ scope, csrfToken: 'csrf-a' })
    routeFetch({ [KEY]: () => Response.json({ id: 1 }, { status: 201 }) })
    await expect(sendFeedback(fixture.request as FeedbackCreate, scope)).rejects.toMatchObject({
      kind: 'format',
    })
  })
})
