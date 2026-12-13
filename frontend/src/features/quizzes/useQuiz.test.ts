import { act, renderHook } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import { drainLocalWrites, pendingLocalEditors } from '../../shared/storage/localWrites'
import { jsonBody, requestsTo, routeFetch, type Route } from '../../test/fetchRoutes'
import {
  ANSWERING,
  COMPLETED,
  COMPLETION,
  GRADING,
  OPTIONS,
  QUIZ_SCOPE,
  REQUEUE,
  quizError,
} from '../../test/quizServer'
import type { Quiz, QuizRequeue } from './types'
import { useQuiz } from './useQuiz'

const UNTIMED = { ...ANSWERING, deadline_at: null }
const LATE = '2026-12-12T14:30:00Z'
const ok =
  (body: unknown): Route =>
  () =>
    Response.json(body)
const saved: Route = () => Response.json({ position: 1, saved_at: '2026-12-12T14:03:00Z' })
const refuse =
  (status: number, code: string | null = null, headers?: Record<string, string>): Route =>
  () =>
    quizError(status, code, headers)
const noNetwork: Route = () => Promise.reject(new TypeError('sem rede'))

/** Uma rota que só responde quando o teste manda. */
function held() {
  const waiting: ((response: Response | Promise<Response>) => void)[] = []
  const route: Route = () => new Promise((resolve) => waiting.push(resolve))
  return { route, answer: (n: number, response: Response) => waiting[n](response) }
}

const R1 = 'PUT /api/quizzes/7/responses/1'
const R2 = 'PUT /api/quizzes/7/responses/2'
const READ = 'GET /api/quizzes/7'
const CLOSE = 'POST /api/quizzes/7/close'
const MARKS = 'PUT /api/quizzes/7/marks'
const COMPLETE = 'POST /api/quizzes/7/complete'
const REQUEUE_ROUTE = 'POST /api/quizzes/7/requeue'
const DISCARD = 'POST /api/quizzes/7/discard'
const CREATE = 'POST /api/quizzes'
const LIST = 'GET /api/quizzes/options'

const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

function mount(
  routes: Record<string, Route>,
  overrides: Partial<Parameters<typeof useQuiz>[0]> = {},
  strict = false,
) {
  const fetchMock = routeFetch({ [LIST]: ok(OPTIONS), ...routes })
  const props = {
    isOffline: false,
    readOnly: false,
    onBeforeRequeue: vi.fn(() => Promise.resolve(true)),
    onRequeued: vi.fn((result: QuizRequeue) => Promise.resolve(void result)),
    onReward: vi.fn(),
    ...overrides,
  }
  const hook = renderHook((input) => useQuiz(input), {
    initialProps: props,
    wrapper: strict ? StrictMode : undefined,
  })
  return {
    ...hook,
    props,
    fetchMock,
    sent: (key: string) => requestsTo(fetchMock, key).map(jsonBody),
  }
}

/** Monta e entra no simulado 7, no estado pedido. */
async function mountQuiz(
  quiz: Quiz,
  routes: Record<string, Route> = {},
  overrides: Partial<Parameters<typeof useQuiz>[0]> = {},
) {
  const mounted = mount({ [READ]: ok(quiz), ...routes }, overrides)
  await wait()
  act(() => mounted.result.current.open(7))
  await wait()
  expect(mounted.result.current.view).toEqual({ kind: 'quiz', quiz })
  return mounted
}

type Mounted = Awaited<ReturnType<typeof mountQuiz>>
const stateOf = ({ result }: Pick<Mounted, 'result'>) => {
  const { view } = result.current
  return view.kind === 'quiz' ? view.quiz.state : view.kind
}
const type = ({ result }: Mounted, text: string) => act(() => result.current.setResponse(text))
const goTo = ({ result }: Mounted, position: number) => act(() => result.current.goTo(position))

beforeEach(() => {
  vi.useFakeTimers()
  setSessionContext({ scope: QUIZ_SCOPE, csrfToken: 'csrf' })
})
afterEach(() => {
  vi.useRealTimers()
  setSessionContext({ scope: null, csrfToken: null })
  vi.unstubAllGlobals()
})

