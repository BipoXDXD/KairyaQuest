import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { HTTP_FAILURE_TEXT, renderWithI18n } from '../../test/i18n'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { formatDeadline } from '../../shared/lib/deadline'
import type { Mission } from '../../shared/types/mission'
import { setSessionContext } from '../../shared/api/sessionContext'
import { ActivityProvider } from '../../shared/activity/useActivity'
import { MissionDraftSession } from './missionDrafts'
import * as completionRegistryHook from './useCompletionRegistry'
import type { CompletionRegistry } from './useCompletionRegistry'
import type { MissionCompletion, Reward } from '../../shared/types/reward'
import { MissionList, type MissionListHandle } from './MissionList'

const pendente: Mission = {
  id: 7,
  instructions: 'Ler o capitulo 3 de algoritmos',
  completion_criterion: 'Resumo de uma pagina entregue',
  difficulty: 3,
  estimated_minutes: 45,
  mission_type: 'avulsa',
  day: null,
  deadline: '2026-09-20T13:00:00Z',
  state: 'pendente',
  availability: 'disponivel',
  started_at: null,
  completed_at: null,
  xp: 100,
  actual_duration_minutes: null,
  verification: null,
  evidence: null,
  evaluation: null,
  reschedules: [],
}

const concluida: Mission = {
  id: 8,
  instructions: 'Resolver a lista de recorrencias',
  completion_criterion: 'Dez exercicios corrigidos',
  difficulty: 5,
  estimated_minutes: 90,
  mission_type: 'avulsa',
  day: null,
  deadline: '2026-09-21T13:00:00-03:00',
  state: 'concluida',
  availability: 'concluida',
  started_at: '2026-09-19T12:00:00Z',
  completed_at: '2026-09-19T13:10:00Z',
  xp: 220,
  actual_duration_minutes: 70,
  verification: 'autodeclarada',
  evidence: null,
  evaluation: null,
  reschedules: [],
}

const emAndamento: Mission = { ...pendente, id: 9, state: 'em_andamento' }

/**
 * A recompensa que os testes de conclusao usam quando o CONTEUDO dela nao e o
 * que o teste prova -- isso e `RewardAnnouncement.test.tsx`. Aqui so importa
 * que o POST de conclusao devolve `reward` desde o incremento D.
 */
const recompensaPadrao: Reward = {
  xp_awarded: 220,
  xp_total: 1340,
  level_before: 4,
  level_after: 4,
  achievements_unlocked: [],
}

/** Embrulha a missao concluida no `MissionCompletion` que o POST devolve. */
function comRecompensa(mission: Mission, reward: Reward = recompensaPadrao): MissionCompletion {
  return { ...mission, reward }
}

function stubFetchResolving(body: unknown, init?: ResponseInit) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body, init)))
}

describe('MissionList', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('mostra o estado de carregamento enquanto a resposta nao chega', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    )

    renderWithI18n(<MissionList />)

    const carregando = screen.getByTestId('missions-loading')
    expect(carregando).toHaveAttribute('role', 'status')
    expect(carregando).toHaveTextContent(/missões/i)
    expect(screen.queryByTestId('missions-list')).not.toBeInTheDocument()
  })

  it('mostra o estado vazio quando a API responde [] -- e nao o de erro', async () => {
    stubFetchResolving([])

    renderWithI18n(<MissionList />)

    const vazio = await screen.findByTestId('missions-empty')
    expect(vazio).toHaveTextContent(/nenhuma missão/i)
    // O ponto do teste: vazio e erro NAO podem ser o mesmo no DOM.
    expect(screen.queryByTestId('missions-error')).not.toBeInTheDocument()
    expect(screen.queryByTestId('missions-retry')).not.toBeInTheDocument()
    expect(screen.queryByTestId('missions-list')).not.toBeInTheDocument()
  })

  it('em ingles, o erro de carga sai do catalogo', async () => {
    stubFetchResolving({ detail: 'Banco indisponível.' }, { status: 503 })

    renderWithI18n(<MissionList />, { locale: 'en' })

    expect(await screen.findByTestId('missions-error')).toHaveTextContent(HTTP_FAILURE_TEXT.en)
  })

  it('mostra o estado de erro quando a API falha -- e nao o vazio', async () => {
    stubFetchResolving({ detail: 'Banco indisponível.' }, { status: 503 })

    renderWithI18n(<MissionList />)

    const erro = await screen.findByTestId('missions-error')
    expect(erro).toHaveAttribute('role', 'alert')
    expect(erro).toHaveTextContent(HTTP_FAILURE_TEXT['pt-BR'])
    expect(erro).not.toHaveTextContent('O servidor respondeu 503.')
    expect(erro).toHaveTextContent(/falha ao carregar/i)
    // A prosa do backend nao chega a tela (spec do ciclo diario, secao Erros).
    expect(erro).not.toHaveTextContent('Banco indisponível.')
    // O ponto do teste: o erro nao diz "nenhuma missão", porque nao se sabe
    // se existem missoes -- so se sabe que nao foi possivel ler.
    expect(erro).not.toHaveTextContent(/nenhuma missão/i)
    expect(screen.queryByTestId('missions-empty')).not.toBeInTheDocument()
    expect(screen.queryByTestId('missions-list')).not.toBeInTheDocument()
  })

  it('mostra o estado de erro quando a rede falha, sem status para exibir', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

    renderWithI18n(<MissionList />)

    expect(await screen.findByTestId('missions-error')).toHaveTextContent(
      /não foi possível falar com o servidor/i,
    )
  })

  it('tenta de novo quando a pessoa aciona o botao do estado de erro', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ detail: 'Caiu.' }, { status: 500 }))
      .mockResolvedValueOnce(Response.json([pendente]))
    vi.stubGlobal('fetch', fetchMock)

    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-error')

    fireEvent.click(screen.getByTestId('missions-retry'))

    expect(await screen.findByTestId('missions-list')).toBeInTheDocument()
    expect(screen.queryByTestId('missions-error')).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('lista as missoes na ordem que a API devolveu', async () => {
    stubFetchResolving([pendente, concluida])

    renderWithI18n(<MissionList />)

    await screen.findByTestId('missions-list')
    const itens = screen.getAllByTestId('mission-item')
    expect(itens).toHaveLength(2)
    expect(itens[0]).toHaveAttribute('data-mission-id', '7')
    expect(itens[1]).toHaveAttribute('data-mission-id', '8')
  })

  it('marca a lista com role="list" EXPLICITA, que o list-style do Tailwind removeria', async () => {
    stubFetchResolving([pendente, concluida])

    renderWithI18n(<MissionList />)

    const lista = await screen.findByTestId('missions-list')
    // A asseveracao que de fato reprova e a do ATRIBUTO. Medido: com apenas
    // `getByRole('list')`, apagar o `role="list"` do componente NAO reprova --
    // o jsdom computa a role implicita do `<ul>` e nao reproduz o
    // comportamento do Safari/VoiceOver, que remove a role de lista quando o
    // `list-style` e none (o preflight do Tailwind o zera). Uma guarda que nao
    // consegue dizer "nao" nao e guarda.
    expect(lista).toHaveAttribute('role', 'list')
    // E a arvore de acessibilidade continua expondo lista e itens -- o que a
    // role explicita existe para preservar.
    expect(screen.getByRole('list')).toBe(lista)
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  })

  it('exibe os campos da missao, com o prazo como instante no atributo dateTime', async () => {
    stubFetchResolving([pendente])

    renderWithI18n(<MissionList />)

    await screen.findByTestId('missions-list')
    expect(screen.getByTestId('mission-instructions')).toHaveTextContent(
      'Ler o capitulo 3 de algoritmos',
    )
    expect(screen.getByTestId('mission-completion-criterion')).toHaveTextContent(
      'Resumo de uma pagina entregue',
    )
    expect(screen.getByTestId('mission-difficulty')).toHaveTextContent('3')
    expect(screen.getByTestId('mission-estimated-minutes')).toHaveTextContent('45')
    expect(screen.getByTestId('mission-xp')).toHaveTextContent('100')

    const prazo = screen.getByTestId('mission-deadline')
    // O atributo carrega a string ORIGINAL da API, com fuso: e o contrato que
    // o E2E pode conferir sem depender do fuso da maquina que roda o teste.
    expect(prazo).toHaveAttribute('dateTime', '2026-09-20T13:00:00Z')
    // O texto visivel e formatado em pt-BR (dd/mm/aaaa) e no fuso de
    // America/Sao_Paulo, o que o README §8 e a decisao A3 da spec mandam -- nao
    // no fuso de quem le. O fuso em si e provado no teste seguinte; aqui so o
    // formato.
    expect(prazo).toHaveTextContent(/\d{2}\/\d{2}\/\d{4}/)
  })

  it('o cartao mostra o prazo pelo formatador de America/Sao_Paulo', async () => {
    // A regra do fuso e provada em `shared/lib/deadline.test.ts`, com o porque
    // do instante escolhido e do processo em `Asia/Tokyo`. Aqui fica a prova de
    // que o CARTAO usa aquele formatador: um formatador local sem `timeZone`
    // diria 20/09/2026 11:30 e reprovaria.
    stubFetchResolving([{ ...pendente, deadline: '2026-09-20T02:30:00Z' }])

    renderWithI18n(<MissionList />)

    await screen.findByTestId('missions-list')
    expect(screen.getByTestId('mission-deadline')).toHaveTextContent(/19\/09\/2026.*23:30/)
  })

  it('omite a duracao real quando a API a devolve nula', async () => {
    stubFetchResolving([pendente])

    renderWithI18n(<MissionList />)

    await screen.findByTestId('missions-list')
    expect(screen.queryByTestId('mission-actual-duration')).not.toBeInTheDocument()
  })

  it('exibe a duracao real quando a API a devolve', async () => {
    stubFetchResolving([concluida])

    renderWithI18n(<MissionList />)

    await screen.findByTestId('missions-list')
    expect(screen.getByTestId('mission-actual-duration')).toHaveTextContent('70')
  })

  it('traduz cada valor de state para o rotulo em portugues, sem mostrar o dado cru', async () => {
    stubFetchResolving([pendente, emAndamento, concluida])

    renderWithI18n(<MissionList />)

    await screen.findByTestId('missions-list')
    const rotulos = screen.getAllByTestId('mission-state').map((no) => no.textContent)
    expect(rotulos).toEqual(['Pendente', 'Em andamento', 'Concluída'])
  })

  it('nao deixa nenhum valor cru de state escapar para a tela', async () => {
    stubFetchResolving([pendente, emAndamento, concluida])

    renderWithI18n(<MissionList />)

    await screen.findByTestId('missions-list')
    expect(screen.getByTestId('missions')).not.toHaveTextContent(/em_andamento/)
  })
})

