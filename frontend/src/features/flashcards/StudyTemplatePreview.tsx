import { useId, useState, type FormEvent } from 'react'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { formatCivilDate } from '../../shared/lib/civilDate'
import { Button, Field, Panel } from '../../shared/ui'
import type { StudyTemplateCandidate, StudyTemplatePreviewData } from './studyTemplate'
import {
  studyTemplateWeeks,
  type StudyTemplatePlanningContext,
  type StudyTemplateWeekProposal,
} from './studyTemplateDates'

export interface StudyTemplatePreviewProps {
  preview: StudyTemplatePreviewData
  planning: StudyTemplatePlanningContext
  onSelectCandidates: (candidates: StudyTemplateCandidate[]) => void
  onProposeWeek: (proposal: StudyTemplateWeekProposal) => void
}

/** Uma data ou idioma novos iniciam outro rascunho; rerenders comuns preservam edições. */
export function StudyTemplatePreview(props: StudyTemplatePreviewProps) {
  const { locale } = useLocale()
  return <StudyTemplateEditor key={`${props.preview.startDate}-${locale}`} {...props} />
}

const CARD_FIELDS = [
  { key: 'question', label: 'flashcards.template.preview.question', max: 500, rows: 2 },
  { key: 'answer', label: 'flashcards.template.preview.cardAnswer', max: 4000, rows: 3 },
  { key: 'subject', label: 'flashcards.template.preview.subject', max: 120, rows: 1 },
] as const