describe('abrir', () => {
  it('carrega as opções uma vez, também em StrictMode', async () => {
    const { result, fetchMock } = mount({}, {}, true)
    expect(result.current.view.kind).toBe('loading')
    await wait()
    expect(result.current.view).toEqual({ kind: 'setup', options: OPTIONS, arrivals: 0 })
    expect(requestsTo(fetchMock, LIST)).toHaveLength(1)
  })

  it('a falha ao carregar pode ser repetida', async () => {
    const { result } = mount({
      [LIST]: (_init, call) => (call === 1 ? quizError(500) : Response.json(OPTIONS)),
    })
    await wait()
    expect(result.current.view).toMatchObject({
      kind: 'failed',
      failure: { message: 'shared.apiError.http.message' },
    })
    act(() => result.current.reload())
    expect(result.current.view.kind).toBe('loading')
    await wait()
    expect(result.current.view).toMatchObject({ kind: 'setup', arrivals: 1 })
  })

  it('sem internet espera, e carrega quando ela volta', async () => {
    const { result, rerender, props, fetchMock } = mount({}, { isOffline: true })
    await wait()
    expect(fetchMock).not.toHaveBeenCalled()
    rerender({ ...props, isOffline: false })
    await wait()
    expect(result.current.view.kind).toBe('setup')
  })

  it('a internet voltar não recarrega o que já está na tela', async () => {
    const { rerender, props, fetchMock } = mount({})
    await wait()
    rerender({ ...props, isOffline: true })
    rerender(props)
    await wait()
    expect(requestsTo(fetchMock, LIST)).toHaveLength(1)
  })

  it('conta trocada durante a carga: nada aparece', async () => {
    const slow = held()
    const { result } = mount({ [LIST]: slow.route })
    await wait()
    setSessionContext({ scope: { ...QUIZ_SCOPE, epoch: 2 }, csrfToken: 'outra' })
    slow.answer(0, Response.json(OPTIONS))
    await wait()
    expect(result.current.view.kind).toBe('loading')
  })

  it('sem sessão no contexto, ainda funciona', async () => {
    setSessionContext({ scope: null, csrfToken: null })
    const { result } = mount({})
    await wait()
    expect(result.current.view.kind).toBe('setup')
  })

  it('continuar cai na primeira pergunta sem resposta', async () => {
    const mounted = await mountQuiz(ANSWERING)
    expect(mounted.result.current.position).toBe(3)
  })

  it('com tudo respondido, volta à primeira', async () => {
    const items = ANSWERING.items.map((item) => ({ ...item, response: 'ok' }))
    const mounted = await mountQuiz({ ...ANSWERING, items })
    expect(mounted.result.current.position).toBe(1)
  })

  it('o que não existe mais volta às opções com o motivo', async () => {
    const { result } = mount({ [READ]: refuse(404, 'quiz_not_found') })
    await wait()
    act(() => result.current.open(7))
    await wait()
    expect(result.current.view).toMatchObject({ kind: 'setup', arrivals: 1 })
    expect(result.current.failure).toEqual({
      message: 'quiz.error.notFound.message',
      recovery: 'quiz.error.notFound.recovery',
    })
  })
})

describe('começar', () => {
  const start = ({ result }: ReturnType<typeof mount>, timed = false) =>
    act(() => result.current.start({ subject_id: 3, question_count: 10, timed }))

  it('repete com a mesma chave depois de falha, e só um clique vale', async () => {
    const mounted = mount({
      [CREATE]: (_init, call) => (call === 1 ? quizError(503) : Response.json(ANSWERING)),
    })
    await wait()
    start(mounted)
    start(mounted)
    expect(mounted.result.current.action).toBe('start')
    await wait()
    expect(mounted.result.current).toMatchObject({
      action: null,
      failure: { message: 'shared.apiError.http.message' },
    })
    start(mounted)
    await wait()
    const bodies = mounted.sent(CREATE) as { operation_id: string }[]
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).toEqual(bodies[0])
    expect(stateOf(mounted)).toBe('answering')
  })

  it('pedido diferente ou chave gasta ganha chave nova', async () => {
    const mounted = mount({ [CREATE]: refuse(409, 'quiz_operation_reused') })
    await wait()
    start(mounted)
    await wait()
    start(mounted)
    await wait()
    start(mounted, true)
    await wait()
    const keys = (mounted.sent(CREATE) as { operation_id: string }[]).map((b) => b.operation_id)
    expect(new Set(keys).size).toBe(3)
  })

  it.each(['quiz_already_open', 'quiz_not_enough_cards'])(
    '%s relê as opções e diz o motivo',
    async (code) => {
      const mounted = mount({ [CREATE]: refuse(409, code) })
      await wait()
      start(mounted)
      await wait()
      expect(requestsTo(mounted.fetchMock, LIST)).toHaveLength(2)
      expect(mounted.result.current.failure).not.toBeNull()
      expect(mounted.result.current.view.kind).toBe('setup')
    },
  )

  it.each([{ isOffline: true }, { readOnly: true }])('não envia com %j', async (blocked) => {
    const mounted = mount({ [CREATE]: ok(ANSWERING) })
    await wait()
    mounted.rerender({ ...mounted.props, ...blocked })
    start(mounted)
    await wait()
    expect(mounted.sent(CREATE)).toEqual([])
  })
})