describe('MissionList -- concluir', () => {
  // A missao pendente depois de concluida, como a API a devolve no 200.
  const pendenteConcluida: Mission = {
    ...pendente,
    state: 'concluida',
    completed_at: '2026-09-18T15:00:00Z',
  }
  // O corpo do POST de conclusao desde o incremento D: a missao com `reward`.
  const pendenteConcluidaResposta = comRecompensa(pendenteConcluida)

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** O corpo de cada POST de conclusao, na ordem em que saiu. */
  function completionBodies(fetchMock: Mock): unknown[] {
    return fetchMock.mock.calls
      .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
      .map(([, init]) => JSON.parse((init as RequestInit).body as string) as unknown)
  }

  it('oferece Concluir so para a missao que ainda nao foi concluida', async () => {
    stubFetchResolving([pendente, emAndamento, concluida])

    renderWithI18n(<MissionList />)

    await screen.findByTestId('missions-list')
    const [itemPendente, itemEmAndamento, itemConcluida] = screen.getAllByTestId('mission-item')
    expect(within(itemPendente).getByTestId('mission-complete')).toBeInTheDocument()
    expect(within(itemEmAndamento).getByTestId('mission-complete')).toBeInTheDocument()
    // `concluida` e terminal (decisao A5): nao ha o que oferecer.
    expect(within(itemConcluida).queryByTestId('mission-complete')).not.toBeInTheDocument()
  })

  it('a regiao viva ja existe, vazia, ANTES de qualquer clique', async () => {
    // Um leitor de tela so anuncia mudancas numa regiao viva que ja estava no
    // documento -- por isso ela precisa existir desde o primeiro render, e
    // nao nascer so quando ha algo para anunciar.
    stubFetchResolving([pendente])

    renderWithI18n(<MissionList />)

    const status = await screen.findByTestId('mission-completion-status')
    expect(status).toHaveAttribute('role', 'status')
    // A regiao ja tem o `<p>` do texto (P4: ela precisa existir com o mesmo
    // elemento desde antes do clique, e nao nascer so na conclusao) -- so que
    // ele esta vazio, e sem `reward` nenhum.
    expect(within(status).getByTestId('mission-completion-text')).toBeEmptyDOMElement()
    expect(within(status).queryByTestId('reward')).not.toBeInTheDocument()
  })

  it('a missao que ja vem concluida nao tem regiao viva nenhuma', async () => {
    // `CompletionControls` devolve null de proposito para essa missao (o
    // `return null` do inicio da funcao): nao ha nada a anunciar, e a regiao
    // nao deveria existir no cartao dela.
    stubFetchResolving([concluida])

    renderWithI18n(<MissionList />)

    await screen.findByTestId('missions-list')
    expect(screen.queryByTestId('mission-completion-status')).not.toBeInTheDocument()
  })

  it('da ao botao um nome acessivel que diz QUAL missao ele conclui', async () => {
    // Com varias missoes no quadro, "Concluir" sozinho seria o mesmo nome em
    // todos os botoes, e o leitor de tela nao teria como distingui-los.
    stubFetchResolving([pendente])

    renderWithI18n(<MissionList />)

    expect(
      await screen.findByRole('button', {
        name: 'Concluir a missão: Ler o capitulo 3 de algoritmos',
      }),
    ).toBeVisible()
  })

  it('durante o envio, desabilita o botao e anuncia; um segundo clique nao reenvia', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json([pendente]))
      .mockImplementationOnce(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetchMock)
    renderWithI18n(<MissionList />)
    const botao = await screen.findByTestId('mission-complete')

    fireEvent.click(botao)
    fireEvent.click(botao)

    expect(botao).toBeDisabled()
    expect(botao).toHaveTextContent('Concluindo…')
    expect(screen.getByTestId('mission-completion-status')).toHaveTextContent(
      'Concluindo a missão…',
    )
    // Um GET da lista e UM POST: o segundo clique caiu no botao desabilitado.
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('depois do sucesso, mostra a missao concluida, anuncia o texto e o reward, e tira o botao', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json([pendente]))
        .mockResolvedValueOnce(Response.json(pendenteConcluidaResposta)),
    )
    renderWithI18n(<MissionList />)
    // P4: a regiao viva e o MESMO elemento de antes do clique -- um `role`
    // novo que nasce ja com texto nao e anunciado por todo leitor de tela.
    const statusAntes = await screen.findByTestId('mission-completion-status')

    fireEvent.click(await screen.findByTestId('mission-complete'))

    // O rotulo sai da missao que a API DEVOLVEU, e nao de um palpite da tela.
    // Espera o TEXTO final, e nao o elemento: a regiao ja estava na tela antes
    // do clique, entao `findByTestId` a achava na hora e a assercao rodava com
    // "Concluindo a missão…", antes de a resposta chegar (intermitente sob
    // carga).
    expect(await screen.findByText('Missão concluída.')).toBeInTheDocument()
    const statusDepois = screen.getByTestId('mission-completion-status')
    expect(statusDepois).toBe(statusAntes)
    expect(statusDepois).toHaveAttribute('role', 'status')
    expect(within(statusDepois).getByTestId('mission-completion-text')).toHaveTextContent(
      'Missão concluída.',
    )
    expect(within(statusDepois).getByTestId('reward-xp')).toHaveTextContent('+220 XP')
    expect(screen.getByTestId('mission-state')).toHaveTextContent('Concluída')
    expect(screen.queryByTestId('mission-complete')).not.toBeInTheDocument()
    expect(screen.queryByTestId('mission-completion-error')).not.toBeInTheDocument()
  })

  it('uma conclusao SEM reward (deploy defasado) mantem o quadro, anuncia o texto e nao mostra XP', async () => {
    // O `postJson` nao valida a resposta em tempo de execucao: um backend
    // anterior ao incremento D (ou um contrato violado) devolve a missao sem
    // `reward`. Sem guarda, o anuncio lia `reward.xp_awarded` de `undefined`
    // e, sem error boundary, o quadro inteiro saia do DOM.
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json([pendente]))
        .mockResolvedValueOnce(Response.json(pendenteConcluida)),
    )
    renderWithI18n(<MissionList />)
    const statusAntes = await screen.findByTestId('mission-completion-status')

    fireEvent.click(await screen.findByTestId('mission-complete'))

    expect(await screen.findByText('Missão concluída.')).toBeInTheDocument()
    const statusDepois = screen.getByTestId('mission-completion-status')
    expect(statusDepois).toBe(statusAntes)
    expect(within(statusDepois).getByTestId('mission-completion-text')).toHaveTextContent(
      'Missão concluída.',
    )
    expect(screen.getByTestId('missions-list')).toBeInTheDocument()
    expect(screen.getByTestId('mission-item')).toBeInTheDocument()
    expect(screen.getByTestId('mission-state')).toHaveTextContent('Concluída')
    expect(screen.queryByTestId('reward')).not.toBeInTheDocument()
    expect(screen.queryByTestId('reward-xp')).not.toBeInTheDocument()
  })

  it('uma conclusao com reward NULL explicito mantem o quadro, anuncia o texto e nao mostra XP', async () => {
    // `"reward": null` e o que o FastAPI/Pydantic serve por padrao para um
    // `Optional[Reward] = None` sem `response_model_exclude_none` -- e
    // `null !== undefined`, entao uma guarda so contra a chave ausente deixava
    // passar o mesmo TypeError.
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json([pendente]))
        .mockResolvedValueOnce(Response.json({ ...pendenteConcluida, reward: null })),
    )
    renderWithI18n(<MissionList />)
    const statusAntes = await screen.findByTestId('mission-completion-status')

    fireEvent.click(await screen.findByTestId('mission-complete'))

    expect(await screen.findByText('Missão concluída.')).toBeInTheDocument()
    const statusDepois = screen.getByTestId('mission-completion-status')
    expect(statusDepois).toBe(statusAntes)
    expect(within(statusDepois).getByTestId('mission-completion-text')).toHaveTextContent(
      'Missão concluída.',
    )
    expect(screen.getByTestId('missions-list')).toBeInTheDocument()
    expect(screen.getByTestId('mission-item')).toBeInTheDocument()
    expect(screen.getByTestId('mission-state')).toHaveTextContent('Concluída')
    expect(screen.queryByTestId('reward')).not.toBeInTheDocument()
    expect(screen.queryByTestId('reward-xp')).not.toBeInTheDocument()
  })

  it('avisa a página quando uma avulsa é concluída', async () => {
    // A PAGINA usa este aviso para atualizar o painel de progresso
    // (`refreshProgress`, em `Headquarters.tsx`) -- o quadro de avulsas nao
    // tem `refresh` proprio (ao contrario de `CycleSection`), entao aqui so
    // importa que o callback e chamado depois do sucesso.
    const onMissionCompleted = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json([pendente]))
        .mockResolvedValueOnce(Response.json(pendenteConcluidaResposta)),
    )
    renderWithI18n(<MissionList onMissionCompleted={onMissionCompleted} />)

    fireEvent.click(await screen.findByTestId('mission-complete'))

    await waitFor(() => {
      expect(onMissionCompleted).toHaveBeenCalledTimes(1)
    })
  })

  it('numa falha de rede, avisa e deixa tentar de novo com a MESMA chave', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json([pendente]))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(Response.json(pendenteConcluidaResposta))
    vi.stubGlobal('fetch', fetchMock)
    renderWithI18n(<MissionList />)

    fireEvent.click(await screen.findByTestId('mission-complete'))

    const aviso = await screen.findByTestId('mission-completion-error')
    expect(aviso).toHaveAttribute('role', 'alert')
    expect(aviso).toHaveTextContent(
      'Não foi possível concluir a missão: sem conexão. Tentar de novo é seguro: nada será duplicado.',
    )
    // A regiao viva nao duplica o aviso: `statusText` so fala de submitting e
    // completed, nunca do texto da falha (que ja esta no alert). O `<p>` do
    // texto continua no DOM (P4), so que vazio.
    expect(
      within(screen.getByTestId('mission-completion-status')).getByTestId(
        'mission-completion-text',
      ),
    ).toBeEmptyDOMElement()
    const tentarDeNovo = screen.getByRole('button', {
      name: 'Tentar de novo a missão: Ler o capitulo 3 de algoritmos',
    })

    fireEvent.click(tentarDeNovo)

    expect(await screen.findByText('Missão concluída.')).toBeInTheDocument()
    const [primeiro, segundo] = completionBodies(fetchMock)
    expect(segundo).toEqual(primeiro)
  })

  it('em operacao_reutilizada, avisa e deixa tentar de novo com uma chave NOVA', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json([pendente]))
      .mockResolvedValueOnce(
        Response.json({ detail: 'x', code: 'operacao_reutilizada' }, { status: 409 }),
      )
      .mockResolvedValueOnce(Response.json(pendenteConcluidaResposta))
    vi.stubGlobal('fetch', fetchMock)
    renderWithI18n(<MissionList />)

    fireEvent.click(await screen.findByTestId('mission-complete'))

    const aviso = await screen.findByTestId('mission-completion-error')
    expect(aviso).toHaveTextContent('Não foi possível registrar esta tentativa. Tente de novo.')
    // O botao continua oferecido, agora como "Tentar de novo": a recuperacao
    // `retry-with-new-operation` nao tira o Concluir do cartao.
    const tentarDeNovo = screen.getByRole('button', {
      name: 'Tentar de novo a missão: Ler o capitulo 3 de algoritmos',
    })

    fireEvent.click(tentarDeNovo)

    expect(await screen.findByText('Missão concluída.')).toBeInTheDocument()
    const [primeiro, segundo] = completionBodies(fetchMock)
    expect(segundo).not.toEqual(primeiro)
  })

  it('em missao_nao_encontrada, tira o Concluir e oferece Atualizar o quadro', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json([pendente]))
      .mockResolvedValueOnce(
        Response.json(
          { detail: 'PROSA-CRUA-DO-BACKEND', code: 'missao_nao_encontrada' },
          { status: 404 },
        ),
      )
    vi.stubGlobal('fetch', fetchMock)
    renderWithI18n(<MissionList />)

    fireEvent.click(await screen.findByTestId('mission-complete'))

    expect(await screen.findByTestId('mission-completion-error')).toHaveTextContent(
      'Esta missão não está mais no quadro. Ela pode ter sido removida. Atualize o quadro para ver as missões atuais.',
    )
    expect(screen.queryByTestId('mission-complete')).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: `Atualizar o quadro a missão: ${pendente.instructions}` }),
    ).toBeInTheDocument()
    // Nem a prosa do backend nem o code cru chegam a tela.
    expect(screen.getByTestId('missions')).not.toHaveTextContent('PROSA-CRUA-DO-BACKEND')
    expect(screen.getByTestId('missions')).not.toHaveTextContent('missao_nao_encontrada')
  })

  it('na transicao ilegal, tira o Concluir e oferece Atualizar o quadro, que recarrega', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json([pendente]))
      .mockResolvedValueOnce(
        Response.json(
          { detail: 'PROSA-CRUA-DO-BACKEND', code: 'transicao_ilegal' },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(Response.json([pendenteConcluida]))
    vi.stubGlobal('fetch', fetchMock)
    renderWithI18n(<MissionList />)

    fireEvent.click(await screen.findByTestId('mission-complete'))

    expect(await screen.findByTestId('mission-completion-error')).toHaveTextContent(
      'Esta missão já estava concluída. Atualize o quadro para ver o estado atual.',
    )
    expect(screen.queryByTestId('mission-complete')).not.toBeInTheDocument()
    // Nem a prosa do backend nem o code cru chegam a tela.
    expect(screen.getByTestId('missions')).not.toHaveTextContent('PROSA-CRUA-DO-BACKEND')
    expect(screen.getByTestId('missions')).not.toHaveTextContent('transicao_ilegal')

    fireEvent.click(
      screen.getByRole('button', { name: `Atualizar o quadro a missão: ${pendente.instructions}` }),
    )

    await waitFor(() => {
      expect(screen.getByTestId('mission-state')).toHaveTextContent('Concluída')
    })
    expect(screen.queryByTestId('mission-completion-error')).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})