function StudyTemplateEditor({
  preview,
  planning,
  onSelectCandidates,
  onProposeWeek,
}: StudyTemplatePreviewProps) {
  const t = useT()
  const { locale } = useLocale()
  const titleId = useId()
  const [cards, setCards] = useState(() =>
    preview.days.flatMap((day) => day.candidates.map((card) => ({ ...card, selected: true }))),
  )
  const [error, setError] = useState(false)
  const [invalidField, setInvalidField] = useState<string | null>(null)
  const weeks = studyTemplateWeeks(preview, planning)

  function updateCard(id: string, patch: Partial<(typeof cards)[number]>) {
    setCards((current) => current.map((card) => (card.id === id ? { ...card, ...patch } : card)))
    setError(false)
    setInvalidField(null)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const selected = cards.filter((card) => card.selected)
    for (const card of selected) {
      const field = CARD_FIELDS.find(
        ({ key, max }) =>
          card[key].trim() === '' || card[key].length > max || card[key].includes('\0'),
      )
      if (field !== undefined) {
        const name = `${field.key}-${card.id}`
        setError(true)
        setInvalidField(name)
        const control = event.currentTarget.elements.namedItem(name) as HTMLTextAreaElement
        control.closest('details')!.open = true
        control.focus()
        return
      }
    }
    if (selected.length === 0) {
      setError(true)
      return
    }
    onSelectCandidates(
      selected.map(({ id, question, answer, subject }) => ({
        id,
        question: question.trim(),
        answer: answer.trim(),
        subject: subject.trim(),
      })),
    )
  }

  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h2 id={titleId} className="text-2xl">
          {t('flashcards.template.preview.title')}
        </h2>
        <p className="text-text-primary">
          {t('flashcards.template.preview.summary', { minutes: preview.totalMinutes })}
        </p>
        <p className="max-w-prose text-text-muted">{t('flashcards.template.preview.notice')}</p>
      </header>
      <div className="flex flex-col gap-3">
        <p className="max-w-prose text-sm text-text-muted">
          {t('flashcards.template.preview.weekNotice')}
        </p>
        {weeks.map((week) => (
          <Panel key={week.weekStart}>
            <div className="flex flex-col items-start gap-2">
              <h3 className="text-xl">
                {t('flashcards.template.preview.week', {
                  date: formatCivilDate(week.weekStart, locale),
                })}
              </h3>
              {week.preservedDays.length > 0 && (
                <p className="text-sm text-text-muted">
                  {t('flashcards.template.preview.protected', { count: week.preservedDays.length })}
                </p>
              )}
              {week.status === 'available' ? (
                <Button onClick={() => onProposeWeek(week)}>
                  {t('flashcards.template.preview.propose', {
                    date: formatCivilDate(week.weekStart, locale),
                  })}
                </Button>
              ) : (
                <p className="max-w-prose text-text-muted">
                  {t(
                    week.status === 'outside_window'
                      ? 'flashcards.template.preview.outside'
                      : 'flashcards.template.preview.preserved',
                  )}
                </p>
              )}
            </div>
          </Panel>
        ))}
      </div>
      <form
        aria-labelledby={titleId}
        noValidate
        onSubmit={submit}
        className="flex min-w-0 flex-col gap-4"
      >
        <ol className="flex min-w-0 flex-col gap-3">
          {preview.days.map((day) => (
            <li key={day.date}>
              <details
                data-testid={`study-template-day-${day.number}`}
                className="min-w-0 rounded-ui border border-border-subtle bg-bg-surface"
              >
                <summary className="min-h-11 cursor-pointer rounded-ui p-4 text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring">
                  <span className="text-sm text-text-muted">
                    {t('flashcards.template.preview.day', {
                      number: day.number,
                      date: formatCivilDate(day.date, locale),
                    })}
                  </span>
                  <span className="block font-bold">{day.subject}</span>
                </summary>
                <div className="flex min-w-0 flex-col gap-6 p-4 pt-0">
                  <p className="max-w-prose">{day.objective}</p>
                  <ol className="grid gap-3 sm:grid-cols-2">
                    {day.blocks.map((block) => (
                      <li key={block.kind} className="border-l-2 border-border-subtle pl-3">
                        <p className="font-bold">
                          {t(`flashcards.template.block.${block.kind}`)} ·{' '}
                          {t('flashcards.template.preview.minutes', { minutes: block.minutes })}
                        </p>
                        <p className="max-w-prose text-sm text-text-muted">{block.instruction}</p>
                      </li>
                    ))}
                  </ol>
                  {day.exercises.map((exercise, index) => (
                    <div key={exercise.id} className="flex min-w-0 flex-col gap-3">
                      <h3 className="text-xl">
                        {t('flashcards.template.preview.exercise', { number: index + 1 })}
                      </h3>
                      <p className="max-w-prose">{exercise.prompt}</p>
                      <pre
                        tabIndex={0}
                        className="max-w-full overflow-x-auto rounded-ui bg-bg-canvas p-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                      >
                        <code>{exercise.code}</code>
                      </pre>
                      <details className="min-w-0">
                        <summary className="min-h-11 cursor-pointer rounded-ui py-3 text-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring">
                          {t('flashcards.template.preview.solution')}
                        </summary>
                        <div className="flex max-w-prose flex-col gap-2 pb-3">
                          <p className="font-bold">
                            {t('flashcards.template.preview.answer', { answer: exercise.answer })}
                          </p>
                          <p>{exercise.explanation}</p>
                          <p className="text-text-muted">{exercise.trace}</p>
                        </div>
                      </details>
                    </div>
                  ))}
                  <h3 className="text-xl">{t('flashcards.template.preview.candidates')}</h3>
                  {cards
                    .filter((card) => day.candidates.some((candidate) => candidate.id === card.id))
                    .map((card, index) => (
                      <fieldset
                        key={card.id}
                        className="flex min-w-0 flex-col gap-4 border-t border-border-subtle pt-4"
                      >
                        <legend className="font-bold">
                          {t('flashcards.template.preview.card', { number: index + 1 })}
                        </legend>
                        <label className="flex min-h-11 cursor-pointer items-center gap-3">
                          <input
                            type="checkbox"
                            name={`selected-${card.id}`}
                            checked={card.selected}
                            onChange={(event) =>
                              updateCard(card.id, { selected: event.target.checked })
                            }
                            className="h-6 w-6 accent-action-primary"
                          />
                          {t('flashcards.template.preview.select', {
                            number: index + 1,
                            day: day.number,
                          })}
                        </label>
                        {CARD_FIELDS.map(({ key, label, max, rows }) => (
                          <Field
                            key={key}
                            label={t(label)}
                            error={
                              invalidField === `${key}-${card.id}`
                                ? t('flashcards.template.preview.selectionError')
                                : undefined
                            }
                          >
                            {(control) => (
                              <textarea
                                {...control}
                                name={`${key}-${card.id}`}
                                value={card[key]}
                                rows={rows}
                                maxLength={max}
                                required={card.selected}
                                onChange={(event) =>
                                  updateCard(card.id, { [key]: event.target.value })
                                }
                              />
                            )}
                          </Field>
                        ))}
                      </fieldset>
                    ))}
                </div>
              </details>
            </li>
          ))}
        </ol>
        {error && (
          <p role="alert" className="max-w-prose text-feedback-danger">
            {t('flashcards.template.preview.selectionError')}
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" variant="primary">
            {t('flashcards.template.preview.useCards')}
          </Button>
        </div>
      </form>
    </section>
  )
}
