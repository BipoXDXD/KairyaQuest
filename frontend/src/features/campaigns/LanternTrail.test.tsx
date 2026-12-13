import { createRef } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import { openLocalDatabase } from '../../shared/storage/localDatabase'
import { saveSnapshot } from '../../shared/storage/snapshotCache'
import { fakeAudio, memoryStorage, type FakeAudio } from '../../test/audioDoubles'
import { requestsTo, routeFetch } from '../../test/fetchRoutes'
import { flushPendingEffects } from '../../test/flushEffects'
import { HTTP_FAILURE_TEXT, renderWithI18n } from '../../test/i18n'
import type { Availability, Mission } from '../../shared/types/mission'
import { LanternTrail, type LanternTrailHandle } from './index'
import { LANTERN_REVEAL_KEY } from './lanternReveal'
import type { Plan, PlanDay, PlanSpecial } from './types'

/** Uma diaria revelada; o conteudo nao aparece na trilha (R10), so a disponibilidade importa. */
function diaria(id: number, day: string, availability: Availability): Mission {
  return {
    id,
    instructions: `Missao do dia ${day}`,
    completion_criterion: `Criterio do dia ${day}`,
    difficulty: 2,
    estimated_minutes: 45,
    mission_type: 'diaria',
    day,
    deadline: '2026-09-25T00:00:00-03:00',
    state: availability === 'concluida' ? 'concluida' : 'pendente',
    availability,
    started_at: null,
    completed_at: null,
    xp: 40,
    actual_duration_minutes: null,
    verification: null,
    evidence: null,
    evaluation: null,
    reschedules: [],
  }
}

const DIAS = [
  '2026-09-21',
  '2026-09-22',
  '2026-09-23',
  '2026-09-24',
  '2026-09-25',
  '2026-09-26',
  '2026-09-27',
]

/** Revelada ate `reveladosAte` (indice, inclusive); depois disso, so o bau (sem missao). */
function semana(disponibilidades: Availability[], reveladosAte: number): PlanDay[] {
  return DIAS.map((day, index) => {
    const availability = disponibilidades[index]
    return {
      day,
      availability,
      mission: index <= reveladosAte ? diaria(index + 1, day, availability) : null,
    }
  })
}

const especialBloqueada: PlanSpecial = { availability: 'bloqueada', progress: 1, mission: null }

function especial(availability: Availability): PlanSpecial {
  return {
    availability,
    progress: 0,
    mission: {
      ...diaria(99, '2026-09-24', availability),
      mission_type: 'especial',
      day: null,
      xp: 660,
    },
  }
}

/** O caso do plano: tres acesas, uma apagada, hoje (quinta) disponivel, sexta a domingo por vir. */
const SEMANA_MISTA: Availability[] = [
  'concluida',
  'concluida',
  'perdida',
  'concluida',
  'disponivel',
  'bloqueada',
  'bloqueada',
]

function plano(
  disponibilidades: Availability[] = SEMANA_MISTA,
  reveladosAte = 4,
  special: PlanSpecial = especialBloqueada,
): Plan {
  return { week_start: '2026-09-21', days: semana(disponibilidades, reveladosAte), special }
}

function currentPlanJson(plan: Plan | null, streak = 0, daysToMilestone = 7): Response {
  return Response.json({ plan, streak, days_to_milestone: daysToMilestone })
}

function servir(plan: Plan | null) {
  return routeFetch({ 'GET /api/plans/current': () => currentPlanJson(plan) })
}

async function diasDaTrilha(): Promise<HTMLElement[]> {
  return screen.findAllByTestId('trail-day')
}

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  })
}

const statusDe = (item: HTMLElement) => within(item).getByTestId('lantern-status')

