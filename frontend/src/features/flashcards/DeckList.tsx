import { useId, useState } from 'react'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { Badge, Button, EmptyState, Panel, Skeleton, StatusLine } from '../../shared/ui'
import type { StoredDeckRecord } from './codecs'
import { DeckManageControls } from './DeckManageControls'
import { FlashcardPendingReviewsError } from './storage'
import type { CardRead, DeckSummaryRead } from './types'

export interface DeckListProps {
  decks: DeckSummaryRead[]
  downloadedDecks: StoredDeckRecord[]
  nextCursor: string | null
  loading: boolean
  loadingMore: boolean
  downloadingDeckId: number | null
  lastDownloadedDeckId: number | null
  error: unknown
  downloadError: unknown
  manageError?: unknown
  isOffline: boolean
  frozen: boolean
  onRefresh: () => void
  onLoadMore: () => void
  onStudy: (deckId: number) => void
  onDownload: (deckId: number) => void
  onRemoveDownload: (deckId: number) => void
  onCreateDeck: () => void
  onCreateCard: (deckId: number) => void
  onEditCard: (card: CardRead) => void
  onRenameDeck?: (deckId: number, title: string, expectedContentVersion: number) => Promise<boolean>
  onArchiveDeck?: (deckId: number) => Promise<boolean>
}

function downloadErrorKey(error: unknown): MessageKey {
  if (error instanceof FlashcardPendingReviewsError) {
    return 'flashcards.decks.error.pendingReviews'
  }
  return 'flashcards.decks.error.downloadFailed'
}

interface CombinedDeckItem {
  id: number
  title: string
  contentVersion: number
  cardCount: number
  dueCount: number
  stored: StoredDeckRecord | null
}