describe('responder', () => {
  it('dez letras geram um pedido, 2 s depois', async () => {
    const mounted = await mountQuiz(UNTIMED, { 'PUT /api/quizzes/7/responses/3': saved })
    for (let n = 1; n <= 10; n++) type(mounted, 'x'.repeat(n))
    expect(mounted.result.current.hasPendingWrites()).toBe(true)
    await wait(1999)
    expect(mounted.sent('PUT /api/quizzes/7/responses/3')).toEqual([])
    await wait(1)
    expect(mounted.sent('PUT /api/quizzes/7/responses/3')).toEqual([{ response: 'x'.repeat(10) }])
    expect(mounted.result.current.saveStatus).toBe('saved')
    expect(mounted.result.current.hasPendingWrites()).toBe(false)
  })

  it('trocar de pergunta salva na hora, e só espaços vale vazio', async () => {
    const mounted = await mountQuiz(UNTIMED, { [R1]: saved })
    goTo(mounted, 1)
    type(mounted, '   ')
    goTo(mounted, 2)
    await wait()
    expect(mounted.sent(R1)).toEqual([{ response: null }])
    expect(mounted.result.current.position).toBe(2)
    goTo(mounted, 1)
    const { view } = mounted.result.current
    expect(view.kind === 'quiz' && view.quiz.items[0].response).toBe('   ')
  })

  it('nunca há dois pedidos ao mesmo tempo, e o último texto vence', async () => {
    const first = held()
    const mounted = await mountQuiz(UNTIMED, { [R1]: first.route, [R2]: saved })
    goTo(mounted, 1)
    type(mounted, 'a')
    goTo(mounted, 2)
    type(mounted, 'b')
    goTo(mounted, 1)
    type(mounted, 'ab')
    goTo(mounted, 2)
    await wait(5000)
    expect(mounted.sent(R1)).toEqual([{ response: 'a' }])
    expect(mounted.sent(R2)).toEqual([])
    first.answer(0, Response.json({ position: 1, saved_at: LATE }))
    await wait()
    first.answer(1, Response.json({ position: 1, saved_at: LATE }))
    await wait()
    expect(mounted.sent(R1)).toEqual([{ response: 'a' }, { response: 'ab' }])
    expect(mounted.sent(R2)).toEqual([{ response: 'b' }])
  })

  it.each([
    ['sem rede', noNetwork, 2000],
    ['503', refuse(503), 2000],
    ['429 com Retry-After', refuse(429, null, { 'Retry-After': '5' }), 5000],
  ])('%s: tenta de novo sem perder o texto', async (_name, failure, delay) => {
    const mounted = await mountQuiz(UNTIMED, {
      [R1]: (init, call) => (call === 1 ? failure(init, call) : saved(init, call)),
    })
    goTo(mounted, 1)
    type(mounted, 'texto')
    await wait(2000)
    expect(mounted.result.current.saveStatus).toBe('retrying')
    expect(mounted.result.current.hasPendingWrites()).toBe(true)
    await wait(delay - 1)
    expect(mounted.sent(R1)).toHaveLength(1)
    await wait(1)
    expect(mounted.sent(R1)).toEqual([{ response: 'texto' }, { response: 'texto' }])
    expect(mounted.result.current.saveStatus).toBe('saved')
  })

  it('quando a internet volta, envia sem esperar', async () => {
    const mounted = await mountQuiz(UNTIMED, {
      [R1]: refuse(429, null, { 'Retry-After': '600' }),
    })
    goTo(mounted, 1)
    type(mounted, 'texto')
    mounted.rerender({ ...mounted.props, isOffline: true })
    await wait(2000)
    mounted.rerender({ ...mounted.props, isOffline: false })
    await wait()
    expect(mounted.sent(R1)).toHaveLength(2)
  })

  it('esconder a aba salva na hora', async () => {
    const mounted = await mountQuiz(UNTIMED, { [R1]: saved })
    goTo(mounted, 1)
    type(mounted, 'texto')
    const visibility = vi.spyOn(document, 'visibilityState', 'get')
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(mounted.sent(R1)).toEqual([])
    visibility.mockReturnValue('hidden')
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(mounted.sent(R1)).toEqual([{ response: 'texto' }])
    await wait()
  })

  it('sair da tela e sair da conta esperam o texto', async () => {
    const mounted = await mountQuiz(UNTIMED, { [R1]: saved })
    goTo(mounted, 1)
    type(mounted, 'um')
    expect(pendingLocalEditors(QUIZ_SCOPE)).toBe(1)
    await act(async () => void (await drainLocalWrites(QUIZ_SCOPE)))
    expect(mounted.sent(R1)).toEqual([{ response: 'um' }])
    type(mounted, 'dois')
    await act(() => mounted.result.current.flush())
    expect(mounted.result.current.hasPendingWrites()).toBe(false)
    type(mounted, 'três')
    mounted.unmount()
    expect(mounted.sent(R1)).toHaveLength(3)
    expect(pendingLocalEditors(QUIZ_SCOPE)).toBe(0)
    await wait()
  })

  it('texto recusado pelo servidor fica na tela com o motivo até ser mudado', async () => {
    const mounted = await mountQuiz(UNTIMED, { [R1]: refuse(422) })
    goTo(mounted, 1)
    type(mounted, 'ruim')
    await wait(2000)
    expect(mounted.result.current.failure?.message).toBe('quiz.error.response.message')
    expect(mounted.result.current.hasPendingWrites()).toBe(true)
    type(mounted, 'ru')
    expect(mounted.result.current.failure).toBeNull()
  })

  it('só leitura não muda nada', async () => {
    const mounted = await mountQuiz(UNTIMED)
    mounted.rerender({ ...mounted.props, readOnly: true })
    type(mounted, 'x')
    expect(mounted.result.current.hasPendingWrites()).toBe(false)
  })

  it('concluído em outra aba: mostra o resultado, sem erro solto', async () => {
    const mounted = await mountQuiz(UNTIMED, {
      [READ]: (_init, call) =>
        Response.json(call === 1 ? UNTIMED : { ...COMPLETED, deadline_at: null }),
      [R1]: refuse(409, 'quiz_not_answering'),
    })
    goTo(mounted, 1)
    type(mounted, 'atrasado')
    await wait(2000)
    expect(stateOf(mounted)).toBe('completed')
    expect(mounted.result.current).toMatchObject({
      failure: null,
      movedOn: true,
      timeUp: 'none',
      saveStatus: 'idle',
    })
    expect(mounted.result.current.hasPendingWrites()).toBe(false)
  })

  it('recusa com o tempo já passado diz que o último trecho não chegou', async () => {
    const mounted = await mountQuiz(ANSWERING, {
      [READ]: (_init, call) => Response.json(call === 1 ? ANSWERING : GRADING),
      [R1]: refuse(409, 'quiz_not_answering'),
    })
    goTo(mounted, 1)
    type(mounted, 'atrasado')
    await wait(2000)
    expect(stateOf(mounted)).toBe('grading')
    expect(mounted.result.current).toMatchObject({ movedOn: false, timeUp: 'last_part_lost' })
  })

  it('se a releitura também falha, diz o motivo', async () => {
    const mounted = await mountQuiz(UNTIMED, {
      [READ]: (_init, call) => (call === 1 ? Response.json(UNTIMED) : quizError(500)),
      [R1]: refuse(409, 'quiz_not_answering'),
    })
    goTo(mounted, 1)
    type(mounted, 'x')
    await wait(2000)
    expect(mounted.result.current.failure?.message).toBe('shared.apiError.http.message')
  })

  it('descartado em outra aba: volta às opções', async () => {
    const mounted = await mountQuiz(UNTIMED, { [R1]: refuse(404, 'quiz_not_found') })
    goTo(mounted, 1)
    type(mounted, 'x')
    await wait(2000)
    expect(stateOf(mounted)).toBe('setup')
    expect(mounted.result.current.failure?.message).toBe('quiz.error.notFound.message')
    expect(mounted.result.current.hasPendingWrites()).toBe(false)
  })

  it('conta trocada: a resposta atrasada da antiga é ignorada', async () => {
    const slow = held()
    const mounted = await mountQuiz(UNTIMED, { [CLOSE]: slow.route })
    act(() => mounted.result.current.finish())
    await wait()
    setSessionContext({ scope: { ...QUIZ_SCOPE, epoch: 2 }, csrfToken: 'outra' })
    slow.answer(0, Response.json(GRADING))
    await wait()
    expect(stateOf(mounted)).toBe('answering')
    expect(mounted.result.current.failure).toBeNull()
  })
})

