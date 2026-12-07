import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useAudio } from '../../shared/audio/useAudio'
import { useWakeLock } from '../../shared/hooks/useWakeLock'
import { useT } from '../../shared/i18n/useT'
import { Badge, Button, EmptyState, Panel, ProgressBar, StatusLine } from '../../shared/ui'
import { useKairya } from '../kairya'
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

type ShortcutAction = 'reveal' | 'again' | 'remembered'

function reviewShortcutAction(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'repeat'>,
  revealed: boolean,
): ShortcutAction | null {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return null
  if (!revealed && event.key === ' ') return 'reveal'
  if (revealed && (event.key === '1' || event.key === '2')) return 'again'
  if (revealed && (event.key === '3' || event.key === '4')) return 'remembered'
  return null
}

function shouldIgnoreShortcutTarget(target: EventTarget | null, action: ShortcutAction): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return action === 'reveal' && (tag === 'BUTTON' || tag === 'A')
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
  const { playSfx } = useAudio()
  const { dispatch } = useKairya()

  const [savedNotice, setSavedNotice] = useState(false)
  const [sessionDeckId, setSessionDeckId] = useState<number | null>(activeDeckId)
  const [reviewedCount, setReviewedCount] = useState(0)
  const celebratedRef = useRef(false)

  useWakeLock(currentCard !== null && !frozen)

  if (sessionDeckId !== activeDeckId) {
    setSessionDeckId(activeDeckId)
    setReviewedCount(0)
    setSavedNotice(false)
  }

  const handleReveal = useCallback(() => {
    playSfx('card_flip')
    setSavedNotice(false)
    onReveal()
  }, [onReveal, playSfx])

  const handleAnswer = useCallback(
    async (result: ReviewResult) => {
      setSavedNotice(false)
      const ok = await onAnswer(result)
      if (ok) {
        setSavedNotice(true)
        setReviewedCount((count) => count + 1)
      }
    },
    [onAnswer],
  )

  useEffect(() => {
    if (
      activeDeck !== null &&
      currentCard === null &&
      reviewedCount > 0 &&
      !celebratedRef.current
    ) {
      celebratedRef.current = true
      playSfx('focus_chime')
      dispatch({ type: 'say', topic: 'flashcardsDone' })
    } else if (currentCard !== null) {
      celebratedRef.current = false
    }
  }, [activeDeck, currentCard, dispatch, playSfx, reviewedCount])

  useEffect(() => {
    if (currentCard === null || frozen || recording) return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      const action = reviewShortcutAction(event, revealed)
      if (action === null || shouldIgnoreShortcutTarget(event.target, action)) return
      if (action === 'reveal') {
        event.preventDefault()
        handleReveal()
      } else {
        void handleAnswer(action)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [currentCard, frozen, handleAnswer, handleReveal, recording, revealed])

  const totalInSession = dueCards.length + reviewedCount

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="flashcards-review-session">
      <div className="flex flex-col gap-6">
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

        {activeDeck !== null && currentCard !== null && (
          <ProgressBar
            value={reviewedCount}
            max={totalInSession}
            label={t('flashcards.study.progressLabel')}
            valueText={t('flashcards.study.progressValue', {
              done: reviewedCount,
              total: totalInSession,
            })}
            data-testid="flashcards-progress"
          />
        )}

        {activeDeckId === null ? (
          <div className="py-4">
            <EmptyState
              art="flashcards"
              headingLevel={3}
              title={t('flashcards.study.noDeckTitle')}
              body={t('flashcards.study.noDeck')}
              action={
                <Button variant="secondary" onClick={onBackToDecks}>
                  {t('flashcards.page.tabs.library')}
                </Button>
              }
            />
          </div>
        ) : activeDeck === null ? (
          <div className="py-4">
            <EmptyState
              art="flashcards"
              headingLevel={3}
              title={t('flashcards.study.needDownloadTitle')}
              body={t('flashcards.study.needDownload')}
              action={
                <Button
                  variant="primary"
                  disabled={frozen}
                  onClick={() => onDownloadDeck(activeDeckId)}
                >
                  {t('flashcards.study.downloadNow')}
                </Button>
              }
            />
          </div>
        ) : currentCard === null ? (
          <div className="flex flex-col items-center gap-4 py-4">
            {reviewedCount > 0 && (
              <Badge tone="success" data-testid="flashcards-session-complete">
                {t('flashcards.study.sessionCompleted', { count: reviewedCount })}
              </Badge>
            )}
            <EmptyState
              art="flashcards"
              headingLevel={3}
              title={t('flashcards.study.allDoneTitle')}
              body={t('flashcards.study.allDoneBody')}
              action={
                <Button variant="secondary" onClick={onBackToDecks}>
                  {t('flashcards.page.tabs.library')}
                </Button>
              }
            />
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
            <Panel elevation="raised" glow={revealed}>
              <div className="flex flex-col gap-4 p-2 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge tone="action">{currentCard.subject}</Badge>
                  <span className="text-sm text-text-muted">
                    {t('flashcards.study.step', { step: currentCard.step })}
                  </span>
                </div>

                <div className="flex flex-col gap-2 py-2">
                  <h3 className="text-lg text-text-muted">{t('flashcards.study.question')}</h3>
                  <p className="max-w-prose text-xl font-bold text-text-primary">
                    {currentCard.question}
                  </p>
                </div>

                {revealed && (
                  <div className="flex flex-col gap-2 border-t border-border-subtle pt-4 motion-safe:animate-reward-in">
                    <h3 className="text-lg text-text-muted">{t('flashcards.study.answer')}</h3>
                    <p className="max-w-prose text-base text-text-primary">{currentCard.answer}</p>
                  </div>
                )}
              </div>
            </Panel>

            <div
              data-testid="flashcards-action-bar"
              className="flex flex-wrap items-center justify-center gap-3 rounded-ui border border-border-strong bg-bg-raised p-3 lg:sticky lg:bottom-2 lg:z-10"
            >
              <Button
                variant="secondary"
                aria-expanded={revealed}
                aria-keyshortcuts="Space"
                disabled={revealed}
                onClick={handleReveal}
              >
                {t('flashcards.study.reveal')}
              </Button>
              <Button
                variant="secondary"
                aria-label={t('flashcards.study.again')}
                aria-keyshortcuts="1 2"
                loading={recording}
                disabled={!revealed || frozen}
                onClick={() => void handleAnswer('again')}
              >
                {t('flashcards.study.again')}
                <span
                  aria-hidden="true"
                  className="rounded-ui border border-border-strong px-2 text-xs"
                >
                  1–2
                </span>
              </Button>
              <Button
                variant="primary"
                aria-label={t('flashcards.study.remembered')}
                aria-keyshortcuts="3 4"
                loading={recording}
                disabled={!revealed || frozen}
                onClick={() => void handleAnswer('remembered')}
              >
                {t('flashcards.study.remembered')}
                <span aria-hidden="true" className="rounded-ui border border-current px-2 text-xs">
                  3–4
                </span>
              </Button>
            </div>

            <p
              data-testid="flashcards-shortcuts-hint"
              className="text-center text-sm text-text-muted"
            >
              {t('flashcards.study.shortcutsHint')}
            </p>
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
