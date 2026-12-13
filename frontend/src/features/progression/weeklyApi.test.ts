import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { requestsTo, routeFetch } from '../../test/fetchRoutes'
import { readSource } from '../../test/readSource'
import { fetchWeeklyProgress, parseWeeklyProgress } from './weeklyApi'

const raw: unknown = JSON.parse(readSource('../tests/fixtures/weekly_progress.json'))

type Path = readonly (string | number)[]

/** A fixture do servidor com um campo trocado; `undefined` apaga o campo. */
function withField(path: Path, value: unknown): unknown {
  const copy = structuredClone(raw) as Record<string | number, unknown>
  const last = path[path.length - 1]!
  const parent = path
    .slice(0, -1)
    .reduce<Record<string | number, unknown>>(
      (node, key) => node[key] as Record<string | number, unknown>,
      copy,
    )
  if (value === undefined) Reflect.deleteProperty(parent, last)
  else parent[last] = value
  return copy
}

function daily(dates: readonly string[]): unknown {
  return dates.map((date) => ({ date, focus_minutes: 0 }))
}

const OVERDUE = { code: 'overdue_missions', count: 1 }

describe('parseWeeklyProgress', () => {
  it('lê exatamente a fixture do servidor', () => {
    expect(parseWeeklyProgress(raw)).toEqual(raw)
  })

  it.each<[string, Path, unknown]>([
    ['semana passada', ['week'], 'previous'],
    ['retenção sem revisão', ['totals', 'retention_percent'], null],
    ['retenção zero', ['comparison', 'retention_percent'], 0],
    ['nada merece atenção', ['attention'], []],
    ['semana sem simulado', ['quiz_results'], null],
    ['avaliação que não atendeu', ['attention', 2, 'verdict'], 'nao_atende'],
  ])('aceita: %s', (_case, path, value) => {
    const changed = withField(path, value)
    expect(parseWeeklyProgress(changed)).toEqual(changed)
  })

  // Uma aba aberta antes do deploy lê a resposta nova: o que ela não conhece fica de fora.
  it.each<[string, Path]>([
    ['na raiz', ['extra']],
    ['no período', ['period', 'extra']],
    ['nos totais', ['totals', 'extra']],
    ['num dia', ['daily_focus', 0, 'extra']],
    ['na contagem', ['attention', 0, 'extra']],
    ['na contagem, com o nome de um campo da avaliação', ['attention', 0, 'mission_id']],
    ['na avaliação', ['attention', 2, 'extra']],
    ['nos simulados', ['quiz_results', 'extra']],
  ])('ignora o campo desconhecido %s', (_case, path) => {
    expect(parseWeeklyProgress(withField(path, 1))).toEqual(raw)
  })

  it.each<[string, Path]>([
    ['a semana', ['week']],
    ['o fim do período', ['period', 'end']],
    ['a comparação', ['comparison']],
    ['o foco de um dia', ['daily_focus', 0, 'focus_minutes']],
    ['a contagem', ['attention', 0, 'count']],
    ['o código', ['attention', 0, 'code']],
    ['o veredito', ['attention', 2, 'verdict']],
    ['as marcas erradas', ['quiz_results', 'wrong']],
  ])('recusa com erro de formato quando falta %s', (_case, path) => {
    expect(() => parseWeeklyProgress(withField(path, undefined))).toThrow(
      expect.objectContaining({ kind: 'format' }),
    )
  })

  it.each<[string, Path, unknown]>([
    ['simulados faltando nos totais', ['totals', 'quizzes_completed'], undefined],
    ['simulados negativos', ['comparison', 'quizzes_completed'], -1],
    ['resultado dos simulados faltando', ['quiz_results'], undefined],
    ['marcas quebradas', ['quiz_results', 'partial'], 1.5],
    ['chave faltando na raiz', ['timezone'], undefined],
    ['fuso vazio', ['timezone'], ' '],
    ['semana desconhecida', ['week'], 'next'],
    ['período nulo', ['period'], null],
    ['data fora do formato', ['period', 'start'], '07/12/2026'],
    ['data que não existe', ['period', 'end'], '2026-12-32'],
    ['período ao contrário', ['period', 'end'], '2026-12-06'],
    ['fim depois do domingo', ['period', 'end'], '2026-12-14'],
    ['comparação sem datas', ['comparison_period'], []],
    ['foco negativo', ['totals', 'focus_minutes'], -1],
    ['missões quebradas', ['totals', 'missions_completed'], 1.5],
    ['cartões em texto', ['comparison', 'flashcards_reviewed'], '60'],
    ['retenção acima de 100', ['totals', 'retention_percent'], 101],
    ['retenção faltando', ['totals', 'retention_percent'], undefined],
    ['foco por dia fora de lista', ['daily_focus'], {}],
    [
      'dia faltando',
      ['daily_focus'],
      daily(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']),
    ],
    ['dia fora de ordem', ['daily_focus', 1, 'date'], '2026-12-09'],
    ['dia com foco inválido', ['daily_focus', 1, 'focus_minutes'], null],
    ['atenção fora de lista', ['attention'], {}],
    ['atenção com mais de três itens', ['attention'], [OVERDUE, OVERDUE, OVERDUE, OVERDUE]],
    ['contagem zero', ['attention', 0, 'count'], 0],
    ['código desconhecido', ['attention', 0, 'code'], 'other'],
    ['item que não é objeto', ['attention', 0], 'overdue_missions'],
    ['veredito desconhecido', ['attention', 2, 'verdict'], 'atende'],
    ['missão sem id', ['attention', 2, 'mission_id'], 0],
    ['título vazio', ['attention', 2, 'title'], '  '],
  ])('recusa com erro de formato: %s', (_case, path, value) => {
    const read = () => parseWeeklyProgress(withField(path, value))
    expect(read).toThrow(ApiError)
    expect(read).toThrow(expect.objectContaining({ kind: 'format' }))
  })
})

describe('fetchWeeklyProgress', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    [undefined, 'GET /api/progress/weekly'],
    ['current', 'GET /api/progress/weekly?week=current'],
    ['previous', 'GET /api/progress/weekly?week=previous'],
  ] as const)('com a semana %s, pede %s e repassa o cancelamento', async (week, route) => {
    const fetchMock = routeFetch({ [route]: () => Response.json(raw) })
    const controller = new AbortController()

    expect(await fetchWeeklyProgress(week, controller.signal)).toEqual(raw)

    const [request] = requestsTo(fetchMock, route)
    controller.abort()
    expect(request?.signal?.aborted).toBe(true)
  })
})
