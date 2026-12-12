import { act, fireEvent, screen, within } from '@testing-library/react'
import axe from 'axe-core'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { fakeAudio, memoryStorage, type FakeAudio } from '../../test/audioDoubles'
import { renderWithI18n } from '../../test/i18n'
import { KairyaBubble } from '../kairya'
import { CardEditor } from './CardEditor'
import { DeckList } from './DeckList'
import { ReviewSession } from './ReviewSession'
import { SuggestionEditor } from './SuggestionEditor'
import { SyncStatus } from './SyncStatus'
import type { StoredDeckRecord, StoredPendingReview } from './codecs'
import { emptyCardEditorDraft, emptySuggestionDraft } from './drafts'
import { SyncBlockedByUpdateError } from './outbox'
import { FlashcardPendingReviewsError } from './storage'
import type { CardRead, DeckSummaryRead } from './types'
import { FlashcardValidationError } from './useFlashcards'

function makeCard(overrides: Partial<CardRead> = {}): CardRead {
  return {
    id: 10,
    deck_id: 1,
    question: 'O que e invariante?',
    answer: 'Propriedade preservada.',
    subject: 'Algoritmos',
    content_version: 2,
    review_version: 1,
    step: 1,
    due_at: '2026-12-04T09:00:00Z',
    created_at: '2026-12-04T08:00:00Z',
    last_reviewed_at: '2026-12-04T08:30:00Z',
    ...overrides,
  }
}

function makeDeckSummary(overrides: Partial<DeckSummaryRead> = {}): DeckSummaryRead {
  return {
    id: 1,
    title: 'Algoritmos',
    mission_id: null,
    content_version: 1,
    created_at: '2026-12-04T08:00:00Z',
    updated_at: '2026-12-04T08:00:00Z',
    card_count: 3,
    due_count: 2,
    ...overrides,
  }
}

function makeStoredDeck(
  id = 1,
  title = 'Algoritmos',
  cards: CardRead[] = [makeCard()],
): StoredDeckRecord {
  return {
    schema_version: 1,
    schedule_version: 1,
    account_id: 'user-a',
    updated_at: '2026-12-04T10:00:00Z',
    authoritative: {
      deck: {
        id,
        title,
        mission_id: null,
        content_version: 1,
        created_at: '2026-12-04T08:00:00Z',
        updated_at: '2026-12-04T08:00:00Z',
      },
      cards,
    },
    projected: { cards },
  }
}