describe('terminar', () => {
  it('fora das respostas não faz nada', async () => {
    const mounted = await mountQuiz(GRADING, { [CLOSE]: ok(GRADING) })
    act(() => mounted.result.current.finish())
    await wait()
    expect(mounted.sent(CLOSE)).toEqual([])
  })

  it('conta trocada durante a releitura: nada muda', async () => {
    const slow = held()
    const mounted = await mountQuiz(UNTIMED, {
      [READ]: (init, call) => (call === 1 ? Response.json(UNTIMED) : slow.route(init, call)),
      [CLOSE]: refuse(409, 'quiz_already_completed'),
    })
    act(() => mounted.result.current.finish())
    await wait()
    setSessionContext({ scope: { ...QUIZ_SCOPE, epoch: 2 }, csrfToken: 'outra' })
    slow.answer(0, Response.json(COMPLETED))
    await wait()
    expect(stateOf(mounted)).toBe('answering')
    expect(mounted.result.current.failure).toBeNull()
  })

  it('salva o que falta e só depois entrega', async () => {
    const slow = held()
    const mounted = await mountQuiz(UNTIMED, { [R1]: slow.route, [CLOSE]: ok(GRADING) })
    goTo(mounted, 1)
    type(mounted, 'fim')
    act(() => mounted.result.current.finish())
    await wait()
    expect(mounted.sent(CLOSE)).toEqual([])
    slow.answer(0, Response.json({ position: 1, saved_at: LATE }))
    await wait()
    expect(stateOf(mounted)).toBe('grading')
    expect(mounted.result.current.timeUp).toBe('none')
  })

  it('se o texto não salva, não entrega e diz por quê', async () => {
    const mounted = await mountQuiz(UNTIMED, { [R1]: noNetwork })
    goTo(mounted, 1)
    type(mounted, 'fim')
    act(() => mounted.result.current.finish())
    await wait()
    expect(mounted.result.current).toMatchObject({
      action: null,
      failure: { message: 'shared.apiError.network.message' },
    })
    expect(stateOf(mounted)).toBe('answering')
  })

  it('recusa do texto ao terminar relê uma vez só', async () => {
    const mounted = await mountQuiz(UNTIMED, {
      [READ]: (_init, call) => Response.json(call === 1 ? UNTIMED : GRADING),
      [R1]: refuse(409, 'quiz_not_answering'),
    })
    goTo(mounted, 1)
    type(mounted, 'fim')
    act(() => mounted.result.current.finish())
    await wait()
    expect(stateOf(mounted)).toBe('grading')
    expect(requestsTo(mounted.fetchMock, READ)).toHaveLength(2)
  })
})

