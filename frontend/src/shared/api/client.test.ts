import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { requestsTo } from '../../test/fetchRoutes'
import { bytesOf, controlledStream, sseFrame, streamResponse } from '../../test/sse'

// O cliente resolve a URL base no CARREGAMENTO do modulo e lanca quando a
// variavel falta -- ver a justificativa em client.ts. E por isso que todo
// teste daqui usa import() dinamico depois de vi.resetModules(): um import
// estatico no topo resolveria a URL uma unica vez, com o valor de
// test.env do vite.config.ts, e nao haveria como exercitar a ausencia.
async function loadClient() {
  return import('./client')
}

/** O erro que a promessa rejeitou, para as assercoes sobre ele. */
async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('a chamada deveria ter falhado')
    },
    (error: unknown) => error,
  )
}

describe('client', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllEnvs()
    vi.stubEnv('VITE_API_URL', '/api')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('resolucao da URL base', () => {
    it('recusa o carregamento quando VITE_API_URL esta ausente', async () => {
      vi.stubEnv('VITE_API_URL', undefined)

      await expect(loadClient()).rejects.toThrow(/VITE_API_URL/)
    })

    it('recusa o carregamento quando VITE_API_URL esta vazia', async () => {
      vi.stubEnv('VITE_API_URL', '')

      await expect(loadClient()).rejects.toThrow(/VITE_API_URL/)
    })

    it('monta a URL a partir da variavel, sem barra final no recurso', async () => {
      vi.stubEnv('VITE_API_URL', '/api')
      const fetchMock = vi.fn().mockResolvedValue(Response.json([]))
      vi.stubGlobal('fetch', fetchMock)
      const { requestJson } = await loadClient()

      await requestJson('/missions')

      // A barra final importa: /api/missions/ responde 307 e gasta um
      // round-trip silencioso a cada chamada.
      expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/missions')
    })
  })

  describe('requestJson', () => {
    it('devolve o corpo desserializado quando a resposta e 200', async () => {
      const payload = [{ id: 1 }]
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(payload)))
      const { requestJson } = await loadClient()

      await expect(requestJson('/missions')).resolves.toEqual(payload)
    })

    it('pede JSON explicitamente no cabecalho Accept', async () => {
      const fetchMock = vi.fn().mockResolvedValue(Response.json([]))
      vi.stubGlobal('fetch', fetchMock)
      const { requestJson } = await loadClient()

      await requestJson('/missions')

      const init = fetchMock.mock.calls[0]?.[1] as RequestInit
      expect(new Headers(init.headers).get('Accept')).toBe('application/json')
    })

    it('o abort do AbortSignal recebido chega ao fetch, e a falha nao e de prazo', async () => {
      // O `signal` que o `fetch` recebe nao e mais o do chamador: e a
      // combinacao dele com o prazo (pendencia 213). O que importa e o efeito
      // -- abortar o do chamador aborta o pedido --, e que esse cancelamento
      // nao saia vestido de "demorou".
      const controller = new AbortController()
      const fetchMock = vi.fn((_input: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          })
        })
      })
      vi.stubGlobal('fetch', fetchMock)
      const { ApiError, ApiTimeoutError, requestJson } = await loadClient()

      const pending = failureOf(requestJson('/missions', controller.signal))
      const init = fetchMock.mock.calls[0]?.[1] as RequestInit
      expect(init.signal?.aborted).toBe(false)
      controller.abort()
      const erro = await pending

      expect(init.signal?.aborted).toBe(true)
      expect(erro).toBeInstanceOf(ApiError)
      expect(erro).not.toBeInstanceOf(ApiTimeoutError)
      expect((erro as InstanceType<typeof ApiError>).status).toBeNull()
      expect((erro as Error).message).toBe('Não foi possível falar com o servidor.')
    })

    it('o abort do chamador durante a leitura do corpo de erro mantem o status, com code nulo', async () => {
      // Os cabecalhos do 503 chegaram; o chamador cancela com o corpo ainda a
      // caminho. O status ja e fato (mesma regra do prazo do corpo): sai
      // `ApiError(503)` sem `code`, nunca prazo nem rede fora.
      const controller = new AbortController()
      const fetchMock = vi.fn((_input: string, init?: RequestInit) => {
        const response = new Response(null, { status: 503 })
        vi.spyOn(response, 'json').mockImplementation(
          () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(new DOMException('The operation was aborted.', 'AbortError'))
              })
            }),
        )
        return Promise.resolve(response)
      })
      vi.stubGlobal('fetch', fetchMock)
      const { ApiError, ApiTimeoutError, requestJson } = await loadClient()

      const pending = failureOf(requestJson('/missions', controller.signal))
      await vi.waitFor(() => {
        expect(fetchMock).toHaveBeenCalledOnce()
      })
      controller.abort()
      const erro = await pending

      expect(erro).toBeInstanceOf(ApiError)
      expect(erro).not.toBeInstanceOf(ApiTimeoutError)
      expect((erro as InstanceType<typeof ApiError>).status).toBe(503)
      expect((erro as InstanceType<typeof ApiError>).code).toBeNull()
      expect((erro as InstanceType<typeof ApiError>).kind).toBe('http')
      expect((erro as InstanceType<typeof ApiError>).retryAfterSeconds).toBeNull()
      expect((erro as Error).message).toBe('O servidor respondeu 503.')
    })

    it('a queda da rede no meio do corpo de um 200 vira ApiError interrupted, com a causa', async () => {
      // Os cabecalhos do 200 chegaram e o corpo comecou a chegar; a rede cai
      // no meio. O `json()` rejeita com o TypeError cru do fetch, que nenhuma
      // tela sabe mostrar: tem de sair como a interrupcao do stream.
      const stream = controlledStream()
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(stream.response))
      const { ApiError, requestJson } = await loadClient()
      const queda = new TypeError('network error')

      const pending = failureOf(requestJson('/progress'))
      stream.push('{"level": 2, "xp_')
      stream.fail(queda)
      const erro = await pending

      expect(erro).toBeInstanceOf(ApiError)
      expect(erro).toMatchObject({
        kind: 'interrupted',
        status: 200,
        code: null,
        message: 'A resposta foi interrompida no caminho.',
      })
      expect((erro as Error).cause).toBe(queda)
    })

    it('um 200 cujo corpo chegou inteiro mas nao e JSON nao e queda: segue SyntaxError', async () => {
      // Defeito de contrato, nao de rede: as telas o tratam como falha
      // inesperada, e nao podem dizer "a conexao caiu".
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(new Response('<html>proxy</html>', { status: 200 })),
      )
      const { ApiError, requestJson } = await loadClient()

      const erro = await failureOf(requestJson('/progress'))

      expect(erro).toBeInstanceOf(SyntaxError)
      expect(erro).not.toBeInstanceOf(ApiError)
    })
  })

  describe('requestText', () => {
    it('devolve texto e headers com GET, credentials same-origin, cache no-store e sem CSRF', async () => {
      const client = await loadClient()
      const context = await import('./sessionContext')
      const scope = {
        accountId: 'a',
        sessionId: '00000000-0000-4000-8000-000000000001',
        epoch: 1,
        offlineUntil: '2035-01-01T00:00:00Z',
      }
      context.setSessionContext({ scope, csrfToken: 'csrf-a' })
      const fetcher = vi.fn().mockResolvedValue(
        new Response('col1,col2\n1,2\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="deck-1.csv"',
          },
        }),
      )
      vi.stubGlobal('fetch', fetcher)

      const result = await client.requestText('/flashcards/decks/1/export?format=csv')

      expect(result.text).toBe('col1,col2\n1,2\n')
      expect(result.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
      expect(result.headers.get('Content-Disposition')).toBe('attachment; filename="deck-1.csv"')
      const [url, init] = fetcher.mock.calls[0] as [string, RequestInit]
      expect(url).toBe('/api/flashcards/decks/1/export?format=csv')
      expect(init.credentials).toBe('same-origin')
      expect(init.cache).toBe('no-store')
      expect(new Headers(init.headers).get('X-Session-ID')).toBe(scope.sessionId)
      expect(new Headers(init.headers).has('X-CSRF-Token')).toBe(false)
      context.setSessionContext({ scope: null, csrfToken: null })
    })

    it('transforma queda no meio da leitura de texto em ApiError interrupted preservando causa', async () => {
      const stream = controlledStream()
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(stream.response))
      const { ApiError, requestText } = await loadClient()
      const queda = new TypeError('network error')

      const pending = failureOf(requestText('/flashcards/decks/1/export?format=csv'))
      stream.push('col1,col2\n')
      stream.fail(queda)
      const erro = await pending

      expect(erro).toBeInstanceOf(ApiError)
      expect(erro).toMatchObject({
        kind: 'interrupted',
        status: 200,
        code: null,
        message: 'A resposta foi interrompida no caminho.',
      })
      expect((erro as Error).cause).toBe(queda)
    })

    it('aplica READ_TIMEOUT_MS, repassa AbortSignal e valida sessao durante leitura de texto', async () => {
      vi.useFakeTimers()
      try {
        vi.stubGlobal(
          'fetch',
          vi.fn(
            (_input: string, init?: RequestInit) =>
              new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => {
                  reject(new DOMException('The operation was aborted.', 'AbortError'))
                })
              }),
          ),
        )
        const { ApiError, ApiTimeoutError, READ_TIMEOUT_MS, requestText } = await loadClient()

        const timedOut = failureOf(requestText('/export'))
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS)
        expect(await timedOut).toBeInstanceOf(ApiTimeoutError)

        const settled = vi.fn()
        const longer = failureOf(requestText('/export', { timeoutMs: READ_TIMEOUT_MS + 1 }))
        void longer.then(settled)
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS)
        expect(settled).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(await longer).toBeInstanceOf(ApiTimeoutError)

        const controller = new AbortController()
        const aborted = failureOf(requestText('/export', { signal: controller.signal }))
        controller.abort()
        const abortErr = await aborted
        expect(abortErr).toBeInstanceOf(ApiError)
        expect(abortErr).not.toBeInstanceOf(ApiTimeoutError)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('requestJson com prazo', () => {
    /** Um `fetch` que nunca responde e so o `signal` destrava, como o real. */
    function fetchUntilAborted() {
      return vi.fn((_input: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          })
        })
      })
    }

    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('o prazo de leitura e de 20 s', async () => {
      const { READ_TIMEOUT_MS } = await loadClient()

      expect(READ_TIMEOUT_MS).toBe(20_000)
    })

    it('sem signal do chamador, o pedido pendurado falha como prazo ao fim de READ_TIMEOUT_MS', async () => {
      const fetchMock = fetchUntilAborted()
      vi.stubGlobal('fetch', fetchMock)
      const { ApiError, ApiTimeoutError, requestJson } = await loadClient()

      const pending = failureOf(requestJson('/cycle'))
      await vi.advanceTimersByTimeAsync(19_999)
      expect((fetchMock.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      const erro = await pending

      expect((fetchMock.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(true)
      expect(erro).toBeInstanceOf(ApiTimeoutError)
      expect(erro).toBeInstanceOf(ApiError)
      expect((erro as InstanceType<typeof ApiError>).status).toBeNull()
      expect((erro as InstanceType<typeof ApiError>).code).toBeNull()
      expect((erro as Error).message).toBe('O servidor demorou demais para responder.')
      expect((erro as Error).cause).toBeInstanceOf(Error)
    })

    it('com signal do chamador, o prazo continua valendo', async () => {
      const controller = new AbortController()
      vi.stubGlobal('fetch', fetchUntilAborted())
      const { ApiTimeoutError, requestJson } = await loadClient()

      const pending = failureOf(requestJson('/cycle', controller.signal))
      await vi.advanceTimersByTimeAsync(20_000)
      const erro = await pending

      expect(erro).toBeInstanceOf(ApiTimeoutError)
      // O prazo nao cancela o signal de quem chamou: e o hook que decide o
      // que o aborto DELE significa.
      expect(controller.signal.aborted).toBe(false)
    })

    it('a resposta que chega a tempo desliga o timer do prazo', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ id: 1 })))
      const { requestJson } = await loadClient()

      await expect(requestJson('/cycle')).resolves.toEqual({ id: 1 })

      expect(vi.getTimerCount()).toBe(0)
    })

    it('um erro cujo status ja chegou continua erro com status, mesmo se o corpo estoura o prazo', async () => {
      const fetchMock = vi.fn((_input: string, init?: RequestInit) => {
        const response = new Response(null, { status: 503 })
        vi.spyOn(response, 'json').mockImplementation(
          () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(new DOMException('The operation was aborted.', 'AbortError'))
              })
            }),
        )
        return Promise.resolve(response)
      })
      vi.stubGlobal('fetch', fetchMock)
      const { ApiError, ApiTimeoutError, requestJson } = await loadClient()

      const pending = failureOf(requestJson('/cycle'))
      await vi.advanceTimersByTimeAsync(20_000)
      const erro = await pending

      expect(erro).toBeInstanceOf(ApiError)
      expect(erro).not.toBeInstanceOf(ApiTimeoutError)
      expect((erro as InstanceType<typeof ApiError>).status).toBe(503)
      expect((erro as Error).message).toBe('O servidor respondeu 503.')
    })
  })

  // O Safari 17.0-17.3 nao tem `AbortSignal.any`. Os mesmos casos rodam com e
  // sem ela: o que o chamador ve -- o tipo da falha e nenhum timer pendurado --
  // nao pode depender do navegador.
  describe.each([
    { modo: 'com AbortSignal.any', semAny: false },
    { modo: 'sem AbortSignal.any (Safari 17.0-17.3)', semAny: true },
  ])('requestJson com signal do chamador, $modo', ({ semAny }) => {
    let original: PropertyDescriptor | undefined

    /**
     * Um `fetch` que obedece ao `signal` como o real: rejeita na hora se ele
     * ja chegou abortado, e senao so o abort o destrava.
     */
    function fetchUntilAborted() {
      return vi.fn((_input: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          const abortError = new DOMException('The operation was aborted.', 'AbortError')
          if (init?.signal?.aborted === true) {
            reject(abortError)
            return
          }
          init?.signal?.addEventListener('abort', () => {
            reject(abortError)
          })
        })
      })
    }

    beforeEach(() => {
      vi.useFakeTimers()
      original = Object.getOwnPropertyDescriptor(AbortSignal, 'any')
      if (semAny) {
        Reflect.deleteProperty(AbortSignal, 'any')
      }
    })

    afterEach(() => {
      if (original !== undefined) {
        Object.defineProperty(AbortSignal, 'any', original)
      }
      vi.useRealTimers()
    })

    it('o aborto do chamador sai como falha de rede, sem prazo e sem timer pendurado', async () => {
      const controller = new AbortController()
      const fetchMock = fetchUntilAborted()
      vi.stubGlobal('fetch', fetchMock)
      const { ApiError, ApiTimeoutError, requestJson } = await loadClient()

      const pending = failureOf(requestJson('/cycle', controller.signal))
      const init = fetchMock.mock.calls[0]?.[1] as RequestInit
      expect(init.signal?.aborted).toBe(false)
      controller.abort()
      const erro = await pending

      expect(init.signal?.aborted).toBe(true)
      expect(erro).toBeInstanceOf(ApiError)
      expect(erro).not.toBeInstanceOf(ApiTimeoutError)
      expect((erro as InstanceType<typeof ApiError>).status).toBeNull()
      expect((erro as Error).message).toBe('Não foi possível falar com o servidor.')
      expect(vi.getTimerCount()).toBe(0)
    })

    it('o fim do prazo sai como ApiTimeoutError, sem abortar o chamador e sem timer pendurado', async () => {
      const controller = new AbortController()
      vi.stubGlobal('fetch', fetchUntilAborted())
      const { ApiTimeoutError, requestJson } = await loadClient()

      const pending = failureOf(requestJson('/cycle', controller.signal))
      await vi.advanceTimersByTimeAsync(20_000)
      const erro = await pending

      expect(erro).toBeInstanceOf(ApiTimeoutError)
      expect(controller.signal.aborted).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('o motivo do aborto do chamador chega ao signal do pedido', async () => {
      const controller = new AbortController()
      const motivo = new Error('a tela fechou')
      const fetchMock = fetchUntilAborted()
      vi.stubGlobal('fetch', fetchMock)
      const { requestJson } = await loadClient()

      const pending = failureOf(requestJson('/cycle', controller.signal))
      controller.abort(motivo)
      await pending

      expect((fetchMock.mock.calls[0]?.[1] as RequestInit).signal?.reason).toBe(motivo)
    })

    it('o motivo do signal que ja chega abortado chega ao signal do pedido', async () => {
      const controller = new AbortController()
      const motivo = new Error('a tela fechou')
      controller.abort(motivo)
      const fetchMock = fetchUntilAborted()
      vi.stubGlobal('fetch', fetchMock)
      const { requestJson } = await loadClient()

      await failureOf(requestJson('/cycle', controller.signal))

      expect((fetchMock.mock.calls[0]?.[1] as RequestInit).signal?.reason).toBe(motivo)
    })

    it('o signal que ja chega abortado sai como falha de rede, nunca como prazo', async () => {
      const controller = new AbortController()
      controller.abort()
      const fetchMock = fetchUntilAborted()
      vi.stubGlobal('fetch', fetchMock)
      const { ApiError, ApiTimeoutError, requestJson } = await loadClient()

      const erro = await failureOf(requestJson('/cycle', controller.signal))

      expect((fetchMock.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(true)
      expect(erro).toBeInstanceOf(ApiError)
      expect(erro).not.toBeInstanceOf(ApiTimeoutError)
      expect((erro as InstanceType<typeof ApiError>).status).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('requestJson sem AbortSignal.any: o vinculo com o chamador', () => {
    let original: PropertyDescriptor | undefined

    beforeEach(() => {
      vi.useFakeTimers()
      original = Object.getOwnPropertyDescriptor(AbortSignal, 'any')
      Reflect.deleteProperty(AbortSignal, 'any')
    })

    afterEach(() => {
      if (original !== undefined) {
        Object.defineProperty(AbortSignal, 'any', original)
      }
      vi.useRealTimers()
    })

    it('depois da resposta, abortar o chamador nao alcanca mais o pedido encerrado', async () => {
      const controller = new AbortController()
      const fetchMock = vi.fn().mockResolvedValue(Response.json({ id: 1 }))
      vi.stubGlobal('fetch', fetchMock)
      const { requestJson } = await loadClient()

      await expect(requestJson('/cycle', controller.signal)).resolves.toEqual({ id: 1 })
      controller.abort()

      // O pedido ja terminou: o vinculo com o signal do chamador foi desfeito.
      expect((fetchMock.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('postJson', () => {
    it('envia POST com o corpo em JSON e devolve a resposta desserializada', async () => {
      const fetchMock = vi.fn().mockResolvedValue(Response.json({ id: 7 }))
      vi.stubGlobal('fetch', fetchMock)
      const { postJson } = await loadClient()

      const resposta = await postJson('/missions/7/complete', {
        operation_id: 'op-1',
      })

      expect(resposta).toEqual({ id: 7 })
      expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/missions/7/complete')
      const init = fetchMock.mock.calls[0]?.[1] as RequestInit
      expect(init.method).toBe('POST')
      expect(init.body).toBe('{"operation_id":"op-1"}')
      // Sem o Content-Type, o FastAPI nao le o corpo como JSON e responde 422.
      const headers = new Headers(init.headers)
      expect(headers.get('Content-Type')).toBe('application/json')
      expect(headers.get('Accept')).toBe('application/json')
    })
  })

  describe('patchJson', () => {
    it('envia PATCH com o corpo em JSON e devolve a resposta desserializada', async () => {
      const fetchMock = vi.fn().mockResolvedValue(Response.json({ locale: 'en' }))
      vi.stubGlobal('fetch', fetchMock)
      const { patchJson } = await loadClient()

      const resposta = await patchJson('/me', { locale: 'en' })

      expect(resposta).toEqual({ locale: 'en' })
      const pedidos = requestsTo(fetchMock, 'PATCH /api/me')
      expect(pedidos).toHaveLength(1)
      expect(pedidos[0]?.body).toBe('{"locale":"en"}')
      const headers = new Headers(pedidos[0]?.headers)
      expect(headers.get('Content-Type')).toBe('application/json')
      expect(headers.get('Accept')).toBe('application/json')
    })

    it('status de erro vira ApiError com o status e o code, como no postJson', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(Response.json({ code: 'campo_desconhecido' }, { status: 400 })),
      )
      const { ApiError, patchJson } = await loadClient()

      const erro = await failureOf(patchJson('/me', { locale: 'en', role: 'admin' }))

      expect(erro).toBeInstanceOf(ApiError)
      expect(erro).toMatchObject({ status: 400, code: 'campo_desconhecido' })
    })

    it('com timeoutMs, aborta o pedido pendurado e falha como rede fora', async () => {
      vi.useFakeTimers()
      try {
        vi.stubGlobal(
          'fetch',
          vi.fn(
            (_input: string, init?: RequestInit) =>
              new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => {
                  reject(new DOMException('The operation was aborted.', 'AbortError'))
                })
              }),
          ),
        )
        const { ApiError, patchJson } = await loadClient()

        const pending = failureOf(patchJson('/me', { locale: 'en' }, { timeoutMs: 5000 }))
        await vi.advanceTimersByTimeAsync(5000)
        const erro = await pending

        expect(erro).toBeInstanceOf(ApiError)
        expect(erro).toMatchObject({
          status: null,
          code: null,
          message: 'O servidor demorou demais para responder.',
        })
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('putJson', () => {
    it('envia PUT com o corpo em JSON e devolve a resposta desserializada', async () => {
      const fetchMock = vi.fn().mockResolvedValue(Response.json({ id: 1, prerequisites: [2] }))
      vi.stubGlobal('fetch', fetchMock)
      const { putJson } = await loadClient()

      const resposta = await putJson('/subjects/1/prerequisites', { prerequisite_ids: [2] })

      expect(resposta).toEqual({ id: 1, prerequisites: [2] })
      const pedidos = requestsTo(fetchMock, 'PUT /api/subjects/1/prerequisites')
      expect(pedidos).toHaveLength(1)
      expect(pedidos[0]?.body).toBe('{"prerequisite_ids":[2]}')
      const headers = new Headers(pedidos[0]?.headers)
      expect(headers.get('Content-Type')).toBe('application/json')
      expect(headers.get('Accept')).toBe('application/json')
    })
  })

  describe('postJson com timeout', () => {
    /**
     * Um `fetch` que nunca responde e obedece ao `signal`, como o de verdade:
     * o abort rejeita com `AbortError`. So o `signal` o destrava.
     */
    function fetchUntilAborted() {
      return vi.fn((_input: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          })
        })
      })
    }

    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('sem a opcao, o pedido segue sem signal e sem timer', async () => {
      const fetchMock = vi.fn().mockResolvedValue(Response.json({ id: 7 }))
      vi.stubGlobal('fetch', fetchMock)
      const { postJson } = await loadClient()

      await postJson('/missions/7/complete', { operation_id: 'op-1' })

      expect((fetchMock.mock.calls[0]?.[1] as RequestInit).signal).toBeUndefined()
      expect(vi.getTimerCount()).toBe(0)
    })

    it('aborta o pedido pendurado ao fim do prazo e falha como prazo (ApiTimeoutError), com a causa', async () => {
      const fetchMock = fetchUntilAborted()
      vi.stubGlobal('fetch', fetchMock)
      const { ApiError, ApiTimeoutError, postJson } = await loadClient()

      const pending = failureOf(
        postJson('/missions/7/start', { operation_id: 'op-1' }, { timeoutMs: 5000 }),
      )
      await vi.advanceTimersByTimeAsync(4999)
      expect((fetchMock.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      const erro = await pending

      expect((fetchMock.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(true)
      expect(erro).toBeInstanceOf(ApiTimeoutError)
      // Subtipo de ApiError: quem so conhece ApiError continua tratando o prazo.
      expect(erro).toBeInstanceOf(ApiError)
      expect((erro as Error).name).toBe('ApiTimeoutError')
      // Como a falha de rede: sem status e sem code, e e isso que faz as telas
      // oferecerem o reenvio com a MESMA chave (resultado desconhecido).
      expect((erro as InstanceType<typeof ApiError>).status).toBeNull()
      expect((erro as InstanceType<typeof ApiError>).code).toBeNull()
      expect((erro as Error).message).toBe('O servidor demorou demais para responder.')
      expect((erro as InstanceType<typeof ApiError>).kind).toBe('timeout')
      expect((erro as Error).cause).toBeInstanceOf(Error)
    })

    it('tambem aborta quando o corpo da resposta nao termina de chegar', async () => {
      // Os cabecalhos chegaram, o corpo nao: o `json()` fica pendurado e o
      // pedido continua preso ate o signal o soltar.
      const fetchMock = vi.fn((_input: string, init?: RequestInit) => {
        const response = new Response(null, { status: 200 })
        vi.spyOn(response, 'json').mockImplementation(
          () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(new DOMException('The operation was aborted.', 'AbortError'))
              })
            }),
        )
        return Promise.resolve(response)
      })
      vi.stubGlobal('fetch', fetchMock)
      const { ApiError, ApiTimeoutError, postJson } = await loadClient()

      const pending = failureOf(postJson('/missions/7/start', {}, { timeoutMs: 5000 }))
      await vi.advanceTimersByTimeAsync(5000)
      const erro = await pending

      // Um 200 cujo corpo nao chegou e resultado DESCONHECIDO, nunca
      // `ApiError(200)`: a tela precisa oferecer o reenvio com a mesma chave.
      expect(erro).toBeInstanceOf(ApiTimeoutError)
      // Subtipo de ApiError: quem so conhece ApiError continua tratando o prazo.
      expect(erro).toBeInstanceOf(ApiError)
      expect((erro as Error).name).toBe('ApiTimeoutError')
      expect((erro as InstanceType<typeof ApiError>).status).toBeNull()
      expect((erro as InstanceType<typeof ApiError>).code).toBeNull()
      expect((erro as Error).message).toBe('O servidor demorou demais para responder.')
      expect((erro as InstanceType<typeof ApiError>).kind).toBe('timeout')
    })

    it('um erro cujo corpo nao chega no prazo mantem o status, com code nulo', async () => {
      // Os cabecalhos do 409 chegaram; o corpo, nao. O status ja e fato: o
      // servidor leu e recusou. Reescreve-lo como "demorou" (status nulo)
      // fazia a tela oferecer um reenvio que nao era preciso.
      const fetchMock = vi.fn((_input: string, init?: RequestInit) => {
        const response = new Response(null, { status: 409 })
        vi.spyOn(response, 'json').mockImplementation(
          () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(new DOMException('The operation was aborted.', 'AbortError'))
              })
            }),
        )
        return Promise.resolve(response)
      })
      vi.stubGlobal('fetch', fetchMock)
      const { ApiError, ApiTimeoutError, postJson } = await loadClient()

      const pending = failureOf(postJson('/missions/7/start', {}, { timeoutMs: 5000 }))
      await vi.advanceTimersByTimeAsync(5000)
      const erro = await pending

      expect(erro).toBeInstanceOf(ApiError)
      expect(erro).not.toBeInstanceOf(ApiTimeoutError)
      expect((erro as InstanceType<typeof ApiError>).status).toBe(409)
      expect((erro as InstanceType<typeof ApiError>).code).toBeNull()
      expect((erro as InstanceType<typeof ApiError>).kind).toBe('http')
      expect((erro as Error).message).toBe('O servidor respondeu 409.')
      expect(vi.getTimerCount()).toBe(0)
    })

    describe('corpo de erro com prazo proprio', () => {
      /**
       * Um `fetch` cujos cabecalhos de erro chegam em `headersAtMs` e cujo
       * corpo (JSON com `code`) chega `bodyDelayMs` depois dos cabecalhos, ou
       * nunca (`null`). O `json()` obedece ao `signal`, como o de verdade.
       */
      function errorAfter(
        status: number,
        code: string,
        headersAtMs: number,
        bodyDelayMs: number | null,
      ) {
        return vi.fn((_input: string, init?: RequestInit) => {
          return new Promise<Response>((resolve) => {
            setTimeout(() => {
              const response = new Response(null, { status })
              vi.spyOn(response, 'json').mockImplementation(
                () =>
                  new Promise((resolveBody, rejectBody) => {
                    const timer =
                      bodyDelayMs === null
                        ? undefined
                        : setTimeout(() => {
                            resolveBody({ detail: 'sem acento', code })
                          }, bodyDelayMs)
                    init?.signal?.addEventListener('abort', () => {
                      clearTimeout(timer)
                      rejectBody(new DOMException('The operation was aborted.', 'AbortError'))
                    })
                  }),
              )
              resolve(response)
            }, headersAtMs)
          })
        })
      }

      it('o prazo do corpo de erro e de 5 s', async () => {
        const { ERROR_BODY_TIMEOUT_MS } = await loadClient()

        expect(ERROR_BODY_TIMEOUT_MS).toBe(5000)
      })

      it('um 409 cujos cabecalhos chegam no limite do prazo ainda entrega o code', async () => {
        vi.stubGlobal('fetch', errorAfter(409, 'avaliacao_em_andamento', 4900, 2000))
        const { ApiError, postJson } = await loadClient()

        const pending = failureOf(postJson('/missions/7/start', {}, { timeoutMs: 5000 }))
        await vi.advanceTimersByTimeAsync(4900 + 2000)
        const erro = await pending

        expect(erro).toBeInstanceOf(ApiError)
        expect((erro as InstanceType<typeof ApiError>).status).toBe(409)
        expect((erro as InstanceType<typeof ApiError>).code).toBe('avaliacao_em_andamento')
        expect(vi.getTimerCount()).toBe(0)
      })

      it('o 504 tempo_esgotado da avaliacao que chega no limite do prazo ainda entrega o code', async () => {
        const { ApiError, EVALUATION_TIMEOUT_MS, postJson } = await loadClient()
        vi.stubGlobal('fetch', errorAfter(504, 'tempo_esgotado', EVALUATION_TIMEOUT_MS - 100, 2000))

        const pending = failureOf(
          postJson('/missions/7/evaluate', {}, { timeoutMs: EVALUATION_TIMEOUT_MS }),
        )
        await vi.advanceTimersByTimeAsync(EVALUATION_TIMEOUT_MS - 100 + 2000)
        const erro = await pending

        expect(erro).toBeInstanceOf(ApiError)
        expect((erro as InstanceType<typeof ApiError>).status).toBe(504)
        expect((erro as InstanceType<typeof ApiError>).code).toBe('tempo_esgotado')
        expect(vi.getTimerCount()).toBe(0)
      })

      it('o mesmo vale para o GET: um 409 no limite do prazo de leitura entrega o code', async () => {
        const { ApiError, READ_TIMEOUT_MS, requestJson } = await loadClient()
        vi.stubGlobal(
          'fetch',
          errorAfter(409, 'avaliacao_em_andamento', READ_TIMEOUT_MS - 100, 2000),
        )

        const pending = failureOf(requestJson('/cycle'))
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 100 + 2000)
        const erro = await pending

        expect(erro).toBeInstanceOf(ApiError)
        expect((erro as InstanceType<typeof ApiError>).status).toBe(409)
        expect((erro as InstanceType<typeof ApiError>).code).toBe('avaliacao_em_andamento')
      })

      it('o corpo de erro que nunca chega acaba 5 s depois dos cabecalhos, com o status e sem code', async () => {
        vi.stubGlobal('fetch', errorAfter(409, 'avaliacao_em_andamento', 4900, null))
        const { ApiError, ApiTimeoutError, postJson } = await loadClient()

        const pending = failureOf(postJson('/missions/7/start', {}, { timeoutMs: 5000 }))
        // Passou o prazo global (5000), mas o corpo de erro ainda tem a sua folga.
        await vi.advanceTimersByTimeAsync(4900 + 4999)
        expect(vi.getTimerCount()).toBe(1)
        await vi.advanceTimersByTimeAsync(1)
        const erro = await pending

        expect(erro).toBeInstanceOf(ApiError)
        expect(erro).not.toBeInstanceOf(ApiTimeoutError)
        expect((erro as InstanceType<typeof ApiError>).status).toBe(409)
        expect((erro as InstanceType<typeof ApiError>).code).toBeNull()
        expect(vi.getTimerCount()).toBe(0)
      })

      it('um 200 cujo corpo passa dos 5 s do corpo de erro, mas chega dentro do prazo, chega intacto', async () => {
        vi.stubGlobal(
          'fetch',
          vi.fn(() => {
            const response = new Response(null, { status: 200 })
            vi.spyOn(response, 'json').mockImplementation(
              () =>
                new Promise((resolve) => {
                  setTimeout(() => {
                    resolve({ id: 7 })
                  }, 6000)
                }),
            )
            return Promise.resolve(response)
          }),
        )
        const { postJson } = await loadClient()

        const pending = postJson('/missions/7/start', {}, { timeoutMs: 8000 })
        await vi.advanceTimersByTimeAsync(6000)

        await expect(pending).resolves.toEqual({ id: 7 })
        expect(vi.getTimerCount()).toBe(0)
      })

      it('um 200 cujo corpo nunca chega continua falhando no prazo global, como prazo', async () => {
        vi.stubGlobal(
          'fetch',
          vi.fn((_input: string, init?: RequestInit) => {
            const response = new Response(null, { status: 200 })
            vi.spyOn(response, 'json').mockImplementation(
              () =>
                new Promise((_resolve, reject) => {
                  init?.signal?.addEventListener('abort', () => {
                    reject(new DOMException('The operation was aborted.', 'AbortError'))
                  })
                }),
            )
            return Promise.resolve(response)
          }),
        )
        const { ApiTimeoutError, postJson } = await loadClient()

        const pending = failureOf(postJson('/missions/7/start', {}, { timeoutMs: 8000 }))
        await vi.advanceTimersByTimeAsync(7999)
        expect(vi.getTimerCount()).toBe(1)
        await vi.advanceTimersByTimeAsync(1)

        expect(await pending).toBeInstanceOf(ApiTimeoutError)
      })
    })

    it('uma resposta a tempo desarma o timer e chega intacta', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ id: 7 })))
      const { postJson } = await loadClient()

      const resposta = await postJson('/missions/7/start', {}, { timeoutMs: 5000 })

      expect(resposta).toEqual({ id: 7 })
      expect(vi.getTimerCount()).toBe(0)
    })

    it('uma falha que nao e o prazo continua sendo a falha original', async () => {
      // O timer nao pode reescrever um 409 real como "demorou demais".
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            Response.json({ detail: 'x', code: 'transicao_ilegal' }, { status: 409 }),
          ),
      )
      const { ApiError, postJson } = await loadClient()

      const erro = await failureOf(postJson('/missions/7/start', {}, { timeoutMs: 5000 }))

      expect(erro).toBeInstanceOf(ApiError)
      expect((erro as InstanceType<typeof ApiError>).status).toBe(409)
      expect((erro as InstanceType<typeof ApiError>).code).toBe('transicao_ilegal')
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('traducao de falha em ApiError', () => {
    it('transforma falha de rede em ApiError sem status nem code, preservando a causa', async () => {
      const causa = new TypeError('Failed to fetch')
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(causa))
      const { ApiError, ApiTimeoutError, postJson } = await loadClient()

      const erro = await failureOf(postJson('/missions/7/complete', { operation_id: 'op-1' }))

      expect(erro).toBeInstanceOf(ApiError)
      expect(erro).not.toBeInstanceOf(ApiTimeoutError)
      // status nulo e o que distingue "nao houve resposta" de "o servidor
      // respondeu mal": a tela nao deve dizer 500 quando nada chegou.
      expect((erro as InstanceType<typeof ApiError>).status).toBeNull()
      expect((erro as InstanceType<typeof ApiError>).code).toBeNull()
      expect((erro as InstanceType<typeof ApiError>).cause).toBe(causa)
      expect((erro as InstanceType<typeof ApiError>).kind).toBe('network')
      expect((erro as Error).message).toMatch(/servidor/i)
    })

    it('expoe o code do corpo de erro, junto com o status', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            Response.json(
              { detail: 'missao nao encontrada', code: 'missao_nao_encontrada' },
              { status: 404 },
            ),
          ),
      )
      const { ApiError, postJson } = await loadClient()

      const erro = await failureOf(postJson('/missions/9/complete', { operation_id: 'op-1' }))

      expect(erro).toBeInstanceOf(ApiError)
      expect((erro as InstanceType<typeof ApiError>).status).toBe(404)
      expect((erro as InstanceType<typeof ApiError>).code).toBe('missao_nao_encontrada')
    })

    it('nunca usa o detail como mensagem, mesmo quando ele e texto', async () => {
      // A prosa do `detail` e do backend: sem acento, e a da transicao expoe o
      // valor cru do enum. A mensagem do erro e escrita AQUI, e o `detail` nao
      // e lido. Antes do Incremento A, este era o caminho que o levava a tela.
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            Response.json(
              { detail: 'PROSA-CRUA-DO-BACKEND', code: 'transicao_ilegal' },
              { status: 409 },
            ),
          ),
      )
      const { requestJson } = await loadClient()

      const erro = await failureOf(requestJson('/missions'))

      expect((erro as Error).message).toBe('O servidor respondeu 409.')
    })

    it('devolve code nulo quando o code do corpo nao e texto', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(Response.json({ detail: 'x', code: 42 }, { status: 409 })),
      )
      const { ApiError, requestJson } = await loadClient()

      const erro = await failureOf(requestJson('/missions'))

      expect(erro).toBeInstanceOf(ApiError)
      expect((erro as InstanceType<typeof ApiError>).code).toBeNull()
    })

    it('devolve code nulo no 422 do FastAPI, que nao tem code', async () => {
      // 422 do FastAPI: detail e uma LISTA de erros de validacao, e nao ha code.
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(Response.json({ detail: [{ loc: ['body'] }] }, { status: 422 })),
      )
      const { ApiError, requestJson } = await loadClient()

      const erro = await failureOf(requestJson('/missions'))

      expect(erro).toBeInstanceOf(ApiError)
      expect((erro as Error).message).toBe('O servidor respondeu 422.')
      expect((erro as InstanceType<typeof ApiError>).code).toBeNull()
    })

    it('devolve code nulo quando o corpo de erro nao e JSON', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(new Response('<html>502</html>', { status: 502 })),
      )
      const { ApiError, requestJson } = await loadClient()

      const erro = await failureOf(requestJson('/missions'))

      expect(erro).toBeInstanceOf(ApiError)
      expect((erro as Error).message).toBe('O servidor respondeu 502.')
      expect((erro as InstanceType<typeof ApiError>).code).toBeNull()
    })

    it('devolve code nulo quando o corpo de erro e JSON nulo', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(null, { status: 503 })))
      const { ApiError, requestJson } = await loadClient()

      const erro = await failureOf(requestJson('/missions'))

      expect(erro).toBeInstanceOf(ApiError)
      expect((erro as Error).message).toBe('O servidor respondeu 503.')
      expect((erro as InstanceType<typeof ApiError>).code).toBeNull()
    })
  })

  describe('parseRetryAfterSeconds', () => {
    it.each([
      ['120', 120],
      ['0', 0],
      ['-5', null],
      ['abc', null],
      ['', null],
      ['1.5', null],
      ['Wed, 21 Oct 2026 07:28:00 GMT', null],
      [null, null],
    ])('%j vira %j', async (header, expected) => {
      const { parseRetryAfterSeconds } = await loadClient()

      expect(parseRetryAfterSeconds(header)).toBe(expected)
    })
  })

  describe('Retry-After e instante do erro', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('um 429 com Retry-After guarda os segundos e o instante em que a resposta chegou', async () => {
      vi.useFakeTimers()
      const chegada = new Date('2026-11-10T15:00:00Z')
      vi.setSystemTime(chegada)
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            Response.json(
              { detail: 'x', code: 'limite_diario_da_tutoria' },
              { status: 429, headers: { 'Retry-After': '60' } },
            ),
          ),
      )
      const { ApiError, postJson } = await loadClient()

      const erro = await failureOf(postJson('/x', {}))

      expect(erro).toBeInstanceOf(ApiError)
      expect(erro).toMatchObject({ kind: 'http', status: 429, retryAfterSeconds: 60 })
      expect((erro as InstanceType<typeof ApiError>).receivedAt).toEqual(chegada)
    })

    it('um Retry-After que nao e inteiro vira null, nunca NaN', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            Response.json({ detail: 'x' }, { status: 429, headers: { 'Retry-After': 'abc' } }),
          ),
      )
      const { postJson } = await loadClient()

      expect(await failureOf(postJson('/x', {}))).toMatchObject({ retryAfterSeconds: null })
    })

    it('sem resposta nao ha Retry-After', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
      const { postJson } = await loadClient()

      expect(await failureOf(postJson('/x', {}))).toMatchObject({
        kind: 'network',
        retryAfterSeconds: null,
      })
    })

    it('o ApiError construido sem os detalhes: sem status e rede, com status e http', async () => {
      vi.useFakeTimers()
      const agora = new Date('2026-11-10T12:00:00Z')
      vi.setSystemTime(agora)
      const { ApiError } = await loadClient()

      expect(new ApiError('x', null, null)).toMatchObject({
        kind: 'network',
        retryAfterSeconds: null,
        receivedAt: agora,
      })
      expect(new ApiError('x', 409, 'c')).toMatchObject({ kind: 'http' })
    })
  })

  describe('postStream', () => {
    /** Consome o gerador inteiro e devolve os eventos. */
    async function collect(events: AsyncIterable<unknown>): Promise<unknown[]> {
      const all: unknown[] = []
      for await (const event of events) {
        all.push(event)
      }
      return all
    }

    it('faz POST em JSON, pede text/event-stream e repassa o AbortSignal', async () => {
      const fetchMock = vi.fn().mockResolvedValue(streamResponse([]))
      vi.stubGlobal('fetch', fetchMock)
      const { postStream } = await loadClient()
      const controller = new AbortController()

      await collect(postStream('/tutoring/messages', { content: 'oi' }, controller.signal))

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(url).toBe('/api/tutoring/messages')
      expect(init.method).toBe('POST')
      expect(init.body).toBe('{"content":"oi"}')
      expect(new Headers(init.headers).get('Accept')).toBe('text/event-stream')
      expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
      expect(init.signal).toBe(controller.signal)
    })

    it('entrega varios eventos que chegam num pedaco so, na ordem', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            streamResponse([sseFrame('delta', { text: 'a' }) + sseFrame('delta', { text: 'b' })]),
          ),
      )
      const { postStream } = await loadClient()

      expect(await collect(postStream('/x', {}))).toEqual([
        { event: 'delta', data: { text: 'a' } },
        { event: 'delta', data: { text: 'b' } },
      ])
    })

    it('remonta um evento partido entre pedacos, inclusive no meio do separador', async () => {
      const frame = sseFrame('done', { id: 7 })
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            streamResponse([frame.slice(0, 5), frame.slice(5, -1), frame.slice(-1)]),
          ),
      )
      const { postStream } = await loadClient()

      expect(await collect(postStream('/x', {}))).toEqual([{ event: 'done', data: { id: 7 } }])
    })

    it('ignora o quadro so de comentario (o batimento da fila) entre dois eventos', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            streamResponse([
              sseFrame('queued', { ahead: 1 }) + ': ping\n\n' + sseFrame('queued', { ahead: 0 }),
              ': ping\n\n',
              sseFrame('ready', {}),
            ]),
          ),
      )
      const { postStream } = await loadClient()

      expect(await collect(postStream('/x', {}))).toEqual([
        { event: 'queued', data: { ahead: 1 } },
        { event: 'queued', data: { ahead: 0 } },
        { event: 'ready', data: {} },
      ])
    })

    it('ignora o batimento partido entre dois pedacos da rede', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(streamResponse([': pi', 'ng\n', '\n' + sseFrame('ready', {})])),
      )
      const { postStream } = await loadClient()

      expect(await collect(postStream('/x', {}))).toEqual([{ event: 'ready', data: {} }])
    })

    it('remonta um caractere de varios bytes partido entre pedacos', async () => {
      // `é` e dois bytes em UTF-8. Um `TextDecoder` sem `{ stream: true }`
      // trocaria as duas metades por U+FFFD.
      const bytes = bytesOf(sseFrame('delta', { text: 'é' }))
      const corte = bytes.indexOf(0xc3) + 1
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes.slice(0, corte))
          c.enqueue(bytes.slice(corte))
          c.close()
        },
      })
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 200 })))
      const { postStream } = await loadClient()

      expect(await collect(postStream('/x', {}))).toEqual([{ event: 'delta', data: { text: 'é' } }])
    })

    it('termina sem erro quando o stream acaba sem done nem error', async () => {
      // Resultado desconhecido: o cliente nao sabe o que e `done`. Quem decide
      // que faltou o final e o hook da tutoria (spec, "O stream").
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(streamResponse([sseFrame('user_message', { id: 1 })])),
      )
      const { postStream } = await loadClient()

      expect(await collect(postStream('/x', {}))).toEqual([
        { event: 'user_message', data: { id: 1 } },
      ])
    })

    it('descarta o quadro incompleto no fim do stream', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            streamResponse([sseFrame('delta', { text: 'a' }), 'event: delta\ndata: {"te']),
          ),
      )
      const { postStream } = await loadClient()

      expect(await collect(postStream('/x', {}))).toEqual([{ event: 'delta', data: { text: 'a' } }])
    })

    it.each([
      [503, 'provedor_nao_configurado'],
      [409, 'mensagem_em_andamento'],
      [409, 'operacao_reutilizada'],
    ])('um %i antes do stream vira ApiError com o code %s', async (status, code) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(Response.json({ detail: 'x', code }, { status })),
      )
      const { ApiError, postStream } = await loadClient()

      const error = await failureOf(collect(postStream('/x', {})))

      expect(error).toBeInstanceOf(ApiError)
      expect(error).toMatchObject({
        kind: 'http',
        status,
        code,
        message: `O servidor respondeu ${String(status)}.`,
      })
    })

    it('um 422 sem code vira ApiError com code null', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(Response.json({ detail: [] }, { status: 422 })),
      )
      const { postStream } = await loadClient()

      expect(await failureOf(collect(postStream('/x', {})))).toMatchObject({
        status: 422,
        code: null,
      })
    })

    it('a falha de rede vira ApiError sem status', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
      const { postStream } = await loadClient()

      expect(await failureOf(collect(postStream('/x', {})))).toMatchObject({
        kind: 'network',
        status: null,
        code: null,
        message: 'Não foi possível falar com o servidor.',
      })
    })

    it('o AbortSignal cancela o pedido, e o erro carrega a causa', async () => {
      // O `fetch` de verdade rejeita com AbortError quando o sinal aborta.
      // O stub reproduz isso, e o teste confere que a causa nao se perde: o
      // hook decide por `signal.aborted`, e nao pelo tipo do erro.
      const abortError = new DOMException('Aborted', 'AbortError')
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation((_url: string, init: RequestInit) => {
          expect(init.signal?.aborted).toBe(true)
          return Promise.reject(abortError)
        }),
      )
      const { postStream } = await loadClient()
      const controller = new AbortController()
      controller.abort()

      const error = await failureOf(collect(postStream('/x', {}, controller.signal)))

      expect(error).toMatchObject({ status: null, cause: abortError })
    })

    it('a queda no meio do stream vira ApiError com o status da resposta', async () => {
      const stream = controlledStream()
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(stream.response))
      const { postStream } = await loadClient()
      const events = postStream('/x', {})

      stream.push(sseFrame('user_message', { id: 1 }))
      expect(await events.next()).toEqual({
        done: false,
        value: { event: 'user_message', data: { id: 1 } },
      })
      stream.fail(new TypeError('network error'))

      expect(await failureOf(events.next())).toMatchObject({
        kind: 'interrupted',
        status: 200,
        code: null,
        message: 'A resposta foi interrompida no caminho.',
      })
    })

    it.each([
      ['sem a linha event', 'data: {}\n\n'],
      ['sem a linha data', 'event: delta\n\n'],
      ['com data que nao e JSON', 'event: delta\ndata: {nao e json\n\n'],
    ])('um quadro %s reprova o stream', async (_caso, quadro) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(streamResponse([quadro])))
      const { postStream } = await loadClient()

      expect(await failureOf(collect(postStream('/x', {})))).toMatchObject({
        kind: 'format',
        status: 200,
        message: 'A resposta chegou num formato inesperado.',
      })
    })

    it('ignora linhas que nao sao event nem data, como comentario e id do SSE', async () => {
      // O backend nao as escreve, mas o formato SSE as permite: aqui, uma linha
      // de comentario e uma `id:` DENTRO de um quadro que tem `event` e `data`.
      // Estrito e exigir `event` e `data` em cada quadro; as outras linhas sao
      // ignoradas. Um quadro so de comentario tambem e ignorado (Fase 11): e o
      // batimento da fila.
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            streamResponse([': comentario\nevent: delta\ndata: {"text":"a"}\nid: 1\n\n']),
          ),
      )
      const { postStream } = await loadClient()

      expect(await collect(postStream('/x', {}))).toEqual([{ event: 'delta', data: { text: 'a' } }])
    })

    it('uma resposta 200 sem corpo reprova como formato inesperado', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 200 })))
      const { postStream } = await loadClient()

      expect(await failureOf(collect(postStream('/x', {})))).toMatchObject({
        kind: 'format',
        status: 200,
        message: 'A resposta chegou num formato inesperado.',
      })
    })

    it('parar de consumir no meio cancela a leitura do corpo', async () => {
      // Sem o cancelamento, a conexao ficaria aberta ate o servidor terminar
      // -- e o servidor so grava `interrompida` quando a conexao cai.
      const onCancel = vi.fn()
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytesOf(sseFrame('delta', { text: 'a' })))
        },
        cancel: onCancel,
      })
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 200 })))
      const { postStream } = await loadClient()

      for await (const event of postStream('/x', {})) {
        expect(event).toEqual({ event: 'delta', data: { text: 'a' } })
        break
      }

      expect(onCancel).toHaveBeenCalledTimes(1)
    })
  })
})