describe('MissionList -- atualizar o quadro com uma conclusao em voo', () => {
  // A e B, as duas missoes do cenario da pendencia 35 do HANDOFF: A tem a
  // conclusao em voo, B recebe `transicao_ilegal` e e dela que sai o
  // "Atualizar o quadro".
  const missaoA: Mission = pendente
  const missaoB: Mission = {
    ...pendente,
    id: 8,
    instructions: 'Revisar as anotacoes de grafos',
  }
  const missaoAConcluida: Mission = {
    ...missaoA,
    state: 'concluida',
    completed_at: '2026-09-18T15:00:00Z',
  }
  const missaoBConcluida: Mission = { ...missaoB, state: 'concluida' }

  // Chaves fixas, na ordem em que `crypto.randomUUID` as devolve: o teste diz
  // QUAL chave saiu em cada POST, e nao so "uma chave qualquer".
  const K1 = '00000000-0000-4000-8000-000000000001'
  const K2 = '00000000-0000-4000-8000-000000000002'
  const K3 = '00000000-0000-4000-8000-000000000003'

  const ESPERA_BOTAO = 'Aguardando o pedido em andamento…'
  const ESPERA_ANUNCIO = 'Aguardando o pedido em andamento para atualizar o quadro.'

  type Reply = () => Promise<Response>

  /** Uma resposta que o teste resolve ou rejeita quando quiser. */
  function deferred() {
    let resolve: (response: Response) => void = () => undefined
    let reject: (error: unknown) => void = () => undefined
    const promise = new Promise<Response>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject, reply: (() => promise) as Reply }
  }

  const ok =
    (body: unknown): Reply =>
    () =>
      Promise.resolve(Response.json(body))
  const conflict =
    (code: string, status = 409): Reply =>
    () =>
      Promise.resolve(Response.json({ detail: 'x', code }, { status }))
  const networkFailure: Reply = () => Promise.reject(new TypeError('Failed to fetch'))

  /**
   * Um `fetch` falso que responde POR ROTA, e nao pela ordem das chamadas.
   *
   * Com duas conclusoes e recargas entrelacadas, uma fila unica de respostas
   * (o `mockResolvedValueOnce` dos testes acima) entregaria a resposta de um
   * pedido a outro. Aqui cada rota tem a propria fila; um pedido sem resposta
   * na fila fica pendente para sempre, e a contagem de chamadas o acusa.
   */
  function routedFetch(routes: { lists: Reply[]; posts: Record<number, Reply[]> }): Mock {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const missionId = Number(/\/missions\/(\d+)\/complete$/.exec(url)?.[1])
        const reply = routes.posts[missionId]?.shift()
        return reply ? reply() : new Promise<Response>(() => {})
      }
      const reply = routes.lists.shift()
      return reply ? reply() : new Promise<Response>(() => {})
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  /** Quantos GET da lista sairam. */
  function listGets(fetchMock: Mock): number {
    return fetchMock.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method !== 'POST',
    ).length
  }

  /** Cada POST de conclusao, como `[id da missao, operation_id]`, na ordem. */
  function sentKeys(fetchMock: Mock): [number, string][] {
    return fetchMock.mock.calls
      .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
      .map(([url, init]) => [
        Number(/\/missions\/(\d+)\/complete$/.exec(url as string)?.[1]),
        (JSON.parse((init as RequestInit).body as string) as { operation_id: string }).operation_id,
      ])
  }

  /** O cartao da missao `id`, lido de novo a cada chamada (ele remonta). */
  function card(id: number): HTMLElement {
    const item = screen
      .getAllByTestId('mission-item')
      .find((no) => no.getAttribute('data-mission-id') === String(id))
    if (item === undefined) {
      throw new Error(`cartao da missao ${String(id)} nao esta na tela`)
    }
    return item
  }

  /** Clica em Concluir em B e espera o "Atualizar o quadro" do `transicao_ilegal`. */
  async function bPedeAtualizar(): Promise<HTMLElement> {
    fireEvent.click(within(card(8)).getByTestId('mission-complete'))
    return within(card(8)).findByTestId('mission-reload')
  }

  beforeEach(() => {
    vi.spyOn(crypto, 'randomUUID')
      .mockReturnValueOnce(K1)
      .mockReturnValueOnce(K2)
      .mockReturnValueOnce(K3)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('o nome acessivel da recarga distingue duas missoes e a recarga mostra o estado relido', async () => {
    const fetchMock = routedFetch({
      lists: [ok([missaoA, missaoB]), ok([missaoAConcluida, missaoBConcluida])],
      posts: { 7: [conflict('transicao_ilegal')], 8: [conflict('transicao_ilegal')] },
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))
    fireEvent.click(within(card(8)).getByTestId('mission-complete'))
    await within(card(7)).findByTestId('mission-completion-error')
    await within(card(8)).findByTestId('mission-completion-error')

    expect(within(card(7)).getByTestId('mission-reload')).toHaveAccessibleName(
      'Atualizar o quadro a missão: Ler o capitulo 3 de algoritmos',
    )
    expect(within(card(8)).getByTestId('mission-reload')).toHaveAccessibleName(
      'Atualizar o quadro a missão: Revisar as anotacoes de grafos',
    )
    expect(screen.getAllByRole('button', { name: /^Atualizar o quadro a missão:/ })).toHaveLength(2)
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Atualizar o quadro a missão: Revisar as anotacoes de grafos',
      }),
    )

    await waitFor(() => {
      expect(screen.getAllByTestId('mission-state').map((no) => no.textContent)).toEqual([
        'Concluída',
        'Concluída',
      ])
    })
    expect(listGets(fetchMock)).toBe(2)
    expect(sentKeys(fetchMock).map(([id]) => id)).toEqual([7, 8])
    expect(screen.queryByTestId('mission-completion-error')).not.toBeInTheDocument()
  })

  it('T1: com o POST de A pendente, Atualizar o quadro espera, e recarrega UMA vez quando A termina', async () => {
    const postA = deferred()
    const fetchMock = routedFetch({
      lists: [ok([missaoA, missaoB]), ok([missaoAConcluida, missaoBConcluida])],
      posts: { 7: [postA.reply], 8: [conflict('transicao_ilegal')] },
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))
    const atualizar = await bPedeAtualizar()

    fireEvent.click(atualizar)

    // O pedido fica pendente: nenhum GET novo enquanto A esta em voo.
    expect(listGets(fetchMock)).toBe(1)
    expect(atualizar).toHaveTextContent(ESPERA_BOTAO)
    expect(screen.getByTestId('missions-reload-status')).toHaveTextContent(ESPERA_ANUNCIO)

    await act(async () => {
      postA.resolve(Response.json(comRecompensa(missaoAConcluida)))
      await postA.promise
    })

    await waitFor(() => {
      expect(screen.getAllByTestId('mission-state').map((no) => no.textContent)).toEqual([
        'Concluída',
        'Concluída',
      ])
    })
    // Exatamente UM GET a mais: o pedido pendente, executado sozinho.
    expect(listGets(fetchMock)).toBe(2)
    expect(screen.getByTestId('missions-reload-status')).toBeEmptyDOMElement()
  })

  it('espera TODAS as conclusoes em voo, e recarrega uma vez so quando a ultima termina', async () => {
    const missaoC: Mission = { ...pendente, id: 9, instructions: 'Fazer o simulado de calculo' }
    const postA = deferred()
    const postC = deferred()
    const fetchMock = routedFetch({
      lists: [ok([missaoA, missaoB, missaoC]), ok([missaoA, missaoBConcluida, missaoC])],
      posts: { 7: [postA.reply], 8: [conflict('transicao_ilegal')], 9: [postC.reply] },
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))
    fireEvent.click(within(card(9)).getByTestId('mission-complete'))
    fireEvent.click(await bPedeAtualizar())

    // A termina (com falha: qualquer resultado conta), C continua em voo.
    await act(async () => {
      postA.reject(new TypeError('Failed to fetch'))
      await postA.promise.catch(() => undefined)
    })
    expect(listGets(fetchMock)).toBe(1)
    expect(within(card(8)).getByTestId('mission-reload')).toHaveTextContent(ESPERA_BOTAO)

    await act(async () => {
      postC.resolve(Response.json(comRecompensa({ ...missaoC, state: 'concluida' })))
      await postC.promise
    })

    await waitFor(() => {
      expect(listGets(fetchMock)).toBe(2)
    })
    expect(await screen.findByTestId('missions-list')).toBeInTheDocument()
    expect(listGets(fetchMock)).toBe(2)
  })

  it('T2: depois de uma falha de rede em A, o reload remonta o cartao e o Tentar de novo manda a MESMA chave', async () => {
    const fetchMock = routedFetch({
      lists: [ok([missaoA, missaoB]), ok([missaoA, missaoBConcluida])],
      posts: {
        7: [networkFailure, ok(comRecompensa(missaoAConcluida))],
        8: [conflict('transicao_ilegal')],
      },
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))
    await within(card(7)).findByTestId('mission-completion-error')
    const atualizar = await bPedeAtualizar()

    fireEvent.click(atualizar)

    // Nada em voo: o reload e imediato.
    expect(listGets(fetchMock)).toBe(2)
    // O cartao de A REMONTOU: o aviso da falha sumiu, mas a chave continua
    // retida no registro, entao o botao segue dizendo "Tentar de novo" --
    // "Concluir" sugeriria um envio novo, e ele reenvia a MESMA chave.
    await waitFor(() => {
      expect(within(card(8)).getByTestId('mission-state')).toHaveTextContent('Concluída')
    })
    const concluirA = within(card(7)).getByTestId('mission-complete')
    expect(concluirA).toHaveTextContent('Tentar de novo')
    expect(within(card(7)).queryByTestId('mission-completion-error')).not.toBeInTheDocument()

    fireEvent.click(concluirA)

    expect(await within(card(7)).findByText('Missão concluída.')).toBeInTheDocument()
    expect(sentKeys(fetchMock)).toEqual([
      [7, K1],
      [8, K2],
      [7, K1],
    ])
  })

  it('T3: com /7 em voo, /8 ilegal, Atualizar, e /7 de novo com a PRIMEIRA chave', async () => {
    const postA = deferred()
    const fetchMock = routedFetch({
      lists: [ok([missaoA, missaoB]), ok([missaoA, missaoBConcluida])],
      posts: {
        7: [postA.reply, ok(comRecompensa(missaoAConcluida))],
        8: [conflict('transicao_ilegal')],
      },
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))
    fireEvent.click(await bPedeAtualizar())

    // O POST de /7 termina sem resposta: resultado desconhecido, chave mantida.
    await act(async () => {
      postA.reject(new TypeError('Failed to fetch'))
      await postA.promise.catch(() => undefined)
    })
    await waitFor(() => {
      expect(within(card(8)).getByTestId('mission-state')).toHaveTextContent('Concluída')
    })
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))

    expect(await within(card(7)).findByText('Missão concluída.')).toBeInTheDocument()
    expect(sentKeys(fetchMock)).toEqual([
      [7, K1],
      [8, K2],
      [7, K1],
    ])
    expect(listGets(fetchMock)).toBe(2)
  })

  it('T4: sem conclusao em voo, Atualizar o quadro recarrega na hora, sem mostrar espera', async () => {
    const fetchMock = routedFetch({
      lists: [ok([missaoB]), ok([missaoBConcluida])],
      posts: { 8: [conflict('transicao_ilegal')] },
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    const atualizar = await bPedeAtualizar()
    expect(atualizar).toBeEnabled()
    expect(atualizar).toHaveTextContent('Atualizar o quadro')

    fireEvent.click(atualizar)

    // Sincrono: o GET saiu no proprio clique, sem esperar nada.
    expect(listGets(fetchMock)).toBe(2)
    expect(screen.getByTestId('missions-reload-status')).toBeEmptyDOMElement()
    await waitFor(() => {
      expect(screen.getByTestId('mission-state')).toHaveTextContent('Concluída')
    })
  })

  it('T5: depois de operacao_reutilizada, a chave NOVA e a que sobrevive ao reload', async () => {
    const fetchMock = routedFetch({
      lists: [ok([missaoA, missaoB]), ok([missaoA, missaoBConcluida])],
      posts: {
        7: [conflict('operacao_reutilizada'), networkFailure, ok(comRecompensa(missaoAConcluida))],
        8: [conflict('transicao_ilegal')],
      },
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    // A: K1 recusada por pertencer a outra operacao; o "Tentar de novo" sai
    // com K2, que falha por rede -- resultado desconhecido, K2 fica.
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))
    await within(card(7)).findByText('Não foi possível registrar esta tentativa. Tente de novo.')
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))
    await within(card(7)).findByText(/Não foi possível concluir a missão: sem conexão\./)
    fireEvent.click(await bPedeAtualizar())
    await waitFor(() => {
      expect(within(card(8)).getByTestId('mission-state')).toHaveTextContent('Concluída')
    })

    fireEvent.click(within(card(7)).getByTestId('mission-complete'))

    expect(await within(card(7)).findByText('Missão concluída.')).toBeInTheDocument()
    expect(sentKeys(fetchMock)).toEqual([
      [7, K1],
      [7, K2],
      [8, K3],
      [7, K2],
    ])
  })

  it('T6: a regiao viva da espera existe desde o primeiro render, antes mesmo da lista', () => {
    // Um leitor de tela so anuncia mudanca numa regiao viva que ja estava no
    // documento. Aqui a lista nem carregou.
    routedFetch({ lists: [], posts: {} })

    renderWithI18n(<MissionList />)

    const anuncio = screen.getByTestId('missions-reload-status')
    // A asseveracao do ATRIBUTO: o jsdom nao da role a um `<p>`, mas a guarda
    // tem de reprovar se alguem trocar a role explicita por outra.
    expect(anuncio).toHaveAttribute('role', 'status')
    expect(anuncio).toBeEmptyDOMElement()
  })

  it('T6: na espera, o botao fica desabilitado PELO ATRIBUTO, com o texto e o nome da espera', async () => {
    const fetchMock = routedFetch({
      lists: [ok([missaoA, missaoB])],
      posts: { 8: [conflict('transicao_ilegal')] },
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))
    const atualizar = await bPedeAtualizar()

    fireEvent.click(atualizar)
    fireEvent.click(atualizar)

    expect(atualizar).toHaveAttribute('disabled')
    expect(atualizar).toHaveTextContent(ESPERA_BOTAO)
    expect(atualizar).toHaveAccessibleName(
      'Aguardando o pedido em andamento… a missão: Revisar as anotacoes de grafos',
    )
    expect(
      within(card(8)).getByRole('button', {
        name: 'Aguardando o pedido em andamento… a missão: Revisar as anotacoes de grafos',
      }),
    ).toBe(atualizar)
    // O mesmo `data-testid` de sempre: o contrato do botao nao muda na espera.
    expect(atualizar).toHaveAttribute('data-testid', 'mission-reload')
    expect(screen.getByTestId('missions-reload-status')).toHaveTextContent(ESPERA_ANUNCIO)
    expect(listGets(fetchMock)).toBe(1)
  })

  it('T7: se operationIdFor lancar antes do POST, nada fica em voo e o cartao nao trava em "Concluindo..."', async () => {
    // Regressao da rodada de correcao 1: a ordem antiga era setState
    // 'submitting' -> registry.started() -> operationIdFor() (que chama
    // crypto.randomUUID()). Se randomUUID lancasse, o postJson nunca saia e o
    // `finally` que chama `settled()` tambem nao -- o contador do registro
    // ficava em 1 para sempre, e o cartao de A ficava preso em "Concluindo...".
    // Medido com um teste temporario, sobre a ordem antiga:
    // {gets: 1, reload: "Aguardando o pedido em andamento…",
    //  A: "Concluindo… a missão: A"}.
    vi.spyOn(crypto, 'randomUUID')
      .mockReset()
      .mockImplementationOnce(() => {
        throw new DOMException('randomUUID requires a secure context', 'SecurityError')
      })
      .mockReturnValueOnce(K2)
    const fetchMock = routedFetch({
      lists: [ok([missaoA, missaoB]), ok([missaoA, missaoB])],
      posts: { 8: [conflict('transicao_ilegal')] },
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    // Sem error boundary, o React nao rejoga a excecao do manipulador de
    // evento para quem despachou o clique: ele a reporta como um `ErrorEvent`
    // em `window` (o mesmo caminho de um erro de producao sem error
    // boundary). Ouvimos e paramos a propagacao so aqui, na borda do teste,
    // para o erro esperado nao virar excecao nao tratada -- nada na producao
    // engole nada.
    const reportedErrors: ErrorEvent[] = []
    const onWindowError = (event: ErrorEvent) => {
      reportedErrors.push(event)
      event.preventDefault()
    }
    window.addEventListener('error', onWindowError)
    try {
      fireEvent.click(within(card(7)).getByTestId('mission-complete'))
    } finally {
      window.removeEventListener('error', onWindowError)
    }
    expect(reportedErrors).toHaveLength(1)
    expect((reportedErrors[0]?.error as Error).message).toMatch(/secure context/)

    // O cartao de A NAO ficou em "Concluindo...": a chave nunca nasceu, entao
    // nem `setState` nem `registry.started()` rodaram.
    const concluirA = within(card(7)).getByTestId('mission-complete')
    expect(concluirA).toHaveTextContent('Concluir')
    expect(concluirA).not.toBeDisabled()

    // Nada de A ficou em voo: o "Atualizar o quadro" pedido pelo transicao_
    // ilegal de B recarrega NA HORA, sem entrar em espera.
    const atualizar = await bPedeAtualizar()
    fireEvent.click(atualizar)

    expect(listGets(fetchMock)).toBe(2)
    expect(screen.getByTestId('missions-reload-status')).toBeEmptyDOMElement()
  })
})

describe('MissionList -- a recarga pedida pela pagina', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('o reload pelo ref recarrega o quadro, e espera a conclusao em voo', async () => {
    // O ref e como a PAGINA pede a recarga depois de a Kairya criar uma missao.
    // Ele passa pelo mesmo `requestReload` do "Atualizar o quadro": com uma
    // conclusao em voo, espera.
    let resolver!: (response: Response) => void
    const post = new Promise<Response>((resolve) => {
      resolver = resolve
    })
    const fetchMock = routeFetch({
      'GET /api/missions': (_init, call) =>
        Response.json(call === 1 ? [pendente] : [{ ...pendente, state: 'concluida' }]),
      'POST /api/missions/7/complete': () => post,
    })
    const ref = createRef<MissionListHandle>()
    renderWithI18n(<MissionList ref={ref} />)
    await screen.findByTestId('missions-list')
    fireEvent.click(screen.getByTestId('mission-complete'))

    act(() => {
      ref.current!.reload()
    })

    // Um GET so: a recarga pedida de fora esperou o POST em voo.
    expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(1)
    expect(screen.getByTestId('missions-reload-status')).toHaveTextContent(
      'Aguardando o pedido em andamento para atualizar o quadro.',
    )

    await act(async () => {
      resolver(Response.json(comRecompensa({ ...pendente, state: 'concluida' })))
      await post
    })

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
    })
    await waitFor(() => {
      expect(screen.getByTestId('mission-state')).toHaveTextContent('Concluída')
    })
    expect(screen.getByTestId('missions-reload-status')).toBeEmptyDOMElement()
  })
})