describe('flashcards componentes', () => {
  it('ReviewSession exige revelar resposta antes de habilitar Errei e Lembrei e cobre estados', async () => {
    const onReveal = vi.fn()
    const onAnswer = vi.fn().mockResolvedValue(true)
    const onDownloadDeck = vi.fn()
    const onBackToDecks = vi.fn()
    const deck = makeStoredDeck()
    const card = deck.projected.cards[0]

    const view = renderWithI18n(
      <ReviewSession
        activeDeckId={null}
        activeDeck={null}
        dueCards={[]}
        currentCard={null}
        revealed={false}
        recording={false}
        error={null}
        frozen={false}
        onReveal={onReveal}
        onAnswer={onAnswer}
        onDownloadDeck={onDownloadDeck}
        onBackToDecks={onBackToDecks}
      />,
    )
    expect(screen.getByText('Escolha um baralho baixado para estudar offline.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Baralhos' }))
    expect(onBackToDecks).toHaveBeenCalledTimes(1)

    view.rerender(
      <ReviewSession
        activeDeckId={1}
        activeDeck={null}
        dueCards={[]}
        currentCard={null}
        revealed={false}
        recording={false}
        error={null}
        frozen={false}
        onReveal={onReveal}
        onAnswer={onAnswer}
        onDownloadDeck={onDownloadDeck}
        onBackToDecks={onBackToDecks}
      />,
    )
    expect(screen.getByText('Baixe este baralho para estudar offline.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Baixar para estudar' }))
    expect(onDownloadDeck).toHaveBeenCalledWith(1)

    view.rerender(
      <ReviewSession
        activeDeckId={1}
        activeDeck={deck}
        dueCards={[]}
        currentCard={null}
        revealed={false}
        recording={false}
        error={null}
        frozen={false}
        onReveal={onReveal}
        onAnswer={onAnswer}
        onDownloadDeck={onDownloadDeck}
        onBackToDecks={onBackToDecks}
      />,
    )
    expect(screen.getByText('Tudo revisado por enquanto')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Baralhos' }))
    expect(onBackToDecks).toHaveBeenCalledTimes(2)

    view.rerender(
      <ReviewSession
        activeDeckId={1}
        activeDeck={deck}
        dueCards={[card]}
        currentCard={card}
        revealed={false}
        recording={false}
        error={null}
        frozen={false}
        onReveal={onReveal}
        onAnswer={onAnswer}
        onDownloadDeck={onDownloadDeck}
        onBackToDecks={onBackToDecks}
      />,
    )
    expect(screen.getByText('O que e invariante?')).toBeVisible()
    expect(screen.queryByText('Propriedade preservada.')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Errei' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Lembrei' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Revelar resposta' }))
    expect(onReveal).toHaveBeenCalledTimes(1)

    view.rerender(
      <ReviewSession
        activeDeckId={1}
        activeDeck={deck}
        dueCards={[card]}
        currentCard={card}
        revealed={true}
        recording={false}
        error={new Error('idb')}
        frozen={false}
        onReveal={onReveal}
        onAnswer={onAnswer}
        onDownloadDeck={onDownloadDeck}
        onBackToDecks={onBackToDecks}
      />,
    )

    expect(screen.getByText('Propriedade preservada.')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível registrar')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Errei' }))
      fireEvent.click(screen.getByRole('button', { name: 'Lembrei' }))
    })
    expect(onAnswer).toHaveBeenCalledWith('again')
    expect(onAnswer).toHaveBeenCalledWith('remembered')
    expect(screen.getByText('Revisão salva neste aparelho.')).toBeVisible()

    onAnswer.mockResolvedValueOnce(false)
    view.rerender(
      <ReviewSession
        activeDeckId={1}
        activeDeck={deck}
        dueCards={[card]}
        currentCard={{ ...card, id: 11 }}
        revealed={true}
        recording={false}
        error={null}
        frozen={false}
        onReveal={onReveal}
        onAnswer={onAnswer}
        onDownloadDeck={onDownloadDeck}
        onBackToDecks={onBackToDecks}
      />,
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Lembrei' }))
    })
    expect(screen.queryByText('Revisão salva neste aparelho.')).not.toBeInTheDocument()

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('DeckList cobre vazio, skeleton, online-only, offline-only, acoes e erros', async () => {
    const onRefresh = vi.fn()
    const onLoadMore = vi.fn()
    const onDownload = vi.fn()
    const onRemoveDownload = vi.fn()
    const onStudy = vi.fn()
    const onCreateDeck = vi.fn()
    const onCreateCard = vi.fn()
    const onEditCard = vi.fn()

    const view = renderWithI18n(
      <DeckList
        decks={[]}
        downloadedDecks={[]}
        nextCursor={null}
        loading={true}
        loadingMore={false}
        downloadingDeckId={null}
        lastDownloadedDeckId={null}
        error={null}
        downloadError={null}
        isOffline={false}
        frozen={false}
        onRefresh={onRefresh}
        onLoadMore={onLoadMore}
        onStudy={onStudy}
        onDownload={onDownload}
        onRemoveDownload={onRemoveDownload}
        onCreateDeck={onCreateDeck}
        onCreateCard={onCreateCard}
        onEditCard={onEditCard}
      />,
    )
    expect(screen.getByText('Carregando seus baralhos…')).toBeInTheDocument()

    view.rerender(
      <DeckList
        decks={[]}
        downloadedDecks={[]}
        nextCursor={null}
        loading={false}
        loadingMore={false}
        downloadingDeckId={null}
        lastDownloadedDeckId={null}
        error={new Error('net')}
        downloadError={new Error('dl')}
        isOffline={false}
        frozen={false}
        onRefresh={onRefresh}
        onLoadMore={onLoadMore}
        onStudy={onStudy}
        onDownload={onDownload}
        onRemoveDownload={onRemoveDownload}
        onCreateDeck={onCreateDeck}
        onCreateCard={onCreateCard}
        onEditCard={onEditCard}
      />,
    )
    expect(screen.getByText('Nenhum baralho encontrado')).toBeVisible()
    expect(screen.getAllByRole('alert')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Criar primeiro baralho' }))
    expect(onCreateDeck).toHaveBeenCalledTimes(1)

    view.rerender(
      <DeckList
        decks={[
          makeDeckSummary(),
          makeDeckSummary({ id: 2, title: 'Online', card_count: 1, due_count: 0 }),
        ]}
        downloadedDecks={[makeStoredDeck(1, 'Algoritmos'), makeStoredDeck(3, 'Offline Local', [])]}
        nextCursor="cursor-2"
        loading={false}
        loadingMore={false}
        downloadingDeckId={2}
        lastDownloadedDeckId={1}
        error={null}
        downloadError={new FlashcardPendingReviewsError()}
        isOffline={false}
        frozen={false}
        onRefresh={onRefresh}
        onLoadMore={onLoadMore}
        onStudy={onStudy}
        onDownload={onDownload}
        onRemoveDownload={onRemoveDownload}
        onCreateDeck={onCreateDeck}
        onCreateCard={onCreateCard}
        onEditCard={onEditCard}
      />,
    )

    expect(screen.getByText('Algoritmos')).toBeVisible()
    expect(screen.getByText('Online')).toBeVisible()
    expect(screen.getByText('Offline Local')).toBeVisible()
    expect(screen.getAllByText('Disponível offline')).toHaveLength(2)
    expect(screen.getByText('Somente online')).toBeVisible()
    expect(screen.getByText('Baralho salvo neste aparelho para estudo offline.')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('revisões locais pendentes')

    fireEvent.click(screen.getByRole('button', { name: 'Atualizar baralhos' }))
    expect(onRefresh).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Estudar: Algoritmos' }))
    expect(onStudy).toHaveBeenCalledWith(1)

    fireEvent.click(screen.getAllByRole('button', { name: 'Adicionar cartão' })[0])
    expect(onCreateCard).toHaveBeenCalledWith(1)

    fireEvent.click(screen.getAllByRole('button', { name: 'Atualizar cópia offline' })[0])
    expect(onDownload).toHaveBeenCalledWith(1)

    fireEvent.click(screen.getAllByRole('button', { name: 'Remover cópia offline' })[0])
    expect(onRemoveDownload).toHaveBeenCalledWith(1)

    fireEvent.click(screen.getByText('Editar cartões (1)'))
    fireEvent.click(screen.getByRole('button', { name: 'Editar: O que e invariante?' }))
    expect(onEditCard).toHaveBeenCalledWith(makeCard())

    fireEvent.click(screen.getByRole('button', { name: 'Carregar mais baralhos' }))
    expect(onLoadMore).toHaveBeenCalledTimes(1)

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('CardEditor cobre criar baralho, criar cartao, editar cartao, validacao, status e frozen', async () => {
    const onChange = vi.fn()
    const onModeCreateDeck = vi.fn()
    const onModeCreateCard = vi.fn()
    const onSubmit = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)

    const view = renderWithI18n(
      <CardEditor
        draft={emptyCardEditorDraft(null)}
        decks={[{ id: 1, title: 'Algoritmos' }]}
        writeStatus="saving"
        submitting={false}
        error={null}
        successMessage="deck_created"
        frozen={false}
        onChange={onChange}
        onModeCreateDeck={onModeCreateDeck}
        onModeCreateCard={onModeCreateCard}
        onSubmit={onSubmit}
      />,
    )
    expect(screen.getByText('Salvando rascunho…')).toBeVisible()
    expect(screen.getByText('Baralho criado.')).toBeVisible()

    // Submit com titulo vazio dispara erro de validacao
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Salvar baralho' }))
    })
    expect(screen.getByText('Preencha este campo.')).toBeVisible()

    fireEvent.change(screen.getByLabelText('Título do baralho'), { target: { value: 'Meu Deck' } })
    expect(onChange).toHaveBeenCalledWith({ deckTitle: 'Meu Deck' })
    fireEvent.click(screen.getByRole('button', { name: 'Criar cartão' }))
    expect(onModeCreateCard).toHaveBeenCalledWith(1)

    // Sem baralhos e modo create-deck esconde botao Criar cartao; onSubmit=true limpa validacao
    view.rerender(
      <CardEditor
        draft={{ ...emptyCardEditorDraft(null), deckTitle: 'Baralho OK' }}
        decks={[]}
        writeStatus="idle"
        submitting={false}
        error={null}
        successMessage={null}
        frozen={false}
        onChange={onChange}
        onModeCreateDeck={onModeCreateDeck}
        onModeCreateCard={onModeCreateCard}
        onSubmit={vi.fn().mockResolvedValue(true)}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Criar cartão' })).not.toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Salvar baralho' }))
    })

    // Modo create-card com deckId=null, submitting=true e erro generico 500
    view.rerender(
      <CardEditor
        draft={{ ...emptyCardEditorDraft(null), mode: 'create-card' }}
        decks={[{ id: 1, title: 'Algoritmos' }]}
        writeStatus="idle"
        submitting={true}
        error={new ApiError('erro', 500, 'erro_interno', { kind: 'http' })}
        successMessage={null}
        frozen={false}
        onChange={onChange}
        onModeCreateDeck={onModeCreateDeck}
        onModeCreateCard={onModeCreateCard}
        onSubmit={onSubmit}
      />,
    )
    expect(screen.getByLabelText('Baralho')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Salvando…' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível salvar')

    // Modo create-card com erro de rascunho e erro generico
    view.rerender(
      <CardEditor
        draft={emptyCardEditorDraft(1)}
        decks={[{ id: 1, title: 'Algoritmos' }]}
        writeStatus="error"
        submitting={false}
        error={new FlashcardValidationError()}
        successMessage="card_created"
        frozen={false}
        onChange={onChange}
        onModeCreateDeck={onModeCreateDeck}
        onModeCreateCard={onModeCreateCard}
        onSubmit={vi.fn().mockResolvedValue(false)}
      />,
    )
    expect(
      screen.getByText(
        'Não foi possível gravar o rascunho no dispositivo. Seu texto continua na tela.',
      ),
    ).toBeVisible()
    expect(screen.getByText('Cartão salvo no baralho.')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('Escolha ou crie um baralho')

    fireEvent.click(screen.getByRole('button', { name: 'Criar baralho' }))
    expect(onModeCreateDeck).toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Baralho'), { target: { value: '' } })
    expect(onChange).toHaveBeenCalledWith({ deckId: null })
    fireEvent.change(screen.getByLabelText('Baralho'), { target: { value: '1' } })
    expect(onChange).toHaveBeenCalledWith({ deckId: 1 })
    fireEvent.change(screen.getByLabelText('Assunto'), { target: { value: 'S' } })
    expect(onChange).toHaveBeenCalledWith({ subject: 'S' })
    fireEvent.change(screen.getByLabelText('Resposta'), { target: { value: 'R' } })
    expect(onChange).toHaveBeenCalledWith({ answer: 'R' })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Salvar cartão' }))
    })
    expect(screen.getAllByText('Preencha este campo.')).toHaveLength(3)

    // Modo edit-card com erro 409 e erro frozen
    const editDraft = {
      ...emptyCardEditorDraft(1),
      mode: 'edit-card' as const,
      cardId: 10,
      expectedContentVersion: 2,
      question: 'Minha pergunta preservada',
      answer: 'Minha resposta',
      subject: 'Algoritmos',
    }
    view.rerender(
      <CardEditor
        draft={editDraft}
        decks={[]}
        writeStatus="saved"
        submitting={false}
        error={new ApiError('conflito', 409, 'flashcard_conteudo_alterado', { kind: 'http' })}
        successMessage="card_updated"
        frozen={false}
        onChange={onChange}
        onModeCreateDeck={onModeCreateDeck}
        onModeCreateCard={onModeCreateCard}
        onSubmit={onSubmit}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('alterado em outro lugar')
    expect(screen.getByText('Cartão atualizado.')).toBeVisible()
    expect(screen.getByText('Rascunho salvo neste dispositivo')).toBeVisible()
    fireEvent.change(screen.getByLabelText('Pergunta'), { target: { value: 'Nova edicao' } })
    expect(onChange).toHaveBeenCalledWith({ question: 'Nova edicao' })

    view.rerender(
      <CardEditor
        draft={editDraft}
        decks={[]}
        writeStatus="saved"
        submitting={false}
        error={new ApiError('teto', 422, 'limite_de_cartoes', { kind: 'http' })}
        successMessage={null}
        frozen={false}
        onChange={onChange}
        onModeCreateDeck={onModeCreateDeck}
        onModeCreateCard={onModeCreateCard}
        onSubmit={onSubmit}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('5.000 cartões ativos')

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])

    view.rerender(
      <CardEditor
        draft={editDraft}
        decks={[]}
        writeStatus="idle"
        submitting={false}
        error={new SyncBlockedByUpdateError()}
        successMessage={null}
        frozen={true}
        onChange={onChange}
        onModeCreateDeck={onModeCreateDeck}
        onModeCreateCard={onModeCreateCard}
        onSubmit={onSubmit}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Atualização em andamento')
    expect(screen.getByLabelText('Pergunta')).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Salvar alterações' })).toBeDisabled()
  })

  it('SuggestionEditor cobre validacoes, erros HTTP/frozen, candidatos e salvar', async () => {
    const onChange = vi.fn()
    const onUpdateCandidate = vi.fn()
    const onRemoveCandidate = vi.fn()
    const onGenerate = vi.fn().mockResolvedValue(false)
    const onSaveSelected = vi.fn().mockResolvedValue(false)

    const view = renderWithI18n(
      <SuggestionEditor
        waiting={null}
        quota={null}
        resultUnknown={false}
        onCancelWaiting={vi.fn()}
        draft={emptySuggestionDraft(1)}
        decks={[{ id: 1, title: 'Algoritmos' }]}
        writeStatus="saving"
        generating={false}
        saving={false}
        error={new FlashcardValidationError()}
        successCount={2}
        frozen={false}
        onChange={onChange}
        onUpdateCandidate={onUpdateCandidate}
        onRemoveCandidate={onRemoveCandidate}
        onGenerate={onGenerate}
        onSaveSelected={onSaveSelected}
      />,
    )

    expect(screen.getByText('Salvando rascunho…')).toBeVisible()
    expect(screen.getByText('2 cartão(ões) salvo(s) no baralho.')).toBeVisible()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Gerar candidatos' }))
    })
    expect(screen.getAllByText('Preencha este campo.')).toHaveLength(3)

    fireEvent.change(screen.getByLabelText('Assunto'), { target: { value: 'Grafos' } })
    expect(onChange).toHaveBeenCalledWith({ subject: 'Grafos' })
    fireEvent.change(screen.getByLabelText('Texto-fonte para gerar cartões'), {
      target: { value: 'BFS usa fila.' },
    })
    expect(onChange).toHaveBeenCalledWith({ sourceText: 'BFS usa fila.' })
    fireEvent.change(screen.getByLabelText('Quantidade de candidatos (1 a 10)'), {
      target: { value: '4' },
    })
    expect(onChange).toHaveBeenCalledWith({ count: 4 })

    // Erros 429, 503, frozen e generic
    for (const [err, msg] of [
      [new ApiError('429', 429, 'ai_limit_exceeded', { retryAfterSeconds: 3600 }), 'Limite diário'],
      [
        new ApiError('429', 429, 'ai_limit_exceeded', { retryAfterSeconds: 20 }),
        'limite de uso por agora',
      ],
      [new ApiError('429', 429, 'ai_limit_exceeded'), 'limite de uso. Seu texto'],
      [
        new ApiError('422', 422, 'ai_request_too_large'),
        'Este texto é longo demais para a Kairya. Encurte e tente de novo.',
      ],
      [new ApiError('429', 429, 'rate_limited'), 'Muitos pedidos ao mesmo tempo.'],
      [new ApiError('422', 422, 'limite_de_cartoes'), 'Arquive cartões'],
      [new ApiError('429', 429, 'outro'), 'Não foi possível gerar sugestões'],
      [new ApiError('503', 503, 'indisp', { kind: 'http' }), 'Serviço de sugestões indisponível'],
      [new SyncBlockedByUpdateError(), 'Atualização em andamento'],
      [new ApiError('500', 500, null, { kind: 'http' }), 'Não foi possível gerar sugestões'],
      [new Error('rede'), 'Não foi possível gerar sugestões'],
    ] as const) {
      view.rerender(
        <SuggestionEditor
          waiting={null}
          quota={null}
          resultUnknown={false}
          onCancelWaiting={vi.fn()}
          draft={emptySuggestionDraft(1)}
          decks={[{ id: 1, title: 'Algoritmos' }]}
          writeStatus="error"
          generating={true}
          saving={false}
          error={err}
          successCount={null}
          frozen={false}
          onChange={onChange}
          onUpdateCandidate={onUpdateCandidate}
          onRemoveCandidate={onRemoveCandidate}
          onGenerate={onGenerate}
          onSaveSelected={onSaveSelected}
        />,
      )
      expect(screen.getByRole('alert')).toHaveTextContent(msg)
    }

    const draftWithCandidates = {
      ...emptySuggestionDraft(null),
      subject: 'Grafos',
      sourceText: 'BFS usa fila.',
      count: 2,
      candidates: [
        { id: 'c1', selected: true, question: '', answer: '', subject: '' },
        { id: 'c2', selected: false, question: 'Q2', answer: 'A2', subject: 'Grafos' },
      ],
    }
    view.rerender(
      <SuggestionEditor
        waiting={null}
        quota={null}
        resultUnknown={false}
        onCancelWaiting={vi.fn()}
        draft={draftWithCandidates}
        decks={[{ id: 1, title: 'Algoritmos' }]}
        writeStatus="saved"
        generating={false}
        saving={false}
        error={new ApiError('500', 500, 'err', { kind: 'http' })}
        successCount={null}
        frozen={false}
        onChange={onChange}
        onUpdateCandidate={onUpdateCandidate}
        onRemoveCandidate={onRemoveCandidate}
        onGenerate={onGenerate}
        onSaveSelected={onSaveSelected}
      />,
    )
    expect(screen.getByLabelText('Baralho de destino')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível salvar os cartões')

    view.rerender(
      <SuggestionEditor
        waiting={null}
        quota={null}
        resultUnknown={false}
        onCancelWaiting={vi.fn()}
        draft={{ ...draftWithCandidates, deckId: 1 }}
        decks={[{ id: 1, title: 'Algoritmos' }]}
        writeStatus="saved"
        generating={false}
        saving={false}
        error={new FlashcardValidationError()}
        successCount={null}
        frozen={false}
        onChange={onChange}
        onUpdateCandidate={onUpdateCandidate}
        onRemoveCandidate={onRemoveCandidate}
        onGenerate={onGenerate}
        onSaveSelected={onSaveSelected}
      />,
    )

    expect(screen.getByText(/apenas na prévia/i)).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('Escolha um baralho e selecione')
    fireEvent.change(screen.getByLabelText('Baralho de destino'), { target: { value: '' } })
    expect(onChange).toHaveBeenCalledWith({ deckId: null })
    fireEvent.change(screen.getByLabelText('Baralho de destino'), { target: { value: '1' } })
    expect(onChange).toHaveBeenCalledWith({ deckId: 1 })

    const group1 = screen.getByRole('group', { name: 'Candidato 1' })
    fireEvent.click(within(group1).getByRole('checkbox'))
    expect(onUpdateCandidate).toHaveBeenCalledWith('c1', { selected: false })
    fireEvent.change(within(group1).getByLabelText('Assunto'), { target: { value: 'S1' } })
    expect(onUpdateCandidate).toHaveBeenCalledWith('c1', { subject: 'S1' })
    fireEvent.change(within(group1).getByLabelText('Pergunta'), { target: { value: 'Q1 editada' } })
    expect(onUpdateCandidate).toHaveBeenCalledWith('c1', { question: 'Q1 editada' })
    fireEvent.change(within(group1).getByLabelText('Resposta'), { target: { value: 'A1 editada' } })
    expect(onUpdateCandidate).toHaveBeenCalledWith('c1', { answer: 'A1 editada' })

    fireEvent.click(screen.getByRole('button', { name: 'Excluir candidato 2' }))
    expect(onRemoveCandidate).toHaveBeenCalledWith('c2')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Salvar selecionados no baralho' }))
    })
    expect(onSaveSelected).toHaveBeenCalledTimes(1)
    expect(screen.getAllByText('Preencha este campo.')).toHaveLength(3)

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('SyncStatus mostra offline, pendencias, conflitos, recibos, sucesso e erro frozen', async () => {
    const conflict: StoredPendingReview = {
      schema_version: 1,
      state: 'conflict',
      deck_id: 1,
      sequence: 1,
      conflict_reason: 'content_changed',
      event: {
        operation_id: '11111111-1111-4111-8111-111111111111',
        card_id: 10,
        expected_content_version: 1,
        expected_review_version: 0,
        result: 'remembered',
        reviewed_at: '2026-12-04T10:00:00Z',
      },
    }
    const onDiscardConflict = vi.fn()
    const onSync = vi.fn()

    const view = renderWithI18n(
      <SyncStatus
        isOffline={true}
        pendingCount={2}
        conflicts={[conflict]}
        receiptCount={1}
        syncing={false}
        syncError={new ApiError('offline', null, null, { kind: 'network' })}
        lastSummary={null}
        frozen={false}
        onSync={onSync}
        onDiscardConflict={onDiscardConflict}
      />,
    )

    expect(screen.getByText('Offline')).toBeVisible()
    expect(screen.getByText('2 revisões pendentes')).toBeVisible()
    expect(screen.getByText('1 conflito local')).toBeVisible()
    expect(screen.getByText('1 recibo(s) confirmado(s)')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível sincronizar')
    expect(screen.queryByText(/Sincronização concluída/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Descartar conflito local' }))
    expect(onDiscardConflict).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111')

    view.rerender(
      <SyncStatus
        isOffline={false}
        pendingCount={0}
        conflicts={[]}
        receiptCount={0}
        syncing={false}
        syncError={null}
        lastSummary={null}
        frozen={false}
        onSync={onSync}
        onDiscardConflict={onDiscardConflict}
      />,
    )
    expect(screen.getByRole('button', { name: 'Sincronizar revisões' })).toBeDisabled()

    view.rerender(
      <SyncStatus
        isOffline={false}
        pendingCount={1}
        conflicts={[
          conflict,
          {
            ...conflict,
            sequence: 2,
            event: { ...conflict.event, operation_id: '22222222-2222-4222-8222-222222222222' },
          },
        ]}
        receiptCount={0}
        syncing={true}
        syncError={new SyncBlockedByUpdateError()}
        lastSummary={{ confirmed: 1, conflicts: 0, pending: 0 }}
        frozen={true}
        onSync={onSync}
        onDiscardConflict={onDiscardConflict}
      />,
    )
    expect(screen.getByText('Online')).toBeVisible()
    expect(screen.getByText('1 revisão pendente')).toBeVisible()
    expect(screen.getByText('2 conflitos locais')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Sincronizando…' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(screen.getByRole('alert')).toHaveTextContent('bloqueada durante a atualização')

    view.rerender(
      <SyncStatus
        isOffline={false}
        pendingCount={0}
        conflicts={[]}
        receiptCount={0}
        syncing={false}
        syncError={null}
        lastSummary={{ confirmed: 1, conflicts: 0, pending: 0 }}
        frozen={false}
        onSync={onSync}
        onDiscardConflict={onDiscardConflict}
      />,
    )
    expect(screen.getByText('Nenhum conflito')).toBeVisible()

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })

  it('ReviewSession toca card_flip, suporta atalhos Espaco e 1-4, barra de progresso e celebra conclusao com focus_chime e Kairya', async () => {
    const onReveal = vi.fn()
    const onAnswer = vi.fn().mockResolvedValue(true)
    const onDownloadDeck = vi.fn()
    const onBackToDecks = vi.fn()
    const deck = makeStoredDeck()
    const card1 = makeCard({ id: 10, question: 'Q1', answer: 'A1' })
    const card2 = makeCard({ id: 11, question: 'Q2', answer: 'A2' })

    const elements: FakeAudio[] = []
    const view = renderWithI18n(
      <>
        <KairyaBubble />
        <ReviewSession
          activeDeckId={1}
          activeDeck={deck}
          dueCards={[card1, card2]}
          currentCard={card1}
          revealed={false}
          recording={false}
          error={null}
          frozen={false}
          onReveal={onReveal}
          onAnswer={onAnswer}
          onDownloadDeck={onDownloadDeck}
          onBackToDecks={onBackToDecks}
        />
      </>,
      {
        audio: {
          storage: memoryStorage({
            'kairyaquest.soundInvite': '1',
            'kairyaquest.sound': JSON.stringify({ voice: true, sfx: true }),
          }),
          createElement: () => {
            const el = fakeAudio()
            elements.push(el)
            return el
          },
        },
      },
    )

    expect(screen.getByTestId('flashcards-progress')).toHaveAttribute('aria-valuenow', '0')
    expect(screen.getByTestId('flashcards-progress')).toHaveAttribute('aria-valuemax', '2')
    expect(screen.getByTestId('flashcards-shortcuts-hint')).toBeVisible()

    // Modificador ou repeticao nao dispara atalho
    fireEvent.keyDown(window, { key: ' ', ctrlKey: true })
    fireEvent.keyDown(window, { key: ' ', repeat: true })
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(onReveal).not.toHaveBeenCalled()

    // Espaco sobre botao, link ou contentEditable nao dispara atalho global
    const revealButton = screen.getByRole('button', { name: 'Revelar resposta' })
    fireEvent.keyDown(revealButton, { key: ' ' })
    const anchor = document.createElement('a')
    anchor.href = '#top'
    document.body.appendChild(anchor)
    fireEvent.keyDown(anchor, { key: ' ' })
    anchor.remove()
    expect(onReveal).not.toHaveBeenCalled()

    const editable = document.createElement('div')
    Object.defineProperty(editable, 'isContentEditable', { value: true })
    document.body.appendChild(editable)
    fireEvent.keyDown(editable, { key: ' ' })
    expect(onReveal).not.toHaveBeenCalled()
    editable.remove()

    // Espaco fora de input/botao revela resposta e toca card_flip
    fireEvent.keyDown(window, { key: ' ' })
    expect(onReveal).toHaveBeenCalledTimes(1)
    expect(elements.some((el) => el.src.endsWith('/audio/sfx/card_flip.mp3'))).toBe(true)

    // Enquanto nao revelado, teclas 1-4 nao respondem
    fireEvent.keyDown(window, { key: '1' })
    expect(onAnswer).not.toHaveBeenCalled()

    // Revelado: teclas 1-2 chamam again, 3-4 chamam remembered
    view.rerender(
      <>
        <KairyaBubble />
        <ReviewSession
          activeDeckId={1}
          activeDeck={deck}
          dueCards={[card1, card2]}
          currentCard={card1}
          revealed={true}
          recording={false}
          error={null}
          frozen={false}
          onReveal={onReveal}
          onAnswer={onAnswer}
          onDownloadDeck={onDownloadDeck}
          onBackToDecks={onBackToDecks}
        />
      </>,
    )

    // Espaco sobre input nao dispara
    const tempInput = document.createElement('input')
    document.body.appendChild(tempInput)
    fireEvent.keyDown(tempInput, { key: '1' })
    expect(onAnswer).not.toHaveBeenCalled()
    tempInput.remove()

    await act(async () => {
      fireEvent.keyDown(window, { key: '2' })
    })
    expect(onAnswer).toHaveBeenCalledWith('again')

    await act(async () => {
      fireEvent.keyDown(window, { key: '4' })
    })
    expect(onAnswer).toHaveBeenCalledWith('remembered')

    // Avança para o fim da sessao -> celebra com focus_chime + fala flashcards_done da Kairya
    view.rerender(
      <>
        <KairyaBubble />
        <ReviewSession
          activeDeckId={1}
          activeDeck={deck}
          dueCards={[]}
          currentCard={null}
          revealed={false}
          recording={false}
          error={null}
          frozen={false}
          onReveal={onReveal}
          onAnswer={onAnswer}
          onDownloadDeck={onDownloadDeck}
          onBackToDecks={onBackToDecks}
        />
      </>,
    )

    expect(await screen.findByTestId('flashcards-session-complete')).toHaveTextContent(
      '2 cartão(ões) revisado(s) nesta sessão',
    )
    expect(elements.some((el) => el.src.endsWith('/audio/sfx/focus_chime.mp3'))).toBe(true)
    expect(elements.some((el) => el.src.includes('/audio/pt-BR/flashcards_done_'))).toBe(true)
    expect(screen.getByTestId('kairya-bubble-anchor')).toHaveTextContent(
      /Revisão concluída|Cartas em dia/,
    )
    expect((await axe.run(view.container)).violations).toEqual([])

    // Trocar de baralho zera a contagem da sessao
    view.rerender(
      <>
        <KairyaBubble />
        <ReviewSession
          activeDeckId={2}
          activeDeck={makeStoredDeck(2, 'Outro', [])}
          dueCards={[]}
          currentCard={null}
          revealed={false}
          recording={false}
          error={null}
          frozen={false}
          onReveal={onReveal}
          onAnswer={onAnswer}
          onDownloadDeck={onDownloadDeck}
          onBackToDecks={onBackToDecks}
        />
      </>,
    )
    expect(screen.queryByTestId('flashcards-session-complete')).toBeNull()
  })

  it('DeckList e CardEditor integram controles de renomear e arquivar baralho/cartao', async () => {
    const onRenameDeck = vi.fn().mockResolvedValue(false)
    const onArchiveDeck = vi.fn().mockResolvedValue(true)
    const onArchiveCard = vi.fn().mockResolvedValue(true)

    const view = renderWithI18n(
      <DeckList
        decks={[makeDeckSummary({ id: 1, title: 'Algoritmos' })]}
        downloadedDecks={[]}
        nextCursor={null}
        loading={false}
        loadingMore={false}
        downloadingDeckId={null}
        lastDownloadedDeckId={null}
        error={null}
        downloadError={null}
        manageError={new ApiError('conflito', 409, 'flashcard_conteudo_alterado')}
        isOffline={false}
        frozen={false}
        onRefresh={vi.fn()}
        onLoadMore={vi.fn()}
        onStudy={vi.fn()}
        onDownload={vi.fn()}
        onRemoveDownload={vi.fn()}
        onCreateDeck={vi.fn()}
        onCreateCard={vi.fn()}
        onEditCard={vi.fn()}
        onRenameDeck={onRenameDeck}
        onArchiveDeck={onArchiveDeck}
      />,
    )

    fireEvent.click(screen.getByTestId('deck-rename-toggle'))
    await act(async () => {
      fireEvent.submit(screen.getByTestId('deck-rename-form'))
    })
    expect(onRenameDeck).toHaveBeenCalledWith(1, 'Algoritmos', 1)
    expect(screen.getByText(/alterado em outro lugar/i)).toBeVisible()

    fireEvent.click(screen.getByTestId('deck-archive-button'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar arquivamento' }))
    })
    expect(onArchiveDeck).toHaveBeenCalledWith(1)

    view.rerender(
      <CardEditor
        draft={{
          ...emptyCardEditorDraft(1),
          mode: 'edit-card',
          cardId: 10,
          expectedContentVersion: 2,
          question: 'P',
          answer: 'R',
          subject: 'S',
        }}
        decks={[{ id: 1, title: 'Algoritmos' }]}
        writeStatus="idle"
        submitting={false}
        error={null}
        successMessage="card_archived"
        isOffline={false}
        frozen={false}
        onChange={vi.fn()}
        onModeCreateDeck={vi.fn()}
        onModeCreateCard={vi.fn()}
        onSubmit={vi.fn()}
        onArchiveCard={onArchiveCard}
      />,
    )
    expect(screen.getByText('Cartão arquivado.')).toBeVisible()

    // Abre e cancela arquivamento do cartao
    fireEvent.click(screen.getByTestId('card-archive-button'))
    expect(screen.getByRole('heading', { name: 'Arquivar cartão?' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('heading', { name: 'Arquivar cartão?' })).not.toBeInTheDocument()

    // Confirma arquivamento do cartao com erro exibe archiveFailed (e nao saveFailed)
    onArchiveCard.mockResolvedValueOnce(false)
    view.rerender(
      <CardEditor
        draft={{
          ...emptyCardEditorDraft(1),
          mode: 'edit-card',
          cardId: 10,
          expectedContentVersion: 2,
          question: 'P',
          answer: 'R',
          subject: 'S',
        }}
        decks={[{ id: 1, title: 'Algoritmos' }]}
        writeStatus="idle"
        submitting={false}
        error={new ApiError('erro', 500, null, { kind: 'http' })}
        successMessage={null}
        isOffline={false}
        frozen={false}
        onChange={vi.fn()}
        onModeCreateDeck={vi.fn()}
        onModeCreateCard={vi.fn()}
        onSubmit={vi.fn()}
        onArchiveCard={onArchiveCard}
      />,
    )
    fireEvent.click(screen.getByTestId('card-archive-button'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar arquivamento' }))
    })
    expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível arquivar o cartão.')

    // Confirma arquivamento do cartao com sucesso
    fireEvent.click(screen.getByTestId('card-archive-button'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar arquivamento' }))
    })
    expect(onArchiveCard).toHaveBeenCalledWith(10, 1)

    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
  })
})
