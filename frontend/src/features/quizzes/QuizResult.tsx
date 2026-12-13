import { useEffect, useId, useRef, useState } from 'react'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { Button } from '../../shared/ui'
import { ActionButton } from './ActionButton'
import { GradedQuestion } from './GradedQuestion'
import { MARK_LABEL, countTexts } from './quizText'
import { StageTitle } from './StageTitle'
import type { QuizCompleted, QuizRequeue } from './types'
import type { UseQuizResult } from './useQuiz'

interface QuizResultProps {
  quiz: QuizCompleted
  session: UseQuizResult
  titleId: string
  blockedBy: string | null
}

export function QuizResult({ quiz, session, titleId, blockedBy }: QuizResultProps) {
  const t = useT()
  const { locale } = useLocale()
  const helpId = useId()
  const listId = useId()
  const [showingAnswers, setShowingAnswers] = useState(false)
  const { action, reward, requeue } = session
  const { wrong } = quiz.counts
  const expired = quiz.items.length === 0
  // Até este aparelho gravar, o botão segue ocupado no lugar dele.
  const bringing = action === 'requeue'
  const canRequeue = wrong > 0 && !expired && (quiz.requeued_at === null || bringing)

  return (
    <div className="flex flex-col gap-6">
      <div>
        <StageTitle id={titleId} focusKey={quiz.id}>
          {t('quiz.result.title')}
        </StageTitle>
        <p className="wrap-anywhere text-text-muted">{quiz.subject_title}</p>
      </div>
      <ul role="list" className="flex flex-col gap-1 font-display text-2xl text-text-primary">
        {countTexts(quiz.counts, t, locale).map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
      {reward !== null && (
        <div className="text-feedback-success motion-safe:animate-reward-in">
          <p className="font-bold">{t('quiz.result.xp', { xp: reward.xp_awarded })}</p>
          {reward.level_after > reward.level_before && (
            <p>{t('quiz.result.levelUp', { level: reward.level_after })}</p>
          )}
        </div>
      )}
      {requeue !== null && !bringing && (
        <RequeueNotice
          requeue={requeue}
          deviceUpdate={session.deviceUpdate}
          onUpdateDevice={session.updateDevice}
        />
      )}
      {requeue === null && quiz.requeued_at !== null && (
        <p className="text-text-primary">{t('quiz.result.alreadyRequeued')}</p>
      )}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-3">
          {canRequeue && (
            <ActionButton
              variant="primary"
              blockedBy={blockedBy}
              aria-describedby={helpId}
              loading={bringing}
              onClick={session.bringBack}
            >
              {t(
                plural(locale, wrong, {
                  one: 'quiz.result.requeue.one',
                  other: 'quiz.result.requeue.other',
                }),
                { count: wrong },
              )}
            </ActionButton>
          )}
          <ActionButton
            variant={canRequeue ? 'secondary' : 'primary'}
            blockedBy={blockedBy}
            loading={action === 'startOver'}
            onClick={session.startOver}
          >
            {t('quiz.result.new')}
          </ActionButton>
        </div>
        {canRequeue && (
          <p id={helpId} className="text-sm text-text-muted">
            {t('quiz.result.requeueHelp')}
          </p>
        )}
      </div>
      {expired ? (
        <p className="text-text-muted">{t('quiz.result.expired')}</p>
      ) : (
        <div>
          <div className="-ml-2">
            <Button
              variant="tertiary"
              aria-expanded={showingAnswers}
              aria-controls={showingAnswers ? listId : undefined}
              onClick={() => setShowingAnswers(!showingAnswers)}
            >
              {t(showingAnswers ? 'quiz.result.hideAnswers' : 'quiz.result.showAnswers')}
            </Button>
          </div>
          {showingAnswers && (
            <ol id={listId} role="list" className="mt-2 flex flex-col">
              {quiz.items.map((item) => (
                <li key={item.position} className="border-t border-border-subtle py-6">
                  <GradedQuestion item={item}>
                    {item.mark !== null && (
                      <p className="font-bold text-text-primary">{t(MARK_LABEL[item.mark])}</p>
                    )}
                  </GradedQuestion>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  )
}

/** Toma o lugar do botão que sumiu, e o foco dele. */
function RequeueNotice({
  requeue: { requeued, skipped },
  deviceUpdate,
  onUpdateDevice,
}: {
  requeue: QuizRequeue
  deviceUpdate: UseQuizResult['deviceUpdate']
  onUpdateDevice: () => void
}) {
  const t = useT()
  const { locale } = useLocale()
  const notice = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    notice.current?.focus()
  }, [])
  // Repetir deu certo: o botão de repetir também some.
  useEffect(() => {
    if (deviceUpdate === 'idle') notice.current?.focus()
  }, [deviceUpdate])

  const parts = [
    t(
      plural(locale, requeued, {
        zero: 'quiz.result.requeued.zero',
        one: 'quiz.result.requeued.one',
        other: 'quiz.result.requeued.other',
      }),
      { count: requeued },
    ),
  ]
  if (requeued > 0 && skipped > 0) {
    parts.push(
      t(
        plural(locale, skipped, {
          one: 'quiz.result.skipped.one',
          other: 'quiz.result.skipped.other',
        }),
        { count: skipped },
      ),
    )
  }
  return (
    <div className="flex flex-col items-start gap-3">
      <p
        ref={notice}
        tabIndex={-1}
        className="text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
      >
        {parts.join(' ')}
      </p>
      {deviceUpdate === 'failed' && (
        <p role="alert" className="text-text-primary">
          {t('quiz.result.deviceFailed')}
        </p>
      )}
      {deviceUpdate !== 'idle' && (
        <Button loading={deviceUpdate === 'saving'} onClick={onUpdateDevice}>
          {t('quiz.result.updateDevice')}
        </Button>
      )}
    </div>
  )
}
