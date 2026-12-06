import { useImperativeHandle, useState, type Ref } from 'react'
import {
  CardEditor,
  DeckList,
  ReviewSession,
  SuggestionEditor,
  SyncStatus,
  useFlashcards,
  type FlashcardsEditorStatus,
  type FlashcardsStudyStatus,
  type FlashcardsSyncStatus,
} from '../features/flashcards'
import { useT } from '../shared/i18n/useT'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort } from '../shared/types/activity'
import { Button, Panel } from '../shared/ui'
import { FLASHCARDS_HEADING_ID } from './headings'

export type FlashcardsSection = 'library' | 'study' | 'editor' | 'suggestions'

export interface FlashcardsPageProps {
  scope: SessionScope
  activity?: ActivityPort
  initialDeckId?: number | null
  initialSection?: FlashcardsSection
  readOnly?: boolean
  now?: () => string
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

/**
 * Flashcards — biblioteca, edicao manual/assistida e estudo offline no celular.
 */
export function Flashcards({
  scope,
  activity,
  initialDeckId = null,
  initialSection,
  readOnly = false,
  now,
  ref,
}: FlashcardsPageProps) {
  const t = useT()
  const [section, setSection] = useState<FlashcardsSection>(
    initialSection ?? (initialDeckId !== null ? 'study' : 'library'),
  )

  const state = useFlashcards({ scope, activity, initialDeckId, readOnly, now })

  useImperativeHandle(
    ref,
    () => ({
      flush: state.flush,
      hasPendingWrites: state.hasPendingWrites,
      getStatus: () => ({
        study: state.studyStatus,
        sync: state.syncStatus,
        editor: state.editorStatus,
      }),
    }),
    [state.editorStatus, state.flush, state.hasPendingWrites, state.studyStatus, state.syncStatus],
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
    <section data-testid="flashcards" className="flex min-w-0 flex-col gap-6">
      <header>
        <Panel elevation="surface">
          <h1
            id={FLASHCARDS_HEADING_ID}
            tabIndex={-1}
            className="rounded-ui text-2xl text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring lg:text-3xl"
          >
            {t('flashcards.page.title')}
          </h1>
          <p className="mt-2 text-sm text-text-muted">{t('flashcards.page.subtitle')}</p>
        </Panel>
      </header>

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
        onSync={() => void state.syncNow()}
        onDiscardConflict={(opId) => void state.discardConflict(opId)}
      />

      <nav aria-label={t('flashcards.page.tabs.label')} className="flex flex-wrap gap-2">
        {(
          [
            ['library', 'flashcards.page.tabs.library'],
            ['study', 'flashcards.page.tabs.study'],
            ['editor', 'flashcards.page.tabs.editor'],
            ['suggestions', 'flashcards.page.tabs.suggestions'],
          ] as const
        ).map(([id, key]) => (
          <Button
            key={id}
            variant={section === id ? 'primary' : 'secondary'}
            aria-pressed={section === id}
            onClick={() => setSection(id)}
          >
            {t(key)}
          </Button>
        ))}
      </nav>

      {section === 'library' && (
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
        />
      )}

      {section === 'study' && (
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
      )}

      {section === 'editor' && (
        <CardEditor
          draft={state.editorDraft}
          decks={deckOptions}
          writeStatus={state.editorWriteStatus}
          submitting={state.editorSubmitting}
          error={state.editorError}
          successMessage={state.editorSuccessMessage}
          frozen={state.frozen}
          onChange={(patch) => state.updateEditorDraft(patch)}
          onModeCreateDeck={() => state.startCreateDeck()}
          onModeCreateCard={(deckId) => state.startCreateCard(deckId)}
          onSubmit={state.submitEditor}
        />
      )}

      {section === 'suggestions' && (
        <SuggestionEditor
          draft={state.suggestionDraft}
          decks={deckOptions}
          writeStatus={state.suggestionWriteStatus}
          generating={state.generatingSuggestions}
          saving={state.savingSuggestions}
          error={state.suggestionError}
          successCount={state.suggestionSuccessCount}
          frozen={state.frozen}
          onChange={(patch) => state.updateSuggestionDraft(patch)}
          onUpdateCandidate={(id, patch) => state.updateCandidate(id, patch)}
          onRemoveCandidate={(id) => state.removeCandidate(id)}
          onGenerate={state.generateSuggestions}
          onSaveSelected={state.saveSelectedSuggestions}
        />
      )}
    </section>
  )
}