describe('contexto de conta e CSRF no transporte', () => {
  const scope = {
    accountId: 'a',
    sessionId: '00000000-0000-4000-8000-000000000001',
    epoch: 1,
    offlineUntil: '2035-01-01T00:00:00Z',
  }
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('VITE_API_URL', '/api')
  })
  afterEach(() => vi.unstubAllGlobals())
  it('envia credenciais same-origin e sessão esperada em GET, mutação e SSE', async () => {
    const client = await loadClient()
    const context = await import('./sessionContext')
    context.setSessionContext({ scope, csrfToken: 'csrf-a' })
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(streamResponse([sseFrame('done', {})]))
    vi.stubGlobal('fetch', fetcher)
    const options = { auth: 'context' as const, cache: 'force-cache' as const }
    await client.requestJson('/private', undefined, options)
    await client.postJson('/private', {}, options)
    for await (const event of client.postStream('/stream', {}, undefined, options)) {
      expect(event.event).toBe('done')
    }
    for (const [, init] of fetcher.mock.calls as [string, RequestInit][]) {
      expect(init.credentials).toBe('same-origin')
      expect(init.cache).toBe('no-store')
      expect(new Headers(init.headers).get('X-Session-ID')).toBe(scope.sessionId)
    }
    expect(
      new Headers((fetcher.mock.calls[0]?.[1] as RequestInit).headers).has('X-CSRF-Token'),
    ).toBe(false)
    expect(
      new Headers((fetcher.mock.calls[1]?.[1] as RequestInit).headers).get('X-CSRF-Token'),
    ).toBe('csrf-a')
    expect(
      new Headers((fetcher.mock.calls[2]?.[1] as RequestInit).headers).get('X-CSRF-Token'),
    ).toBe('csrf-a')
  })
  it('recusa JSON tardio de A após troca para B', async () => {
    const client = await loadClient()
    const context = await import('./sessionContext')
    context.setSessionContext({ scope, csrfToken: 'a' })
    let resolveBody!: (value: unknown) => void
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          new Promise((resolve) => {
            resolveBody = resolve
          }),
      }),
    )
    const result = failureOf(client.requestJson('/private'))
    await vi.waitFor(() => expect(resolveBody).toBeDefined())
    context.setSessionContext({
      scope: { ...scope, accountId: 'b', sessionId: 'b', epoch: 2 },
      csrfToken: 'b',
    })
    resolveBody({ private: 'a' })
    expect(await result).toMatchObject({ code: 'session_changed' })
  })
  it('recusa próximos eventos de SSE após mudança de época', async () => {
    const client = await loadClient()
    const context = await import('./sessionContext')
    context.setSessionContext({ scope, csrfToken: 'a' })
    const stream = controlledStream()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(stream.response))
    const events = client.postStream('/stream', {})
    stream.push(sseFrame('delta', { text: 'a' }))
    expect((await events.next()).value).toEqual({ event: 'delta', data: { text: 'a' } })
    context.setSessionContext({ scope: { ...scope, epoch: 2 }, csrfToken: 'a' })
    const result = failureOf(events.next())
    stream.push(sseFrame('delta', { text: 'segredo' }))
    expect(await result).toMatchObject({ code: 'session_changed' })
  })
  it('pending-logout omite cookie, header de sessão e CSRF mesmo com conta B ativa', async () => {
    const client = await loadClient()
    const context = await import('./sessionContext')
    context.setSessionContext({ scope, csrfToken: 'b' })
    const fetcher = vi.fn().mockResolvedValue(Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetcher)
    await client.postJson(
      '/auth/pending-logout',
      { session_id: 'old', revocation_token: 'limited' },
      { auth: 'capability' },
    )
    const init = fetcher.mock.calls[0]?.[1] as RequestInit
    expect(init.credentials).toBe('omit')
    expect(init.cache).toBe('no-store')
    expect(new Headers(init.headers).has('X-Session-ID')).toBe(false)
    expect(new Headers(init.headers).has('X-CSRF-Token')).toBe(false)
  })
  it('cookie A + expected B falha sem aplicar corpo privado', async () => {
    const client = await loadClient()
    const context = await import('./sessionContext')
    context.setSessionContext({ scope, csrfToken: 'b' })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ code: 'session_changed' }, { status: 409 })),
    )
    await expect(client.requestJson('/private')).rejects.toMatchObject({
      status: 409,
      code: 'session_changed',
    })
  })
})