describe('fim do tempo', () => {
  it('salva o trecho pendente, depois entrega, uma vez só', async () => {
    const order: string[] = []
    const mounted = await mountQuiz(ANSWERING, {
      [R1]: (init, call) => {
        order.push('texto')
        return saved(init, call)
      },
      [CLOSE]: () => {
        order.push('entrega')
        return Response.json(GRADING)
      },
    })
    goTo(mounted, 1)
    type(mounted, 'último')
    act(() => mounted.result.current.expire())
    act(() => mounted.result.current.expire())
    expect(mounted.result.current).toMatchObject({ expiring: true, action: 'finish' })
    type(mounted, 'tarde demais')
    await wait()
    expect(order).toEqual(['texto', 'entrega'])
    expect(stateOf(mounted)).toBe('grading')
    expect(mounted.result.current).toMatchObject({ timeUp: 'all_saved', expiring: false })
    act(() => mounted.result.current.expire())
    await wait()
    expect(order).toHaveLength(2)
  })

  it('salvamento recusado: avisa, e a correção abre do mesmo jeito', async () => {
    const mounted = await mountQuiz(ANSWERING, {
      [R1]: refuse(409, 'quiz_not_answering'),
      [CLOSE]: ok(GRADING),
    })
    goTo(mounted, 1)
    type(mounted, 'último')
    act(() => mounted.result.current.expire())
    await wait()
    expect(stateOf(mounted)).toBe('grading')
    expect(mounted.result.current).toMatchObject({ timeUp: 'last_part_lost', failure: null })
  })

  it('ao acordar sem rede, insiste até entregar', async () => {
    const mounted = await mountQuiz(ANSWERING, {
      [R1]: (init, call) => (call < 3 ? noNetwork(init, call) : saved(init, call)),
      [CLOSE]: (_init, call) => (call < 2 ? quizError(503) : Response.json(GRADING)),
    })
    goTo(mounted, 1)
    type(mounted, 'último')
    act(() => mounted.result.current.expire())
    await wait(20_000)
    expect(stateOf(mounted)).toBe('grading')
    expect(mounted.result.current.timeUp).toBe('all_saved')
  })

  it('entrega recusada: relê e mostra a etapa atual', async () => {
    const mounted = await mountQuiz(ANSWERING, {
      [READ]: (_init, call) => Response.json(call === 1 ? ANSWERING : COMPLETED),
      [CLOSE]: refuse(409, 'quiz_already_completed'),
    })
    act(() => mounted.result.current.expire())
    await wait()
    expect(stateOf(mounted)).toBe('completed')
    expect(mounted.result.current).toMatchObject({ expiring: false, timeUp: 'all_saved' })
  })

  it('para de insistir quando a tela sai', async () => {
    const mounted = await mountQuiz(ANSWERING, { [CLOSE]: noNetwork })
    act(() => mounted.result.current.expire())
    await wait()
    mounted.unmount()
    await wait(60_000)
    expect(mounted.sent(CLOSE)).toHaveLength(1)
  })

  it('a tela sai antes de o texto salvar: não entrega sozinha', async () => {
    const mounted = await mountQuiz(ANSWERING, { [R1]: noNetwork, [CLOSE]: ok(GRADING) })
    goTo(mounted, 1)
    type(mounted, 'x')
    act(() => mounted.result.current.expire())
    await wait()
    mounted.unmount()
    await wait(60_000)
    expect(mounted.sent(CLOSE)).toEqual([])
  })

  it('se o "Terminar" chega primeiro, o aviso do tempo ainda aparece', async () => {
    const slow = held()
    const mounted = await mountQuiz(ANSWERING, { [CLOSE]: slow.route })
    act(() => mounted.result.current.finish())
    await wait()
    act(() => mounted.result.current.expire())
    await wait()
    slow.answer(0, Response.json(GRADING))
    await wait()
    slow.answer(1, Response.json(GRADING))
    await wait()
    expect(stateOf(mounted)).toBe('grading')
    expect(mounted.result.current).toMatchObject({ expiring: false, timeUp: 'all_saved' })
  })

  it('terminar e o fim do tempo juntos dão uma correção só', async () => {
    const slow = held()
    const mounted = await mountQuiz(ANSWERING, { [CLOSE]: slow.route, [MARKS]: ok(GRADING) })
    act(() => mounted.result.current.finish())
    await wait()
    act(() => mounted.result.current.expire())
    await wait()
    slow.answer(1, Response.json(GRADING))
    await wait()
    act(() => mounted.result.current.setMark(3, 'partial'))
    slow.answer(0, Response.json(GRADING))
    await wait()
    const { view } = mounted.result.current
    expect(view.kind === 'quiz' && view.quiz.items[2]).toMatchObject({ mark: 'partial' })
    expect(mounted.result.current.timeUp).toBe('all_saved')
  })
})

