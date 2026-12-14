import { useEffect, useId, useImperativeHandle, useRef, type ReactNode } from 'react'
import { useAudio } from '../../shared/audio/useAudio'
import type { MessageKey } from '../../shared/i18n/catalog'
import { FailureMessage } from '../../shared/i18n/FailureMessage'
import { useT } from '../../shared/i18n/useT'
import { Button, Panel, Skeleton } from '../../shared/ui'
import { ActionButton } from './ActionButton'
import { QuizAnswering } from './QuizAnswering'
import { QuizGrading } from './QuizGrading'
import { QuizResult } from './QuizResult'
import type { QuizSessionState } from './quizSession'
import { QuizSetup } from './QuizSetup'
import { StageTitle } from './StageTitle'
import type { Quiz, QuizMoment, QuizPanelProps } from './types'
import { useQuiz } from './useQuiz'

interface QuizMomentTracker {
  quizId: number
  state: Quiz['state']
  emitted: Set<QuizMoment>
}

function nextQuizMoment(
  quiz: Quiz,
  prevState: Quiz['state'] | null,
  emitted: ReadonlySet<QuizMoment>,
  timeUp: QuizSessionState['timeUp'],
  requeue: QuizSessionState['requeue'],
): QuizMoment | null {
  if (quiz.state === 'answering') {
    return emitted.has('quizStart') ? null : 'quizStart'
  }
  if (quiz.state === 'grading') {
    if (emitted.has('quizTimeUp') || emitted.has('quizGrading')) return null
    return timeUp !== 'none' ? 'quizTimeUp' : 'quizGrading'
  }
  if (requeue !== null && requeue.requeued > 0) {
    return emitted.has('quizRequeued') ? null : 'quizRequeued'
  }
  if (prevState !== null && prevState !== 'completed') {
    return 'quizDone'
  }
  return null
}

const TIME_UP_TEXT = {
  all_saved: 'quiz.timeUp.allSaved',
  last_part_lost: 'quiz.timeUp.lastPartLost',
} as const

/** Por que a tela mudou sem a pessoa pedir. */
function stageNotice({ expiring, timeUp, movedOn }: QuizSessionState): MessageKey | null {
  if (expiring) return 'quiz.clock.delivering'
  if (timeUp !== 'none') return TIME_UP_TEXT[timeUp]
  return movedOn ? 'quiz.movedOn' : null
}

/** A aba Simulado: montar, responder, corrigir e ver o resultado. */
export function QuizPanel({
  isOffline,
  readOnly,
  initialSubjectId,
  onBeforeRequeue,
  onRequeued,
  onReward,
  onCreateCards,
  onOpenSubjects,
  onMoment,
  ref,
}: QuizPanelProps) {
  const t = useT()
  const { playSfx, stopVoice } = useAudio()
  const titleId = useId()
  const blockedId = useId()
  const session = useQuiz({ isOffline, readOnly, onBeforeRequeue, onRequeued, onReward })
  const { view, timeUp, requeue, reward, failure, flush, hasPendingWrites } = session
  const trackerRef = useRef<QuizMomentTracker | null>(null)
  const startVoiceActiveRef = useRef(false)

  useImperativeHandle(ref, () => ({ flush, hasPendingWrites }), [flush, hasPendingWrites])

  useEffect(() => {
    if (timeUp !== 'none') playSfx('focus_chime')
  }, [timeUp, playSfx])
  useEffect(() => {
    if (reward !== null) playSfx(reward.level_after > reward.level_before ? 'level_up' : 'xp_tick')
  }, [reward, playSfx])

  useEffect(() => {
    if (view.kind !== 'quiz') {
      trackerRef.current = null
      startVoiceActiveRef.current = false
      return
    }

    const { quiz } = view
    const existing = trackerRef.current
    let prevState: Quiz['state'] | null = null
    let tracker: QuizMomentTracker
    if (existing?.quizId === quiz.id) {
      prevState = existing.state
      existing.state = quiz.state
      tracker = existing
    } else {
      tracker = { quizId: quiz.id, state: quiz.state, emitted: new Set() }
      trackerRef.current = tracker
    }

    if (quiz.state !== 'answering') {
      startVoiceActiveRef.current = false
    }

    const moment = nextQuizMoment(quiz, prevState, tracker.emitted, timeUp, requeue)
    if (moment !== null) {
      tracker.emitted.add(moment)
      if (moment === 'quizStart') startVoiceActiveRef.current = true
      onMoment?.(moment)
    }
  }, [view, timeUp, requeue, onMoment])

  const handleTyping = () => {
    if (!startVoiceActiveRef.current) return
    startVoiceActiveRef.current = false
    stopVoice()
  }

  const blocked: MessageKey | null = isOffline ? 'quiz.offline' : readOnly ? 'quiz.readOnly' : null
  const blockedBy = blocked === null ? null : blockedId
  const notice = stageNotice(session)

  function intro(focusKey: number | null, children: ReactNode) {
    return (
      <div className="flex flex-col gap-6">
        <div>
          <StageTitle id={titleId} focusKey={focusKey}>
            {t('quiz.title')}
          </StageTitle>
          <p className="mt-1 max-w-prose text-text-muted">{t('quiz.intro')}</p>
        </div>
        {children}
      </div>
    )
  }

  function stage() {
    if (view.kind === 'quiz') {
      const { quiz } = view
      const common = { session, titleId, blockedBy }
      if (quiz.state === 'answering')
        return <QuizAnswering {...common} quiz={quiz} readOnly={readOnly} onTyping={handleTyping} />
      if (quiz.state === 'grading')
        return <QuizGrading {...common} quiz={quiz} readOnly={readOnly} />
      return <QuizResult {...common} quiz={quiz} />
    }
    if (view.kind === 'setup') {
      return intro(
        view.arrivals === 0 ? null : view.arrivals,
        <QuizSetup
          options={view.options}
          initialSubjectId={initialSubjectId}
          action={session.action}
          blockedBy={blockedBy}
          onStart={session.start}
          onOpen={session.open}
          onDiscard={session.discard}
          onCreateCards={onCreateCards}
          onOpenSubjects={onOpenSubjects}
        />,
      )
    }
    if (isOffline) {
      return intro(
        null,
        <div className="grid sm:flex">
          <ActionButton variant="primary" blockedBy={blockedId}>
            {t('quiz.setup.start')}
          </ActionButton>
        </div>,
      )
    }
    if (view.kind === 'failed') {
      return intro(
        null,
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-text-primary">
            <FailureMessage failure={view.failure} />
          </p>
          <Button variant="primary" onClick={session.reload}>
            {t('quiz.retry')}
          </Button>
        </div>,
      )
    }
    return intro(null, <Skeleton label={t('quiz.loading')} />)
  }

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="quiz-panel">
      {/* Sempre montada: uma região que já nasce com texto não é anunciada. */}
      <div role="status" className="text-text-primary">
        {notice !== null && <p className="mb-4">{t(notice)}</p>}
        {blocked !== null && (
          <p id={blockedId} className="mb-4">
            {t(blocked)}
          </p>
        )}
      </div>
      {stage()}
      {failure !== null && (
        <p role="alert" className="mt-4 text-sm text-feedback-danger">
          <FailureMessage failure={failure} />
        </p>
      )}
    </Panel>
  )
}