describe('escopo explícito capturado pela feature', () => {
  it('não envia corpo de A se a feature reteve A após contexto mudar para B', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_API_URL', '/api')
    const client = await loadClient()
    const context = await import('./sessionContext')
    const a = { accountId: 'a', sessionId: 'a', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' }
    context.setSessionContext({
      scope: { ...a, accountId: 'b', sessionId: 'b', epoch: 2 },
      csrfToken: 'b',
    })
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    await expect(client.postJson('/private', { text: 'a' }, { scope: a })).rejects.toMatchObject({
      code: 'session_changed',
    })
    expect(fetcher).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

describe('guarda de escopo em todos os campos públicos', () => {
  it.each([
    null,
    { accountId: 'b', sessionId: 's', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' },
    { accountId: 'a', sessionId: 'b', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' },
    { accountId: 'a', sessionId: 's', epoch: 2, offlineUntil: '2035-01-01T00:00:00Z' },
    { accountId: 'a', sessionId: 's', epoch: 1, offlineUntil: '2035-02-01T00:00:00Z' },
  ])('recusa escopo que não é o atual %#', async (scope) => {
    vi.resetModules()
    vi.stubEnv('VITE_API_URL', '/api')
    const client = await loadClient()
    const context = await import('./sessionContext')
    context.setSessionContext({ scope, csrfToken: null })
    await expect(
      client.requestJson('/private', undefined, {
        scope: { accountId: 'a', sessionId: 's', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' },
      }),
    ).rejects.toMatchObject({ code: 'session_changed' })
  })
  it('permite escopo idêntico capturado e não usa token quando ausente', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_API_URL', '/api')
    const client = await loadClient()
    const context = await import('./sessionContext')
    const scope = { accountId: 'a', sessionId: 's', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' }
    context.setSessionContext({ scope, csrfToken: null })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true })))
    await expect(client.postJson('/private', {}, { scope })).resolves.toEqual({ ok: true })
    vi.unstubAllGlobals()
  })
})

it('DELETE público mantém corpo JSON vazio e opções padrão', async () => {
  vi.resetModules()
  vi.stubEnv('VITE_API_URL', '/api')
  const client = await loadClient()
  const fetcher = vi.fn().mockResolvedValue(Response.json({ status: 'ok' }))
  vi.stubGlobal('fetch', fetcher)
  expect(await client.deleteJson('/resource')).toEqual({ status: 'ok' })
  const init = fetcher.mock.calls[0]?.[1] as RequestInit
  expect(init.method).toBe('DELETE')
  expect(init.body).toBe('{}')
  vi.unstubAllGlobals()
})

it('postJson envia Idempotency-Key somente quando fornecida', async () => {
  vi.resetModules()
  vi.stubEnv('VITE_API_URL', '/api')
  const client = await loadClient()
  const fetcher = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ id: 1 })))
  vi.stubGlobal('fetch', fetcher)
  await client.postJson('/missions', { instructions: 'x' }, { idempotencyKey: 'idem-1' })
  await client.postJson('/missions', { instructions: 'y' })
  expect(
    new Headers((fetcher.mock.calls[0]?.[1] as RequestInit).headers).get('Idempotency-Key'),
  ).toBe('idem-1')
  expect(
    new Headers((fetcher.mock.calls[1]?.[1] as RequestInit).headers).has('Idempotency-Key'),
  ).toBe(false)
  vi.unstubAllGlobals()
})

it('erros em observadores de requestJson nao interrompem a resposta nem mascaram a falha HTTP', async () => {
  vi.resetModules()
  vi.stubEnv('VITE_API_URL', '/api')
  const client = await loadClient()
  const offOk = client.subscribeJsonReadSuccess(() => {
    throw new Error('observer ok failed')
  })
  const offErr = client.subscribeJsonReadError(() => {
    throw new Error('observer err failed')
  })
  try {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ok: true })))
    await expect(client.requestJson('/missions')).resolves.toEqual({ ok: true })

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
    await expect(client.requestJson('/missions')).rejects.toMatchObject({ kind: 'network' })
  } finally {
    offOk()
    offErr()
    vi.unstubAllGlobals()
  }
})

it('um 204 sem corpo é sucesso, e não JSON quebrado', async () => {
  vi.stubEnv('VITE_API_URL', '/api')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })))
  const { deleteJson } = await import('./client')
  await expect(deleteJson('/coisa')).resolves.toBeUndefined()
})