describe('LanternTrail', () => {
  afterEach(() => {
    setVisibility('visible')
    vi.unstubAllGlobals()
  })

  it('anuncia o carregamento numa regiao viva, sob o titulo da trilha', () => {
    routeFetch({ 'GET /api/plans/current': () => new Promise<Response>(() => undefined) })
    renderWithI18n(<LanternTrail />)
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'Trilha de lanternas da semana',
    )
    expect(screen.getByRole('status')).toHaveTextContent('Consultando a trilha…')
    expect(screen.getByTestId('trail-loading')).toBeInTheDocument()
  })

  it('a regiao da trilha e uma section nomeada pelo titulo', () => {
    routeFetch({ 'GET /api/plans/current': () => new Promise<Response>(() => undefined) })
    renderWithI18n(<LanternTrail />)
    const regiao = screen.getByTestId('campaign-trail')
    expect(regiao.tagName).toBe('SECTION')
    expect(screen.getByRole('region', { name: 'Trilha de lanternas da semana' })).toBe(regiao)
  })

  it('no erro, avisa com a mensagem e o Tentar novamente busca de novo', async () => {
    const fetchMock = routeFetch({
      'GET /api/plans/current': (_init, call) =>
        call === 1 ? new Response(null, { status: 503 }) : currentPlanJson(plano()),
    })
    renderWithI18n(<LanternTrail />)

    const alerta = await screen.findByRole('alert')
    expect(alerta).toHaveTextContent('Falha ao carregar a trilha.')
    expect(alerta).toHaveTextContent(HTTP_FAILURE_TEXT['pt-BR'])

    fireEvent.click(within(alerta).getByRole('button', { name: 'Tentar novamente' }))
    expect(await diasDaTrilha()).toHaveLength(7)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('a aba que volta durante a carga inicial, com o GET falhando, termina no erro com Tentar novamente', async () => {
    let resolverInicial: (resposta: Response) => void = () => undefined
    routeFetch({
      'GET /api/plans/current': (_init, call) => {
        if (call === 1)
          return new Promise<Response>((resolve) => {
            resolverInicial = resolve
          })
        if (call === 2) return new Response(null, { status: 503 })
        return currentPlanJson(plano())
      },
    })
    renderWithI18n(<LanternTrail />)
    expect(screen.getByTestId('trail-loading')).toBeInTheDocument()

    act(() => {
      setVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const alerta = await screen.findByTestId('trail-error')
    expect(alerta).toHaveTextContent(HTTP_FAILURE_TEXT['pt-BR'])

    await act(async () => {
      resolverInicial(Response.json({ plan: plano() }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.getByTestId('trail-error')).toBeInTheDocument()
    expect(screen.queryByTestId('trail-loading')).not.toBeInTheDocument()

    fireEvent.click(within(alerta).getByRole('button', { name: 'Tentar novamente' }))
    expect(await diasDaTrilha()).toHaveLength(7)
  })

  it('sem plano na semana e um estado proprio, sem trilha, e diz que a sequencia nao quebra', async () => {
    servir(null)
    renderWithI18n(<LanternTrail />)
    const semPlano = await screen.findByTestId('trail-no-plan')
    expect(semPlano).toHaveTextContent('Sem plano nesta semana.')
    expect(semPlano).toHaveTextContent('Um dia sem plano não quebra a sequência')
    expect(screen.queryByTestId('trail-day')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('mostra sete lanternas na ordem, com o dia da semana sem conversao de fuso, e a semana', async () => {
    const fetchMock = servir(plano())
    renderWithI18n(<LanternTrail />)

    const lista = await screen.findByRole('list', { name: 'Lanternas da semana' })
    const itens = within(lista).getAllByTestId('trail-day')
    // O processo de teste roda em Asia/Tokyo (vite.config.ts): a data civil
    // nao pode passar por fuso -- quem guarda a regra e `shared/lib/civilDate`.
    expect(itens.map((li) => li.querySelector('time')?.textContent)).toEqual([
      'segunda-feira',
      'terça-feira',
      'quarta-feira',
      'quinta-feira',
      'sexta-feira',
      'sábado',
      'domingo',
    ])
    expect(itens.map((li) => li.dataset.day)).toEqual(DIAS)
    expect(itens[0].querySelector('time')).toHaveAttribute('datetime', '2026-09-21')
    expect(screen.getByTestId('trail-week')).toHaveTextContent('Semana de segunda-feira, 21/09.')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('semana carregada: estados, textos exatos, hoje, resumo e progresso da especial', async () => {
    servir(plano())
    renderWithI18n(<LanternTrail />)

    const itens = await diasDaTrilha()
    expect(itens.map((li) => li.dataset.state)).toEqual([
      'lit',
      'lit',
      'out',
      'lit',
      'future',
      'future',
      'future',
    ])
    expect(itens.map((li) => li.dataset.availability)).toEqual(SEMANA_MISTA)
    expect(itens.map((li) => statusDe(li).textContent)).toEqual([
      'Acesa: diária concluída',
      'Acesa: diária concluída',
      'Apagada: sem diária neste dia',
      'Acesa: diária concluída',
      'Pronta: dá tempo hoje',
      'Ainda por vir',
      'Ainda por vir',
    ])

    const hoje = screen.getAllByTestId('trail-today')
    expect(hoje).toHaveLength(1)
    expect(hoje[0]).toHaveTextContent('Hoje')
    expect(itens[4].contains(hoje[0])).toBe(true)

    expect(screen.getByTestId('lantern-summary')).toHaveTextContent(
      '3 de 7 lanternas acesas nesta semana',
    )

    const grande = screen.getByTestId('trail-special')
    expect(grande).toHaveAttribute('data-state', 'future')
    expect(grande).toHaveAttribute('data-availability', 'bloqueada')
    expect(statusDe(grande)).toHaveTextContent('Lanterna grande: acende com 7 dias seguidos')
    expect(within(grande).getByTestId('trail-special-progress')).toHaveTextContent(
      'Progresso até a especial: 1 de 7',
    )
  })

  it('a lanterna acesa brilha; as demais nao', async () => {
    servir(plano())
    renderWithI18n(<LanternTrail />)
    const itens = await diasDaTrilha()
    expect(itens.map((li) => li.classList.contains('shadow-glow-lantern'))).toEqual([
      true,
      true,
      false,
      true,
      false,
      false,
      false,
    ])
    expect(screen.getByTestId('trail-special')).not.toHaveClass('shadow-glow-lantern')
  })

  it('cada estado tem texto visivel e o glifo e decorativo, com a forma do estado', async () => {
    servir(plano())
    renderWithI18n(<LanternTrail />)
    const itens = [...(await diasDaTrilha()), screen.getByTestId('trail-special')]
    for (const item of itens) {
      const status = statusDe(item)
      expect(status.textContent).not.toBe('')
      expect(status).not.toHaveClass('sr-only')
      expect(status).not.toHaveAttribute('aria-hidden')
      const glifo = item.querySelector('svg')
      expect(glifo).toHaveAttribute('aria-hidden', 'true')
      expect(glifo).toHaveAttribute('data-state', item.dataset.state)
    }
  })

  it('a especial concluida acende (grande) e a expirada apaga, sem mostrar o progresso', async () => {
    servir(plano(SEMANA_MISTA, 4, especial('concluida')))
    const { unmount } = renderWithI18n(<LanternTrail />)
    let grande = await screen.findByTestId('trail-special')
    expect(grande).toHaveAttribute('data-state', 'lit')
    expect(grande).toHaveClass('shadow-glow-lantern')
    expect(statusDe(grande)).toHaveTextContent('Lanterna grande acesa: especial concluída')
    expect(within(grande).queryByTestId('trail-special-progress')).not.toBeInTheDocument()
    // A grande nao entra na conta das sete diarias.
    expect(screen.getByTestId('lantern-summary')).toHaveTextContent(
      '3 de 7 lanternas acesas nesta semana',
    )
    unmount()

    servir(plano(SEMANA_MISTA, 4, especial('expirada')))
    renderWithI18n(<LanternTrail />)
    grande = await screen.findByTestId('trail-special')
    expect(grande).toHaveAttribute('data-state', 'out')
    expect(statusDe(grande)).toHaveTextContent(
      'Lanterna grande apagada: a especial desta semana passou',
    )
  })

  it('a especial perdida apaga; sem plano, fica por vir com o texto de acender em 7 dias', async () => {
    servir(plano(SEMANA_MISTA, 4, especial('perdida')))
    const { unmount } = renderWithI18n(<LanternTrail />)
    let grande = await screen.findByTestId('trail-special')
    expect(grande).toHaveAttribute('data-state', 'out')
    expect(statusDe(grande)).toHaveTextContent(
      'Lanterna grande apagada: a especial desta semana passou',
    )
    unmount()

    servir(plano(SEMANA_MISTA, 4, especial('fora_do_plano')))
    renderWithI18n(<LanternTrail />)
    grande = await screen.findByTestId('trail-special')
    // O glifo e o texto concordam: futura, nunca "apagada".
    expect(grande).toHaveAttribute('data-state', 'future')
    expect(statusDe(grande)).toHaveTextContent('Lanterna grande: acende com 7 dias seguidos')
    expect(within(grande).queryByTestId('trail-special-progress')).not.toBeInTheDocument()
  })

  it('a especial aberta fica pronta, e a grande usa o glifo grande', async () => {
    servir(plano(SEMANA_MISTA, 4, especial('disponivel')))
    renderWithI18n(<LanternTrail />)
    const grande = await screen.findByTestId('trail-special')
    expect(statusDe(grande)).toHaveTextContent('Lanterna grande pronta: a especial está aberta')
    const largura = (li: HTMLElement) => Number(li.querySelector('svg')?.getAttribute('width'))
    expect(largura(grande)).toBeGreaterThan(largura((await diasDaTrilha())[0]))
  })

  it('plano criado na quarta: os dias sem plano nao aparecem como apagados', async () => {
    servir(
      plano(
        [
          'fora_do_plano',
          'fora_do_plano',
          'concluida',
          'disponivel',
          'bloqueada',
          'bloqueada',
          'bloqueada',
        ],
        3,
      ),
    )
    renderWithI18n(<LanternTrail />)

    const itens = await diasDaTrilha()
    for (const item of itens.slice(0, 2)) {
      expect(item).toHaveAttribute('data-state', 'future')
      expect(statusDe(item)).toHaveTextContent('Sem plano neste dia')
    }
    for (const item of itens) {
      expect(statusDe(item).textContent).not.toContain('Apagada')
    }
    expect(screen.getByTestId('lantern-summary')).toHaveTextContent(
      '1 de 7 lanternas acesas nesta semana',
    )
  })

  it('semana sem nenhuma lanterna acesa: so o resumo neutro, sem mensagem de falta', async () => {
    servir(
      plano(
        [
          'disponivel',
          'bloqueada',
          'bloqueada',
          'bloqueada',
          'bloqueada',
          'bloqueada',
          'bloqueada',
        ],
        0,
      ),
    )
    renderWithI18n(<LanternTrail />)

    await diasDaTrilha()
    expect(screen.getByTestId('lantern-summary')).toHaveTextContent(
      '0 de 7 lanternas acesas nesta semana',
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByTestId('campaign-trail').textContent).not.toMatch(
      /perd|quebr|apagada|última chance/i,
    )
  })

  it('marca como hoje so o ultimo dia revelado; com a semana revelada, o domingo', async () => {
    servir(plano(Array<Availability>(7).fill('concluida'), 6))
    renderWithI18n(<LanternTrail />)
    const hoje = await screen.findAllByTestId('trail-today')
    expect(hoje).toHaveLength(1)
    expect((await diasDaTrilha())[6].contains(hoje[0])).toBe(true)
    expect(screen.getByTestId('lantern-summary')).toHaveTextContent(
      '7 de 7 lanternas acesas nesta semana',
    )
  })

  it('nenhum dia revelado: nenhum marcador de hoje', async () => {
    servir(plano(Array<Availability>(7).fill('bloqueada'), -1))
    renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    expect(screen.queryByTestId('trail-today')).not.toBeInTheDocument()
  })

  it('nao lista o conteudo das missoes (R10)', async () => {
    servir(plano())
    renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    expect(screen.queryByText(/Missao do dia/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('trail-mission')).not.toBeInTheDocument()
  })

  it('com lanterna disponivel e sem navegacao, orienta em texto; nao ha botao', async () => {
    servir(plano())
    renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    expect(screen.getByTestId('trail-go-headquarters')).toHaveTextContent(
      'Conclua esta missão no Quartel-General.',
    )
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('trail-go-headquarters')).toHaveLength(1)
  })

  it('com a acao de navegacao, a lanterna disponivel oferece ir ao Quartel-General', async () => {
    servir(plano())
    const irAoQuartel = vi.fn()
    renderWithI18n(<LanternTrail onOpenHeadquarters={irAoQuartel} />)
    await diasDaTrilha()

    const botao = screen.getByRole('button', { name: 'Ir ao Quartel-General' })
    expect(botao).toBe(screen.getByTestId('trail-go-headquarters'))
    fireEvent.click(botao)
    expect(irAoQuartel).toHaveBeenCalledTimes(1)
  })

  it('so a especial disponivel tambem oferece o caminho, uma vez so', async () => {
    servir(plano(Array<Availability>(7).fill('concluida'), 6, especial('disponivel')))
    renderWithI18n(<LanternTrail onOpenHeadquarters={() => undefined} />)
    await diasDaTrilha()
    expect(screen.getAllByTestId('trail-go-headquarters')).toHaveLength(1)
  })

  it('sem lanterna disponivel, nao ha caminho para o Quartel-General', async () => {
    servir(plano(Array<Availability>(7).fill('concluida'), 6))
    renderWithI18n(<LanternTrail onOpenHeadquarters={() => undefined} />)
    await diasDaTrilha()
    expect(screen.queryByTestId('trail-go-headquarters')).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('sem falha na atualizacao, o aviso de trilha desatualizada nao aparece', async () => {
    servir(plano())
    renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    expect(screen.queryByTestId('trail-stale')).not.toBeInTheDocument()
  })

  it('a aba que volta a ficar visivel atualiza em silencio; se o GET falhar, a trilha fica com o aviso trail-stale', async () => {
    const fetchMock = routeFetch({
      'GET /api/plans/current': (_init, call) => {
        if (call === 1) return currentPlanJson(plano())
        if (call === 2) return new Response(null, { status: 500 })
        return currentPlanJson(plano())
      },
    })
    renderWithI18n(<LanternTrail />)
    expect(await diasDaTrilha()).toHaveLength(7)
    expect(screen.queryByTestId('trail-stale')).not.toBeInTheDocument()

    act(() => {
      setVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(screen.getAllByTestId('trail-day')).toHaveLength(7)
    expect(screen.queryByTestId('trail-loading')).not.toBeInTheDocument()

    const aviso = await screen.findByTestId('trail-stale')
    expect(aviso).toHaveAttribute('role', 'alert')
    expect(aviso).toHaveTextContent('Não foi possível atualizar a trilha.')
    expect(screen.getAllByTestId('trail-day')).toHaveLength(7)

    fireEvent.click(within(aviso).getByRole('button', { name: 'Atualizar' }))
    await waitFor(() => {
      expect(screen.queryByTestId('trail-stale')).not.toBeInTheDocument()
    })
    expect(await diasDaTrilha()).toHaveLength(7)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('sem a lanterna de hoje acesa, nada anima', async () => {
    servir(plano())
    renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    const regiao = screen.getByTestId('campaign-trail')
    expect(regiao.innerHTML).not.toMatch(/animate-|transition|duration-/)
  })

  it.each([
    [0, 7, 'Sequência: 0 dias seguidos', 'Próximo marco: faltam 7 dias'],
    [1, 1, 'Sequência: 1 dia seguido', 'Próximo marco: falta 1 dia'],
    [7, 0, 'Sequência: 7 dias seguidos', 'Próximo marco: marco alcançado'],
  ])(
    'sem plano, exibe resumo de sequencia=%i e marco=%i sem chamar /api/cycle',
    async (streak, daysToMilestone, expectedStreak, expectedMilestone) => {
      const fetchMock = routeFetch({
        'GET /api/plans/current': () => currentPlanJson(null, streak, daysToMilestone),
      })

      renderWithI18n(<LanternTrail />)

      expect(await screen.findByTestId('trail-no-plan')).toBeInTheDocument()
      expect(screen.getByTestId('trail-streak')).toHaveTextContent(expectedStreak)
      expect(screen.getByTestId('trail-milestone')).toHaveTextContent(expectedMilestone)
      expect(requestsTo(fetchMock, 'GET /api/cycle')).toHaveLength(0)
    },
  )

  it('com plano carregado, exibe resumo de sequencia e marco no topo sem chamar /api/cycle', async () => {
    const fetchMock = routeFetch({
      'GET /api/plans/current': () => currentPlanJson(plano(), 3, 4),
    })

    renderWithI18n(<LanternTrail />)

    expect(await screen.findByTestId('trail-week')).toBeInTheDocument()
    expect(screen.getByTestId('trail-streak')).toHaveTextContent('Sequência: 3 dias seguidos')
    expect(screen.getByTestId('trail-milestone')).toHaveTextContent('Próximo marco: faltam 4 dias')
    expect(requestsTo(fetchMock, 'GET /api/cycle')).toHaveLength(0)
  })

  it('expoe LanternTrailHandle.refresh() para atualizar sem mostrar skeleton', async () => {
    let sequencia = 1
    const fetchMock = routeFetch({
      'GET /api/plans/current': () => currentPlanJson(plano(), sequencia, 7 - sequencia),
    })
    const ref = createRef<LanternTrailHandle>()

    renderWithI18n(<LanternTrail ref={ref} />)
    expect(await screen.findByTestId('trail-streak')).toHaveTextContent('Sequência: 1 dia seguido')

    sequencia = 2
    act(() => {
      ref.current?.refresh()
    })

    expect(screen.queryByTestId('trail-loading')).not.toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByTestId('trail-streak')).toHaveTextContent('Sequência: 2 dias seguidos')
    })
    expect(screen.getByTestId('trail-milestone')).toHaveTextContent('Próximo marco: faltam 5 dias')
    expect(requestsTo(fetchMock, 'GET /api/plans/current')).toHaveLength(2)
  })
})

describe('LanternTrail em ingles', () => {
  afterEach(() => {
    setVisibility('visible')
    vi.unstubAllGlobals()
  })

  it('carregando: titulo e regiao viva no catalogo ingles', () => {
    routeFetch({ 'GET /api/plans/current': () => new Promise<Response>(() => undefined) })
    renderWithI18n(<LanternTrail />, { locale: 'en' })
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('This week’s lantern trail')
    expect(screen.getByRole('status')).toHaveTextContent('Checking your trail…')
  })

  it('erro: cabecalho, mensagem e Try again', async () => {
    routeFetch({ 'GET /api/plans/current': () => new Response(null, { status: 503 }) })
    renderWithI18n(<LanternTrail />, { locale: 'en' })
    const alerta = await screen.findByTestId('trail-error')
    expect(alerta).toHaveTextContent("Couldn't load your trail.")
    expect(alerta).toHaveTextContent(HTTP_FAILURE_TEXT.en)
    expect(within(alerta).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('a falha que nao e da API mostra a mensagem fixa da area, no idioma', async () => {
    routeFetch({ 'GET /api/plans/current': () => new Response('nao e json', { status: 200 }) })
    renderWithI18n(<LanternTrail />, { locale: 'en' })
    expect(await screen.findByTestId('trail-error')).toHaveTextContent(
      'Something unexpected went wrong while loading. Try again.',
    )
  })

  it('sem plano: o texto do estado proprio', async () => {
    routeFetch({ 'GET /api/plans/current': () => currentPlanJson(null, 2, 5) })
    renderWithI18n(<LanternTrail />, { locale: 'en' })
    expect(await screen.findByTestId('trail-no-plan')).toHaveTextContent(
      "No plan this week. A day without a plan doesn't break your streak",
    )
    expect(screen.getByTestId('trail-streak')).toHaveTextContent('Streak: 2 days in a row')
    expect(screen.getByTestId('trail-milestone')).toHaveTextContent('Next milestone: 5 days left')
  })

  it('a semana, os dias, o hoje, os estados e o resumo em ingles', async () => {
    servir(plano())
    renderWithI18n(<LanternTrail />, { locale: 'en' })

    expect(await screen.findByRole('list', { name: 'This week’s lanterns' })).toBeInTheDocument()
    expect(screen.getByTestId('trail-week')).toHaveTextContent('Week of Monday, 09/21.')
    expect(screen.getByTestId('trail-today')).toHaveTextContent('Today')
    const itens = await diasDaTrilha()
    expect(itens[0].querySelector('time')).toHaveTextContent('Monday')
    expect(itens.map((li) => statusDe(li).textContent)).toEqual([
      'Lit: daily completed',
      'Lit: daily completed',
      'Unlit: no daily this day',
      'Lit: daily completed',
      'Ready: there is time today',
      'Still ahead',
      'Still ahead',
    ])
    expect(screen.getByTestId('lantern-summary')).toHaveTextContent('3 of 7 lanterns lit this week')
  })

  it('o dia sem plano, a grande e o progresso em ingles', async () => {
    servir(
      plano(
        [
          'fora_do_plano',
          'concluida',
          'concluida',
          'concluida',
          'disponivel',
          'bloqueada',
          'bloqueada',
        ],
        4,
      ),
    )
    renderWithI18n(<LanternTrail />, { locale: 'en' })
    const itens = await diasDaTrilha()
    expect(statusDe(itens[0])).toHaveTextContent('No plan this day')
    const grande = screen.getByTestId('trail-special')
    expect(statusDe(grande)).toHaveTextContent('Great lantern: lights after 7 days in a row')
    expect(within(grande).getByTestId('trail-special-progress')).toHaveTextContent(
      'Progress to the special: 1 of 7',
    )
  })

  it('a especial concluida, aberta e expirada em ingles', async () => {
    for (const [availability, texto] of [
      ['concluida', 'Great lantern lit: special completed'],
      ['disponivel', 'Great lantern ready: the special is open'],
      ['expirada', 'Great lantern unlit: this week’s special has passed'],
    ] as const) {
      servir(plano(SEMANA_MISTA, 4, especial(availability)))
      const { unmount } = renderWithI18n(<LanternTrail />, { locale: 'en' })
      expect(statusDe(await screen.findByTestId('trail-special'))).toHaveTextContent(texto)
      unmount()
    }
  })

  it('o botao e o aviso de trilha desatualizada em ingles', async () => {
    routeFetch({
      'GET /api/plans/current': (_init, call) =>
        call === 1 ? currentPlanJson(plano()) : new Response(null, { status: 500 }),
    })
    renderWithI18n(<LanternTrail onOpenHeadquarters={() => undefined} />, { locale: 'en' })
    await diasDaTrilha()
    expect(screen.getByRole('button', { name: 'Go to Headquarters' })).toBeInTheDocument()
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const aviso = await screen.findByTestId('trail-stale')
    expect(aviso).toHaveTextContent("Couldn't update your trail. It may be out of date.")
    expect(within(aviso).getByRole('button', { name: 'Refresh' })).toBeInTheDocument()
  })

  it('sem o callback, a orientacao em ingles', async () => {
    servir(plano())
    renderWithI18n(<LanternTrail />, { locale: 'en' })
    await diasDaTrilha()
    expect(screen.getByTestId('trail-go-headquarters')).toHaveTextContent(
      'Complete this mission at Headquarters.',
    )
  })
})

describe('LanternTrail -- efeitos', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function mount(special: PlanSpecial, onOpenHeadquarters?: () => void) {
    servir(plano(SEMANA_MISTA, 4, special))
    const elements: FakeAudio[] = []
    renderWithI18n(<LanternTrail onOpenHeadquarters={onOpenHeadquarters} />, {
      audio: {
        storage: memoryStorage({
          'kairyaquest.sound': '{"voice":true,"sfx":true}',
          'kairyaquest.soundInvite': '1',
        }),
        createElement: () => {
          const element = fakeAudio()
          elements.push(element)
          return element
        },
      },
    })
    return {
      elements,
      played: () =>
        elements.flatMap((element) =>
          element.play.mock.calls.map(() => /\/audio\/sfx\/(\w+)\.mp3$/.exec(element.src)?.[1]),
        ),
    }
  }

  /**
   * O som sai de um efeito passivo, que o React roda DEPOIS do commit que troca
   * o DOM (em outra tarefa, quando o render passa do frame do scheduler). Esperar
   * so o DOM deixa a leitura de `played()` correr contra esse efeito: sob carga
   * ela vem vazia. Por isso espera-se o proprio som e, depois que o React
   * esvazia a fila (`flushPendingEffects`: `act(async () => {})` nao a esvazia),
   * confere-se que nao tocou uma segunda vez.
   */
  async function expectPlayedOnce(played: () => (string | undefined)[]) {
    await waitFor(() => {
      expect(played()).toEqual(['weekly_trial_unlocked'])
    })
    flushPendingEffects()
    expect(played()).toEqual(['weekly_trial_unlocked'])
  }

  it('a especial disponivel toca weekly_trial_unlocked uma vez por montagem', async () => {
    const { played } = mount(especial('disponivel'))
    await screen.findByTestId('trail-special-art')

    await expectPlayedOnce(played)
  })

  it('a especial que fica disponivel depois da montagem toca weekly_trial_unlocked uma vez', async () => {
    const { played } = mount(especialBloqueada)
    await screen.findByTestId('trail-special-art')
    // Ausencia: o efeito da montagem pode estar pendente; descarregue antes de afirmar.
    flushPendingEffects()
    expect(played()).toEqual([])

    servir(plano(SEMANA_MISTA, 4, especial('disponivel')))
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })

    await expectPlayedOnce(played)
    expect(screen.getByTestId('trail-special')).toHaveAttribute('data-availability', 'disponivel')
  })

  it('a especial bloqueada nao toca nada', async () => {
    const { elements } = mount(especialBloqueada)
    await screen.findByTestId('trail-special-art')
    flushPendingEffects()

    expect(elements).toHaveLength(0)
  })

  it('o clique em trail-go-headquarters toca trail_step antes de onOpenHeadquarters', async () => {
    let playing: string | undefined
    const holder: { elements: FakeAudio[] } = { elements: [] }
    const onOpen = vi.fn(() => {
      playing = holder.elements.at(-1)?.src
    })
    const rig = mount(especialBloqueada, onOpen)
    holder.elements = rig.elements

    fireEvent.click(await screen.findByTestId('trail-go-headquarters'))

    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(playing).toMatch(/\/audio\/sfx\/trail_step\.mp3$/)
    expect(rig.played()).toEqual(['trail_step'])
  })
})

describe('LanternTrail -- a lanterna de hoje acende', () => {
  const HOJE = DIAS[4]
  /** Como a SEMANA_MISTA, mas com hoje (quinta) ja concluida. */
  const HOJE_ACESA: Availability[] = [
    'concluida',
    'concluida',
    'perdida',
    'concluida',
    'concluida',
    'bloqueada',
    'bloqueada',
  ]
  const ANIMACAO = 'motion-safe:animate-lantern-lit'

  afterEach(() => {
    setVisibility('visible')
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const artes = () => screen.getAllByTestId('trail-day-art')
  const animadas = () => artes().map((arte) => arte.classList.contains(ANIMACAO))
  const SO_HOJE = [false, false, false, false, true, false, false]
  const NENHUMA = [false, false, false, false, false, false, false]

  it('na primeira vista depois de concluir, so o glifo de hoje acende, e o dia fica lembrado', async () => {
    servir(plano(HOJE_ACESA))
    renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    expect(animadas()).toEqual(SO_HOJE)
    // So sob motion-safe: com prefers-reduced-motion, a lanterna ja aparece acesa.
    expect(screen.getByTestId('campaign-trail').innerHTML).not.toMatch(/(?<!motion-safe:)animate-/)
    await waitFor(() => {
      expect(localStorage.getItem(LANTERN_REVEAL_KEY)).toBe(HOJE)
    })
  })

  it('voltar a trilha no mesmo dia nao acende de novo', async () => {
    servir(plano(HOJE_ACESA))
    const { unmount } = renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    await waitFor(() => {
      expect(localStorage.getItem(LANTERN_REVEAL_KEY)).toBe(HOJE)
    })
    unmount()

    renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    expect(animadas()).toEqual(NENHUMA)
  })

  it('vista em outro dia, a lanterna de hoje acende', async () => {
    localStorage.setItem(LANTERN_REVEAL_KEY, DIAS[3])
    servir(plano(HOJE_ACESA))
    renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    expect(animadas()).toEqual(SO_HOJE)
    await waitFor(() => {
      expect(localStorage.getItem(LANTERN_REVEAL_KEY)).toBe(HOJE)
    })
  })

  it('hoje ainda disponivel: nada acende e nada e lembrado', async () => {
    servir(plano())
    renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    flushPendingEffects()
    expect(animadas()).toEqual(NENHUMA)
    expect(localStorage.getItem(LANTERN_REVEAL_KEY)).toBeNull()
  })

  it('com o storage falhando, nao anima', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('bloqueado', 'SecurityError')
    })
    servir(plano(HOJE_ACESA))
    renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    expect(animadas()).toEqual(NENHUMA)
  })

  it('com o localStorage inacessivel (o getter lanca), nao anima', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('bloqueado', 'SecurityError')
    })
    servir(plano(HOJE_ACESA))
    renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    expect(animadas()).toEqual(NENHUMA)
  })

  it('a lanterna de hoje que acende numa atualizacao em silencio tambem acende uma vez', async () => {
    servir(plano())
    renderWithI18n(<LanternTrail />)
    await diasDaTrilha()
    expect(animadas()).toEqual(NENHUMA)

    servir(plano(HOJE_ACESA))
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => {
      expect(screen.getAllByTestId('trail-day')[4]).toHaveAttribute('data-state', 'lit')
    })
    expect(animadas()).toEqual(SO_HOJE)
    await waitFor(() => {
      expect(localStorage.getItem(LANTERN_REVEAL_KEY)).toBe(HOJE)
    })
  })

  it('monta WeekPlanEntry automaticamente quando initialResourceKey e fornecido na trilha carregada', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const scope = {
      accountId: 'acc-1',
      sessionId: 'sess-1',
      epoch: 1,
      offlineUntil: '2035-01-01T00:00:00Z',
    }
    const db = await openLocalDatabase()
    await db.activateSession(scope)
    setSessionContext({ scope, csrfToken: 'csrf-trail' })
    servir(plano())
    renderWithI18n(<LanternTrail scope={scope} initialResourceKey="acc-1:weekly-plan:2026-09-21" />)
    expect(await screen.findByTestId('week-plan-form')).toBeVisible()
    db.close()
  })

  it('salva snapshot online (com plano e sem plano), exibe leitura offline em falha de rede e ignora snapshot invalido ou erro HTTP', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const scope = {
      accountId: 'acc-camp-1',
      sessionId: 'sess-camp-1',
      epoch: 1,
      offlineUntil: '2035-01-01T00:00:00Z',
    }
    const db = await openLocalDatabase()
    await db.activateSession(scope)
    setSessionContext({ scope, csrfToken: 'csrf-camp' })

    // 1. Online com plano salva snapshot
    servir(plano())
    const onlineView = renderWithI18n(<LanternTrail scope={scope} />)
    await diasDaTrilha()
    onlineView.unmount()

    // 2. Erro de rede exibe snapshot salvo
    routeFetch({ 'GET /api/plans/current': () => Promise.reject(new TypeError('offline')) })
    const offlineView = renderWithI18n(<LanternTrail scope={scope} />)
    const badge = await screen.findByTestId('offline-snapshot-badge')
    expect(badge).toHaveAttribute('role', 'status')
    expect(badge.textContent).toMatch(/Modo offline · salvo às \d{2}:\d{2}/)
    expect(screen.getAllByTestId('trail-day')).toHaveLength(7)
    offlineView.unmount()

    // 3. Online sem plano salva snapshot no-plan -> offline exibe no-plan somente leitura
    servir(null)
    const noPlanOnline = renderWithI18n(<LanternTrail scope={scope} />)
    await screen.findByTestId('trail-no-plan')
    noPlanOnline.unmount()

    routeFetch({ 'GET /api/plans/current': () => Promise.reject(new TypeError('offline')) })
    const noPlanOffline = renderWithI18n(<LanternTrail scope={scope} />)
    expect(await screen.findByTestId('offline-snapshot-badge')).toBeVisible()
    expect(screen.getByTestId('trail-no-plan')).toBeVisible()
    expect(screen.queryByTestId('week-plan-form')).toBeNull()
    noPlanOffline.unmount()

    // 4. Erro HTTP 503 online nao cai no snapshot
    routeFetch({ 'GET /api/plans/current': () => new Response(null, { status: 503 }) })
    const httpErrView = renderWithI18n(<LanternTrail scope={scope} />)
    await screen.findByTestId('trail-error')
    expect(screen.queryByTestId('offline-snapshot-badge')).toBeNull()
    httpErrView.unmount()

    // 5. Erro inesperado (JSON invalido) online nao cai no snapshot
    routeFetch({ 'GET /api/plans/current': () => new Response('lixo', { status: 200 }) })
    const unexpectedErrView = renderWithI18n(<LanternTrail scope={scope} />)
    await screen.findByTestId('trail-error')
    unexpectedErrView.unmount()

    // 6. Snapshot invalido e descartado; erro 503 com navigator.onLine=false aciona leitura de snapshot
    for (const invalid of [
      'bad',
      { streak: 'x', days_to_milestone: 1, plan: null },
      { streak: 0, days_to_milestone: 7, plan: 'bad' },
      { streak: 0, days_to_milestone: 7, plan: { week_start: 123, days: [] } },
      { streak: 0, days_to_milestone: 7, plan: { week_start: '2026-09-21', days: 'bad' } },
    ]) {
      await saveSnapshot(scope, 'campaigns', invalid, '2026-12-07T12:00:00.000Z')
      routeFetch({ 'GET /api/plans/current': () => Promise.reject(new TypeError('offline')) })
      const badView = renderWithI18n(<LanternTrail scope={scope} />)
      await screen.findByTestId('trail-error')
      await act(async () => {
        await Promise.resolve()
      })
      expect(screen.queryByTestId('offline-snapshot-badge')).toBeNull()
      badView.unmount()
    }

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await saveSnapshot(scope, 'campaigns', { plan: null, streak: 2, days_to_milestone: 5 })
    routeFetch({ 'GET /api/plans/current': () => new Response(null, { status: 503 }) })
    const offlineHttp = renderWithI18n(<LanternTrail scope={scope} />)
    expect(await screen.findByTestId('offline-snapshot-badge')).toBeVisible()
    offlineHttp.unmount()

    // Desmontagem antes do microtask/IDB resolver
    servir(plano())
    const quickLoaded = renderWithI18n(<LanternTrail scope={scope} />)
    await diasDaTrilha()
    quickLoaded.unmount()

    servir(null)
    const quickNoPlan = renderWithI18n(<LanternTrail scope={scope} />)
    await screen.findByTestId('trail-no-plan')
    quickNoPlan.unmount()

    routeFetch({ 'GET /api/plans/current': () => Promise.reject(new TypeError('offline')) })
    const quickErr = renderWithI18n(<LanternTrail scope={scope} />)
    await screen.findByTestId('trail-error')
    quickErr.unmount()
    await act(async () => {
      await Promise.resolve()
    })
    db.close()
  })
})