export function DeckList({
  decks,
  downloadedDecks,
  nextCursor,
  loading,
  loadingMore,
  downloadingDeckId,
  lastDownloadedDeckId,
  error,
  downloadError,
  manageError = null,
  isOffline,
  frozen,
  onRefresh,
  onLoadMore,
  onStudy,
  onDownload,
  onRemoveDownload,
  onCreateDeck,
  onCreateCard,
  onEditCard,
  onRenameDeck,
  onArchiveDeck,
}: DeckListProps) {
  const t = useT()
  const titleId = useId()
  const [managedDeckId, setManagedDeckId] = useState<number | null>(null)

  const storedById = new Map(downloadedDecks.map((item) => [item.authoritative.deck.id, item]))
  const combined: CombinedDeckItem[] = decks.map((deck) => {
    const stored = storedById.get(deck.id) ?? null
    return {
      id: deck.id,
      title: deck.title,
      contentVersion: deck.content_version,
      cardCount: stored !== null ? stored.projected.cards.length : deck.card_count,
      dueCount: deck.due_count,
      stored,
    }
  })

  for (const stored of downloadedDecks) {
    if (!decks.some((d) => d.id === stored.authoritative.deck.id)) {
      combined.push({
        id: stored.authoritative.deck.id,
        title: stored.authoritative.deck.title,
        contentVersion: stored.authoritative.deck.content_version,
        cardCount: stored.projected.cards.length,
        dueCount: stored.projected.cards.length,
        stored,
      })
    }
  }

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="flashcards-deck-list">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id={titleId} className="text-xl text-text-primary">
            {t('flashcards.decks.title')}
          </h2>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={isOffline || loading} onClick={onRefresh}>
              {t('flashcards.decks.refresh')}
            </Button>
            <Button variant="primary" disabled={frozen} onClick={onCreateDeck}>
              {t('flashcards.decks.create')}
            </Button>
          </div>
        </div>

        {error !== null && (
          <p role="alert" className="text-sm text-feedback-danger">
            {t('flashcards.decks.error.loadFailed')}
          </p>
        )}

        {downloadError !== null && (
          <p role="alert" className="text-sm text-feedback-danger">
            {t(downloadErrorKey(downloadError))}
          </p>
        )}

        <StatusLine tone={lastDownloadedDeckId !== null ? 'success' : 'neutral'}>
          {lastDownloadedDeckId !== null ? t('flashcards.decks.downloaded') : ''}
        </StatusLine>

        {loading && combined.length === 0 ? (
          <Skeleton lines={3} label={t('flashcards.page.loading')} />
        ) : combined.length === 0 ? (
          <EmptyState
            art="flashcards"
            headingLevel={3}
            title={t('flashcards.decks.emptyTitle')}
            body={t('flashcards.decks.emptyBody')}
            action={
              <Button variant="primary" disabled={frozen} onClick={onCreateDeck}>
                {t('flashcards.decks.emptyAction')}
              </Button>
            }
          />
        ) : (
          <ul className="flex flex-col gap-4">
            {combined.map((deck) => {
              const isDownloading = downloadingDeckId === deck.id
              const downloaded = deck.stored !== null
              return (
                <li
                  key={deck.id}
                  className="flex flex-col gap-3 rounded-ui border border-border-subtle bg-bg-raised p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-col gap-1">
                      <h3 className="min-w-0 break-words text-lg text-text-primary">
                        {deck.title}
                      </h3>
                      <p className="text-sm text-text-muted">
                        {t('flashcards.decks.counts', {
                          total: deck.cardCount,
                          due: deck.dueCount,
                        })}
                      </p>
                    </div>
                    <Badge tone={downloaded ? 'success' : 'neutral'}>
                      {t(
                        downloaded
                          ? 'flashcards.decks.status.offline'
                          : 'flashcards.decks.status.onlineOnly',
                      )}
                    </Badge>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      aria-label={t('flashcards.decks.studyDeck', { title: deck.title })}
                      onClick={() => onStudy(deck.id)}
                    >
                      {t('flashcards.decks.study')}
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={frozen || isOffline}
                      onClick={() => onCreateCard(deck.id)}
                    >
                      {t('flashcards.decks.newCard')}
                    </Button>
                    <Button
                      variant="secondary"
                      loading={isDownloading}
                      disabled={frozen || isOffline}
                      onClick={() => onDownload(deck.id)}
                    >
                      {t(
                        isDownloading
                          ? 'flashcards.decks.downloading'
                          : downloaded
                            ? 'flashcards.decks.refreshOffline'
                            : 'flashcards.decks.download',
                      )}
                    </Button>
                    {downloaded && (
                      <Button
                        variant="tertiary"
                        disabled={frozen}
                        onClick={() => onRemoveDownload(deck.id)}
                      >
                        {t('flashcards.decks.removeOffline')}
                      </Button>
                    )}
                  </div>

                  {onRenameDeck !== undefined && onArchiveDeck !== undefined && (
                    <DeckManageControls
                      deckId={deck.id}
                      title={deck.title}
                      contentVersion={deck.contentVersion}
                      isOffline={isOffline}
                      frozen={frozen}
                      error={managedDeckId === deck.id ? manageError : null}
                      onRename={(id, nextTitle, version) => {
                        setManagedDeckId(id)
                        return onRenameDeck(id, nextTitle, version)
                      }}
                      onArchive={(id) => {
                        setManagedDeckId(id)
                        return onArchiveDeck(id)
                      }}
                    />
                  )}

                  {deck.stored !== null && deck.stored.projected.cards.length > 0 && (
                    <details className="min-w-0">
                      <summary className="min-h-11 cursor-pointer rounded-ui py-2 text-sm text-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring">
                        {t('flashcards.decks.editCards', {
                          count: deck.stored.projected.cards.length,
                        })}
                      </summary>
                      <ul className="mt-2 flex flex-col gap-2">
                        {deck.stored.projected.cards.map((card) => (
                          <li key={card.id} className="min-w-0">
                            <Button
                              variant="secondary"
                              disabled={frozen}
                              onClick={() => onEditCard(card)}
                            >
                              <span className="min-w-0 break-words text-left">
                                {t('flashcards.decks.editCardAction', { question: card.question })}
                              </span>
                            </Button>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              )
            })}
          </ul>
        )}

        {nextCursor !== null && (
          <div>
            <Button
              variant="secondary"
              loading={loadingMore}
              disabled={isOffline}
              onClick={onLoadMore}
            >
              {t('flashcards.decks.loadMore')}
            </Button>
          </div>
        )}
      </div>
    </Panel>
  )
}
