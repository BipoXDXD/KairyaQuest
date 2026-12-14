import { useId, useState } from 'react'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { Button, ConfirmDialog, Field, ProgressBar } from '../../shared/ui'
import { ActionButton } from './ActionButton'
import { DiscardQuiz } from './DiscardQuiz'
import { PLAIN_TEXT } from './GradedQuestion'
import { QuizClock } from './QuizClock'
import { isBlank } from './quizText'
import { SaveNotice } from './SaveNotice'
import { StageTitle } from './StageTitle'
import type { QuizAnswering as AnsweringQuiz, QuizAnsweringItem } from './types'
import type { UseQuizResult } from './useQuiz'

/** O mesmo limite de `quizzes/domain.py`. */
const RESPONSE_MAX = 2000

interface QuizAnsweringProps {
  quiz: AnsweringQuiz
  session: UseQuizResult
  titleId: string
  readOnly: boolean
  blockedBy: string | null
  onTyping: () => void
}

export function QuizAnswering({
  quiz,
  session,
  titleId,
  readOnly,
  blockedBy,
  onTyping,
}: QuizAnsweringProps) {
  const t = useT()
  const { locale } = useLocale()
  const questionId = useId()
  const [confirming, setConfirming] = useState(false)
  const { position, action } = session
  const total = quiz.items.length
  const item = quiz.items[position - 1]
  const blanks = quiz.items.filter(({ response }) => isBlank(response)).length
  const isLast = position === total

  return (
    // Celular: tempo, pergunta, ações. Desktop: tempo e ações na lateral. As linhas
    // vão em `style` porque a escala não tem classe para "a segunda ocupa o resto".
    <div className="grid gap-6 lg:grid-cols-12" style={{ gridTemplateRows: 'auto 1fr' }}>
      {quiz.deadline_at !== null && (
        <div className="lg:col-span-4 lg:col-start-9 lg:row-start-1">
          <QuizClock
            deadlineAt={quiz.deadline_at}
            serverNow={quiz.server_now}
            onExpire={session.expire}
          />
        </div>
      )}
      <div className="flex min-w-0 max-w-3xl flex-col gap-6 lg:col-span-8 lg:col-start-1 lg:row-span-2 lg:row-start-1">
        <div className="flex flex-col gap-2">
          <StageTitle id={titleId} focusKey={position}>
            {t('quiz.answer.title', { position, total })}
          </StageTitle>
          <ProgressBar
            value={total - blanks}
            max={total}
            label={t('quiz.answer.progress')}
            valueText={t('quiz.answer.progressValue', { count: total - blanks, total })}
          />
        </div>
        <p id={questionId} className={`font-display text-2xl text-text-primary ${PLAIN_TEXT}`}>
          {item.question}
        </p>
        <div className="flex flex-col gap-2">
          <Field label={t('quiz.answer.field')}>
            {(control) => (
              <textarea
                {...control}
                key={position}
                aria-describedby={questionId}
                rows={6}
                maxLength={RESPONSE_MAX}
                value={item.response ?? ''}
                readOnly={readOnly || action !== null}
                onChange={(event) => {
                  onTyping()
                  session.setResponse(event.target.value)
                }}
              />
            )}
          </Field>
          <SaveNotice status={session.saveStatus} retryingText="quiz.save.retrying" />
        </div>
        <div className="flex gap-3">
          {position > 1 && (
            <Button onClick={() => session.goTo(position - 1)}>{t('quiz.answer.previous')}</Button>
          )}
          {!isLast && (
            <div className="ml-auto">
              <Button variant="primary" onClick={() => session.goTo(position + 1)}>
                {t('quiz.answer.next')}
              </Button>
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-4 lg:col-span-4 lg:col-start-9">
        <QuestionNumbers items={quiz.items} position={position} onGoTo={session.goTo} />
        <div className="flex flex-col items-start gap-2">
          <ActionButton
            variant={isLast ? 'primary' : 'secondary'}
            blockedBy={blockedBy}
            loading={action === 'finish'}
            onClick={() => (blanks > 0 ? setConfirming(true) : session.finish())}
          >
            {t('quiz.answer.finish')}
          </ActionButton>
          <div className="-ml-2">
            <DiscardQuiz
              blockedBy={blockedBy}
              loading={action === 'discard'}
              onDiscard={() => session.discard(quiz.id)}
            />
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={confirming}
        title={t('quiz.finish.title')}
        body={t(
          plural(locale, blanks, { one: 'quiz.finish.body.one', other: 'quiz.finish.body.other' }),
          { count: blanks },
        )}
        confirmLabel={t('quiz.answer.finish')}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false)
          session.finish()
        }}
      />
    </div>
  )
}

interface QuestionNumbersProps {
  items: QuizAnsweringItem[]
  position: number
  onGoTo: (position: number) => void
}

/** No celular, fechados até a pessoa pedir; no desktop, sempre à vista. */
function QuestionNumbers({ items, position, onGoTo }: QuestionNumbersProps) {
  const t = useT()
  const listId = useId()
  const [open, setOpen] = useState(false)
  return (
    <div>
      <div className="-ml-2 lg:hidden">
        <Button
          variant="tertiary"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(!open)}
        >
          {t(open ? 'quiz.answer.hideQuestions' : 'quiz.answer.showQuestions')}
        </Button>
      </div>
      <nav
        id={listId}
        aria-label={t('quiz.answer.questions')}
        className={open ? undefined : 'hidden lg:block'}
      >
        <ol role="list" className="flex flex-wrap gap-2">
          {items.map((item) => {
            const isCurrent = item.position === position
            const answered = !isBlank(item.response)
            return (
              <li key={item.position}>
                <button
                  type="button"
                  aria-current={isCurrent ? 'step' : undefined}
                  aria-label={t(answered ? 'quiz.answer.goToAnswered' : 'quiz.answer.goTo', {
                    position: item.position,
                  })}
                  onClick={() => onGoTo(item.position)}
                  className={`flex size-11 flex-col items-center justify-center rounded-ui border text-base tabular-nums hover:border-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ${
                    isCurrent
                      ? 'border-text-primary bg-bg-raised font-bold text-text-primary'
                      : 'border-border-strong text-text-primary'
                  }`}
                >
                  {item.position}
                  {/* O traço marca a respondida; o nome do botão diz o mesmo em texto. */}
                  <span
                    aria-hidden="true"
                    className={`h-1 w-4 rounded-pill ${answered ? 'bg-text-primary' : ''}`}
                  />
                </button>
              </li>
            )
          })}
        </ol>
      </nav>
    </div>
  )
}