describe('MissionList -- entrega com evidencia e avaliacao no cartao', () => {
  const B: Mission = { ...pendente, id: 8, instructions: 'Revisar as anotacoes de grafos' }
  const pendenteComEvidencia: Mission = {
    ...pendente,
    state: 'concluida',
    availability: 'concluida',
    completed_at: '2026-09-18T15:00:00Z',
    verification: 'com_evidencia',
    evidence: { text: 'Resumo entregue no caderno.', link: 'https://x.dev/resumo' },
  }
  const bonus: Reward = { ...recompensaPadrao, xp_awarded: 50 }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function card(id: number): HTMLElement {
    const item = screen
      .getAllByTestId('mission-item')
      .find((el) => el.getAttribute('data-mission-id') === String(id))
    if (item === undefined) {
      throw new Error(`cartao ${String(id)} fora da tela`)
    }
    return item
  }

  function preencher(id: number, draft: { text?: string; link?: string }) {
    const alvo = within(card(id))
    if (alvo.queryByLabelText('O que você fez') === null) {
      fireEvent.click(alvo.getByRole('button', { name: 'Entregar com evidência (opcional)' }))
    }
    if (draft.text !== undefined) {
      fireEvent.change(alvo.getByLabelText('O que você fez'), { target: { value: draft.text } })
    }
    if (draft.link !== undefined) {
      fireEvent.change(alvo.getByLabelText('Link (opcional)'), { target: { value: draft.link } })
    }
  }

  function corpos(fetchMock: Mock, id: number): unknown[] {
    return requestsTo(fetchMock, `POST /api/missions/${String(id)}/complete`).map(
      (init) => JSON.parse(String(init.body)) as unknown,
    )
  }

  it('o formulario de evidencia aparece so na missao nao concluida', async () => {
    routeFetch({ 'GET /api/missions': () => Response.json([pendente, concluida]) })

    renderWithI18n(<MissionList />)

    await screen.findByTestId('missions-list')
    expect(within(card(7)).getByTestId('evidence-toggle')).toBeInTheDocument()
    expect(within(card(8)).queryByTestId('evidence-toggle')).not.toBeInTheDocument()
    // A concluida tem o painel, com o selo.
    expect(within(card(8)).getByTestId('evaluation-verification')).toHaveTextContent(
      'Autodeclarada',
    )
    expect(within(card(7)).queryByTestId('evaluation-panel')).not.toBeInTheDocument()
  })

  it('Concluir com rascunho preenchido manda a evidencia (sem espacos nas pontas)', async () => {
    const fetchMock = routeFetch({
      'GET /api/missions': () => Response.json([pendente]),
      'POST /api/missions/7/complete': () => Response.json(comRecompensa(pendenteComEvidencia)),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    preencher(7, { text: '  Resumo entregue no caderno. ', link: 'https://x.dev/resumo' })
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))

    await within(card(7)).findByText('Missão concluída.')
    const [corpo] = corpos(fetchMock, 7)
    expect(corpo).toMatchObject({
      evidence: { text: 'Resumo entregue no caderno.', link: 'https://x.dev/resumo' },
    })
  })

  it('Concluir sem texto manda a conclusao de sempre, sem a chave evidence', async () => {
    const fetchMock = routeFetch({
      'GET /api/missions': () => Response.json([pendente]),
      'POST /api/missions/7/complete': () =>
        Response.json(comRecompensa({ ...pendenteComEvidencia, evidence: null })),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    preencher(7, { text: '   ' })
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))

    await within(card(7)).findByText('Missão concluída.')
    const [corpo] = corpos(fetchMock, 7)
    expect(Object.keys(corpo as object)).toEqual(['operation_id'])
  })

  it('Concluir fica desabilitado com link ruim, e com link sem texto', async () => {
    routeFetch({ 'GET /api/missions': () => Response.json([pendente]) })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    const concluir = within(card(7)).getByTestId('mission-complete')

    preencher(7, { text: 'Fiz', link: 'ftp://x' })
    expect(concluir).toBeDisabled()

    preencher(7, { link: 'https://x.dev' })
    expect(concluir).toBeEnabled()

    preencher(7, { text: '' })
    expect(concluir).toBeDisabled()

    preencher(7, { link: '' })
    expect(concluir).toBeEnabled()
  })

  it('durante o envio, os campos da evidencia ficam desabilitados', async () => {
    routeFetch({
      'GET /api/missions': () => Response.json([pendente]),
      'POST /api/missions/7/complete': () => new Promise<Response>(() => {}),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    preencher(7, { text: 'Fiz' })
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))

    expect(within(card(7)).getByLabelText('O que você fez')).toBeDisabled()
    expect(within(card(7)).getByLabelText('Link (opcional)')).toBeDisabled()
  })

  it('o rascunho sobrevive a uma falha de rede, e o Tentar de novo manda a MESMA evidencia', async () => {
    const fetchMock = routeFetch({
      'GET /api/missions': () => Response.json([pendente]),
      'POST /api/missions/7/complete': (_init, call) =>
        call === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Response.json(comRecompensa(pendenteComEvidencia)),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    preencher(7, { text: 'Resumo entregue no caderno.' })
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))

    await within(card(7)).findByTestId('mission-completion-error')
    expect(within(card(7)).getByLabelText('O que você fez')).toHaveValue(
      'Resumo entregue no caderno.',
    )
    fireEvent.click(within(card(7)).getByRole('button', { name: /Tentar de novo/ }))

    await within(card(7)).findByText('Missão concluída.')
    const [primeiro, segundo] = corpos(fetchMock, 7)
    expect(segundo).toEqual(primeiro)
  })

  it('num 422 a tela diz que a evidencia nao foi aceita, mantem o rascunho editavel e usa chave nova', async () => {
    const fetchMock = routeFetch({
      'GET /api/missions': () => Response.json([pendente]),
      'POST /api/missions/7/complete': (_init, call) =>
        call === 1
          ? Response.json({ detail: [{ msg: 'x' }] }, { status: 422 })
          : Response.json(comRecompensa(pendenteComEvidencia)),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    preencher(7, { text: 'Resumo entregue no caderno.' })
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))

    expect(await within(card(7)).findByTestId('mission-completion-error')).toHaveTextContent(
      'A evidência não foi aceita. Revise o texto e o link.',
    )
    const campo = within(card(7)).getByLabelText('O que você fez')
    expect(campo).toHaveValue('Resumo entregue no caderno.')
    expect(campo).toBeEnabled()

    fireEvent.change(campo, { target: { value: 'Resumo revisado.' } })
    fireEvent.click(within(card(7)).getByRole('button', { name: /Tentar de novo/ }))

    await within(card(7)).findByText('Missão concluída.')
    const [primeiro, segundo] = corpos(fetchMock, 7) as { operation_id: string }[]
    expect(segundo?.operation_id).not.toBe(primeiro?.operation_id)
    expect(segundo).toMatchObject({ evidence: { text: 'Resumo revisado.' } })
  })

  describe('retry pendente: a chave esta retida, entao a evidencia nao muda', () => {
    const AVISO = 'A entrega anterior pode ter chegado. Tente de novo antes de editar a evidência.'

    async function falharDeRede(depois: (call: number) => Response | Promise<Response>) {
      const fetchMock = routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/complete': (_init, call) =>
          call === 1 ? Promise.reject(new TypeError('Failed to fetch')) : depois(call),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencher(7, { text: 'Resumo entregue no caderno.', link: 'https://x.dev/a' })
      fireEvent.click(within(card(7)).getByTestId('mission-complete'))
      await within(card(7)).findByTestId('mission-completion-error')
      return fetchMock
    }

    it('depois de uma falha retry, os campos ficam desabilitados, com o aviso ligado', async () => {
      await falharDeRede(() => Response.json(comRecompensa(pendenteComEvidencia)))

      const aviso = within(card(7)).getByTestId('evidence-retry-notice')
      expect(aviso).toHaveTextContent(AVISO)
      for (const rotulo of ['O que você fez', 'Link (opcional)']) {
        const campo = within(card(7)).getByLabelText(rotulo)
        expect(campo).toHaveAttribute('readonly')
        expect(campo).toHaveAttribute('aria-readonly', 'true')
        expect(campo.getAttribute('aria-describedby')?.split(' ')).toContain(aviso.id)
      }
      // O rascunho continua la, congelado, e o Tentar de novo esta a mao.
      expect(within(card(7)).getByLabelText('O que você fez')).toHaveValue(
        'Resumo entregue no caderno.',
      )
      expect(within(card(7)).getByRole('button', { name: /Tentar de novo/ })).toBeEnabled()
    })

    it('o retry com sucesso mostra o painel, sem formulario e sem aviso', async () => {
      const fetchMock = await falharDeRede(() => Response.json(comRecompensa(pendenteComEvidencia)))

      fireEvent.click(within(card(7)).getByRole('button', { name: /Tentar de novo/ }))

      await within(card(7)).findByTestId('evaluation-panel')
      expect(within(card(7)).queryByTestId('evidence-retry-notice')).not.toBeInTheDocument()
      expect(within(card(7)).queryByTestId('evidence-toggle')).not.toBeInTheDocument()
      const [primeiro, segundo] = corpos(fetchMock, 7)
      expect(segundo).toEqual(primeiro)
    })

    it('o retry que falha por outro motivo (422) libera os campos de novo', async () => {
      await falharDeRede(() => Response.json({ detail: [{ msg: 'x' }] }, { status: 422 }))

      fireEvent.click(within(card(7)).getByRole('button', { name: /Tentar de novo/ }))

      await waitFor(() => {
        expect(within(card(7)).getByLabelText('O que você fez')).not.toHaveAttribute('readonly')
      })
      expect(within(card(7)).getByLabelText('Link (opcional)')).not.toHaveAttribute('readonly')
      expect(within(card(7)).queryByTestId('evidence-retry-notice')).not.toBeInTheDocument()
    })

    it('o retry que falha DE NOVO por rede continua travado', async () => {
      await falharDeRede(() => Promise.reject(new TypeError('Failed to fetch')))

      fireEvent.click(within(card(7)).getByRole('button', { name: /Tentar de novo/ }))

      await waitFor(() => {
        expect(within(card(7)).getByRole('button', { name: /Tentar de novo/ })).toBeEnabled()
      })
      expect(within(card(7)).getByLabelText('O que você fez')).toHaveAttribute('readonly')
      expect(within(card(7)).getByTestId('evidence-retry-notice')).toHaveTextContent(AVISO)
    })

    it('o recarregamento do quadro remonta o cartao e a trava e o aviso CONTINUAM', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': () => Response.json([pendente, B]),
        'POST /api/missions/7/complete': () => Promise.reject(new TypeError('Failed to fetch')),
        'POST /api/missions/8/complete': () =>
          Response.json({ detail: 'x', code: 'transicao_ilegal' }, { status: 409 }),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencher(7, { text: 'Resumo entregue no caderno.' })
      fireEvent.click(within(card(7)).getByTestId('mission-complete'))
      await within(card(7)).findByTestId('mission-completion-error')
      const campoAntes = within(card(7)).getByLabelText('O que você fez')
      fireEvent.click(within(card(8)).getByTestId('mission-complete'))
      fireEvent.click(await within(card(8)).findByTestId('mission-reload'))
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
      })

      await waitFor(() => {
        expect(within(card(7)).getByLabelText('O que você fez')).not.toBe(campoAntes)
      })
      // O cartao remontou (idle, sem a mensagem de falha), e a chave retida
      // continua valendo: editar de novo perderia a entrega.
      expect(within(card(7)).queryByTestId('mission-completion-error')).not.toBeInTheDocument()
      expect(within(card(7)).getByLabelText('O que você fez')).toHaveAttribute('readonly')
      expect(within(card(7)).getByLabelText('Link (opcional)')).toHaveAttribute('readonly')
      expect(within(card(7)).getByTestId('evidence-retry-notice')).toHaveTextContent(AVISO)
    })
  })

  it('os rascunhos de dois cartoes sao independentes: digitar, concluir e falhar em um nao mexe no outro', async () => {
    const fetchMock = routeFetch({
      'GET /api/missions': (_init, call) =>
        Response.json(
          call === 1
            ? [pendente, B]
            : [{ ...pendente, state: 'concluida', verification: 'autodeclarada' }, B],
        ),
      'POST /api/missions/7/complete': () => Response.json(comRecompensa(pendenteComEvidencia)),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    preencher(7, { text: 'Texto do sete', link: 'https://x.dev/sete' })
    preencher(8, { text: 'Texto do oito' })

    expect(within(card(7)).getByLabelText('O que você fez')).toHaveValue('Texto do sete')
    expect(within(card(8)).getByLabelText('O que você fez')).toHaveValue('Texto do oito')
    expect(within(card(8)).getByLabelText('Link (opcional)')).toHaveValue('')

    fireEvent.click(within(card(7)).getByTestId('mission-complete'))
    await within(card(7)).findByText('Missão concluída.')

    // Concluir o 7 nao limpou nem alterou o rascunho do 8 (na tela, e no
    // registro: o remonte do cartao 8 abaixo le dele).
    expect(within(card(8)).getByLabelText('O que você fez')).toHaveValue('Texto do oito')
    const [corpo] = corpos(fetchMock, 7)
    expect(corpo).toMatchObject({ evidence: { text: 'Texto do sete' } })
    expect(corpos(fetchMock, 8)).toHaveLength(0)
  })

  it('o rascunho do 8 vem do registro quando o quadro recarrega depois de o 7 concluir', async () => {
    routeFetch({
      'GET /api/missions': (_init, call) =>
        Response.json(
          call === 1
            ? [pendente, B]
            : [{ ...pendente, state: 'concluida', verification: 'autodeclarada' }, B],
        ),
      'POST /api/missions/7/complete': () =>
        Response.json({ detail: 'x', code: 'transicao_ilegal' }, { status: 409 }),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    preencher(7, { text: 'Texto do sete' })
    preencher(8, { text: 'Texto do oito' })
    const campoAntes = within(card(8)).getByLabelText('O que você fez')

    fireEvent.click(within(card(7)).getByTestId('mission-complete'))
    fireEvent.click(await within(card(7)).findByTestId('mission-reload'))

    await waitFor(() => {
      expect(within(card(7)).getByTestId('mission-state')).toHaveTextContent('Concluída')
    })
    const campoDepois = within(card(8)).getByLabelText('O que você fez')
    expect(campoDepois).not.toBe(campoAntes)
    expect(campoDepois).toHaveValue('Texto do oito')
  })

  it('o botao de recarga da avaliacao espera a conclusao em voo, como o da conclusao', async () => {
    let terminar: (resposta: Response) => void = () => undefined
    const fetchMock = routeFetch({
      'GET /api/missions': () => Response.json([{ ...pendenteComEvidencia }, B]),
      'POST /api/missions/7/evaluation': () =>
        Response.json({ detail: 'x', code: 'missao_nao_encontrada' }, { status: 404 }),
      'POST /api/missions/8/complete': () =>
        new Promise<Response>((resolve) => {
          terminar = resolve
        }),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    // A conclusao de 8 fica em voo; a avaliacao de 7 falha pedindo atualizar.
    fireEvent.click(within(card(8)).getByTestId('mission-complete'))
    fireEvent.click(within(card(7)).getByTestId('evaluation-request'))

    // O quadro so "espera" depois do pedido de recarga com algo em voo.
    fireEvent.click(await within(card(7)).findByTestId('evaluation-reload'))
    const recarga = within(card(7)).getByTestId('evaluation-reload')
    expect(recarga).toBeDisabled()
    expect(recarga).toHaveTextContent('Aguardando o pedido em andamento…')
    expect(recarga).toHaveAccessibleName(
      `Aguardando o pedido em andamento… a missão: ${pendenteComEvidencia.instructions}`,
    )

    await act(async () => {
      terminar(Response.json({ detail: 'x', code: 'transicao_ilegal' }, { status: 409 }))
      await Promise.resolve()
    })
    // A conclusao terminou: a recarga esperada acontece e remonta os cartoes.
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
    })
    expect(within(card(7)).queryByTestId('evaluation-reload')).not.toBeInTheDocument()
  })

  it('depois de concluir, o foco nao se perde para o body: vai para o titulo do cartao', async () => {
    routeFetch({
      'GET /api/missions': () => Response.json([pendente]),
      'POST /api/missions/7/complete': () => Response.json(comRecompensa(pendenteComEvidencia)),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    preencher(7, { text: 'Resumo entregue no caderno.' })
    const concluir = within(card(7)).getByTestId('mission-complete')
    concluir.focus()
    expect(document.activeElement).toBe(concluir)

    fireEvent.click(concluir)

    await within(card(7)).findByTestId('evaluation-panel')
    expect(concluir).not.toBeInTheDocument()
    // O painel aparece no commit; o foco vem do useEffect, que o React roda
    // DEPOIS (passivo, fora do act de `findBy*`). Esperar so o painel deixava a
    // assercao correr antes do efeito, sob carga -- por isso espera o foco.
    await waitFor(() => {
      expect(document.activeElement).toBe(within(card(7)).getByTestId('mission-instructions'))
    })
  })

  it('se o foco ja esta em outro lugar quando a conclusao chega, ele nao e roubado', async () => {
    let resolver: (r: Response) => void = () => {}
    routeFetch({
      'GET /api/missions': () => Response.json([pendente, B]),
      'POST /api/missions/7/complete': () =>
        new Promise<Response>((resolve) => {
          resolver = resolve
        }),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))
    const outroBotao = within(card(8)).getByTestId('mission-complete')
    outroBotao.focus()

    await act(async () => {
      resolver(Response.json(comRecompensa(pendenteComEvidencia)))
      await Promise.resolve()
    })
    await within(card(7)).findByTestId('evaluation-panel')

    expect(document.activeElement).toBe(outroBotao)
  })

  it('o cartao que ja vem concluido do quadro nao rouba o foco', async () => {
    routeFetch({ 'GET /api/missions': () => Response.json([concluida]) })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    expect(document.activeElement).toBe(document.body)
  })

  it('o rascunho sobrevive a "Atualizar o quadro": o cartao remonta e o texto continua', async () => {
    const fetchMock = routeFetch({
      'GET /api/missions': (_init, call) =>
        Response.json(call === 1 ? [pendente, B] : [pendente, { ...B, state: 'concluida' }]),
      'POST /api/missions/8/complete': () =>
        Response.json({ detail: 'x', code: 'transicao_ilegal' }, { status: 409 }),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    preencher(7, { text: 'Metade do resumo', link: 'https://x.dev/a' })
    const campoAntes = within(card(7)).getByLabelText('O que você fez')

    fireEvent.click(within(card(8)).getByTestId('mission-complete'))
    fireEvent.click(await within(card(8)).findByTestId('mission-reload'))

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
    })
    await waitFor(() => {
      expect(within(card(8)).getByTestId('mission-state')).toHaveTextContent('Concluída')
    })
    const campoDepois = within(card(7)).getByLabelText('O que você fez')
    // REMONTOU (outro elemento), e o texto veio do registro do quadro.
    expect(campoDepois).not.toBe(campoAntes)
    expect(campoDepois).toHaveValue('Metade do resumo')
    expect(within(card(7)).getByLabelText('Link (opcional)')).toHaveValue('https://x.dev/a')
  })

  it('depois do sucesso, o cartao mostra o painel da avaliacao e some o formulario', async () => {
    routeFetch({
      'GET /api/missions': () => Response.json([pendente]),
      'POST /api/missions/7/complete': () => Response.json(comRecompensa(pendenteComEvidencia)),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    preencher(7, { text: 'Resumo entregue no caderno.' })
    fireEvent.click(within(card(7)).getByTestId('mission-complete'))

    const painel = await within(card(7)).findByTestId('evaluation-panel')
    expect(within(painel).getByTestId('evaluation-verification')).toHaveTextContent('Com evidência')
    expect(
      within(painel).getByRole('button', { name: 'Pedir avaliação da Kairya' }),
    ).toBeInTheDocument()
    expect(within(card(7)).queryByTestId('evidence-toggle')).not.toBeInTheDocument()
  })

  it('o bonus da avaliacao avisa a pagina pelo mesmo onMissionCompleted', async () => {
    const onMissionCompleted = vi.fn()
    routeFetch({
      'GET /api/missions': () => Response.json([pendenteComEvidencia]),
      'POST /api/missions/7/evaluation': () =>
        Response.json({
          evaluation: {
            state: 'concluida',
            verdict: 'atende',
            feedback: 'Cobre o criterio.',
            error_code: null,
            model: 'modelo-x',
            finished_at: '2026-09-18T16:00:00Z',
          },
          reward: bonus,
        }),
    })
    renderWithI18n(<MissionList onMissionCompleted={onMissionCompleted} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Pedir avaliação da Kairya' }))

    expect(await screen.findByTestId('reward-xp')).toHaveTextContent('+50 XP de bônus')
    expect(onMissionCompleted).toHaveBeenCalledTimes(1)
  })

  it('com o formulario RECOLHIDO e rascunho invalido, o motivo do Concluir desabilitado fica a vista e ligado', async () => {
    routeFetch({ 'GET /api/missions': () => Response.json([pendente]) })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    preencher(7, { text: 'Fiz', link: 'ftp://x' })

    fireEvent.click(
      within(card(7)).getByRole('button', { name: 'Entregar com evidência (opcional)' }),
    )

    expect(within(card(7)).queryByLabelText('Link (opcional)')).not.toBeInTheDocument()
    const concluir = within(card(7)).getByTestId('mission-complete')
    expect(concluir).toBeDisabled()
    const motivo = within(card(7)).getByTestId('mission-complete-blocked')
    expect(motivo).toBeVisible()
    expect(motivo).toHaveTextContent('Corrija o link da evidência para concluir.')
    expect(concluir.getAttribute('aria-describedby')).toContain(motivo.id)
  })

  it('o motivo cobre o link sem texto e o texto acima do limite, e some com o rascunho valido', async () => {
    routeFetch({ 'GET /api/missions': () => Response.json([pendente]) })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    const concluir = within(card(7)).getByTestId('mission-complete')
    expect(within(card(7)).queryByTestId('mission-complete-blocked')).not.toBeInTheDocument()
    expect(concluir).not.toHaveAttribute('aria-describedby')

    preencher(7, { link: 'https://x.dev' })
    expect(within(card(7)).getByTestId('mission-complete-blocked')).toHaveTextContent(
      'Conte o que você fez para concluir com o link.',
    )

    preencher(7, { text: 'a'.repeat(4001) })
    expect(within(card(7)).getByTestId('mission-complete-blocked')).toHaveTextContent(
      'Encurte o texto da evidência para concluir: o limite é de 4000 caracteres.',
    )

    preencher(7, { text: 'Fiz' })
    expect(within(card(7)).queryByTestId('mission-complete-blocked')).not.toBeInTheDocument()
  })

  it('a falha refresh da avaliacao oferece "Atualizar o quadro", que recarrega', async () => {
    const fetchMock = routeFetch({
      'GET /api/missions': () => Response.json([pendenteComEvidencia]),
      'POST /api/missions/7/evaluation': () =>
        Response.json({ detail: 'x', code: 'sem_evidencia' }, { status: 409 }),
    })
    renderWithI18n(<MissionList />)

    fireEvent.click(await screen.findByRole('button', { name: 'Pedir avaliação da Kairya' }))
    fireEvent.click(
      await screen.findByRole('button', {
        name: `Atualizar o quadro a missão: ${pendenteComEvidencia.instructions}`,
      }),
    )

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
    })
  })

  it('o toggle e o pedir avaliacao sao descritos pelo titulo da missao', async () => {
    const outra: Mission = { ...pendenteComEvidencia, id: 9, instructions: 'Revisar grafos' }
    routeFetch({ 'GET /api/missions': () => Response.json([pendente, outra]) })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    expect(
      within(card(7)).getByRole('button', { name: 'Entregar com evidência (opcional)' }),
    ).toHaveAccessibleDescription(pendente.instructions)
    expect(
      within(card(9)).getByRole('button', { name: 'Pedir avaliação da Kairya' }),
    ).toHaveAccessibleDescription('Revisar grafos')
  })
})

describe('MissionList -- iniciar, reagendar e historico de prazos (incremento F)', () => {
  const B: Mission = { ...pendente, id: 8, instructions: 'Revisar as anotacoes de grafos' }
  const iniciada: Mission = {
    ...pendente,
    state: 'em_andamento',
    started_at: '2026-09-23T15:00:00Z',
  }
  const reagendamento = {
    previous_deadline: pendente.deadline,
    new_deadline: '2026-10-05T21:00:00Z',
    reason: 'falta_de_tempo' as const,
    origin: 'usuario' as const,
    rescheduled_at: '2026-09-23T16:00:00Z',
  }
  const reagendada: Mission = {
    ...pendente,
    deadline: '2026-10-05T21:00:00Z',
    reschedules: [reagendamento],
  }

  const K1 = '00000000-0000-4000-8000-000000000001'
  const K2 = '00000000-0000-4000-8000-000000000002'
  const K3 = '00000000-0000-4000-8000-000000000003'

  const conflito = (code: string, status = 409) => Response.json({ detail: 'x', code }, { status })

  function deferred() {
    let resolve: (response: Response) => void = () => undefined
    const promise = new Promise<Response>((res) => {
      resolve = res
    })
    return { promise, resolve }
  }

  function card(id: number): HTMLElement {
    const item = screen
      .getAllByTestId('mission-item')
      .find((el) => el.getAttribute('data-mission-id') === String(id))
    if (item === undefined) {
      throw new Error(`cartao ${String(id)} fora da tela`)
    }
    return item
  }

  function chaves(fetchMock: Mock, key: string): string[] {
    return requestsTo(fetchMock, key).map(
      (init) => (jsonBody(init) as { operation_id: string }).operation_id,
    )
  }

  /** Abre o disclosure do cartao, escreve o prazo e escolhe o motivo. */
  function preencherReagendamento(id: number, civil: string, motivo: string) {
    const alvo = within(card(id))
    fireEvent.click(alvo.getByRole('button', { name: 'Reagendar prazo' }))
    fireEvent.change(alvo.getByLabelText('Novo prazo (horário de Brasília)'), {
      target: { value: civil },
    })
    fireEvent.click(alvo.getByLabelText(motivo))
  }

  beforeEach(() => {
    vi.spyOn(crypto, 'randomUUID')
      .mockReturnValueOnce(K1)
      .mockReturnValueOnce(K2)
      .mockReturnValueOnce(K3)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('iniciar', () => {
    it('oferece Iniciar so na pendente disponivel, com o nome dizendo QUAL missao', async () => {
      const perdida: Mission = { ...pendente, id: 10, availability: 'perdida' }
      const expirada: Mission = { ...pendente, id: 11, availability: 'expirada' }
      routeFetch({
        'GET /api/missions': () =>
          Response.json([pendente, perdida, expirada, { ...iniciada, id: 12 }, concluida]),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')

      const iniciar = within(card(7)).getByTestId('mission-start')
      expect(iniciar).toHaveAccessibleName(`Iniciar a missão: ${pendente.instructions}`)
      expect(iniciar).toBeEnabled()
      for (const id of [10, 11, 12, 8]) {
        expect(within(card(id)).queryByTestId('mission-start')).not.toBeInTheDocument()
      }
    })

    it('a regiao viva do inicio ja existe, vazia, antes do clique', async () => {
      routeFetch({ 'GET /api/missions': () => Response.json([pendente]) })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      const regiao = within(card(7)).getByTestId('mission-start-status')
      expect(regiao).toHaveAttribute('role', 'status')
      // O texto anunciado, e nao o DOM: a `StatusLine` guarda o icone decorativo.
      expect(regiao.textContent).toBe('')
    })

    it('em voo diz "Iniciando…" desabilitado; no sucesso anuncia, mostra "Em andamento" e "Iniciada em"', async () => {
      const post = deferred()
      const fetchMock = routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/start': () => post.promise,
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')

      fireEvent.click(within(card(7)).getByTestId('mission-start'))

      const iniciar = within(card(7)).getByTestId('mission-start')
      expect(iniciar).toHaveTextContent('Iniciando…')
      expect(iniciar).toBeDisabled()
      // Um envio de cada vez no cartao: o Concluir espera o Iniciar.
      expect(within(card(7)).getByTestId('mission-complete')).toBeDisabled()
      fireEvent.click(iniciar)
      expect(requestsTo(fetchMock, 'POST /api/missions/7/start')).toHaveLength(1)
      expect(jsonBody(requestsTo(fetchMock, 'POST /api/missions/7/start')[0])).toEqual({
        operation_id: K1,
      })

      await act(async () => {
        post.resolve(Response.json(iniciada))
        await post.promise
      })

      expect(within(card(7)).getByTestId('mission-start-status')).toHaveTextContent(
        'Missão iniciada.',
      )
      expect(within(card(7)).getByTestId('mission-state')).toHaveTextContent('Em andamento')
      const linha = within(card(7)).getByTestId('mission-started-at')
      expect(linha).toHaveTextContent(
        `Iniciada em ${formatDeadline(iniciada.started_at ?? '', 'pt-BR')}`,
      )
      expect(
        within(linha).getByText(formatDeadline(iniciada.started_at ?? '', 'pt-BR')),
      ).toHaveAttribute('dateTime', iniciada.started_at)
      expect(within(card(7)).queryByTestId('mission-start')).not.toBeInTheDocument()
      // O Concluir continua ali, em andamento.
      expect(within(card(7)).getByTestId('mission-complete')).toBeEnabled()
    })

    it('a missao em andamento vinda do quadro ja mostra "Iniciada em"; a pendente e a concluida nao', async () => {
      routeFetch({
        'GET /api/missions': () => Response.json([pendente, { ...iniciada, id: 12 }, concluida]),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      expect(within(card(12)).getByTestId('mission-started-at')).toBeInTheDocument()
      expect(within(card(7)).queryByTestId('mission-started-at')).not.toBeInTheDocument()
      expect(within(card(8)).queryByTestId('mission-started-at')).not.toBeInTheDocument()
    })

    it('sem botao nem aviso (em andamento), o bloco do Iniciar nao reserva espaco: so a regiao vazia', async () => {
      routeFetch({
        'GET /api/missions': () => Response.json([pendente, { ...iniciada, id: 12 }]),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      const vazio = within(card(12)).getByTestId('mission-start-status').parentElement
      expect(vazio).not.toHaveClass('mt-3')
      expect(within(card(7)).getByTestId('mission-start-status').parentElement).toHaveClass('mt-3')
    })

    it('durante uma conclusao em voo, o Iniciar fica desabilitado', async () => {
      routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/complete': () => new Promise<Response>(() => undefined),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      fireEvent.click(within(card(7)).getByTestId('mission-complete'))
      expect(within(card(7)).getByTestId('mission-start')).toBeDisabled()
    })

    it('depois de iniciar, concluir mostra a Duracao real que a API devolveu', async () => {
      const concluidaComDuracao: Mission = {
        ...iniciada,
        state: 'concluida',
        availability: 'concluida',
        completed_at: '2026-09-23T15:25:00Z',
        actual_duration_minutes: 25,
        verification: 'autodeclarada',
      }
      routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/start': () => Response.json(iniciada),
        'POST /api/missions/7/complete': () => Response.json(comRecompensa(concluidaComDuracao)),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      fireEvent.click(within(card(7)).getByTestId('mission-start'))
      await within(card(7)).findByText('Missão iniciada.')

      fireEvent.click(within(card(7)).getByTestId('mission-complete'))

      expect(await within(card(7)).findByText('Missão concluída.')).toBeInTheDocument()
      expect(within(card(7)).getByTestId('mission-actual-duration')).toHaveTextContent('25 min')
      expect(within(card(7)).getByTestId('mission-state')).toHaveTextContent('Concluída')
    })

    it('falha "refresh" (ja iniciada): a mensagem e "Atualizar o quadro" no lugar do Iniciar, que recarrega', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': (_, call) => Response.json(call === 1 ? [pendente] : [iniciada]),
        'POST /api/missions/7/start': () => conflito('transicao_ilegal'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')

      fireEvent.click(within(card(7)).getByTestId('mission-start'))

      const erro = await within(card(7)).findByTestId('mission-start-error')
      expect(erro).toHaveAttribute('role', 'alert')
      expect(erro).toHaveTextContent(
        'Esta missão já foi iniciada ou concluída. Atualize para ver o estado atual.',
      )
      expect(within(card(7)).queryByTestId('mission-start')).not.toBeInTheDocument()
      const atualizar = within(card(7)).getByTestId('mission-start-reload')
      expect(atualizar).toHaveTextContent('Atualizar o quadro')
      expect(atualizar).toHaveAccessibleName(
        `Atualizar o quadro a missão: ${pendente.instructions}`,
      )

      fireEvent.click(atualizar)

      await waitFor(() => {
        expect(within(card(7)).getByTestId('mission-state')).toHaveTextContent('Em andamento')
      })
      expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
    })

    it('falha "retry" (rede): avisa, e "Tentar de novo" manda a MESMA chave', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/start': (_, call) =>
          call === 1 ? Promise.reject(new TypeError('Failed to fetch')) : Response.json(iniciada),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')

      fireEvent.click(within(card(7)).getByTestId('mission-start'))

      expect(await within(card(7)).findByTestId('mission-start-error')).toHaveTextContent(
        'Não foi possível iniciar a missão: sem conexão. Tentar de novo é seguro: nada será duplicado.',
      )
      const repetir = within(card(7)).getByTestId('mission-start')
      expect(repetir).toHaveTextContent('Tentar de novo')
      expect(repetir).toHaveAccessibleName(`Tentar de novo a missão: ${pendente.instructions}`)

      fireEvent.click(repetir)

      await within(card(7)).findByText('Missão iniciada.')
      expect(within(card(7)).queryByTestId('mission-start-error')).not.toBeInTheDocument()
      expect(chaves(fetchMock, 'POST /api/missions/7/start')).toEqual([K1, K1])
    })

    it('falha "retry-with-new-operation": "Tentar de novo" manda uma chave NOVA', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/start': (_, call) =>
          call === 1 ? conflito('operacao_reutilizada') : Response.json(iniciada),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      fireEvent.click(within(card(7)).getByTestId('mission-start'))
      await within(card(7)).findByTestId('mission-start-error')

      fireEvent.click(within(card(7)).getByTestId('mission-start'))

      await within(card(7)).findByText('Missão iniciada.')
      expect(chaves(fetchMock, 'POST /api/missions/7/start')).toEqual([K1, K2])
    })

    it('depois de iniciar, o foco que caiu no body vai para o titulo do cartao', async () => {
      routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/start': () => Response.json(iniciada),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      const iniciar = within(card(7)).getByTestId('mission-start')
      iniciar.focus()

      fireEvent.click(iniciar)

      await within(card(7)).findByText('Missão iniciada.')
      expect(iniciar).not.toBeInTheDocument()
      // O texto aparece no commit; o foco vem do useEffect, que o React roda
      // DEPOIS (passivo, fora do act de `findBy*`). Sob carga a assercao
      // corria antes do efeito e via o `body` (pendencia 183) -- por isso
      // espera o foco, e nao so o texto.
      await waitFor(() => {
        expect(document.activeElement).toBe(within(card(7)).getByTestId('mission-instructions'))
      })
    })

    it('depois de iniciar, o foco que ja estava em outro lugar nao e roubado', async () => {
      routeFetch({
        'GET /api/missions': () => Response.json([pendente, B]),
        'POST /api/missions/7/start': () => Response.json(iniciada),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      fireEvent.click(within(card(7)).getByTestId('mission-start'))
      const outro = within(card(8)).getByTestId('mission-start')
      outro.focus()

      await within(card(7)).findByText('Missão iniciada.')

      expect(document.activeElement).toBe(outro)
    })
  })

  describe('reagendar', () => {
    it('o disclosure aparece na avulsa pendente e em andamento, e nao na concluida', async () => {
      routeFetch({
        'GET /api/missions': () => Response.json([pendente, { ...iniciada, id: 12 }, concluida]),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      for (const id of [7, 12]) {
        const toggle = within(card(id)).getByRole('button', { name: 'Reagendar prazo' })
        expect(toggle).toHaveAttribute('aria-expanded', 'false')
        expect(toggle).toHaveAccessibleDescription(
          id === 7 ? pendente.instructions : iniciada.instructions,
        )
      }
      expect(within(card(8)).queryByTestId('reschedule-toggle')).not.toBeInTheDocument()
    })

    it('salvar manda o instante em UTC e o motivo; o prazo muda, o disclosure fecha, anuncia e mostra o historico', async () => {
      const post = deferred()
      const fetchMock = routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/reschedule': () => post.promise,
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      const regiao = within(card(7)).getByTestId('mission-reschedule-status')
      expect(regiao).toHaveAttribute('role', 'status')
      // O texto anunciado, e nao o DOM: a `StatusLine` guarda o icone decorativo.
      expect(regiao.textContent).toBe('')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      const salvar = within(card(7)).getByTestId('reschedule-submit')
      salvar.focus()

      fireEvent.click(salvar)

      expect(salvar).toBeDisabled()
      expect(within(card(7)).getByTestId('mission-start')).toBeDisabled()
      expect(within(card(7)).getByTestId('mission-complete')).toBeDisabled()
      expect(jsonBody(requestsTo(fetchMock, 'POST /api/missions/7/reschedule')[0])).toEqual({
        operation_id: K1,
        new_deadline: '2026-10-05T21:00:00.000Z',
        reason: 'falta_de_tempo',
      })

      await act(async () => {
        post.resolve(Response.json(reagendada))
        await post.promise
      })

      const prazo = within(card(7)).getByTestId('mission-deadline')
      expect(prazo).toHaveTextContent(formatDeadline(reagendada.deadline, 'pt-BR'))
      expect(prazo).toHaveAttribute('dateTime', reagendada.deadline)
      const toggle = within(card(7)).getByRole('button', { name: 'Reagendar prazo' })
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(document.activeElement).toBe(toggle)
      expect(regiao).toHaveTextContent('Prazo reagendado.')
      expect(within(card(7)).getByTestId('mission-reschedule-count')).toHaveTextContent(
        'Reagendada 1 vez',
      )
      expect(within(card(7)).getByTestId('mission-reschedule-entry')).toHaveTextContent(
        `${formatDeadline(pendente.deadline, 'pt-BR')} → ${formatDeadline(reagendada.deadline, 'pt-BR')} · Falta de tempo · por você`,
      )
    })

    it('envia o prazo dentro do teto atual depois de cinco horas com o formulario aberto', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date('2026-12-01T13:00:00Z'))
        const atualizada: Mission = {
          ...pendente,
          deadline: '2027-12-01T17:00:00.000Z',
          reschedules: [
            {
              previous_deadline: pendente.deadline,
              new_deadline: '2027-12-01T17:00:00.000Z',
              reason: 'falta_de_tempo',
              origin: 'usuario',
              rescheduled_at: '2026-12-01T18:00:00Z',
            },
          ],
        }
        const fetchMock = routeFetch({
          'GET /api/missions': () => Response.json([pendente]),
          'POST /api/missions/7/reschedule': () => Response.json(atualizada),
        })
        renderWithI18n(<MissionList />)
        await screen.findByTestId('missions-list')
        const alvo = within(card(7))
        fireEvent.click(alvo.getByRole('button', { name: 'Reagendar prazo' }))

        vi.setSystemTime(new Date('2026-12-01T18:00:00Z'))
        const prazo = alvo.getByLabelText('Novo prazo (horário de Brasília)')
        act(() => prazo.focus())
        fireEvent.change(prazo, { target: { value: '2027-12-01T14:00' } })
        fireEvent.click(alvo.getByLabelText('Falta de tempo'))
        const salvar = alvo.getByTestId('reschedule-submit')
        expect(salvar).toBeEnabled()

        fireEvent.click(salvar)

        await alvo.findByText('Prazo reagendado.')
        const envios = requestsTo(fetchMock, 'POST /api/missions/7/reschedule')
        expect(envios).toHaveLength(1)
        expect(jsonBody(envios[0])).toEqual({
          operation_id: K1,
          new_deadline: '2027-12-01T17:00:00.000Z',
          reason: 'falta_de_tempo',
        })
        expect(alvo.getByTestId('mission-deadline')).toHaveAttribute(
          'dateTime',
          '2027-12-01T17:00:00.000Z',
        )
        expect(alvo.getByTestId('mission-reschedule-count')).toHaveTextContent('Reagendada 1 vez')
        expect(alvo.getAllByTestId('mission-reschedule-entry')).toHaveLength(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('falha "edit": a mensagem com role=alert, e o formulario fica com o que foi digitado', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/reschedule': (_, call) =>
          call === 1 ? conflito('prazo_expirado', 422) : Response.json(reagendada),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-09-01T08:00', 'Dificuldade')

      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))

      const erro = await within(card(7)).findByTestId('reschedule-error')
      expect(erro).toHaveAttribute('role', 'alert')
      expect(erro).toHaveTextContent('O novo prazo precisa estar no futuro.')
      const alvo = within(card(7))
      expect(alvo.getByLabelText('Novo prazo (horário de Brasília)')).toHaveValue(
        '2026-09-01T08:00',
      )
      expect(alvo.getByLabelText('Dificuldade')).toBeChecked()

      // Corrigir e salvar: a chave foi liberada, o segundo envio usa outra.
      fireEvent.change(alvo.getByLabelText('Novo prazo (horário de Brasília)'), {
        target: { value: '2026-10-05T18:00' },
      })
      fireEvent.click(alvo.getByTestId('reschedule-submit'))
      await within(card(7)).findByText('Prazo reagendado.')
      expect(chaves(fetchMock, 'POST /api/missions/7/reschedule')).toEqual([K1, K2])
    })

    it('falha "retry": "Tentar de novo" reenvia o MESMO rascunho com a MESMA chave', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/reschedule': (_, call) =>
          call === 1 ? Promise.reject(new TypeError('Failed to fetch')) : Response.json(reagendada),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))
      await within(card(7)).findByTestId('reschedule-error')

      const repetir = within(card(7)).getByTestId('reschedule-submit')
      expect(repetir).toHaveTextContent('Tentar de novo')
      fireEvent.click(repetir)

      await within(card(7)).findByText('Prazo reagendado.')
      const corpos = requestsTo(fetchMock, 'POST /api/missions/7/reschedule').map(jsonBody)
      expect(corpos).toHaveLength(2)
      expect(corpos[1]).toEqual(corpos[0])
      expect(corpos[0]).toEqual({
        operation_id: K1,
        new_deadline: '2026-10-05T21:00:00.000Z',
        reason: 'falta_de_tempo',
      })
    })

    it('falha "retry" e a pessoa muda o motivo: o envio sai com chave NOVA, sem 409 evitavel', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/reschedule': (_, call) =>
          call === 1 ? Promise.reject(new TypeError('Failed to fetch')) : Response.json(reagendada),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))
      await within(card(7)).findByTestId('reschedule-error')

      fireEvent.click(within(card(7)).getByLabelText('Dificuldade'))
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))

      await within(card(7)).findByText('Prazo reagendado.')
      const corpos = requestsTo(fetchMock, 'POST /api/missions/7/reschedule').map(jsonBody)
      expect(corpos).toEqual([
        { operation_id: K1, new_deadline: '2026-10-05T21:00:00.000Z', reason: 'falta_de_tempo' },
        { operation_id: K2, new_deadline: '2026-10-05T21:00:00.000Z', reason: 'dificuldade' },
      ])
    })

    it('falha "retry" e a pessoa muda SO a data: o envio sai com chave NOVA', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/reschedule': (_, call) =>
          call === 1 ? Promise.reject(new TypeError('Failed to fetch')) : Response.json(reagendada),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))
      await within(card(7)).findByTestId('reschedule-error')

      fireEvent.change(within(card(7)).getByLabelText('Novo prazo (horário de Brasília)'), {
        target: { value: '2026-10-06T18:00' },
      })
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))

      await within(card(7)).findByText('Prazo reagendado.')
      const corpos = requestsTo(fetchMock, 'POST /api/missions/7/reschedule').map(jsonBody)
      expect(corpos).toEqual([
        { operation_id: K1, new_deadline: '2026-10-05T21:00:00.000Z', reason: 'falta_de_tempo' },
        { operation_id: K2, new_deadline: '2026-10-06T21:00:00.000Z', reason: 'falta_de_tempo' },
      ])
    })

    it('sem editar a hora o formulario envia o prazo original preciso e conserva a missao na recusa', async () => {
      const original = { ...pendente, deadline: '2026-10-02T21:00:59.123456Z' }
      const fetchMock = routeFetch({
        'GET /api/missions': () => Response.json([original]),
        'POST /api/missions/7/reschedule': () => conflito('prazo_inalterado'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      const alvo = within(card(7))
      fireEvent.click(alvo.getByRole('button', { name: 'Reagendar prazo' }))
      expect(alvo.getByLabelText('Novo prazo (horário de Brasília)')).toHaveValue(
        '2026-10-02T18:00',
      )
      fireEvent.click(alvo.getByLabelText('Falta de tempo'))
      fireEvent.click(alvo.getByTestId('reschedule-submit'))
      await alvo.findByText('O novo prazo é igual ao atual. Escolha outro horário.')

      expect(requestsTo(fetchMock, 'POST /api/missions/7/reschedule').map(jsonBody)).toEqual([
        {
          operation_id: K1,
          new_deadline: '2026-10-02T21:00:59.123456Z',
          reason: 'falta_de_tempo',
        },
      ])
      expect(alvo.getByTestId('reschedule-toggle')).toHaveAttribute('aria-expanded', 'true')
      expect(alvo.getByLabelText('Novo prazo (horário de Brasília)')).toBeEnabled()
      expect(alvo.getByTestId('mission-deadline')).toHaveAttribute(
        'dateTime',
        '2026-10-02T21:00:59.123456Z',
      )
      expect(alvo.getByTestId('mission-state')).toHaveTextContent('Pendente')
      expect(alvo.queryByTestId('mission-reschedule-entry')).not.toBeInTheDocument()
    })

    it('mesmo civil e motivo com prazo efetivo atualizado exige chave nova depois do retry', async () => {
      const original = { ...pendente, deadline: '2026-10-02T21:00:31.123456Z' }
      const atualizada = { ...iniciada, deadline: '2026-10-02T21:00:59.123456Z' }
      const fetchMock = routeFetch({
        'GET /api/missions': () => Response.json([original]),
        'POST /api/missions/7/start': () => Response.json(atualizada),
        'POST /api/missions/7/reschedule': (_, call) =>
          call === 1
            ? Promise.reject(new TypeError('Failed to fetch'))
            : conflito('prazo_inalterado'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      const alvo = within(card(7))
      fireEvent.click(alvo.getByRole('button', { name: 'Reagendar prazo' }))
      fireEvent.click(alvo.getByLabelText('Falta de tempo'))
      fireEvent.click(alvo.getByTestId('reschedule-submit'))
      await alvo.findByTestId('reschedule-error')
      expect(alvo.getByTestId('reschedule-submit')).toHaveTextContent('Tentar de novo')
      fireEvent.click(alvo.getByTestId('mission-start'))
      await alvo.findByText('Missão iniciada.')
      expect(alvo.getByTestId('reschedule-toggle')).toHaveAttribute('aria-expanded', 'false')
      fireEvent.click(alvo.getByRole('button', { name: 'Reagendar prazo' }))
      expect(alvo.getByLabelText('Novo prazo (horário de Brasília)')).toHaveValue(
        '2026-10-02T18:00',
      )
      fireEvent.click(alvo.getByLabelText('Falta de tempo'))
      fireEvent.click(alvo.getByTestId('reschedule-submit'))
      await alvo.findByText('O novo prazo é igual ao atual. Escolha outro horário.')

      expect(requestsTo(fetchMock, 'POST /api/missions/7/reschedule').map(jsonBody)).toEqual([
        { operation_id: K1, new_deadline: '2026-10-02T21:00:31.123456Z', reason: 'falta_de_tempo' },
        { operation_id: K3, new_deadline: '2026-10-02T21:00:59.123456Z', reason: 'falta_de_tempo' },
      ])
      expect(alvo.getByTestId('mission-state')).toHaveTextContent('Em andamento')
      expect(alvo.getByTestId('mission-deadline')).toHaveAttribute(
        'dateTime',
        '2026-10-02T21:00:59.123456Z',
      )
      expect(alvo.queryByTestId('mission-reschedule-entry')).not.toBeInTheDocument()
      expect(alvo.getByTestId('reschedule-toggle')).toHaveAttribute('aria-expanded', 'true')
    })

    it('com o Iniciar em voo, o formulario de reagendar fica travado', async () => {
      routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/start': () => new Promise<Response>(() => undefined),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      expect(within(card(7)).getByTestId('reschedule-submit')).toBeEnabled()

      fireEvent.click(within(card(7)).getByTestId('mission-start'))

      expect(within(card(7)).getByLabelText('Novo prazo (horário de Brasília)')).toBeDisabled()
      expect(within(card(7)).getByTestId('reschedule-submit')).toBeDisabled()
    })

    it('com o Concluir em voo, o formulario de reagendar fica travado', async () => {
      routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/complete': () => new Promise<Response>(() => undefined),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')

      fireEvent.click(within(card(7)).getByTestId('mission-complete'))

      expect(within(card(7)).getByLabelText('Novo prazo (horário de Brasília)')).toBeDisabled()
      expect(within(card(7)).getByTestId('reschedule-submit')).toBeDisabled()
    })

    describe('um SEGUNDO reagendamento no mesmo cartao', () => {
      /** Primeiro reagendamento com sucesso e o segundo aberto com outra data. */
      async function segundoReagendamento(segundo: Parameters<typeof routeFetch>[0][string]) {
        const fetchMock = routeFetch({
          'GET /api/missions': () => Response.json([pendente]),
          'POST /api/missions/7/reschedule': (init, call) =>
            call === 1 ? Response.json(reagendada) : segundo(init, call),
        })
        renderWithI18n(<MissionList />)
        await screen.findByTestId('missions-list')
        preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
        fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))
        await within(card(7)).findByText('Prazo reagendado.')
        preencherReagendamento(7, '2026-09-01T08:00', 'Dificuldade')
        fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))
        return fetchMock
      }

      /** O cartao continua no resultado do PRIMEIRO, com o disclosure aberto. */
      function continuaNoPrimeiro() {
        const alvo = within(card(7))
        expect(alvo.getByTestId('mission-deadline')).toHaveAttribute(
          'dateTime',
          reagendada.deadline,
        )
        expect(alvo.getByTestId('mission-reschedule-count')).toHaveTextContent('Reagendada 1 vez')
        expect(alvo.getByRole('button', { name: 'Reagendar prazo' })).toHaveAttribute(
          'aria-expanded',
          'true',
        )
        expect(alvo.getByLabelText('Novo prazo (horário de Brasília)')).toHaveValue(
          '2026-09-01T08:00',
        )
      }

      it('em voo: o prazo e o historico do primeiro ficam, e o formulario continua aberto', async () => {
        await segundoReagendamento(() => new Promise<Response>(() => undefined))
        continuaNoPrimeiro()
        expect(within(card(7)).getByTestId('reschedule-submit')).toBeDisabled()
      })

      it('falha "edit": o prazo do primeiro fica, e a mensagem aparece com o que foi digitado', async () => {
        await segundoReagendamento(() => conflito('prazo_expirado', 422))
        expect(await within(card(7)).findByTestId('reschedule-error')).toHaveTextContent(
          'O novo prazo precisa estar no futuro.',
        )
        continuaNoPrimeiro()
        expect(within(card(7)).getByLabelText('Dificuldade')).toBeChecked()
      })

      it('falha "retry": o prazo do primeiro fica, a mensagem aparece e o botao diz "Tentar de novo"', async () => {
        await segundoReagendamento(() => Promise.reject(new TypeError('Failed to fetch')))
        expect(await within(card(7)).findByTestId('reschedule-error')).toHaveTextContent(
          'Não foi possível reagendar a missão: sem conexão. Tentar de novo é seguro: nada será duplicado.',
        )
        continuaNoPrimeiro()
        expect(within(card(7)).getByTestId('reschedule-submit')).toHaveTextContent('Tentar de novo')
      })
    })

    it('falha "refresh": o formulario sai, a mensagem fica e "Atualizar o quadro" recarrega', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': (_, call) => Response.json(call === 1 ? [pendente] : [concluida]),
        'POST /api/missions/7/reschedule': () => conflito('transicao_ilegal'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')

      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))

      const erro = await within(card(7)).findByTestId('mission-reschedule-error')
      expect(erro).toHaveAttribute('role', 'alert')
      expect(erro).toHaveTextContent(
        'Esta missão já foi concluída e não pode ser reagendada. Atualize para ver o estado atual.',
      )
      expect(within(card(7)).queryByTestId('reschedule-toggle')).not.toBeInTheDocument()
      const atualizar = within(card(7)).getByRole('button', {
        name: `Atualizar o quadro a missão: ${pendente.instructions}`,
      })
      expect(atualizar).toHaveAttribute('data-testid', 'mission-reschedule-reload')
      fireEvent.click(atualizar)
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
      })
    })

    it('a recarga do reagendamento usa o enunciado atual devolvido pelo Iniciar', async () => {
      const atualizada: Mission = { ...iniciada, instructions: 'Revisar o capitulo atualizado' }
      const relida: Mission = {
        ...atualizada,
        state: 'concluida',
        availability: 'concluida',
        completed_at: '2026-10-05T18:00:00Z',
        verification: 'autodeclarada',
      }
      const fetchMock = routeFetch({
        'GET /api/missions': (_, call) => Response.json(call === 1 ? [pendente] : [relida]),
        'POST /api/missions/7/start': () => Response.json(atualizada),
        'POST /api/missions/7/reschedule': () => conflito('transicao_ilegal'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      fireEvent.click(within(card(7)).getByTestId('mission-start'))
      await waitFor(() => {
        expect(within(card(7)).getByTestId('mission-instructions')).toHaveTextContent(
          'Revisar o capitulo atualizado',
        )
      })
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))
      await within(card(7)).findByTestId('mission-reschedule-error')

      expect(within(card(7)).getByTestId('mission-reschedule-reload')).toHaveAccessibleName(
        'Atualizar o quadro a missão: Revisar o capitulo atualizado',
      )
      fireEvent.click(
        within(card(7)).getByRole('button', {
          name: 'Atualizar o quadro a missão: Revisar o capitulo atualizado',
        }),
      )
      await waitFor(() => {
        expect(within(card(7)).getByTestId('mission-state')).toHaveTextContent('Concluída')
      })
      expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
      expect(within(card(7)).queryByTestId('mission-reschedule-error')).not.toBeInTheDocument()
    })

    it('iniciar e depois reagendar: o cartao fica em andamento E com o prazo novo', async () => {
      routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/start': () => Response.json(iniciada),
        'POST /api/missions/7/reschedule': () =>
          Response.json({ ...reagendada, state: 'em_andamento', started_at: iniciada.started_at }),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      fireEvent.click(within(card(7)).getByTestId('mission-start'))
      await within(card(7)).findByText('Missão iniciada.')

      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))

      await within(card(7)).findByText('Prazo reagendado.')
      expect(within(card(7)).getByTestId('mission-state')).toHaveTextContent('Em andamento')
      expect(within(card(7)).getByTestId('mission-deadline')).toHaveAttribute(
        'dateTime',
        reagendada.deadline,
      )
    })

    it('reagendar e depois iniciar: o cartao mostra a resposta do inicio, que ja traz o historico', async () => {
      routeFetch({
        'GET /api/missions': () => Response.json([pendente]),
        'POST /api/missions/7/reschedule': () => Response.json(reagendada),
        'POST /api/missions/7/start': () =>
          Response.json({ ...reagendada, state: 'em_andamento', started_at: iniciada.started_at }),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))
      await within(card(7)).findByText('Prazo reagendado.')

      fireEvent.click(within(card(7)).getByTestId('mission-start'))

      await within(card(7)).findByText('Missão iniciada.')
      expect(within(card(7)).getByTestId('mission-state')).toHaveTextContent('Em andamento')
      expect(within(card(7)).getByTestId('mission-reschedule-count')).toHaveTextContent(
        'Reagendada 1 vez',
      )
    })
  })

  describe('historico', () => {
    it('com dois reagendamentos vindos do quadro, conta e lista os dois, com a origem', async () => {
      const duas: Mission = {
        ...reagendada,
        deadline: '2026-10-07T21:00:00Z',
        reschedules: [
          reagendamento,
          {
            ...reagendamento,
            previous_deadline: reagendamento.new_deadline,
            new_deadline: '2026-10-07T21:00:00Z',
            origin: 'kairya',
          },
        ],
      }
      routeFetch({ 'GET /api/missions': () => Response.json([duas, pendente]) })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      expect(within(card(7)).getByTestId('mission-reschedule-count')).toHaveTextContent(
        'Reagendada 2 vezes',
      )
      const linhas = within(card(7)).getAllByTestId('mission-reschedule-entry')
      expect(linhas[0]).toHaveTextContent('· Falta de tempo · por você')
      expect(linhas[1]).toHaveTextContent('· Falta de tempo · proposto pela Kairya')
    })

    it('sem reagendamento, nada de historico', async () => {
      routeFetch({ 'GET /api/missions': () => Response.json([pendente]) })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      expect(within(card(7)).queryByTestId('mission-reschedule-count')).not.toBeInTheDocument()
      expect(within(card(7)).queryByTestId('mission-reschedule-history')).not.toBeInTheDocument()
    })
  })

  describe('a recarga espera o Iniciar e o Reagendar', () => {
    it('com o Iniciar de A em voo, "Atualizar o quadro" espera e recarrega quando ele termina', async () => {
      const postA = deferred()
      const fetchMock = routeFetch({
        'GET /api/missions': (_, call) =>
          Response.json(call === 1 ? [pendente, B] : [iniciada, { ...B, state: 'em_andamento' }]),
        'POST /api/missions/7/start': () => postA.promise,
        'POST /api/missions/8/start': () => conflito('transicao_ilegal'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      fireEvent.click(within(card(7)).getByTestId('mission-start'))
      fireEvent.click(within(card(8)).getByTestId('mission-start'))
      const atualizar = await within(card(8)).findByTestId('mission-start-reload')

      fireEvent.click(atualizar)

      expect(atualizar).toBeDisabled()
      expect(atualizar).toHaveTextContent('Aguardando o pedido em andamento…')
      expect(atualizar).toHaveAccessibleName(
        `Aguardando o pedido em andamento… a missão: ${B.instructions}`,
      )
      expect(screen.getByTestId('missions-reload-status')).toHaveTextContent(
        'Aguardando o pedido em andamento para atualizar o quadro.',
      )
      expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(1)

      await act(async () => {
        postA.resolve(Response.json(iniciada))
        await postA.promise
      })

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
      })
      await waitFor(() => {
        expect(within(card(8)).getByTestId('mission-state')).toHaveTextContent('Em andamento')
      })
    })

    it('com o Reagendar de A em voo, a espera nao fala em conclusao e a recarga sai quando ele termina', async () => {
      const postA = deferred()
      const fetchMock = routeFetch({
        'GET /api/missions': (_, call) =>
          Response.json(call === 1 ? [pendente, B] : [reagendada, { ...B, state: 'em_andamento' }]),
        'POST /api/missions/7/reschedule': () => postA.promise,
        'POST /api/missions/8/start': () => conflito('transicao_ilegal'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))
      fireEvent.click(within(card(8)).getByTestId('mission-start'))
      const atualizar = await within(card(8)).findByTestId('mission-start-reload')

      fireEvent.click(atualizar)

      expect(atualizar).toBeDisabled()
      expect(atualizar).toHaveTextContent('Aguardando o pedido em andamento…')
      expect(atualizar).toHaveAccessibleName(
        `Aguardando o pedido em andamento… a missão: ${B.instructions}`,
      )
      expect(atualizar).not.toHaveTextContent('conclusão')
      expect(screen.getByTestId('missions-reload-status')).toHaveTextContent(
        'Aguardando o pedido em andamento para atualizar o quadro.',
      )
      expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(1)

      await act(async () => {
        postA.resolve(Response.json(reagendada))
        await postA.promise
      })

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
      })
      await waitFor(() => {
        expect(within(card(8)).getByTestId('mission-state')).toHaveTextContent('Em andamento')
      })
    })

    it('a chave do Iniciar com falha "retry" sobrevive a remontagem: o clique depois da recarga manda a MESMA', async () => {
      const repeated = deferred()
      const fetchMock = routeFetch({
        'GET /api/missions': (_, call) =>
          Response.json(call === 1 ? [pendente, B] : [pendente, { ...B, state: 'em_andamento' }]),
        'POST /api/missions/7/start': (_, call) =>
          call === 1 ? Promise.reject(new TypeError('Failed to fetch')) : repeated.promise,
        'POST /api/missions/8/start': () => conflito('transicao_ilegal'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      const originalCard = card(7)
      expect(
        within(originalCard).getByRole('button', {
          name: `Iniciar a missão: ${pendente.instructions}`,
        }),
      ).toBeEnabled()
      expect(
        within(card(8)).getByRole('button', {
          name: `Iniciar a missão: ${B.instructions}`,
        }),
      ).toBeEnabled()
      expect(crypto.randomUUID).not.toHaveBeenCalled()
      fireEvent.click(within(originalCard).getByTestId('mission-start'))
      await within(card(7)).findByTestId('mission-start-error')
      fireEvent.click(within(card(8)).getByTestId('mission-start'))

      fireEvent.click(await within(card(8)).findByTestId('mission-start-reload'))

      await waitFor(() => {
        expect(within(card(8)).getByTestId('mission-state')).toHaveTextContent('Em andamento')
      })
      expect(originalCard).not.toBeInTheDocument()
      expect(within(card(7)).queryByTestId('mission-start-error')).not.toBeInTheDocument()
      expect(within(card(7)).getByTestId('mission-start-status').textContent).toBe('')
      const retry = within(card(7)).getByRole('button', {
        name: `Tentar de novo a missão: ${pendente.instructions}`,
      })
      expect(retry).toBeEnabled()
      fireEvent.click(retry)
      expect(retry).toHaveAccessibleName(`Iniciando… a missão: ${pendente.instructions}`)
      expect(retry).toBeDisabled()
      await act(async () => {
        repeated.resolve(Response.json(iniciada))
        await repeated.promise
      })
      await within(card(7)).findByText('Missão iniciada.')
      expect(within(card(7)).getByTestId('mission-state')).toHaveTextContent('Em andamento')
      expect(
        within(card(7)).getByTestId('mission-started-at').querySelector('time'),
      ).toHaveAttribute('datetime', '2026-09-23T15:00:00Z')
      expect(within(card(7)).queryByTestId('mission-start')).not.toBeInTheDocument()
      expect(requestsTo(fetchMock, 'POST /api/missions/7/start').map(jsonBody)).toEqual([
        { operation_id: K1 },
        { operation_id: K1 },
      ])
      expect(requestsTo(fetchMock, 'POST /api/missions/8/start').map(jsonBody)).toEqual([
        { operation_id: K2 },
      ])
      expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
      expect(crypto.randomUUID).toHaveBeenCalledTimes(2)
    })

    it('a chave liberada por operacao_reutilizada volta a Iniciar depois de remontar, com chave nova', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': (_, call) =>
          Response.json(call === 1 ? [pendente, B] : [pendente, { ...B, state: 'em_andamento' }]),
        'POST /api/missions/7/start': (_, call) =>
          call === 1 ? conflito('operacao_reutilizada') : Response.json(iniciada),
        'POST /api/missions/8/start': () => conflito('transicao_ilegal'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      const originalCard = card(7)
      fireEvent.click(within(originalCard).getByTestId('mission-start'))
      await within(card(7)).findByTestId('mission-start-error')
      fireEvent.click(within(card(8)).getByTestId('mission-start'))
      fireEvent.click(await within(card(8)).findByTestId('mission-start-reload'))
      await waitFor(() => {
        expect(within(card(8)).getByTestId('mission-state')).toHaveTextContent('Em andamento')
      })
      expect(originalCard).not.toBeInTheDocument()
      expect(within(card(7)).queryByTestId('mission-start-error')).not.toBeInTheDocument()
      const start = within(card(7)).getByRole('button', {
        name: `Iniciar a missão: ${pendente.instructions}`,
      })
      expect(start).toBeEnabled()
      fireEvent.click(start)
      await within(card(7)).findByText('Missão iniciada.')
      expect(requestsTo(fetchMock, 'POST /api/missions/7/start').map(jsonBody)).toEqual([
        { operation_id: K1 },
        { operation_id: K3 },
      ])
      expect(requestsTo(fetchMock, 'POST /api/missions/8/start').map(jsonBody)).toEqual([
        { operation_id: K2 },
      ])
      expect(crypto.randomUUID).toHaveBeenCalledTimes(3)
    })

    /** Falha o Iniciar de B com `transicao_ilegal` e recarrega o quadro: os cartoes remontam. */
    async function remontarPeloCartaoB(fetchMock: Mock) {
      fireEvent.click(within(card(8)).getByTestId('mission-start'))
      fireEvent.click(await within(card(8)).findByTestId('mission-start-reload'))
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET /api/missions')).toHaveLength(2)
      })
      await waitFor(() => {
        expect(within(card(8)).getByTestId('mission-state')).toHaveTextContent('Em andamento')
      })
    }

    const quadroQueRemonta = (_: unknown, call: number) =>
      Response.json(call === 1 ? [pendente, B] : [pendente, { ...B, state: 'em_andamento' }])

    it('o rascunho do reagendar sobrevive a remontagem: volta aberto, com prazo e motivo (pendencia 112)', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': quadroQueRemonta,
        'POST /api/missions/8/start': () => conflito('transicao_ilegal'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      const campoAntes = within(card(7)).getByLabelText('Novo prazo (horário de Brasília)')

      await remontarPeloCartaoB(fetchMock)

      const alvo = within(card(7))
      const campoDepois = alvo.getByLabelText('Novo prazo (horário de Brasília)')
      expect(campoDepois).not.toBe(campoAntes)
      expect(campoDepois).toHaveValue('2026-10-05T18:00')
      expect(alvo.getByLabelText('Falta de tempo')).toBeChecked()
      expect(alvo.getByTestId('reschedule-toggle')).toHaveAttribute('aria-expanded', 'true')
      expect(alvo.getByTestId('reschedule-submit')).toHaveTextContent('Salvar novo prazo')
    })

    it('fechar o disclosure descarta o rascunho: depois da remontagem ele volta fechado', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': quadroQueRemonta,
        'POST /api/missions/8/start': () => conflito('transicao_ilegal'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      fireEvent.click(within(card(7)).getByRole('button', { name: 'Reagendar prazo' }))

      await remontarPeloCartaoB(fetchMock)

      expect(within(card(7)).getByTestId('reschedule-toggle')).toHaveAttribute(
        'aria-expanded',
        'false',
      )
    })

    it('retry e remontagem: sem mudar nada, "Tentar de novo" reenvia com a MESMA chave', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': quadroQueRemonta,
        'POST /api/missions/7/reschedule': (_, call) =>
          call === 1 ? Promise.reject(new TypeError('Failed to fetch')) : Response.json(reagendada),
        'POST /api/missions/8/start': () => conflito('transicao_ilegal'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))
      await within(card(7)).findByTestId('reschedule-error')

      await remontarPeloCartaoB(fetchMock)

      const salvar = within(card(7)).getByTestId('reschedule-submit')
      expect(salvar).toHaveTextContent('Tentar de novo')
      expect(within(card(7)).getByTestId('reschedule-retry-notice')).toBeInTheDocument()
      fireEvent.click(salvar)
      await within(card(7)).findByText('Prazo reagendado.')
      expect(chaves(fetchMock, 'POST /api/missions/7/reschedule')).toEqual([K1, K1])
    })

    it('retry, remontagem e outro motivo: a chave troca ANTES do envio, sem tomar o 409', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': quadroQueRemonta,
        'POST /api/missions/7/reschedule': (init, call) => {
          if (call === 1) return Promise.reject(new TypeError('Failed to fetch'))
          // O servidor real: a chave K1 ja foi usada com outro conteudo.
          return String(init?.body).includes(K1)
            ? conflito('operacao_reutilizada')
            : Response.json(reagendada)
        },
        'POST /api/missions/8/start': () => conflito('transicao_ilegal'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))
      await within(card(7)).findByTestId('reschedule-error')

      await remontarPeloCartaoB(fetchMock)
      fireEvent.click(within(card(7)).getByLabelText('Dificuldade'))
      expect(within(card(7)).getByTestId('reschedule-submit')).toHaveTextContent(
        'Salvar novo prazo',
      )
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))

      await within(card(7)).findByText('Prazo reagendado.')
      expect(requestsTo(fetchMock, 'POST /api/missions/7/reschedule').map(jsonBody)).toEqual([
        { operation_id: K1, new_deadline: '2026-10-05T21:00:00.000Z', reason: 'falta_de_tempo' },
        { operation_id: K3, new_deadline: '2026-10-05T21:00:00.000Z', reason: 'dificuldade' },
      ])
    })

    it('uma chave retida do Reagendar não transforma Iniciar em retry depois da remontagem', async () => {
      const fetchMock = routeFetch({
        'GET /api/missions': (_, call) =>
          Response.json(call === 1 ? [pendente, B] : [pendente, { ...B, state: 'em_andamento' }]),
        'POST /api/missions/7/reschedule': () => Promise.reject(new TypeError('Failed to fetch')),
        'POST /api/missions/7/start': () => Response.json(iniciada),
        'POST /api/missions/8/start': () => conflito('transicao_ilegal'),
      })
      renderWithI18n(<MissionList />)
      await screen.findByTestId('missions-list')
      const originalCard = card(7)
      preencherReagendamento(7, '2026-10-05T18:00', 'Falta de tempo')
      fireEvent.click(within(card(7)).getByTestId('reschedule-submit'))
      await within(card(7)).findByTestId('reschedule-error')
      expect(
        within(card(8)).getByRole('button', {
          name: `Iniciar a missão: ${B.instructions}`,
        }),
      ).toBeEnabled()
      fireEvent.click(within(card(8)).getByTestId('mission-start'))
      fireEvent.click(await within(card(8)).findByTestId('mission-start-reload'))
      await waitFor(() => {
        expect(within(card(8)).getByTestId('mission-state')).toHaveTextContent('Em andamento')
      })
      expect(originalCard).not.toBeInTheDocument()
      const start = within(card(7)).getByRole('button', {
        name: `Iniciar a missão: ${pendente.instructions}`,
      })
      expect(start).toBeEnabled()
      fireEvent.click(start)
      await within(card(7)).findByText('Missão iniciada.')
      expect(requestsTo(fetchMock, 'POST /api/missions/7/start').map(jsonBody)).toEqual([
        { operation_id: K3 },
      ])
      expect(chaves(fetchMock, 'POST /api/missions/7/reschedule')).toEqual([K1])
      expect(chaves(fetchMock, 'POST /api/missions/8/start')).toEqual([K2])
      expect(crypto.randomUUID).toHaveBeenCalledTimes(3)
    })
  })
})

