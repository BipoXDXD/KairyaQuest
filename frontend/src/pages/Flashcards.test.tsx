import { createRef } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveDownload } from '../features/flashcards'
import { KairyaBubble } from '../features/kairya'
import { setSessionContext } from '../shared/api/sessionContext'
import { openLocalDatabase, type LocalDatabase } from '../shared/storage/localDatabase'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../shared/types/activity'
import { requestsTo, routeFetch } from '../test/fetchRoutes'
import { renderWithI18n } from '../test/i18n'
import { ANSWERING, OPTIONS } from '../test/quizServer'
import { stubViewport } from '../test/viewport'
import { Flashcards, type FlashcardsPageProps } from './Flashcards'
import { FLASHCARDS_HEADING_ID } from './headings'

const scope: SessionScope = {
  accountId: 'user-a',
  sessionId: '11111111-1111-4111-8111-111111111111',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

let db: LocalDatabase

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openLocalDatabase()
  await db.activateSession(scope)
  setSessionContext({ scope, csrfToken: 'csrf-a' })
})

afterEach(() => {
  db.close()
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('pages/Flashcards', () => {
  it(
    'renderiza pagina com h1 acessivel, fluxo completo entre secoes, ref handle e axe',
    { timeout: 15_000 },
    async () => {
      await saveDownload(scope, {
        schema_version: 1,
        schedule_version: 1,
        account_id: scope.accountId,
        generated_at: '2026-12-04T10:00:00Z',
        deck: {
          id: 2,
          title: 'Baralho Offline',
          mission_id: null,
          content_version: 1,
          created_at: '2026-12-04T08:00:00Z',
          updated_at: '2026-12-04T08:00:00Z',
        },
        cards: [],
      })

      const fetchMock = routeFetch({
        'GET /api/flashcards/decks': () =>
          Response.json({
            items: [
              {
                id: 1,
                title: 'Python Basico',
                mission_id: null,
                content_version: 1,
                created_at: '2026-12-04T08:00:00Z',
                updated_at: '2026-12-04T08:00:00Z',
                card_count: 1,
                due_count: 1,
              },
            ],
            next_cursor: 'p2',
            total_decks: 2,
          }),
        'GET /api/flashcards/decks?cursor=p2': () =>
          Response.json({ items: [], next_cursor: null, total_decks: 2 }),
        'GET /api/flashcards/decks/1/download': () =>
          Response.json({
            schema_version: 1,
            schedule_version: 1,
            account_id: scope.accountId,
            generated_at: '2026-12-04T10:00:00Z',
            deck: {
              id: 1,
              title: 'Python Basico',
              mission_id: null,
              content_version: 1,
              created_at: '2026-12-04T08:00:00Z',
              updated_at: '2026-12-04T08:00:00Z',
            },
            cards: [
              {
                id: 10,
                deck_id: 1,
                question: 'O que faz len([1, 2])?',
                answer: 'Retorna 2.',
                subject: 'Listas',
                content_version: 1,
                review_version: 0,
                step: 0,
                due_at: '2026-12-04T09:00:00Z',
                created_at: '2026-12-04T08:00:00Z',
                last_reviewed_at: null,
              },
            ],
          }),
        'POST /api/flashcards/suggestions': () =>
          Response.json({
            operation_id: '11111111-1111-4111-8111-111111111111',
            status: 'ready',
            candidates: [
              { question: 'Sugestao P1', answer: 'Sugestao R1', subject: 'Listas' },
              { question: 'Sugestao P2', answer: 'Sugestao R2', subject: 'Listas' },
            ],
          }),
        'POST /api/flashcards/reviews/sync': () =>
          Response.json({
            schema_version: 1,
            schedule_version: 1,
            generated_at: '2026-12-04T12:00:00Z',
            results: [],
            cards: [
              {
                id: 10,
                deck_id: 1,
                question: 'O que faz len([1, 2])?',
                answer: 'Retorna 2.',
                subject: 'Listas',
                content_version: 2,
                review_version: 1,
                step: 0,
                due_at: '2026-12-04T09:00:00Z',
                created_at: '2026-12-04T08:00:00Z',
                last_reviewed_at: null,
              },
            ],
          }),
        'POST /api/flashcards/decks/1/cards': () =>
          Response.json(
            {
              operation_id: '22222222-2222-4222-8222-222222222222',
              deck_id: 1,
              card_ids: [11],
            },
            { status: 201 },
          ),
      })

      const onDueCountChange = vi.fn()
      const ref =
        createRef<NonNullable<FlashcardsPageProps['ref']> extends React.Ref<infer T> ? T : never>()
      const view = renderWithI18n(
        <Flashcards
          ref={ref}
          scope={scope}
          now={() => '2026-12-04T11:00:00Z'}
          onDueCountChange={onDueCountChange}
        />,
      )

      const heading = screen.getByRole('heading', { level: 1 })
      expect(heading).toHaveAttribute('id', FLASHCARDS_HEADING_ID)
      expect(heading).toHaveAttribute('tabindex', '-1')
      expect(heading.closest('header')).toHaveClass('area-hero', 'area-hero--flashcards')

      const deckList = screen.getByTestId('flashcards-deck-list')
      await within(deckList).findByText('Python Basico')
      await within(deckList).findByText('Baralho Offline')
      expect(ref.current?.getStatus().sync.offline).toBe(false)
      expect(onDueCountChange).toHaveBeenCalledWith(1)

      // Atualizar e carregar mais
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Atualizar baralhos' }))
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Carregar mais baralhos' }))
      })

      // Baixar e remover offline de baralho 2
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Remover cópia offline' }))
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Baixar offline' }))
      })
      await screen.findByText('Disponível offline')

      // Estudar baralho 1
      fireEvent.click(screen.getByRole('button', { name: 'Estudar: Python Basico' }))
      expect(await screen.findByText('O que faz len([1, 2])?')).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: 'Revelar resposta' }))
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Lembrei' }))
      })
      await screen.findByText('1 revisão pendente')
      expect(requestsTo(fetchMock, 'POST /api/flashcards/reviews/sync')).toHaveLength(0)

      expect(requestsTo(fetchMock, 'POST /api/flashcards/reviews/sync')).toHaveLength(0)

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Sincronizar revisões' }))
      })
      await screen.findByText(/Sincronização concluída/)
      expect(requestsTo(fetchMock, 'POST /api/flashcards/reviews/sync')).toHaveLength(1)

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Descartar conflito local' }))
      })
      expect(await screen.findByText('Nenhum conflito')).toBeVisible()

      // Voltar para baralhos e abrir novo baralho
      const nav = screen.getByRole('navigation', { name: 'Seções de flashcards' })
      fireEvent.click(within(nav).getByRole('button', { name: 'Baralhos' }))
      fireEvent.click(screen.getByRole('button', { name: 'Novo baralho' }))
      expect(screen.getByRole('heading', { name: 'Novo baralho' })).toBeVisible()
      fireEvent.change(screen.getByLabelText('Título do baralho'), {
        target: { value: 'Rascunho Flush' },
      })
      await act(async () => {
        await ref.current?.flush()
      })
      expect(ref.current?.hasPendingWrites()).toBe(false)

      fireEvent.click(within(nav).getByRole('button', { name: 'Baralhos' }))
      fireEvent.click(within(nav).getByRole('button', { name: 'Baralhos' }))
      fireEvent.click(screen.getByRole('button', { name: 'Adicionar cartão' }))
      expect(screen.getByRole('heading', { name: 'Novo cartão' })).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: 'Criar baralho' }))
      fireEvent.click(screen.getByRole('button', { name: 'Criar cartão' }))

      fireEvent.click(within(nav).getByRole('button', { name: 'Baralhos' }))
      fireEvent.click(screen.getByText('Editar cartões (1)'))
      fireEvent.click(screen.getByRole('button', { name: 'Editar: O que faz len([1, 2])?' }))
      expect(screen.getByRole('heading', { name: 'Editar cartão' })).toBeVisible()

      // Sugestoes via pagina
      fireEvent.click(screen.getByRole('button', { name: 'Sugestões com IA' }))
      fireEvent.change(screen.getByLabelText('Assunto'), { target: { value: 'Listas' } })
      fireEvent.change(screen.getByLabelText('Texto-fonte para gerar cartões'), {
        target: { value: 'len retorna tamanho.' },
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Gerar candidatos' }))
      })
      await screen.findByRole('group', { name: 'Candidato 1' })
      fireEvent.change(
        within(screen.getByRole('group', { name: 'Candidato 1' })).getByLabelText('Pergunta'),
        {
          target: { value: 'Editada na pagina' },
        },
      )
      fireEvent.click(screen.getByRole('button', { name: 'Excluir candidato 2' }))
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Salvar selecionados no baralho' }))
      })
      await screen.findByText('1 cartão(ões) salvo(s) no baralho.')

      const audit = await axe.run(view.container)
      expect(audit.violations).toEqual([])
    },
  )

  it('traduz em ingles, baixa deck na aba estudo com initialDeckId e exibe bloqueio quando frozen', async () => {
    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
      'GET /api/flashcards/decks/1/download': () =>
        Response.json({
          schema_version: 1,
          schedule_version: 1,
          account_id: scope.accountId,
          generated_at: '2026-12-04T10:00:00Z',
          deck: {
            id: 1,
            title: 'Deck 1',
            mission_id: null,
            content_version: 1,
            created_at: '2026-12-04T08:00:00Z',
            updated_at: '2026-12-04T08:00:00Z',
          },
          cards: [],
        }),
    })

    const onDueCountChangeEn = vi.fn()
    const viewNormal = renderWithI18n(
      <Flashcards scope={scope} initialDeckId={1} onDueCountChange={onDueCountChangeEn} />,
      { locale: 'en' },
    )
    expect(await screen.findByText('Download this deck to study offline.')).toBeVisible()
    await act(async () => {
      fireEvent.click(
        within(screen.getByTestId('flashcards-review-session')).getByRole('button', {
          name: 'Download to study',
        }),
      )
    })
    await screen.findByText('All caught up for now')
    fireEvent.click(
      within(screen.getByTestId('flashcards-review-session')).getByRole('button', {
        name: 'Decks',
      }),
    )
    expect(screen.getByTestId('flashcards-deck-list')).toBeVisible()
    viewNormal.unmount()

    const frozenSnap: ActivitySnapshot = { revision: 1, busy: false, frozen: true }
    const frozenActivity: ActivityPort = {
      getSnapshot: () => frozenSnap,
      subscribe: () => () => undefined,
      tryStart: () => null,
      tryFreeze: () => null,
    }

    const view = renderWithI18n(
      <Flashcards scope={scope} initialDeckId={99} activity={frozenActivity} />,
      { locale: 'en' },
    )

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Flashcards — study and review',
    )
    expect(screen.getByText(/Update in progress/)).toBeVisible()
    expect(await screen.findByText('Download this deck to study offline.')).toBeVisible()

    const nav = screen.getByRole('navigation', { name: 'Flashcards sections' })
    expect(within(nav).getByRole('button', { name: 'Create and edit' })).toBeVisible()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('suporta renomear baralho, arquivar cartao e baralho, exportar e importar na pagina', async () => {
    const createObjectURL = vi.fn(() => 'blob:page-url')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({
          items: [
            {
              id: 1,
              title: 'Python Basico',
              mission_id: null,
              content_version: 1,
              created_at: '2026-12-04T08:00:00Z',
              updated_at: '2026-12-04T08:00:00Z',
              card_count: 1,
              due_count: 1,
            },
          ],
          next_cursor: null,
          total_decks: 1,
        }),
      'GET /api/flashcards/decks/1/download': () =>
        Response.json({
          schema_version: 1,
          schedule_version: 1,
          account_id: scope.accountId,
          generated_at: '2026-12-04T10:00:00Z',
          deck: {
            id: 1,
            title: 'Python Basico',
            mission_id: null,
            content_version: 1,
            created_at: '2026-12-04T08:00:00Z',
            updated_at: '2026-12-04T08:00:00Z',
          },
          cards: [
            {
              id: 10,
              deck_id: 1,
              question: 'O que e slice?',
              answer: 'Fatiamento.',
              subject: 'Listas',
              content_version: 1,
              review_version: 0,
              step: 0,
              due_at: '2026-12-04T09:00:00Z',
              created_at: '2026-12-04T08:00:00Z',
              last_reviewed_at: null,
            },
          ],
        }),
      'PATCH /api/flashcards/decks/1': () =>
        Response.json({
          id: 1,
          title: 'Python Avancado',
          mission_id: null,
          content_version: 2,
          created_at: '2026-12-04T08:00:00Z',
          updated_at: '2026-12-04T12:00:00Z',
        }),
      'DELETE /api/flashcards/cards/10': () =>
        Response.json({ id: 10, deck_id: 1, archived_at: '2026-12-04T12:05:00Z' }),
      'DELETE /api/flashcards/decks/1': () =>
        Response.json({ id: 1, archived_at: '2026-12-04T12:10:00Z' }),
      'GET /api/flashcards/decks/1/export?format=json': () =>
        new Response('{"schema_version":1,"title":"Python Avancado","cards":[]}', {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="deck-1.json"',
          },
        }),
      'POST /api/flashcards/decks/import': () =>
        Response.json(
          {
            operation_id: '33333333-3333-4333-8333-333333333333',
            deck: {
              id: 4,
              title: 'Deck Importado',
              mission_id: null,
              content_version: 1,
              created_at: '2026-12-04T12:15:00Z',
              updated_at: '2026-12-04T12:15:00Z',
            },
            imported_count: 1,
            card_ids: [40],
          },
          { status: 201 },
        ),
    })

    const view = renderWithI18n(<Flashcards scope={scope} />)
    const deckList = screen.getByTestId('flashcards-deck-list')
    await within(deckList).findByText('Python Basico')

    // Baixa para habilitar edicao do cartao e depois renomeia o baralho
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Baixar offline' }))
    })
    fireEvent.click(screen.getByTestId('deck-rename-toggle'))
    fireEvent.change(screen.getByLabelText('Novo título de Python Basico'), {
      target: { value: 'Python Avancado' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-rename-form'))
    })
    await within(deckList).findByText('Python Avancado')

    // Exporta JSON
    await act(async () => {
      fireEvent.click(screen.getByTestId('deck-export-json'))
    })
    expect(screen.getByTestId('deck-export-status')).toHaveTextContent('deck-1.json')

    // Importa TSV
    fireEvent.change(screen.getByTestId('deck-import-format'), { target: { value: 'tsv' } })
    fireEvent.change(screen.getByTestId('deck-import-title'), {
      target: { value: 'Deck Importado' },
    })
    fireEvent.change(screen.getByTestId('deck-import-payload'), {
      target: { value: 'P1\tR1\tS1' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-import-form'))
    })
    await within(deckList).findByText('Deck Importado')

    // Arquiva cartao pelo CardEditor
    fireEvent.click(screen.getByText('Editar cartões (1)'))
    fireEvent.click(screen.getByRole('button', { name: 'Editar: O que e slice?' }))
    fireEvent.click(screen.getByTestId('card-archive-button'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar arquivamento' }))
    })
    await screen.findByText('Cartão arquivado.')

    // Volta para baralhos e arquiva o baralho 1
    const nav = screen.getByRole('navigation', { name: 'Seções de flashcards' })
    fireEvent.click(within(nav).getByRole('button', { name: 'Baralhos' }))
    fireEvent.click(screen.getAllByTestId('deck-archive-button')[1])
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar arquivamento' }))
    })
    await waitFor(() =>
      expect(
        within(screen.getByTestId('flashcards-deck-list')).queryByText('Python Avancado'),
      ).not.toBeInTheDocument(),
    )

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('mantem ritmo de grade responsiva em desktop e mobile 390x844 com alvos >= 44px e zero violacoes axe', async () => {
    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
    })

    const viewport = stubViewport('mobile')
    const view = renderWithI18n(<Flashcards scope={scope} />)

    await screen.findByTestId('flashcards-deck-list')
    await screen.findByText('Nenhum baralho encontrado')
    const nav = screen.getByRole('navigation', { name: 'Seções de flashcards' })
    expect(nav).toHaveClass('grid-cols-2', 'sm:flex')
    for (const tab of within(nav).getAllByRole('button')) {
      expect(tab).toHaveClass('min-h-11')
    }
    expect(screen.getByTestId('flashcards-library-grid')).toHaveClass('lg:grid-cols-12')
    expect((await axe.run(view.container)).violations).toEqual([])

    act(() => {
      viewport.setDesktop(true)
    })
    fireEvent.click(within(nav).getByRole('button', { name: 'Estudar' }))
    expect(await screen.findByTestId('flashcards-review-session')).toBeVisible()
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('troca a cena do AreaHero para quiz ao abrir Simulado e restaura flashcards ao sair', async () => {
    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
      'GET /api/quizzes/options': () => Response.json({ subjects: [], open: null, latest: null }),
    })

    renderWithI18n(<Flashcards scope={scope} />)
    await screen.findByText('Nenhum baralho encontrado')
    const heading = screen.getByRole('heading', { level: 1 })
    const header = heading.closest('header')
    expect(header).toHaveClass('area-hero', 'area-hero--flashcards')
    expect(header).not.toHaveClass('area-hero--quiz')

    const nav = screen.getByRole('navigation', { name: 'Seções de flashcards' })
    await act(async () => {
      fireEvent.click(within(nav).getByRole('button', { name: 'Simulado' }))
    })
    expect(header).toHaveClass('area-hero', 'area-hero--quiz')
    expect(header).not.toHaveClass('area-hero--flashcards')

    await act(async () => {
      fireEvent.click(within(nav).getByRole('button', { name: 'Baralhos' }))
    })
    expect(header).toHaveClass('area-hero', 'area-hero--flashcards')
    expect(header).not.toHaveClass('area-hero--quiz')
  })

  it('despacha momentos do simulado para a KairyaPresenceProvider', async () => {
    routeFetch({
      'GET /api/flashcards/decks': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
      'GET /api/quizzes/options': () => Response.json({ ...OPTIONS, open: null }),
      'POST /api/quizzes': () => Response.json({ ...ANSWERING, deadline_at: null }),
    })

    renderWithI18n(
      <>
        <KairyaBubble />
        <Flashcards scope={scope} initialSection="quiz" />
      </>,
    )

    const startButton = await screen.findByRole('button', { name: 'Começar simulado' })
    await act(async () => {
      fireEvent.click(startButton)
    })

    expect(
      await screen.findByText('Simulado aberto. Responde com calma, uma pergunta de cada vez.'),
    ).toBeVisible()
  })
})
