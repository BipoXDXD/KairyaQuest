import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { flushSync } from 'react-dom'
import {
  CardEditor,
  DeckImportExportPanel,
  DeckList,
  ReviewSession,
  SuggestionEditor,
  SyncStatus,
  useFlashcards,
  type FlashcardsEditorStatus,
  type FlashcardsStudyStatus,
  type FlashcardsSyncStatus,
} from '../features/flashcards'
import { useKairya } from '../features/kairya'
import { QuizPanel, type QuizMoment, type QuizPanelHandle } from '../features/quizzes'
import { useAiQuota } from '../shared/ai'
import { useT } from '../shared/i18n/useT'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort } from '../shared/types/activity'
import { Button } from '../shared/ui'
import { AreaHero } from './AreaHero'
import { FLASHCARDS_HEADING_ID } from './headings'

export type FlashcardsSection = 'library' | 'study' | 'editor' | 'suggestions' | 'quiz'

export interface FlashcardsPageProps {
  scope: SessionScope
  activity?: ActivityPort
  initialDeckId?: number | null
  initialSection?: FlashcardsSection
  /** A matéria já escolhida na aba Simulado. */
  initialQuizSubjectId?: number | null
  readOnly?: boolean
  now?: () => string
  onDueCountChange?: (count: number) => void
  onReward?: () => void
  onOpenSubjects?: () => void
  ref?: Ref<{
    flush: () => Promise<void>
    hasPendingWrites: () => boolean
    getStatus: () => {
      study: FlashcardsStudyStatus
      sync: FlashcardsSyncStatus
      editor: FlashcardsEditorStatus
    }
  }>
}

const SECTION_TABS = [
  ['library', 'flashcards.page.tabs.library'],
  ['study', 'flashcards.page.tabs.study'],
  ['editor', 'flashcards.page.tabs.editor'],
  ['suggestions', 'flashcards.page.tabs.suggestions'],
  ['quiz', 'flashcards.page.tabs.quiz'],
] as const

/**
 * Flashcards — biblioteca, edicao manual/assistida e estudo offline no celular.
 */
