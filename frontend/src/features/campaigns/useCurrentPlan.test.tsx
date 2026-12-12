import { StrictMode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { READ_TIMEOUT_MS } from '../../shared/api/client'
import { pendingUntilAborted, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import type { Plan } from './types'
import { useCurrentPlan } from './useCurrentPlan'

/** O 503 vira o texto do catalogo pelo `kind`; a `message` de depuracao nao sai do hook. */
const HTTP_FAILURE = {
  kind: 'api',
  text: { message: 'shared.apiError.http.message', recovery: 'shared.apiError.http.recovery' },
} as const

/** O texto do formato inesperado, que a tela de erro já mostra. */
const FORMAT_FAILURE = {
  kind: 'api',
  text: { message: 'shared.apiError.format.message', recovery: 'shared.apiError.format.recovery' },
} as const

const plano: Plan = {
  week_start: '2026-09-21',
  days: [],
  special: { availability: 'bloqueada', progress: 2, mission: null },
}
const planoAtualizado: Plan = {
  ...plano,
  special: { availability: 'bloqueada', progress: 3, mission: null },
}
const payload = (plan: Plan | null, streak = 0, days_to_milestone = 7) => ({
  plan,
  streak,
  days_to_milestone,
})

describe('useCurrentPlan', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('carrega a trilha da semana atual pela rota do plano corrente', async () => {
    const fetchMock = routeFetch({
      'GET /api/plans/current': () => Response.json(payload(plano, 3, 4)),
    })
    const { result } = renderHook(() => useCurrentPlan())
    expect(result.current.state).toEqual({ status: 'loading' })
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        plan: plano,
        streak: 3,
        days_to_milestone: 4,
        refreshFailed: false,
      })
    })
    expect(requestsTo(fetchMock, 'GET /api/plans/current')).toHaveLength(1)
  })

  it('le os dias e descarta campo novo', async () => {
    const comDias: Plan = {
      ...plano,
      days: [{ day: '2026-09-21', availability: 'perdida', mission: null }],
    }
    routeFetch({
      'GET /api/plans/current': () => Response.json({ ...payload(comDias), novidade: 1 }),
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state).toMatchObject({ status: 'loaded', plan: comDias })
    })
  })

  it.each([
    ['sem a sequencia', { ...payload(plano), streak: undefined }],
    ['sem a chave do plano', { streak: 0, days_to_milestone: 7 }],
    ['com um dia quebrado', payload({ ...plano, days: [{ day: '2026-09-21' }] } as never)],
  ])('resposta %s vira a tela de erro', async (_case, response) => {
    routeFetch({ 'GET /api/plans/current': () => Response.json(response) })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state).toEqual({ status: 'error', failure: FORMAT_FAILURE })
    })
  })

  it('refresh com resposta invalida mantem a trilha e avisa que pode estar velha', async () => {
    routeFetch({
      'GET /api/plans/current': (_init, call) =>
        Response.json(call === 1 ? payload(plano) : { plan: {} }),
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
    })
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => {
      expect(result.current.state).toMatchObject({ plan: plano, refreshFailed: true })
    })
  })

  it('sem plano na semana e estado proprio, e nao erro', async () => {
    routeFetch({ 'GET /api/plans/current': () => Response.json(payload(null, 2, 5)) })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'no-plan',
        streak: 2,
        days_to_milestone: 5,
      })
    })
  })

  it('mostra o erro com o texto do catalogo pelo kind, e o reload tenta de novo', async () => {
    routeFetch({
      'GET /api/plans/current': (_init, call) =>
        call === 1 ? new Response(null, { status: 503 }) : Response.json(payload(plano)),
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'error',
        failure: HTTP_FAILURE,
      })
    })
    act(() => {
      result.current.reload()
    })
    expect(result.current.state).toEqual({ status: 'loading' })
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        plan: plano,
        streak: 0,
        days_to_milestone: 7,
        refreshFailed: false,
      })
    })
  })

  it('uma falha que nao e ApiError tem mensagem propria', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nao e json', { status: 200 })))
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'error',
        failure: { kind: 'unexpected' },
      })
    })
  })

  it('o refresh atualiza sem passar por carregando', async () => {
    routeFetch({
      'GET /api/plans/current': (_init, call) =>
        Response.json(call === 1 ? payload(plano) : payload(planoAtualizado, 4, 3)),
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
    })
    act(() => {
      result.current.refresh()
    })
    expect(result.current.state.status).toBe('loaded')
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        plan: planoAtualizado,
        streak: 4,
        days_to_milestone: 3,
        refreshFailed: false,
      })
    })
  })

  it('o refresh que descobre que a semana ficou sem plano troca para no-plan', async () => {
    routeFetch({
      'GET /api/plans/current': (_init, call) =>
        Response.json(call === 1 ? payload(plano) : payload(null, 1, 6)),
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
    })
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'no-plan',
        streak: 1,
        days_to_milestone: 6,
      })
    })
  })

  it('o refresh que falha mantem o plano e marca que pode estar desatualizado', async () => {
    routeFetch({
      'GET /api/plans/current': (_init, call) =>
        call === 1 ? Response.json(payload(plano)) : new Response(null, { status: 500 }),
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
    })
    act(() => {
      result.current.refresh()
    })
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        plan: plano,
        streak: 0,
        days_to_milestone: 7,
        refreshFailed: true,
      })
    })
  })

  it('o refresh que falha durante um reload nao troca o carregando por nada', async () => {
    let falharRefresh: (resposta: Response) => void = () => undefined
    routeFetch({
      'GET /api/plans/current': (_init, call) => {
        if (call === 1) return Response.json(payload(plano))
        if (call === 2)
          return new Promise<Response>((resolve) => {
            falharRefresh = resolve
          })
        return new Promise<Response>(() => undefined) // o reload fica em voo
      },
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
    })
    act(() => {
      result.current.refresh()
      result.current.reload()
    })
    await act(async () => {
      falharRefresh(new Response(null, { status: 500 }))
      await Promise.resolve()
    })
    expect(result.current.state).toEqual({ status: 'loading' })
  })

  it('dois refresh concorrentes em que o primeiro responde por ultimo: fica o dado do segundo', async () => {
    // `visibilitychange` e `focus` podem chamar `refresh()` os dois quando a
    // aba volta -- duas chamadas ficam em voo ao mesmo tempo, sem garantia
    // de que a mais VELHA responde primeiro. Sem a guarda de sequencia, a
    // resposta do primeiro chegando por ultimo sobrescreveria o dado do
    // segundo com um dado desatualizado.
    let resolverPrimeiro: (resposta: Response) => void = () => undefined
    let resolverSegundo: (resposta: Response) => void = () => undefined
    routeFetch({
      'GET /api/plans/current': (_init, call) => {
        if (call === 1) return Response.json(payload(plano))
        if (call === 2)
          return new Promise<Response>((resolve) => {
            resolverPrimeiro = resolve
          })
        if (call === 3)
          return new Promise<Response>((resolve) => {
            resolverSegundo = resolve
          })
        return new Promise<Response>(() => undefined)
      },
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
    })

    act(() => {
      result.current.refresh()
      result.current.refresh()
    })

    // O SEGUNDO (mais recente) responde primeiro, com sucesso.
    await act(async () => {
      resolverSegundo(Response.json(payload(planoAtualizado)))
      await Promise.resolve()
    })
    expect(result.current.state).toEqual({
      status: 'loaded',
      plan: planoAtualizado,
      streak: 0,
      days_to_milestone: 7,
      refreshFailed: false,
    })

    // O PRIMEIRO (mais velho) so responde DEPOIS, com um dado diferente --
    // e ignorado.
    const planoDesatualizado: Plan = {
      ...plano,
      special: { availability: 'bloqueada', progress: 1, mission: null },
    }
    await act(async () => {
      resolverPrimeiro(Response.json(payload(planoDesatualizado)))
      await Promise.resolve()
    })
    expect(result.current.state).toEqual({
      status: 'loaded',
      plan: planoAtualizado,
      streak: 0,
      days_to_milestone: 7,
      refreshFailed: false,
    })
  })

  it('o primeiro refresh tem sucesso e o segundo (mais recente) falha depois: o aviso reflete o pedido mais recente', async () => {
    // Mesma decisao de desenho do `useCycle`: a resposta que conta e sempre
    // a do pedido mais RECENTE, sucesso ou falha, sem tratar erro como caso
    // especial.
    let resolverPrimeiro: (resposta: Response) => void = () => undefined
    let resolverSegundo: (resposta: Response) => void = () => undefined
    routeFetch({
      'GET /api/plans/current': (_init, call) => {
        if (call === 1) return Response.json(payload(plano))
        if (call === 2)
          return new Promise<Response>((resolve) => {
            resolverPrimeiro = resolve
          })
        if (call === 3)
          return new Promise<Response>((resolve) => {
            resolverSegundo = resolve
          })
        return new Promise<Response>(() => undefined)
      },
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
    })

    act(() => {
      result.current.refresh()
      result.current.refresh()
    })

    // O PRIMEIRO (mais velho) responde com sucesso primeiro -- mas o
    // SEGUNDO ja esta em voo, entao esta resposta e descartada (o plano
    // continua o da carga inicial).
    await act(async () => {
      resolverPrimeiro(Response.json(payload(planoAtualizado)))
      await Promise.resolve()
    })
    expect(result.current.state).toEqual({
      status: 'loaded',
      plan: plano,
      streak: 0,
      days_to_milestone: 7,
      refreshFailed: false,
    })

    // O SEGUNDO (mais recente) falha depois: e o unico que conta.
    await act(async () => {
      resolverSegundo(new Response(null, { status: 500 }))
      await Promise.resolve()
    })
    expect(result.current.state).toEqual({
      status: 'loaded',
      plan: plano,
      streak: 0,
      days_to_milestone: 7,
      refreshFailed: true,
    })
  })

  it('o segundo refresh (mais recente) tem sucesso, e o primeiro (mais velho) falha por ultimo: sem aviso de desatualizado', async () => {
    let resolverPrimeiro: (resposta: Response) => void = () => undefined
    let resolverSegundo: (resposta: Response) => void = () => undefined
    routeFetch({
      'GET /api/plans/current': (_init, call) => {
        if (call === 1) return Response.json(payload(plano))
        if (call === 2)
          return new Promise<Response>((resolve) => {
            resolverPrimeiro = resolve
          })
        if (call === 3)
          return new Promise<Response>((resolve) => {
            resolverSegundo = resolve
          })
        return new Promise<Response>(() => undefined)
      },
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
    })

    act(() => {
      result.current.refresh()
      result.current.refresh()
    })

    // O SEGUNDO (mais recente) tem sucesso primeiro.
    await act(async () => {
      resolverSegundo(Response.json(payload(planoAtualizado)))
      await Promise.resolve()
    })
    expect(result.current.state).toEqual({
      status: 'loaded',
      plan: planoAtualizado,
      streak: 0,
      days_to_milestone: 7,
      refreshFailed: false,
    })

    // O PRIMEIRO (mais velho) falha por ultimo -- e ignorado: nao liga o
    // aviso por cima de um dado que ja esta atualizado.
    await act(async () => {
      resolverPrimeiro(new Response(null, { status: 500 }))
      await Promise.resolve()
    })
    expect(result.current.state).toEqual({
      status: 'loaded',
      plan: planoAtualizado,
      streak: 0,
      days_to_milestone: 7,
      refreshFailed: false,
    })
  })

  it('um reload que comeca com um refresh em voo invalida a resposta atrasada do refresh', async () => {
    let resolverRefresh: (resposta: Response) => void = () => undefined
    routeFetch({
      'GET /api/plans/current': (_init, call) => {
        if (call === 1) return Response.json(payload(plano))
        if (call === 2)
          return new Promise<Response>((resolve) => {
            resolverRefresh = resolve
          })
        if (call === 3) return Response.json(payload(planoAtualizado))
        return new Promise<Response>(() => undefined)
      },
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state.status).toBe('loaded')
    })

    act(() => {
      result.current.refresh() // call 2, fica em voo
    })
    act(() => {
      result.current.reload() // call 3, ja completa
    })
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        plan: planoAtualizado,
        streak: 0,
        days_to_milestone: 7,
        refreshFailed: false,
      })
    })

    // O refresh antigo (call 2) so responde AGORA, com um dado diferente do
    // reload -- e ignorado.
    const planoAntigo: Plan = {
      ...plano,
      special: { availability: 'bloqueada', progress: 6, mission: null },
    }
    await act(async () => {
      resolverRefresh(Response.json(payload(planoAntigo)))
      await Promise.resolve()
    })
    expect(result.current.state).toEqual({
      status: 'loaded',
      plan: planoAtualizado,
      streak: 0,
      days_to_milestone: 7,
      refreshFailed: false,
    })
  })

  it('o sucesso do pedido inicial que chega DEPOIS de um refresh mais novo ja ter assentado nao sobrescreve o dado mais novo', async () => {
    // A mesma guarda de sequencia vale para a carga do EFEITO (montagem),
    // nao so para `refresh`: aqui e o pedido inicial que fica velho.
    let resolverInicial: (resposta: Response) => void = () => undefined
    routeFetch({
      'GET /api/plans/current': (_init, call) => {
        if (call === 1)
          return new Promise<Response>((resolve) => {
            resolverInicial = resolve
          })
        if (call === 2) return Response.json(payload(planoAtualizado))
        return new Promise<Response>(() => undefined)
      },
    })
    const { result } = renderHook(() => useCurrentPlan())
    expect(result.current.state).toEqual({ status: 'loading' })

    act(() => {
      result.current.refresh() // call 2, mais novo -- responde com sucesso primeiro
    })
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        plan: planoAtualizado,
        streak: 0,
        days_to_milestone: 7,
        refreshFailed: false,
      })
    })

    // O pedido inicial (mais velho) so responde AGORA, com um dado
    // diferente -- e ignorado.
    await act(async () => {
      resolverInicial(Response.json(payload(plano)))
      await Promise.resolve()
    })
    expect(result.current.state).toEqual({
      status: 'loaded',
      plan: planoAtualizado,
      streak: 0,
      days_to_milestone: 7,
      refreshFailed: false,
    })
  })

  // Pendencia 65: mesma prova do `useCycle` (tres ou quatro pedidos em voo,
  // respondendo em ordens adversas), mais a variacao `no-plan`, que so este
  // hook tem.
  describe('tres ou mais refresh concorrentes', () => {
    /**
     * Cada chamada a `/api/plans/current` depois das `prontas` primeiras fica
     * em voo ate o teste responder pelo indice (0 = primeira em voo).
     *
     * `responder` cede um macrotask inteiro dentro do `act`: a resposta
     * percorre todo o `requestJson` antes da assercao seguinte, e um
     * "ignorado" nao passa vacuamente.
     */
    function emVoo(prontas: Response[]) {
      const pendentes: ((resposta: Response) => void)[] = []
      const route: Route = (_init, call) => {
        const pronta = prontas[call - 1]
        if (pronta !== undefined) return pronta
        return new Promise<Response>((resolve) => {
          pendentes.push(resolve)
        })
      }
      async function responder(indice: number, resposta: Response) {
        const resolve = pendentes[indice]
        if (resolve === undefined) throw new Error(`o pedido ${String(indice)} nao saiu`)
        await act(async () => {
          resolve(resposta)
          await new Promise((pronto) => setTimeout(pronto, 0))
        })
      }
      return { route, responder }
    }

    const comProgresso = (progress: number): Plan => ({
      ...plano,
      special: { availability: 'bloqueada', progress, mission: null },
    })
    const carregado = (plan: Plan, refreshFailed: boolean) => ({
      status: 'loaded',
      plan,
      streak: 0,
      days_to_milestone: 7,
      refreshFailed,
    })

    /** Monta o hook com a carga inicial pronta (`plano`) e ja assentada. */
    async function carregarComRotas(route: Route) {
      routeFetch({ 'GET /api/plans/current': route })
      const { result } = renderHook(() => useCurrentPlan())
      await waitFor(() => {
        expect(result.current.state).toEqual(carregado(plano, false))
      })
      return result
    }

    /** Dispara tres `refresh` no mesmo `act`, como a rajada da aba que volta. */
    function pedirTresRefresh(result: { current: { refresh: () => void } }) {
      act(() => {
        result.current.refresh()
        result.current.refresh()
        result.current.refresh()
      })
    }

    it('F1 tres refresh respondendo na ordem inversa: fica o dado do terceiro', async () => {
      const { route, responder } = emVoo([Response.json(payload(plano))])
      const result = await carregarComRotas(route)

      pedirTresRefresh(result)
      await responder(2, Response.json(payload(comProgresso(30))))
      expect(result.current.state).toEqual(carregado(comProgresso(30), false))
      await responder(1, Response.json(payload(comProgresso(20))))
      await responder(0, Response.json(payload(comProgresso(10))))

      expect(result.current.state).toEqual(carregado(comProgresso(30), false))
    })

    it('F2 dois sucessos velhos e a falha do mais recente: mantem a carga e liga o aviso', async () => {
      const { route, responder } = emVoo([Response.json(payload(plano))])
      const result = await carregarComRotas(route)

      pedirTresRefresh(result)
      await responder(0, Response.json(payload(comProgresso(10))))
      await responder(1, Response.json(payload(comProgresso(20))))
      expect(result.current.state).toEqual(carregado(plano, false))
      await responder(2, new Response(null, { status: 500 }))

      expect(result.current.state).toEqual(carregado(plano, true))
    })

    it('F3 o mais recente tem sucesso e os dois velhos falham depois: sem aviso', async () => {
      const { route, responder } = emVoo([Response.json(payload(plano))])
      const result = await carregarComRotas(route)

      pedirTresRefresh(result)
      await responder(2, Response.json(payload(comProgresso(30))))
      await responder(0, new Response(null, { status: 500 }))
      await responder(1, new Response(null, { status: 500 }))

      expect(result.current.state).toEqual(carregado(comProgresso(30), false))
    })

    it('F4 um reload no meio da rajada: so o refresh pedido depois dele conta', async () => {
      // Em voo, na ordem das chamadas: 0 = r1, 1 = r2, 2 = carga do reload
      // (o efeito roda dentro do `act` do reload), 3 = r3.
      const { route, responder } = emVoo([Response.json(payload(plano))])
      const result = await carregarComRotas(route)

      act(() => {
        result.current.refresh()
        result.current.refresh()
      })
      act(() => {
        result.current.reload()
      })
      expect(result.current.state).toEqual({ status: 'loading' })
      act(() => {
        result.current.refresh()
      })

      await responder(3, Response.json(payload(comProgresso(40))))
      expect(result.current.state).toEqual(carregado(comProgresso(40), false))
      await responder(2, Response.json(payload(comProgresso(90))))
      await responder(1, Response.json(payload(comProgresso(80))))
      await responder(0, Response.json(payload(comProgresso(70))))

      expect(result.current.state).toEqual(carregado(comProgresso(40), false))
    })

    it('F5 rajada durante a carga inicial: o sucesso velho nao tira do carregando, e a falha do mais recente vira erro', async () => {
      // Em voo: 0 = carga inicial, 1 a 3 = os tres refresh.
      const { route, responder } = emVoo([])
      routeFetch({ 'GET /api/plans/current': route })
      const { result } = renderHook(() => useCurrentPlan())
      expect(result.current.state).toEqual({ status: 'loading' })

      pedirTresRefresh(result)
      await responder(2, Response.json(payload(comProgresso(20))))
      expect(result.current.state).toEqual({ status: 'loading' })
      await responder(3, new Response(null, { status: 503 }))
      expect(result.current.state).toEqual({
        status: 'error',
        failure: HTTP_FAILURE,
      })
      await responder(0, Response.json(payload(comProgresso(10))))
      await responder(1, Response.json(payload(comProgresso(10))))

      expect(result.current.state).toEqual({
        status: 'error',
        failure: HTTP_FAILURE,
      })
    })

    it('F6 o mais recente descobre a semana sem plano; os velhos com plano chegam depois e sao ignorados', async () => {
      const { route, responder } = emVoo([Response.json(payload(plano))])
      const result = await carregarComRotas(route)

      pedirTresRefresh(result)
      await responder(2, Response.json(payload(null)))
      expect(result.current.state).toEqual({
        status: 'no-plan',
        streak: 0,
        days_to_milestone: 7,
      })
      await responder(0, Response.json(payload(comProgresso(5))))
      await responder(1, Response.json(payload(planoAtualizado)))

      expect(result.current.state).toEqual({
        status: 'no-plan',
        streak: 0,
        days_to_milestone: 7,
      })
    })
  })

  // Falha do `refresh` com a tela ainda em "carregando". `refresh()` incrementa a
  // sequencia, entao a resposta da carga inicial do efeito passa a ser
  // descartada quando chegar -- quem decide o estado e o refresh. Se ele
  // falha com a tela ainda em "carregando", "carregando" vira ERRO (com o
  // "Tentar novamente"): antes, o `catch` so sabia marcar `refreshFailed`
  // num estado `loaded` e devolvia o `loading` intacto, e a tela ficava
  // presa em "Consultando..." para sempre. A carga inicial ASSENTA depois,
  // de proposito: e isso que mostra que nada mais tiraria a tela de
  // "carregando" (um teste em que ela nunca assenta passaria vacuamente).
  it.each([
    ['com sucesso', () => Response.json(payload(plano))],
    ['com falha', () => new Response(null, { status: 502 })],
  ])(
    'o refresh que falha antes da carga inicial assentar vira erro, e a carga inicial que assenta depois (%s) nao muda isso',
    async (_caso, respostaInicial) => {
      let resolverInicial: (resposta: Response) => void = () => undefined
      let resolverRefresh: (resposta: Response) => void = () => undefined
      routeFetch({
        'GET /api/plans/current': (_init, call) => {
          if (call === 1)
            return new Promise<Response>((resolve) => {
              resolverInicial = resolve
            })
          if (call === 2)
            return new Promise<Response>((resolve) => {
              resolverRefresh = resolve
            })
          return new Promise<Response>(() => undefined)
        },
      })
      const { result } = renderHook(() => useCurrentPlan())
      expect(result.current.state).toEqual({ status: 'loading' })

      act(() => {
        result.current.refresh()
      })
      await act(async () => {
        resolverRefresh(new Response(null, { status: 503 }))
        await Promise.resolve()
      })
      await waitFor(() => {
        expect(result.current.state).toEqual({
          status: 'error',
          failure: HTTP_FAILURE,
        })
      })

      // Um macrotask inteiro: deixa a resposta inicial percorrer todo o
      // `requestJson` (corpo, JSON, `then`/`catch` do efeito) antes da
      // assercao -- so microtasks poderiam afirmar antes de ela chegar.
      await act(async () => {
        resolverInicial(respostaInicial())
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(result.current.state).toEqual({
        status: 'error',
        failure: HTTP_FAILURE,
      })
    },
  )

  it('o refresh que falha com a tela ja no erro deixa o erro como esta, com a mensagem da carga', async () => {
    // O terceiro ramo do `catch` do refresh: nem `loaded` (marcaria
    // desatualizado) nem `loading` (viraria erro) -- o erro que ja esta na
    // tela, com o "Tentar novamente", continua sendo a saida.
    routeFetch({
      'GET /api/plans/current': (_init, call) =>
        call === 1 ? new Response(null, { status: 503 }) : new Response(null, { status: 500 }),
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'error',
        failure: HTTP_FAILURE,
      })
    })
    await act(async () => {
      result.current.refresh()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(result.current.state).toEqual({ status: 'error', failure: HTTP_FAILURE })
  })

  it('a aba que volta a ficar visivel atualiza a trilha em silencio', async () => {
    routeFetch({
      'GET /api/plans/current': (_init, call) =>
        Response.json(call === 1 ? payload(plano) : payload(planoAtualizado)),
    })
    const { result } = renderHook(() => useCurrentPlan())
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        plan: plano,
        streak: 0,
        days_to_milestone: 7,
        refreshFailed: false,
      })
    })

    act(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    // Logo apos o evento: nao virou "carregando". Se a fiacao usasse `reload`
    // no lugar de `refresh`, este `state.status` seria `loading` aqui.
    expect(result.current.state.status).toBe('loaded')

    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        plan: planoAtualizado,
        streak: 0,
        days_to_milestone: 7,
        refreshFailed: false,
      })
    })
  })

  it('um pedido cancelado que so rejeita DEPOIS do bom ja ter assentado nao vira erro', async () => {
    // Mesmo desenho do teste de `useCycle`: a rejeicao do pedido que o
    // StrictMode abortou e ADIADA para depois de o segundo pedido ja ter
    // assentado. Rejeitar no proprio abort, ou so desmontar, deixaria o teste
    // verde sem a guarda `signal.aborted` (medido la).
    let rejeitarPrimeiro: (error: unknown) => void = () => undefined
    let chamadas = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        chamadas += 1
        if (chamadas === 1) {
          return new Promise<Response>((_resolve, reject) => {
            rejeitarPrimeiro = reject
          })
        }
        return Promise.resolve(Response.json(payload(plano)))
      }),
    )

    const { result } = renderHook(() => useCurrentPlan(), { wrapper: StrictMode })
    await waitFor(() => {
      expect(result.current.state).toEqual({
        status: 'loaded',
        plan: plano,
        streak: 0,
        days_to_milestone: 7,
        refreshFailed: false,
      })
    })
    expect(chamadas).toBe(2)

    await act(async () => {
      rejeitarPrimeiro(new DOMException('Aborted', 'AbortError'))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(result.current.state).toEqual({
      status: 'loaded',
      plan: plano,
      streak: 0,
      days_to_milestone: 7,
      refreshFailed: false,
    })
  })

  // Pendencia 213: o `refresh` nao tinha prazo. Se o pedido mais recente
  // nunca respondia, a guarda de sequencia descartava as respostas velhas e
  // ninguem tirava a tela do estado anterior -- ou de "carregando", quando a
  // carga inicial tinha sido invalidada. O prazo do `requestJson` faz o
  // refresh pendurado falhar como qualquer refresh que falha.
  describe('refresh pendurado (prazo de leitura)', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('com a trilha na tela, o refresh mais recente que nunca responde liga o aviso no prazo', async () => {
      routeFetch({
        'GET /api/plans/current': (init, call) =>
          call === 1 ? Response.json(payload(plano)) : pendingUntilAborted(init, call),
      })
      const { result } = renderHook(() => useCurrentPlan())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(result.current.state).toEqual({
        status: 'loaded',
        plan: plano,
        streak: 0,
        days_to_milestone: 7,
        refreshFailed: false,
      })

      act(() => {
        result.current.refresh()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1)
      })
      expect(result.current.state).toEqual({
        status: 'loaded',
        plan: plano,
        streak: 0,
        days_to_milestone: 7,
        refreshFailed: false,
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })

      expect(result.current.state).toEqual({
        status: 'loaded',
        plan: plano,
        streak: 0,
        days_to_milestone: 7,
        refreshFailed: true,
      })
    })

    it('com a carga inicial invalidada, o refresh pendurado tira a tela de carregando no prazo', async () => {
      // A carga inicial nunca responde nem obedece ao abort: so o refresh
      // pode decidir, e ele tambem nao responde. Antes do prazo, "carregando"
      // para sempre.
      routeFetch({
        'GET /api/plans/current': (init, call) =>
          call === 1 ? new Promise<Response>(() => undefined) : pendingUntilAborted(init, call),
      })
      const { result } = renderHook(() => useCurrentPlan())
      act(() => {
        result.current.refresh()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1)
      })
      expect(result.current.state).toEqual({ status: 'loading' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })

      expect(result.current.state).toEqual({
        status: 'error',
        failure: {
          kind: 'api',
          text: {
            message: 'shared.apiError.timeout.message',
            recovery: 'shared.apiError.timeout.recovery',
          },
        },
      })
    })
  })
})