describe('quadro reconcilia chaves pelo GET autoritativo', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([false, true])(
    'POST desconhecido e GET concluida soltam chave sem outro POST ou UUID (StrictMode=%s)',
    async (strict) => {
      const k1 = '00000000-0000-4000-8000-000000000001'
      const k2 = '00000000-0000-4000-8000-000000000002'
      vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(k1).mockReturnValueOnce(k2)
      let registry!: CompletionRegistry
      const original = completionRegistryHook.useCompletionRegistry
      vi.spyOn(completionRegistryHook, 'useCompletionRegistry').mockImplementation((reload) => {
        const result = original(reload)
        registry = result.registry
        return result
      })
      let terminal = false
      const fetchMock = routeFetch({
        'GET /api/missions': () =>
          Response.json([
            terminal
              ? {
                  ...pendente,
                  state: 'concluida',
                  availability: 'concluida',
                  completed_at: '2026-09-23T15:00:00Z',
                }
              : pendente,
          ]),
        'POST /api/missions/7/complete': () => Promise.reject(new TypeError('resposta perdida')),
      })
      const ref = createRef<MissionListHandle>()
      const content = <MissionList ref={ref} />
      renderWithI18n(content, { strict })
      fireEvent.click(await screen.findByTestId('mission-complete'))
      await screen.findByTestId('mission-completion-error')
      const post = requestsTo(fetchMock, 'POST /api/missions/7/complete')
      expect(JSON.parse(post[0].body as string)).toEqual({ operation_id: k1 })
      terminal = true
      // A leitura terminal tambem precisa assentar o efeito que libera a chave.
      await act(async () => ref.current!.reload())
      await waitFor(() =>
        expect(screen.getByTestId('mission-state')).toHaveTextContent('Concluída'),
      )
      expect(screen.queryByTestId('mission-complete')).toBeNull()
      expect(screen.queryByTestId('reward-announcement')).toBeNull()
      expect(requestsTo(fetchMock, 'POST /api/missions/7/complete')).toHaveLength(1)
      expect(crypto.randomUUID).toHaveBeenCalledTimes(1)
      // Observa somente API publica; esta chamada de teste aloca a chave seguinte.
      expect(registry.operationIdFor(7)).toBe(k2)
    },
  )
})

