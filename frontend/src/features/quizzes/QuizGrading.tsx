import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { Button } from '../../shared/ui'
import { ActionButton } from './ActionButton'
import { DiscardQuiz } from './DiscardQuiz'
import { GradedQuestion } from './GradedQuestion'
import { MARKS, MARK_LABEL } from './quizText'
import { SaveNotice } from './SaveNotice'
import { StageTitle } from './StageTitle'
import type { QuizGrading as GradingQuiz, QuizGradedItem, QuizMark } from './types'
import type { UseQuizResult } from './useQuiz'

interface QuizGradingProps {
  quiz: GradingQuiz
  session: UseQuizResult
  titleId: string
  readOnly: boolean
  blockedBy: string | null
}

export function QuizGrading({ quiz, session, titleId, readOnly, blockedBy }: QuizGradingProps) {
  const t = useT()
  const { locale } = useLocale()
  const list = useRef<HTMLOListElement>(null)
  const completeButton = useRef<HTMLButtonElement>(null)
  const [askedToComplete, setAskedToComplete] = useState(false)
  const { action } = session
  const total = quiz.items.length
  const firstMissing = quiz.items.findIndex((item) => item.mark === null)
  const missing = quiz.items.filter((item) => item.mark === null).length

  function complete(): void {
    if (missing === 0) {
      session.complete()
      return
    }
    setAskedToComplete(true)
    list.current?.children[firstMissing].querySelector('input')?.focus()
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <StageTitle id={titleId} focusKey={quiz.id}>
          {t('quiz.grade.title', { count: total - missing, total })}
        </StageTitle>
        <p className="text-text-muted">{t('quiz.grade.intro')}</p>
        <p className="hidden text-sm text-text-muted lg:block">{t('quiz.grade.shortcuts')}</p>
      </div>
      <ol ref={list} role="list" className="flex flex-col">
        {quiz.items.map((item) => (
          <li key={item.position} className="border-t border-border-subtle py-6">
            <GradedQuestion item={item}>
              <MarkChoice
                item={item}
                disabled={readOnly || action !== null}
                onMark={session.setMark}
              />
            </GradedQuestion>
          </li>
        ))}
      </ol>
      <div className="flex flex-col gap-3 border-t border-border-subtle pt-6">
        {askedToComplete && missing > 0 && (
          <p role="alert" className="text-text-primary">
            {t(
              plural(locale, missing, {
                one: 'quiz.grade.missing.one',
                other: 'quiz.grade.missing.other',
              }),
              { count: missing },
            )}
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <ActionButton
            ref={completeButton}
            variant="primary"
            blockedBy={blockedBy}
            loading={action === 'complete'}
            onClick={complete}
          >
            {t('quiz.grade.complete')}
          </ActionButton>
          {missing > 0 && (
            <Button
              disabled={readOnly || action !== null}
              onClick={() => {
                session.markRest()
                // O botão some: o passo seguinte é concluir.
                completeButton.current?.focus()
              }}
            >
              {t('quiz.grade.markRest')}
            </Button>
          )}
        </div>
        <SaveNotice status={session.saveStatus} retryingText="quiz.save.retryingMarks" />
        <div className="-ml-2">
          <DiscardQuiz
            blockedBy={blockedBy}
            loading={action === 'discard'}
            onDiscard={() => session.discard(quiz.id)}
          />
        </div>
      </div>
    </div>
  )
}

interface MarkChoiceProps {
  item: QuizGradedItem
  disabled: boolean
  onMark: (position: number, mark: QuizMark) => void
}

const SHORTCUTS: Readonly<Record<string, QuizMark>> = { 1: 'correct', 2: 'partial', 3: 'wrong' }

function MarkChoice({ item, disabled, onMark }: MarkChoiceProps) {
  const t = useT()
  const name = useId()

  // Só ouve dentro do grupo: digitar 1 em outro campo da página não marca nada.
  function handleKey(event: KeyboardEvent<HTMLFieldSetElement>): void {
    if (event.ctrlKey || event.altKey || event.metaKey) return
    if (!Object.hasOwn(SHORTCUTS, event.key)) return
    event.preventDefault()
    const mark = SHORTCUTS[event.key]
    onMark(item.position, mark)
    event.currentTarget.querySelector<HTMLInputElement>(`input[value="${mark}"]`)?.focus()
  }

  return (
    <fieldset disabled={disabled} onKeyDown={handleKey} className="min-w-0">
      <legend className="sr-only">{t('quiz.grade.mark', { position: item.position })}</legend>
      <div className="flex flex-wrap gap-x-6">
        {MARKS.map((mark) => (
          <label
            key={mark}
            className="flex min-h-11 cursor-pointer items-center gap-2 text-base text-text-primary"
          >
            <input
              type="radio"
              name={name}
              value={mark}
              checked={item.mark === mark}
              onChange={() => onMark(item.position, mark)}
              className="size-6 shrink-0 accent-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            />
            {t(MARK_LABEL[mark])}
          </label>
        ))}
      </div>
    </fieldset>
  )
}
