import { useId, useState } from 'react'
import { formatDeadline } from '../../shared/lib/deadline'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { Button, EmptyState, Field } from '../../shared/ui'
import { ActionButton } from './ActionButton'
import { DiscardQuiz } from './DiscardQuiz'
import { countTexts } from './quizText'
import type { QuizAction } from './quizSession'
import { MIN_QUIZ_CARDS, sizeChoices } from './sizeChoices'
import type {
  LatestQuiz,
  OpenQuiz,
  QuizCreate,
  QuizOptions,
  QuizQuestionCount,
  QuizSubjectOption,
} from './types'

const RADIO_CLASS =
  'size-6 shrink-0 accent-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring'
const CHOICE_CLASS = 'flex min-h-11 cursor-pointer items-center gap-3 text-base text-text-primary'

interface QuizSetupProps {
  options: QuizOptions
  initialSubjectId: number | null
  action: QuizAction | null
  blockedBy: string | null
  onStart: (body: Omit<QuizCreate, 'operation_id'>) => void
  onOpen: (id: number) => void
  onDiscard: (id: number) => void
  onCreateCards: () => void
  onOpenSubjects: () => void
}

export function QuizSetup(props: QuizSetupProps) {
  const { options } = props
  return (
    <div className="flex max-w-2xl flex-col gap-8">
      {options.open === null ? (
        <SubjectChoice {...props} />
      ) : (
        <OpenQuizNotice {...props} open={options.open} />
      )}
      {options.latest !== null && <LatestResult {...props} latest={options.latest} />}
    </div>
  )
}

/** A matéria pedida; sem ela, a primeira que já dá para praticar. */
function suggestedSubject(
  subjects: QuizSubjectOption[],
  requestedId: number | null,
): QuizSubjectOption | undefined {
  return (
    subjects.find((subject) => subject.id === requestedId) ??
    subjects.find((subject) => subject.available_cards >= MIN_QUIZ_CARDS) ??
    subjects[0]
  )
}

function SubjectChoice(props: QuizSetupProps) {
  const { options, initialSubjectId, onOpenSubjects } = props
  const t = useT()
  const { locale } = useLocale()
  const [chosenId, setChosenId] = useState<number | null>(null)
  const subject = suggestedSubject(options.subjects, chosenId ?? initialSubjectId)

  if (subject === undefined) {
    return (
      <EmptyState
        art="subjects"
        headingLevel={3}
        title={t('quiz.setup.noSubject')}
        body={t('quiz.setup.noSubjectBody')}
        action={
          <Button variant="primary" onClick={onOpenSubjects}>
            {t('quiz.setup.openSubjects')}
          </Button>
        }
      />
    )
  }
  const count = subject.available_cards
  return (
    <div className="flex flex-col gap-6">
      <Field
        label={t('quiz.setup.subject')}
        help={t(
          plural(locale, count, {
            zero: 'quiz.setup.cards.other',
            one: 'quiz.setup.cards.one',
            other: 'quiz.setup.cards.other',
          }),
          { count },
        )}
      >
        {(control) => (
          <select
            {...control}
            value={subject.id}
            onChange={(event) => setChosenId(Number(event.target.value))}
          >
            {options.subjects.map(({ id, title }) => (
              <option key={id} value={id}>
                {title}
              </option>
            ))}
          </select>
        )}
      </Field>
      <SubjectReadiness {...props} subject={subject} />
    </div>
  )
}

function SubjectReadiness({ subject, ...props }: QuizSetupProps & { subject: QuizSubjectOption }) {
  const t = useT()
  const { locale } = useLocale()
  if (!subject.has_deck) {
    return (
      <EmptyState
        art="flashcards"
        headingLevel={3}
        title={t('quiz.setup.noDeck')}
        body={t('quiz.setup.noDeckBody')}
        action={
          <Button variant="primary" onClick={props.onOpenSubjects}>
            {t('quiz.setup.openSubjects')}
          </Button>
        }
      />
    )
  }
  const missing = MIN_QUIZ_CARDS - subject.available_cards
  if (missing > 0) {
    return (
      <EmptyState
        art="flashcards"
        headingLevel={3}
        title={t(
          plural(locale, missing, {
            one: 'quiz.setup.missing.one',
            other: 'quiz.setup.missing.other',
          }),
          { count: missing },
        )}
        body={t('quiz.setup.missingBody', { min: MIN_QUIZ_CARDS })}
        action={
          <Button variant="primary" onClick={props.onCreateCards}>
            {t('quiz.setup.createCards')}
          </Button>
        }
      />
    )
  }
  return <SizeAndTime {...props} subject={subject} />
}