// Observacao de API publica: o hook e seu estado continuam reais.
function observeRegistry() {
  let registry!: CompletionRegistry
  const original = completionRegistryHook.useCompletionRegistry
  vi.spyOn(completionRegistryHook, 'useCompletionRegistry').mockImplementation((reload) => {
    const result = original(reload)
    registry = result.registry
    return result
  })
  return () => registry
}

describe('quadro conserva chaves sem prova terminal', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each(['pendente', 'em_andamento', 'vazia', 'ausente', 'erro', 'loading'])(
    '%s nao retira chave: remount e retry mandam o operation_id original',
    async (scene) => {
      const key = '00000000-0000-4000-8000-000000000001'
      vi.spyOn(crypto, 'randomUUID').mockReturnValue(key)
      const registry = observeRegistry()
      let finish!: (response: Response) => void
      const delayed = new Promise<Response>((resolve) => {
        finish = resolve
      })
      const fetchMock = routeFetch({
        'GET /api/missions': (_init, call) => {
          if (call !== 2) return Response.json([pendente])
          if (scene === 'loading') return delayed
          if (scene === 'erro') return Response.json({}, { status: 503 })
          return Response.json(
            scene === 'vazia'
              ? []
              : scene === 'ausente'
                ? [concluida]
                : [{ ...pendente, state: scene }],
          )
        },
        'POST /api/missions/7/complete': () => Promise.reject(new TypeError('resposta perdida')),
      })
      const ref = createRef<MissionListHandle>()
      renderWithI18n(<MissionList ref={ref} />)
      fireEvent.click(await screen.findByTestId('mission-complete'))
      await screen.findByTestId('mission-completion-error')
      act(() => ref.current!.reload())
      if (scene === 'loading') {
        expect(screen.getByTestId('missions-loading')).toBeInTheDocument()
        expect(registry().operationIdFor(7)).toBe(key)
        await act(async () => finish(Response.json([pendente])))
      } else {
        await screen.findByTestId(
          scene === 'vazia'
            ? 'missions-empty'
            : scene === 'erro'
              ? 'missions-error'
              : 'missions-list',
        )
      }
      expect(registry().operationIdFor(7)).toBe(key)
      act(() => ref.current!.reload())
      fireEvent.click(await screen.findByTestId('mission-complete'))
      await screen.findByTestId('mission-completion-error')
      expect(
        requestsTo(fetchMock, 'POST /api/missions/7/complete').map((init) =>
          JSON.parse(init.body as string),
        ),
      ).toEqual([{ operation_id: key }, { operation_id: key }])
      expect(crypto.randomUUID).toHaveBeenCalledTimes(1)
    },
  )

  it('GET terminal obsoleto nao libera a chave mantida pela leitura atual', async () => {
    const key = '00000000-0000-4000-8000-000000000001'
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(key)
    const registry = observeRegistry()
    let finish!: (response: Response) => void
    const old = new Promise<Response>((resolve) => {
      finish = resolve
    })
    routeFetch({
      'GET /api/missions': (_init, call) => (call === 2 ? old : Response.json([pendente])),
      'POST /api/missions/7/complete': () => Promise.reject(new TypeError('resposta perdida')),
    })
    const ref = createRef<MissionListHandle>()
    renderWithI18n(<MissionList ref={ref} />)
    fireEvent.click(await screen.findByTestId('mission-complete'))
    await screen.findByTestId('mission-completion-error')
    act(() => ref.current!.reload())
    act(() => ref.current!.reload())
    await screen.findByTestId('missions-list')
    await act(async () => finish(Response.json([{ ...pendente, state: 'concluida' }])))
    expect(screen.getByTestId('mission-state')).toHaveTextContent('Pendente')
    expect(registry().operationIdFor(7)).toBe(key)
    expect(crypto.randomUUID).toHaveBeenCalledTimes(1)
  })
})

