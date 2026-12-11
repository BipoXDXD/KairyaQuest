import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import { pendingUntilAborted, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { fetchAccountExport } from './privacyApi'

const scopeA: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const EXPORT_ROUTE = 'GET /api/me/export'

function exportResponse(disposition?: string): Response {
  return new Response('{"schema_version":1}', {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      ...(disposition === undefined ? {} : { 'Content-Disposition': disposition }),
    },
  })
}

beforeEach(() => {
  setSessionContext({ scope: scopeA, csrfToken: 'csrf-data' })
})

afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.unstubAllGlobals()
})

describe('fetchAccountExport', () => {
  it('busca o arquivo da sessão e devolve o texto intacto com o nome do servidor', async () => {
    const fetchMock = routeFetch({
      [EXPORT_ROUTE]: () =>
        exportResponse('attachment; filename="kairyaquest-export-2026-12-11.json"'),
    })

    await expect(fetchAccountExport(scopeA)).resolves.toEqual({
      content: '{"schema_version":1}',
      filename: 'kairyaquest-export-2026-12-11.json',
    })

    const requests = requestsTo(fetchMock, EXPORT_ROUTE)
    expect(requests).toHaveLength(1)
    expect(new Headers(requests[0].headers).get('X-Session-ID')).toBe(scopeA.sessionId)
  })

  it('recusa um escopo que não é o da sessão atual, sem chamar o servidor', async () => {
    const fetchMock = routeFetch({ [EXPORT_ROUTE]: () => exportResponse() })

    await expect(
      fetchAccountExport({ ...scopeA, accountId: '33333333-3333-4333-8333-333333333333' }),
    ).rejects.toThrow()

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([undefined, 'attachment', 'attachment; filename=""'])(
    'rejeita como erro de formato a resposta sem nome de arquivo: %s',
    async (disposition) => {
      routeFetch({ [EXPORT_ROUTE]: () => exportResponse(disposition) })

      await expect(fetchAccountExport(scopeA)).rejects.toMatchObject({
        name: 'ApiError',
        kind: 'format',
        status: 200,
      })
    },
  )

  it('espera até 60 s, mais que uma leitura comum, antes de desistir', async () => {
    vi.useFakeTimers()
    try {
      routeFetch({ [EXPORT_ROUTE]: pendingUntilAborted })
      const settled = vi.fn()
      const failure = fetchAccountExport(scopeA).catch((error: unknown) => {
        settled()
        return error
      })

      await vi.advanceTimersByTimeAsync(59_999)
      expect(settled).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)

      expect(await failure).toMatchObject({ kind: 'timeout' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('repassa o 429 do servidor', async () => {
    routeFetch({
      [EXPORT_ROUTE]: () => Response.json({ code: 'auth_rate_limited' }, { status: 429 }),
    })

    await expect(fetchAccountExport(scopeA)).rejects.toMatchObject({ kind: 'http', status: 429 })
  })
})