describe('corrigir', () => {
  it('marcas tocadas durante um envio vão juntas no próximo', async () => {
    const slow = held()
    const mounted = await mountQuiz(GRADING, { [MARKS]: slow.route })
    act(() => mounted.result.current.setMark(3, 'correct'))
    act(() => mounted.result.current.setMark(4, 'partial'))
    act(() => mounted.result.current.setMark(5, 'wrong'))
    expect(mounted.result.current.saveStatus).toBe('saving')
    slow.answer(0, Response.json(GRADING))
    await wait()
    expect(mounted.sent(MARKS)).toEqual([
      { marks: [{ position: 3, mark: 'correct' }] },
      {
        marks: [
          { position: 4, mark: 'partial' },
          { position: 5, mark: 'wrong' },
        ],
      },
    ])
  })

  it('marcar as que faltam vai num pedido só e não muda as outras', async () => {
    const mounted = await mountQuiz(GRADING, { [MARKS]: ok(GRADING) })
    act(() => mounted.result.current.markRest())
    await wait()
    expect(mounted.sent(MARKS)).toEqual([
      { marks: [3, 4, 5].map((position) => ({ position, mark: 'wrong' })) },
    ])
    const { view } = mounted.result.current
    expect(
      view.kind === 'quiz' && view.quiz.state === 'grading' && view.quiz.items.map((i) => i.mark),
    ).toEqual(['correct', 'partial', 'wrong', 'wrong', 'wrong'])
  })

  it('marca sem rede tenta de novo, e na hora quando a internet volta', async () => {
    const mounted = await mountQuiz(GRADING, { [MARKS]: noNetwork })
    mounted.rerender({ ...mounted.props, isOffline: true })
    act(() => mounted.result.current.setMark(3, 'wrong'))
    await wait()
    expect(mounted.result.current.saveStatus).toBe('retrying')
    mounted.rerender({ ...mounted.props, isOffline: false })
    await wait()
    expect(mounted.sent(MARKS)).toHaveLength(2)
  })

  it('marcar fora da correção não faz nada', async () => {
    const mounted = await mountQuiz(COMPLETED)
    act(() => mounted.result.current.setMark(1, 'wrong'))
    act(() => mounted.result.current.markRest())
    expect(mounted.result.current.hasPendingWrites()).toBe(false)
  })

  it.each([
    ['com recompensa', COMPLETION.reward, 1],
    ['sem recompensa', null, 0],
  ])('concluir salva as marcas antes; %s', async (_name, reward, calls) => {
    const mounted = await mountQuiz(GRADING, {
      [MARKS]: ok(GRADING),
      [COMPLETE]: ok({ ...COMPLETION, reward }),
    })
    act(() => mounted.result.current.markRest())
    act(() => mounted.result.current.complete())
    await wait()
    expect(stateOf(mounted)).toBe('completed')
    expect(mounted.result.current.reward).toEqual(reward)
    expect(mounted.props.onReward).toHaveBeenCalledTimes(calls)
  })

  it('servidor diz que falta marca: relê, sem erro solto', async () => {
    const mounted = await mountQuiz(GRADING, { [COMPLETE]: refuse(409, 'quiz_marks_incomplete') })
    act(() => mounted.result.current.complete())
    await wait()
    expect(requestsTo(mounted.fetchMock, READ)).toHaveLength(2)
    expect(mounted.result.current).toMatchObject({ failure: null, movedOn: false, timeUp: 'none' })
  })

  it('concluído em outra aba ao marcar ou concluir: mostra o resultado sem erro solto', async () => {
    const mounted = await mountQuiz(GRADING, {
      [READ]: (_init, call) => Response.json(call === 1 ? GRADING : COMPLETED),
      [MARKS]: refuse(409, 'quiz_not_grading'),
    })
    act(() => mounted.result.current.setMark(3, 'correct'))
    await wait()
    expect(stateOf(mounted)).toBe('completed')
    expect(mounted.result.current).toMatchObject({ failure: null, movedOn: true })
    expect(mounted.result.current.hasPendingWrites()).toBe(false)

    const second = await mountQuiz(GRADING, {
      [READ]: (_init, call) => Response.json(call === 1 ? GRADING : COMPLETED),
      [MARKS]: ok(GRADING),
      [COMPLETE]: refuse(409, 'quiz_not_grading'),
    })
    act(() => second.result.current.complete())
    await wait()
    expect(stateOf(second)).toBe('completed')
    expect(second.result.current).toMatchObject({ failure: null, movedOn: true })
  })
})

