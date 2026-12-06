import { useId, useState } from 'react'
import { useT } from '../../shared/i18n/useT'
import { Badge, Button, Panel, StatusLine } from '../../shared/ui'
import type { StoredDeckRecord } from './codecs'
import type { CardRead, ReviewResult } from './types'

export interface ReviewSessionProps {
  activeDeckId: number | null
  activeDeck: StoredDeckRecord | null
  dueCards: CardRead[]
  currentCard: CardRead | null
  revealed: boolean
  recording: boolean
  error: unknown
  frozen: boolean
  onReveal: () => void
  onAnswer: (result: ReviewResult) => Promise<boolean> | boolean
  onDownloadDeck: (deckId: number) => void
  onBackToDecks: () => void
}

export function ReviewSession({
  activeDeckId,
  activeDeck,
  dueCards,
  currentCard,
  revealed,
  recording,
  error,
  frozen,
  onReveal,
  onAnswer,
  onDownloadDeck,
  onBackToDecks,
}: ReviewSessionProps) {
  const t = useT()
  const titleId = useId()
  const [savedNotice, setSavedNotice] = useState(false)

  async function handleAnswer(result: ReviewResult) {
    setSavedNotice(false)
    const ok = await onAnswer(result)
    if (ok) {
      setSavedNotice(true)
    }
  }

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="flashcards-review-session">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id={titleId} className="text-xl text-text-primary">
            {t('flashcards.study.title')}
          </h2>
          {activeDeck !== null && (
            <Badge tone="neutral">
              {t('flashcards.study.remaining', { count: dueCards.length })}
            </Badge>
          )}
        </div>

        {activeDeckId === null ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-text-muted">{t('flashcards.study.noDeck')}</p>
            <Button variant="secondary" onClick={onBackToDecks}>
              {t('flashcards.page.tabs.library')}
            </Button>
          </div>
        ) : activeDeck === null ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-text-muted">{t('flashcards.study.needDownload')}</p>
            <Button
              variant="primary"
              disabled={frozen}
              onClick={() => onDownloadDeck(activeDeckId)}
            >
              {t('flashcards.study.downloadNow')}
            </Button>
          </div>
        ) : currentCard === null ? (
          <div className="flex flex-col items-start gap-3">
            <h3 className="text-lg text-text-primary">{t('flashcards.study.allDoneTitle')}</h3>
            <p className="max-w-prose text-text-muted">{t('flashcards.study.allDoneBody')}</p>
            <Button variant="secondary" onClick={onBackToDecks}>
              {t('flashcards.page.tabs.library')}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <Panel elevation="raised" glow={revealed}>
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge tone="action">{currentCard.subject}</Badge>
                  <span className="text-sm text-text-muted">
                    {t('flashcards.study.step', { step: currentCard.step })}
                  </span>
                </div>

                <div className="flex flex-col gap-2">
                  <h3 className="text-lg text-text-muted">{t('flashcards.study.question')}</h3>
                  <p className="max-w-prose text-lg text-text-primary">{currentCard.question}</p>
                </div>

                {revealed && (
                  <div className="flex flex-col gap-2 border-t border-border-subtle pt-4">
                    <h3 className="text-lg text-text-muted">{t('flashcards.study.answer')}</h3>
                    <p className="max-w-prose text-base text-text-primary">{currentCard.answer}</p>
                  </div>
                )}
              </div>
            </Panel>

            <div className="flex flex-wrap gap-3">
              <Button
                variant="secondary"
                aria-expanded={revealed}
                disabled={revealed}
                onClick={() => {
                  setSavedNotice(false)
                  onReveal()
                }}
              >
                {t('flashcards.study.reveal')}
              </Button>
              <Button
                variant="secondary"
                loading={recording}
                disabled={!revealed || frozen}
                onClick={() => void handleAnswer('again')}
              >
                {t('flashcards.study.again')}
              </Button>
              <Button
                variant="primary"
                loading={recording}
                disabled={!revealed || frozen}
                onClick={() => void handleAnswer('remembered')}
              >
                {t('flashcards.study.remembered')}
              </Button>
            </div>
          </div>
        )}

        {error !== null && (
          <p role="alert" className="text-sm text-feedback-danger">
            {t('flashcards.study.error.failed')}
          </p>
        )}

        <StatusLine tone={savedNotice ? 'success' : 'neutral'}>
          {savedNotice ? t('flashcards.study.savedLocal') : ''}
        </StatusLine>
      </div>
    </Panel>
  )
}