describe('o reagendamento aberto sai do registro quando perde o sentido', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const outroPrazo = '2026-09-27T13:00:00Z'

  function abrirReagendamento() {
    fireEvent.click(screen.getByRole('button', { name: 'Reagendar prazo' }))
    fireEvent.click(screen.getByLabelText('Falta de tempo'))
  }

  it('o prazo mudou fora do cartao: a remontagem descarta o reagendamento aberto', async () => {
    const registry = observeRegistry()
    routeFetch({
      'GET /api/missions': (_init, call) =>
        Response.json(call === 2 ? [{ ...pendente, deadline: outroPrazo }] : [pendente]),
    })
    const ref = createRef<MissionListHandle>()
    renderWithI18n(<MissionList ref={ref} />)
    await screen.findByTestId('missions-list')
    abrirReagendamento()
    expect(registry().rescheduleDraftFor(7)?.openedFor).toBe(pendente.deadline)

    await act(async () => ref.current!.reload())
    await waitFor(() => {
      expect(screen.getByTestId('mission-deadline')).toHaveAttribute('datetime', outroPrazo)
    })
    expect(registry().rescheduleDraftFor(7)).toBeNull()

    // O prazo volta ao de antes: o rascunho antigo nao ressuscita aberto.
    await act(async () => ref.current!.reload())
    await waitFor(() => {
      expect(screen.getByTestId('mission-deadline')).toHaveAttribute('datetime', pendente.deadline)
    })
    expect(screen.getByTestId('reschedule-toggle')).toHaveAttribute('aria-expanded', 'false')
    expect(registry().rescheduleDraftFor(7)).toBeNull()
  })

  it('o mesmo prazo na remontagem conserva o reagendamento aberto', async () => {
    const registry = observeRegistry()
    routeFetch({ 'GET /api/missions': () => Response.json([pendente]) })
    const ref = createRef<MissionListHandle>()
    renderWithI18n(<MissionList ref={ref} />)
    await screen.findByTestId('missions-list')
    abrirReagendamento()
    const aberto = registry().rescheduleDraftFor(7)

    await act(async () => ref.current!.reload())
    await screen.findByTestId('missions-list')

    expect(registry().rescheduleDraftFor(7)).toEqual(aberto)
    expect(screen.getByTestId('reschedule-toggle')).toHaveAttribute('aria-expanded', 'true')
  })

  it('a missao foi concluida fora do cartao: a leitura terminal descarta o reagendamento aberto', async () => {
    const registry = observeRegistry()
    routeFetch({
      'GET /api/missions': (_init, call) =>
        Response.json(
          call === 2
            ? [
                {
                  ...pendente,
                  state: 'concluida',
                  availability: 'concluida',
                  completed_at: '2026-09-19T13:10:00Z',
                },
              ]
            : [pendente],
        ),
    })
    const ref = createRef<MissionListHandle>()
    renderWithI18n(<MissionList ref={ref} />)
    await screen.findByTestId('missions-list')
    abrirReagendamento()

    await act(async () => ref.current!.reload())
    await waitFor(() => {
      expect(screen.getByTestId('mission-state')).toHaveTextContent('Concluída')
    })
    expect(registry().rescheduleDraftFor(7)).toBeNull()
  })

  it('o Concluir com sucesso descarta o reagendamento aberto da missao', async () => {
    const registry = observeRegistry()
    routeFetch({
      'GET /api/missions': () => Response.json([pendente]),
      'POST /api/missions/7/complete': () =>
        Response.json(
          comRecompensa({
            ...pendente,
            state: 'concluida',
            availability: 'concluida',
            completed_at: '2026-09-19T13:10:00Z',
          }),
        ),
    })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')
    abrirReagendamento()

    fireEvent.click(screen.getByTestId('mission-complete'))
    await waitFor(() => {
      expect(screen.getByTestId('mission-state')).toHaveTextContent('Concluída')
    })
    expect(registry().rescheduleDraftFor(7)).toBeNull()
  })
})