function SizeAndTime({
  subject,
  action,
  blockedBy,
  onStart,
}: QuizSetupProps & { subject: QuizSubjectOption }) {
  const t = useT()
  const { locale } = useLocale()
  const id = useId()
  const [requested, setRequested] = useState<QuizQuestionCount>(10)
  const [timed, setTimed] = useState(false)
  const choices = sizeChoices(subject.available_cards)
  const size = choices.find((choice) => choice.requested === requested) ?? choices[0]

  return (
    <>
      <fieldset className="flex min-w-0 flex-col">
        <legend className="font-body text-base font-bold text-text-primary">
          {t('quiz.setup.size')}
        </legend>
        <div className="flex flex-wrap gap-x-8">
          {choices.map((choice) => (
            <label key={choice.requested} className={CHOICE_CLASS}>
              <input
                type="radio"
                name={`${id}-size`}
                checked={choice === size}
                onChange={() => setRequested(choice.requested)}
                className={RADIO_CLASS}
              />
              {choice.actual === choice.requested && choice.actual !== subject.available_cards
                ? String(choice.actual)
                : t('quiz.setup.all', { count: choice.actual })}
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <label className={CHOICE_CLASS}>
          <input
            type="checkbox"
            checked={timed}
            aria-describedby={`${id}-timed`}
            onChange={(event) => setTimed(event.target.checked)}
            className={RADIO_CLASS}
          />
          {t(
            plural(locale, size.actual, {
              one: 'quiz.setup.timed.one',
              other: 'quiz.setup.timed.other',
            }),
            { count: size.actual },
          )}
        </label>
        <p id={`${id}-timed`} className="text-sm text-text-muted">
          {t('quiz.setup.timedHelp')}
        </p>
      </div>
      <div className="grid sm:flex">
        <ActionButton
          variant="primary"
          blockedBy={blockedBy}
          loading={action === 'start'}
          onClick={() => onStart({ subject_id: subject.id, question_count: size.requested, timed })}
        >
          {t('quiz.setup.start')}
        </ActionButton>
      </div>
    </>
  )
}

function OpenQuizNotice({
  open,
  action,
  blockedBy,
  onOpen,
  onDiscard,
}: QuizSetupProps & { open: OpenQuiz }) {
  const t = useT()
  const { locale } = useLocale()
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="text-lg text-text-primary">{t('quiz.open.title')}</h3>
        <p className="mt-1 wrap-anywhere text-text-primary">
          {t('quiz.open.summary', { subject: open.subject_title, count: open.question_count })}
        </p>
        {open.state === 'grading' ? (
          <p className="text-text-muted">{t('quiz.open.grading')}</p>
        ) : (
          open.deadline_at !== null && (
            <p className="text-text-muted">
              {t('quiz.open.deadline', { time: formatDeadline(open.deadline_at, locale) })}
            </p>
          )
        )}
      </div>
      <div className="flex flex-wrap gap-3">
        <ActionButton
          variant="primary"
          blockedBy={blockedBy}
          loading={action === 'open'}
          onClick={() => onOpen(open.id)}
        >
          {t('quiz.open.continue')}
        </ActionButton>
        <DiscardQuiz
          blockedBy={blockedBy}
          loading={action === 'discard'}
          onDiscard={() => onDiscard(open.id)}
        />
      </div>
    </div>
  )
}

function LatestResult({
  latest,
  action,
  blockedBy,
  onOpen,
}: QuizSetupProps & { latest: LatestQuiz }) {
  const t = useT()
  const { locale } = useLocale()
  return (
    <div className="border-t border-border-subtle pt-4">
      <p className="wrap-anywhere text-text-primary">
        {t('quiz.latest.summary', { subject: latest.subject_title })}
      </p>
      <p className="text-text-muted">{countTexts(latest.counts, t, locale).join(', ')}</p>
      <div className="-ml-2">
        <ActionButton
          variant="tertiary"
          blockedBy={blockedBy}
          loading={action === 'open'}
          onClick={() => onOpen(latest.id)}
        >
          {t('quiz.latest.view')}
        </ActionButton>
      </div>
    </div>
  )
}
