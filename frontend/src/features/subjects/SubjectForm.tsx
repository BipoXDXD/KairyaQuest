import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { useT } from '../../shared/i18n/useT'
import { Button, Field, Panel } from '../../shared/ui'
import { MAX_SUBJECT_DESCRIPTION_LENGTH, MAX_SUBJECT_TITLE_LENGTH, type SubjectRead } from './types'

export interface SubjectFormProps {
  mode: 'create' | 'edit'
  initialSubject?: SubjectRead
  submitting: boolean
  disabled: boolean
  onSubmit: (values: { title: string; description: string }) => Promise<boolean>
  onCancel?: () => void
}

/**
 * Formulário de criação e edição de matéria com validação local de limites.
 */
export function SubjectForm({
  mode,
  initialSubject,
  submitting,
  disabled,
  onSubmit,
  onCancel,
}: SubjectFormProps) {
  const t = useT()
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const [title, setTitle] = useState(initialSubject?.title ?? '')
  const [description, setDescription] = useState(initialSubject?.description ?? '')
  const [titleError, setTitleError] = useState<string | undefined>(undefined)
  const [descriptionError, setDescriptionError] = useState<string | undefined>(undefined)

  useEffect(() => {
    titleInputRef.current!.focus()
  }, [])

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled) return

    const trimmedTitle = title.trim()
    const trimmedDescription = description.trim()
    let valid = true

    if (trimmedTitle.length === 0) {
      setTitleError(t('subjects.form.titleRequired'))
      valid = false
    } else if (trimmedTitle.length > MAX_SUBJECT_TITLE_LENGTH) {
      setTitleError(t('subjects.form.titleTooLong', { max: MAX_SUBJECT_TITLE_LENGTH }))
      valid = false
    } else {
      setTitleError(undefined)
    }

    if (trimmedDescription.length > MAX_SUBJECT_DESCRIPTION_LENGTH) {
      setDescriptionError(
        t('subjects.form.descriptionTooLong', { max: MAX_SUBJECT_DESCRIPTION_LENGTH }),
      )
      valid = false
    } else {
      setDescriptionError(undefined)
    }

    if (!valid) return

    const ok = await onSubmit({ title: trimmedTitle, description: trimmedDescription })
    if (ok && mode === 'create') {
      setTitle('')
      setDescription('')
    }
  }

  return (
    <Panel elevation="raised" data-testid="subject-form-panel">
      <form
        noValidate
        onSubmit={(event) => void handleSubmit(event)}
        data-testid="subject-form"
        className="flex flex-col gap-4"
      >
        <h2 className="text-xl text-text-primary">
          {mode === 'create' ? t('subjects.form.createTitle') : t('subjects.form.editTitle')}
        </h2>

        <Field
          label={t('subjects.form.titleLabel')}
          help={t('subjects.form.titleHelp')}
          error={titleError}
        >
          {(control) => (
            <input
              {...control}
              ref={titleInputRef}
              type="text"
              value={title}
              disabled={disabled}
              placeholder={t('subjects.form.titlePlaceholder')}
              data-testid="subject-title-input"
              onChange={(event) => setTitle(event.target.value)}
            />
          )}
        </Field>

        <Field
          label={t('subjects.form.descriptionLabel')}
          help={t('subjects.form.descriptionHelp')}
          error={descriptionError}
        >
          {(control) => (
            <textarea
              {...control}
              rows={3}
              value={description}
              disabled={disabled}
              placeholder={t('subjects.form.descriptionPlaceholder')}
              data-testid="subject-description-input"
              onChange={(event) => setDescription(event.target.value)}
            />
          )}
        </Field>

        <div className="flex flex-wrap gap-3">
          <Button
            type="submit"
            variant="primary"
            loading={submitting}
            disabled={disabled}
            data-testid="subject-form-submit"
          >
            {submitting
              ? t('subjects.actions.saving')
              : mode === 'create'
                ? t('subjects.actions.create')
                : t('subjects.actions.save')}
          </Button>
          {onCancel !== undefined && (
            <Button
              variant="secondary"
              disabled={submitting}
              data-testid="subject-form-cancel"
              onClick={onCancel}
            >
              {t('subjects.actions.cancel')}
            </Button>
          )}
        </div>
      </form>
    </Panel>
  )
}