describe('MissionList -- carregar mais (#182)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const PROXIMA = 'GET /api/missions?limit=50&after_deadline=2026-09-20T13%3A00%3A00Z&after_id=50'
  const primeira: Mission[] = Array.from({ length: 50 }, (_, i) => ({ ...pendente, id: i + 1 }))
  const extra: Mission = { ...pendente, id: 51, instructions: 'Missao da segunda pagina' }

  it('sem pagina cheia nao mostra o botao', async () => {
    routeFetch({ 'GET /api/missions': () => Response.json([pendente]) })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    expect(screen.queryByTestId('missions-load-more')).not.toBeInTheDocument()
  })

  it('com a pagina cheia, o botao traz a seguinte e junta ao fim da lista', async () => {
    let entregar!: (response: Response) => void
    const fetchMock = routeFetch({
      'GET /api/missions': () => Response.json(primeira),
      [PROXIMA]: () =>
        new Promise<Response>((resolve) => {
          entregar = resolve
        }),
    })
    renderWithI18n(<MissionList />)
    const botao = await screen.findByTestId('missions-load-more')
    expect(botao).toHaveTextContent('Carregar mais missões')

    fireEvent.click(botao)

    expect(screen.getByTestId('missions-load-more')).toBeDisabled()
    expect(screen.getByTestId('missions-load-more')).toHaveTextContent('Carregando mais missões…')
    await act(async () => {
      entregar(Response.json([extra]))
    })
    expect(await screen.findByText('Missao da segunda pagina')).toBeInTheDocument()
    expect(within(screen.getByTestId('missions-list')).getAllByRole('listitem')).toHaveLength(51)
    expect(screen.queryByTestId('missions-load-more')).not.toBeInTheDocument()
    expect(requestsTo(fetchMock, PROXIMA)).toHaveLength(1)
  })

  it('a falha ao carregar mais mantem a lista e a nova tentativa funciona', async () => {
    const fetchMock = routeFetch({
      'GET /api/missions': () => Response.json(primeira),
      [PROXIMA]: (_init, call) =>
        call === 1 ? Response.json({}, { status: 503 }) : Response.json([extra]),
    })
    renderWithI18n(<MissionList />)
    fireEvent.click(await screen.findByTestId('missions-load-more'))

    const erro = await screen.findByTestId('missions-load-more-error')
    expect(erro).toHaveTextContent('Falha ao carregar mais missões.')
    expect(erro).toHaveTextContent(HTTP_FAILURE_TEXT['pt-BR'])
    expect(within(screen.getByTestId('missions-list')).getAllByRole('listitem')).toHaveLength(50)

    fireEvent.click(within(erro).getByTestId('missions-load-more-retry'))

    expect(await screen.findByText('Missao da segunda pagina')).toBeInTheDocument()
    expect(screen.queryByTestId('missions-load-more-error')).not.toBeInTheDocument()
    expect(requestsTo(fetchMock, PROXIMA)).toHaveLength(2)
  })

  it('exibe erro de hidratacao de rascunhos no escopo e aborta ActivityPort quando start ou reschedule lancam sincronamente', async () => {
    const scopeErr = {
      accountId: 'acc-err',
      sessionId: 'sess-err',
      epoch: 1,
      offlineUntil: '2035-01-01T00:00:00Z',
    }
    setSessionContext({ scope: scopeErr, csrfToken: 'csrf-err' })
    vi.spyOn(MissionDraftSession.prototype, 'hydrate').mockRejectedValueOnce(new Error('idb falha'))
    routeFetch({ 'GET /api/missions': () => Response.json([pendente]) })
    const errView = renderWithI18n(<MissionList scope={scopeErr} />)
    expect(await screen.findByTestId('missions-draft-error')).toBeVisible()
    errView.unmount()
    setSessionContext({ scope: null, csrfToken: null })

    vi.spyOn(crypto, 'randomUUID').mockImplementation(() => {
      throw new DOMException('randomUUID blocked', 'SecurityError')
    })
    routeFetch({ 'GET /api/missions': () => Response.json([pendente]) })
    renderWithI18n(<MissionList />)
    await screen.findByTestId('missions-list')

    const reported: ErrorEvent[] = []
    const onError = (event: ErrorEvent) => {
      reported.push(event)
      event.preventDefault()
    }
    window.addEventListener('error', onError)
    try {
      const item = screen.getByTestId('mission-item')
      fireEvent.click(within(item).getByTestId('mission-start'))
      fireEvent.click(within(item).getByTestId('reschedule-toggle'))
      fireEvent.change(within(item).getByTestId('reschedule-deadline'), {
        target: { value: '2026-10-05T12:00' },
      })
      fireEvent.click(within(item).getByTestId('reschedule-reason-dificuldade'))
      fireEvent.click(within(item).getByTestId('reschedule-submit'))
    } finally {
      window.removeEventListener('error', onError)
    }
    expect(reported).toHaveLength(2)
  })

  it('bloqueia iniciar, concluir e reagendar quando ActivityPort recusa tryStart sem estar congelado', async () => {
    let allow = true
    const busySnapshot = Object.freeze({ revision: 1, busy: true, frozen: false })
    const fetchMock = routeFetch({
      'GET /api/missions': () => Response.json([pendente]),
      'POST /api/missions/7/start': () => Response.json(pendente),
      'POST /api/missions/7/complete': () => Response.json(pendente),
      'POST /api/missions/7/reschedule': () => Response.json(pendente),
    })
    renderWithI18n(
      <ActivityProvider
        value={{
          getSnapshot: () => busySnapshot,
          subscribe: () => () => undefined,
          tryStart: () => (allow ? () => undefined : null),
          tryFreeze: () => null,
        }}
      >
        <MissionList />
      </ActivityProvider>,
    )
    const item = await screen.findByTestId('mission-item')
    fireEvent.click(within(item).getByTestId('reschedule-toggle'))
    fireEvent.change(within(item).getByTestId('reschedule-deadline'), {
      target: { value: '2026-10-05T12:00' },
    })
    fireEvent.click(within(item).getByTestId('reschedule-reason-dificuldade'))
    allow = false
    fireEvent.click(within(item).getByTestId('mission-start'))
    fireEvent.click(within(item).getByTestId('mission-complete'))
    fireEvent.click(within(item).getByTestId('reschedule-submit'))

    expect(requestsTo(fetchMock, 'POST /api/missions/7/start')).toHaveLength(0)
    expect(requestsTo(fetchMock, 'POST /api/missions/7/complete')).toHaveLength(0)
    expect(requestsTo(fetchMock, 'POST /api/missions/7/reschedule')).toHaveLength(0)
  })
})