describe('trazer os errados', () => {
  const requeued = (mounted: Mounted) => act(() => mounted.result.current.bringBack())

  it('a fila de revisões não foi: não chama a API', async () => {
    const mounted = await mountQuiz(
      COMPLETED,
      { [REQUEUE_ROUTE]: ok(REQUEUE) },
      { onBeforeRequeue: () => Promise.resolve(false) },
    )
    requeued(mounted)
    await wait()
    expect(mounted.sent(REQUEUE_ROUTE)).toEqual([])
    expect(mounted.result.current).toMatchObject({ action: null, requeue: null })
  })

  it('traz e entrega os cartões à página', async () => {
    const mounted = await mountQuiz(COMPLETED, { [REQUEUE_ROUTE]: ok(REQUEUE) })
    requeued(mounted)
    await wait()
    expect(mounted.props.onRequeued).toHaveBeenCalledExactlyOnceWith(REQUEUE)
    expect(mounted.result.current.requeue).toEqual(REQUEUE)
    const { view } = mounted.result.current
    expect(view.kind === 'quiz' && view.quiz).toMatchObject({ requeued_at: REQUEUE.generated_at })
  })

  it('falha ao gravar neste aparelho: repete só a gravação local, mesmo sem internet', async () => {
    const onRequeued = vi
      .fn<(result: QuizRequeue) => Promise<void>>()
      .mockRejectedValueOnce(new Error('banco local'))
      .mockRejectedValueOnce(new Error('banco local'))
      .mockResolvedValue(undefined)
    const mounted = await mountQuiz(COMPLETED, { [REQUEUE_ROUTE]: ok(REQUEUE) }, { onRequeued })
    requeued(mounted)
    await wait()
    expect(mounted.result.current).toMatchObject({
      requeue: REQUEUE,
      failure: null,
      action: null,
      deviceUpdate: 'failed',
    })
    mounted.rerender({ ...mounted.props, isOffline: true })
    act(() => mounted.result.current.updateDevice())
    act(() => mounted.result.current.updateDevice())
    expect(mounted.result.current.deviceUpdate).toBe('saving')
    await wait()
    expect(mounted.result.current.deviceUpdate).toBe('failed')
    act(() => mounted.result.current.updateDevice())
    await wait()
    expect(mounted.result.current.deviceUpdate).toBe('idle')
    expect(onRequeued.mock.calls).toEqual([[REQUEUE], [REQUEUE], [REQUEUE]])
    expect(mounted.sent(REQUEUE_ROUTE)).toHaveLength(1)
    act(() => mounted.result.current.updateDevice())
    expect(onRequeued).toHaveBeenCalledTimes(3)
  })

  it('espera a gravação local antes de liberar a tela', async () => {
    let finish = () => {}
    const onRequeued = () => new Promise<void>((resolve) => (finish = resolve))
    const mounted = await mountQuiz(COMPLETED, { [REQUEUE_ROUTE]: ok(REQUEUE) }, { onRequeued })
    requeued(mounted)
    await wait()
    expect(mounted.result.current).toMatchObject({ action: 'requeue', deviceUpdate: 'saving' })
    finish()
    await wait()
    expect(mounted.result.current).toMatchObject({ action: null, deviceUpdate: 'idle' })
  })

  it('sair para novo simulado enquanto grava localmente ignora resultado atrasado', async () => {
    let fail = () => {}
    let resolve = () => {}
    const onRequeued = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('banco local'))
      .mockImplementationOnce(
        () => new Promise<void>((_res, rej) => (fail = () => rej(new Error('atrasado')))),
      )
      .mockRejectedValueOnce(new Error('banco local'))
      .mockImplementationOnce(() => new Promise<void>((res) => (resolve = res)))
    const mounted = await mountQuiz(COMPLETED, { [REQUEUE_ROUTE]: ok(REQUEUE) }, { onRequeued })
    requeued(mounted)
    await wait()
    expect(mounted.result.current.deviceUpdate).toBe('failed')

    act(() => mounted.result.current.updateDevice())
    expect(mounted.result.current.deviceUpdate).toBe('saving')
    act(() => mounted.result.current.startOver())
    await wait()
    expect(stateOf(mounted)).toBe('setup')
    fail()
    await wait()
    expect(mounted.result.current.deviceUpdate).toBe('idle')

    act(() => mounted.result.current.open(7))
    await wait()
    requeued(mounted)
    await wait()
    expect(mounted.result.current.deviceUpdate).toBe('failed')
    act(() => mounted.result.current.updateDevice())
    expect(mounted.result.current.deviceUpdate).toBe('saving')
    act(() => mounted.result.current.startOver())
    await wait()
    resolve()
    await wait()
    expect(mounted.result.current.deviceUpdate).toBe('idle')
  })

  it('defeito ao enviar as revisões: diz que deu errado', async () => {
    const mounted = await mountQuiz(
      COMPLETED,
      {},
      { onBeforeRequeue: () => Promise.reject(new Error('defeito')) },
    )
    requeued(mounted)
    await wait()
    expect(mounted.result.current.failure?.message).toBe('quiz.error.unexpected.message')
  })

  it('textos vencidos: diz o motivo', async () => {
    const mounted = await mountQuiz(COMPLETED, {
      [REQUEUE_ROUTE]: refuse(409, 'quiz_texts_expired'),
    })
    requeued(mounted)
    await wait()
    expect(mounted.result.current.failure?.message).toBe('quiz.error.textsExpired.message')
  })
})