export function Flashcards({
  scope,
  activity,
  initialDeckId = null,
  initialSection,
  initialQuizSubjectId = null,
  readOnly = false,
  now,
  onDueCountChange,
  onReward,
  onOpenSubjects,
  ref,
}: FlashcardsPageProps) {
  const t = useT()
  const { dispatch } = useKairya()
  const handleQuizMoment = useCallback(
    (topic: QuizMoment) => dispatch({ type: 'say', topic }),
    [dispatch],
  )
  const [section, setSection] = useState<FlashcardsSection>(
    initialSection ?? (initialDeckId !== null ? 'study' : 'library'),
  )
  const { quota } = useAiQuota(section === 'suggestions' ? scope : undefined)

  const state = useFlashcards({ scope, activity, initialDeckId, readOnly, now })

  useEffect(() => {
    if (onDueCountChange === undefined || !state.ready) return
    const nowMs = now === undefined ? Date.now() : Date.parse(now())
    const storedById = new Map(
      state.downloadedDecks.map((item) => [item.authoritative.deck.id, item]),
    )
    let total = 0
    for (const stored of state.downloadedDecks) {
      for (const card of stored.projected.cards) {
        if (Date.parse(card.due_at) <= nowMs) total += 1
      }
    }
    for (const deck of state.decks) {
      if (!storedById.has(deck.id)) {
        total += deck.due_count
      }
    }
    onDueCountChange(total)
  }, [now, onDueCountChange, state.decks, state.downloadedDecks, state.ready])

  const quizPanel = useRef<QuizPanelHandle>(null)
  const tabList = useRef<HTMLElement>(null)
  /** Muda a cada troca de aba: um salvamento de uma saída já desfeita não leva a lugar nenhum. */
  const leaveAttempt = useRef(0)
  const [leavingQuiz, setLeavingQuiz] = useState<{ to: FlashcardsSection; failed: boolean } | null>(
    null,
  )
  const [requeueBlocked, setRequeueBlocked] = useState(false)

  const goTo = (next: FlashcardsSection) => {
    leaveAttempt.current += 1
    flushSync(() => {
      setLeavingQuiz(null)
      setRequeueBlocked(false)
      setSection(next)
    })
    // O botão que trouxe até aqui pode ter saído da tela; o foco não pode cair no `body`.
    if (document.activeElement === document.body) {
      tabList.current!.querySelector<HTMLElement>('[aria-pressed="true"]')!.focus()
    }
  }

  /** Sai do simulado só depois de salvar a resposta em andamento, ou se o aluno desistir dela. */
  const openSection = (next: FlashcardsSection) => {
    const quiz = quizPanel.current
    if (next === 'quiz' || quiz === null || !quiz.hasPendingWrites()) {
      goTo(next)
      return
    }
    leaveAttempt.current += 1
    const attempt = leaveAttempt.current
    const settle = (saved: boolean) => {
      if (attempt !== leaveAttempt.current) return
      if (saved) goTo(next)
      else setLeavingQuiz({ to: next, failed: true })
    }
    setLeavingQuiz({ to: next, failed: false })
    quiz.flush().then(
      () => settle(!quiz.hasPendingWrites()),
      () => settle(false),
    )
  }

  /** A revisão feita offline chega ao servidor antes de ele mexer no vencimento do cartão. */
  const sendReviewsBeforeRequeue = async (): Promise<boolean> => {
    setRequeueBlocked(false)
    const summary = await state.syncNow()
    const sent = summary !== null && summary.pending === 0 && summary.conflicts === 0
    setRequeueBlocked(!sent)
    return sent
  }

  const { flush: flushCards, hasPendingWrites: hasPendingCards } = state
  useImperativeHandle(
    ref,
    () => ({
      flush: async () => {
        await Promise.all([flushCards(), quizPanel.current?.flush()])
      },
      hasPendingWrites: () => hasPendingCards() || quizPanel.current?.hasPendingWrites() === true,
      getStatus: () => ({
        study: state.studyStatus,
        sync: state.syncStatus,
        editor: state.editorStatus,
      }),
    }),
    [flushCards, hasPendingCards, state.editorStatus, state.studyStatus, state.syncStatus],
  )

  const deckOptions = [
    ...state.decks.map((d) => ({ id: d.id, title: d.title })),
    ...state.downloadedDecks
      .filter((stored) => !state.decks.some((d) => d.id === stored.authoritative.deck.id))
      .map((stored) => ({
        id: stored.authoritative.deck.id,
        title: stored.authoritative.deck.title,
      })),
  ]

  return (
    <section data-testid="flashcards" className="min-w-0">
      <AreaHero
        scene={section === 'quiz' ? 'quiz' : 'flashcards'}
        headingId={FLASHCARDS_HEADING_ID}
        title={t('flashcards.page.title')}
        note={t('flashcards.page.subtitle')}
      />

      <div className="flex min-w-0 flex-col gap-6">
        {state.frozen && (
          <p
            role="alert"
            className="rounded-ui border border-border-strong bg-bg-raised p-3 text-sm text-feedback-danger"
          >
            {t('flashcards.page.frozen')}
          </p>
        )}

        <SyncStatus
          isOffline={state.isOffline}
          pendingCount={state.outbox.length}
          conflicts={state.conflicts}
          receiptCount={state.receipts.length}
          syncing={state.syncing}
          syncError={state.syncError}
          lastSummary={state.lastSyncSummary}
          frozen={state.frozen}
          onSync={() => {
            setRequeueBlocked(false)
            void state.syncNow()
          }}
          onDiscardConflict={(opId) => {
            setRequeueBlocked(false)
            void state.discardConflict(opId)
          }}
        />

        <nav
          ref={tabList}
          aria-label={t('flashcards.page.tabs.label')}
          className="grid grid-cols-2 gap-2 rounded-ui border border-border-subtle bg-bg-surface p-2 sm:flex sm:flex-wrap"
        >
          {SECTION_TABS.map(([id, key]) => (
            <Button
              key={id}
              variant={section === id ? 'primary' : 'secondary'}
              aria-pressed={section === id}
              onClick={() => openSection(id)}
            >
              {t(key)}
            </Button>
          ))}
        </nav>

        {section === 'library' && (
          <div
            data-testid="flashcards-library-grid"
            className="flex min-w-0 flex-col gap-6 lg:grid lg:grid-cols-12 lg:items-start"
          >
            <div className="min-w-0 lg:col-span-8">
              <DeckList
                decks={state.decks}
                downloadedDecks={state.downloadedDecks}
                nextCursor={state.nextCursor}
                loading={state.loadingDecks}
                loadingMore={state.loadingMoreDecks}
                downloadingDeckId={state.downloadingDeckId}
                lastDownloadedDeckId={state.lastDownloadedDeckId}
                error={state.decksError}
                downloadError={state.downloadError}
                manageError={state.manageError}
                isOffline={state.isOffline}
                frozen={state.frozen}
                onRefresh={() => void state.refreshDecks()}
                onLoadMore={() => void state.loadMoreDecks()}
                onStudy={(deckId) => {
                  state.selectDeck(deckId)
                  setSection('study')
                }}
                onDownload={(deckId) => void state.downloadDeck(deckId)}
                onRemoveDownload={(deckId) => void state.removeDownload(deckId)}
                onCreateDeck={() => {
                  state.startCreateDeck()
                  setSection('editor')
                }}
                onCreateCard={(deckId) => {
                  state.startCreateCard(deckId)
                  setSection('editor')
                }}
                onEditCard={(card) => {
                  state.startEditCard(card)
                  setSection('editor')
                }}
                onRenameDeck={(deckId, title, version) => state.renameDeck(deckId, title, version)}
                onArchiveDeck={(deckId) => state.archiveDeck(deckId)}
              />
            </div>
            <div className="min-w-0 lg:col-span-4">
              <DeckImportExportPanel
                decks={deckOptions}
                isOffline={state.isOffline}
                frozen={state.frozen}
                importError={state.importError}
                onExport={(deckId, format) => state.exportDeck(deckId, format)}
                onImport={(request) => state.importDeck(request)}
              />
            </div>
          </div>
        )}

        {section === 'study' && (
          <div className="mx-auto w-full max-w-4xl min-w-0">
            <ReviewSession
              activeDeckId={state.activeDeckId}
              activeDeck={state.activeDeck}
              dueCards={state.dueCards}
              currentCard={state.currentCard}
              revealed={state.revealed}
              recording={state.recordingReview}
              error={state.reviewError}
              frozen={state.frozen}
              onReveal={state.revealAnswer}
              onAnswer={state.submitReview}
              onDownloadDeck={(deckId) => void state.downloadDeck(deckId)}
              onBackToDecks={() => setSection('library')}
            />
          </div>
        )}

        {section === 'editor' && (
          <div className="mx-auto w-full max-w-3xl min-w-0">
            <CardEditor
              draft={state.editorDraft}
              decks={deckOptions}
              writeStatus={state.editorWriteStatus}
              submitting={state.editorSubmitting}
              error={state.editorError}
              successMessage={state.editorSuccessMessage}
              isOffline={state.isOffline}
              frozen={state.frozen}
              onChange={(patch) => state.updateEditorDraft(patch)}
              onModeCreateDeck={() => state.startCreateDeck()}
              onModeCreateCard={(deckId) => state.startCreateCard(deckId)}
              onSubmit={state.submitEditor}
              onArchiveCard={(cardId, deckId) => state.archiveCard(cardId, deckId)}
            />
          </div>
        )}

        {section === 'suggestions' && (
          <div className="mx-auto w-full max-w-3xl min-w-0">
            <SuggestionEditor
              draft={state.suggestionDraft}
              decks={deckOptions}
              writeStatus={state.suggestionWriteStatus}
              generating={state.generatingSuggestions}
              waiting={state.suggestionWaiting}
              quota={quota}
              resultUnknown={state.suggestionResultUnknown}
              saving={state.savingSuggestions}
              error={state.suggestionError}
              successCount={state.suggestionSuccessCount}
              frozen={state.frozen}
              onChange={(patch) => state.updateSuggestionDraft(patch)}
              onUpdateCandidate={(id, patch) => state.updateCandidate(id, patch)}
              onRemoveCandidate={(id) => state.removeCandidate(id)}
              onGenerate={state.generateSuggestions}
              onCancelWaiting={state.cancelSuggestionWaiting}
              onSaveSelected={state.saveSelectedSuggestions}
            />
          </div>
        )}

        {section === 'quiz' && (
          <div className="min-w-0">
            {/* Sempre montada: uma região que já nasce com texto pode não ser anunciada. */}
            <div role="status" className="text-sm text-text-muted">
              {leavingQuiz?.failed === false && (
                <p className="mb-3">{t('flashcards.page.quiz.leave.saving')}</p>
              )}
            </div>
            {leavingQuiz?.failed === true && (
              <p role="alert" className="mb-3 text-sm text-feedback-danger">
                {t('flashcards.page.quiz.leave.failed')}
              </p>
            )}
            {leavingQuiz !== null && (
              <div className="mb-6 flex flex-wrap gap-3">
                <Button onClick={() => goTo('quiz')}>{t('flashcards.page.quiz.leave.stay')}</Button>
                <Button onClick={() => goTo(leavingQuiz.to)}>
                  {t('flashcards.page.quiz.leave.discard')}
                </Button>
              </div>
            )}
            {requeueBlocked && (
              <p role="alert" className="mb-6 text-sm text-feedback-danger">
                {t('flashcards.page.quiz.requeueBlocked')}
              </p>
            )}
            <QuizPanel
              ref={quizPanel}
              isOffline={state.isOffline}
              readOnly={state.frozen}
              initialSubjectId={initialQuizSubjectId}
              onBeforeRequeue={sendReviewsBeforeRequeue}
              onRequeued={state.applyRequeuedCards}
              onReward={() => onReward?.()}
              // O rascunho do editor fica como está: pode haver um cartão pela metade.
              onCreateCards={() => openSection('editor')}
              onOpenSubjects={() => onOpenSubjects?.()}
              onMoment={handleQuizMoment}
            />
          </div>
        )}
      </div>
    </section>
  )
}
