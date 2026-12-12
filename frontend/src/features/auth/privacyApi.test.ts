import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import { jsonBody, pendingUntilAborted, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { confirmAccountDeletion, fetchAccountExport, requestAccountDeletion } from './privacyApi'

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

describe('confirmAccountDeletion', () => {
  const CONFIRM_ROUTE = 'POST /api/account-deletion/confirm'
  const deleted = { status: 'deleted', account_id: scopeA.accountId }

  it('envia só o token, com o CSRF recebido e sem a sessão aberta no navegador', async () => {
    const fetchMock = routeFetch({ [CONFIRM_ROUTE]: () => Response.json(deleted) })

    await expect(confirmAccountDeletion('segredo-1', 'csrf-publico')).resolves.toEqual({
      accountId: scopeA.accountId,
    })

    const [request] = requestsTo(fetchMock, CONFIRM_ROUTE)
    const headers = new Headers(request.headers)
    expect(jsonBody(request)).toEqual({ token: 'segredo-1' })
    expect(headers.get('X-CSRF-Token')).toBe('csrf-publico')
    expect(headers.get('X-Session-ID')).toBeNull()
  })

  it.each([
    [null],
    [{ status: 'ok', account_id: scopeA.accountId }],
    [{ status: 'deleted' }],
    [{ status: 'deleted', account_id: 'nao-e-uuid' }],
  ])('rejeita como erro de formato a resposta %j, sem repetir o token', async (body) => {
    routeFetch({ [CONFIRM_ROUTE]: () => Response.json(body) })

    const error: unknown = await confirmAccountDeletion('segredo-1', 'csrf').catch(
      (cause: unknown) => cause,
    )

    expect(error).toMatchObject({ name: 'ApiError', kind: 'format' })
    expect(String(error)).not.toContain('segredo-1')
  })

  it('repassa o código do servidor', async () => {
    routeFetch({
      [CONFIRM_ROUTE]: () => Response.json({ code: 'invalid_auth_token' }, { status: 400 }),
    })

    await expect(confirmAccountDeletion('segredo-1', 'csrf')).rejects.toMatchObject({
      kind: 'http',
      status: 400,
      code: 'invalid_auth_token',
    })
  })
})

describe('requestAccountDeletion', () => {
  const DELETION_ROUTE = 'POST /api/me/deletion-request'

  it('pede o link para a sessão, com CSRF e corpo vazio', async () => {
    const fetchMock = routeFetch({
      [DELETION_ROUTE]: () => Response.json({ status: 'accepted' }, { status: 202 }),
    })

    await expect(requestAccountDeletion(scopeA)).resolves.toBeUndefined()

    const requests = requestsTo(fetchMock, DELETION_ROUTE)
    expect(requests).toHaveLength(1)
    const headers = new Headers(requests[0].headers)
    expect(headers.get('X-Session-ID')).toBe(scopeA.sessionId)
    expect(headers.get('X-CSRF-Token')).toBe('csrf-data')
    expect(requests[0].body).toBe('{}')
  })

  it('recusa um escopo que não é o da sessão atual, sem chamar o servidor', async () => {
    const fetchMock = routeFetch({ [DELETION_ROUTE]: () => Response.json({ status: 'accepted' }) })

    await expect(
      requestAccountDeletion({ ...scopeA, accountId: '33333333-3333-4333-8333-333333333333' }),
    ).rejects.toThrow()

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([{ status: 'ok' }, {}, null])(
    'não dá o pedido por aceito quando a resposta é outra: %j',
    async (body) => {
      routeFetch({ [DELETION_ROUTE]: () => Response.json(body, { status: 202 }) })

      await expect(requestAccountDeletion(scopeA)).rejects.toMatchObject({
        name: 'ApiError',
        kind: 'format',
      })
    },
  )

  it('deixa passar o SyntaxError de um 2xx que não é JSON', async () => {
    routeFetch({ [DELETION_ROUTE]: () => new Response('<html>', { status: 200 }) })

    await expect(requestAccountDeletion(scopeA)).rejects.toBeInstanceOf(SyntaxError)
  })

  it('desiste depois de 20 s, como as outras mutações', async () => {
    vi.useFakeTimers()
    try {
      routeFetch({ [DELETION_ROUTE]: pendingUntilAborted })
      const failure = requestAccountDeletion(scopeA).catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await failure).toMatchObject({ kind: 'timeout' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('repassa o código do servidor quando o e-mail está indisponível', async () => {
    routeFetch({
      [DELETION_ROUTE]: () => Response.json({ code: 'email_unavailable' }, { status: 503 }),
    })

    await expect(requestAccountDeletion(scopeA)).rejects.toMatchObject({
      kind: 'http',
      status: 503,
      code: 'email_unavailable',
    })
  })
})