describe('sair do simulado', () => {
  it('descartar volta às opções e esquece o texto pendente', async () => {
    const mounted = await mountQuiz(UNTIMED, { [DISCARD]: ok({ id: 7, state: 'abandoned' }) })
    goTo(mounted, 1)
    type(mounted, 'x')
    act(() => mounted.result.current.discard(7))
    await wait()
    expect(mounted.result.current.view).toMatchObject({ kind: 'setup', arrivals: 1 })
    await wait(10_000)
    expect(mounted.sent(R1)).toEqual([])
  })

  it('descartar, nas opções, um que já foi concluído só atualiza as opções', async () => {
    const mounted = mount({ [DISCARD]: refuse(409, 'quiz_already_completed') })
    await wait()
    act(() => mounted.result.current.discard(7))
    await wait()
    expect(requestsTo(mounted.fetchMock, LIST)).toHaveLength(2)
    expect(mounted.result.current.failure).toBeNull()
  })

  it('novo simulado limpa o resultado anterior', async () => {
    const mounted = await mountQuiz(GRADING, { [COMPLETE]: ok(COMPLETION) })
    act(() => mounted.result.current.complete())
    await wait()
    act(() => mounted.result.current.startOver())
    await wait()
    expect(mounted.result.current).toMatchObject({
      view: { kind: 'setup', arrivals: 1 },
      reward: null,
      requeue: null,
    })
  })

  it('falha ao voltar às opções fica na tela atual', async () => {
    const mounted = await mountQuiz(COMPLETED, {
      [LIST]: (_init, call) => (call === 1 ? Response.json(OPTIONS) : quizError(500)),
    })
    act(() => mounted.result.current.startOver())
    await wait()
    expect(stateOf(mounted)).toBe('completed')
    expect(mounted.result.current.failure?.message).toBe('shared.apiError.http.message')
  })
})
