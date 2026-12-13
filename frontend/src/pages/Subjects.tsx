import { useState, type ReactElement } from 'react'
import { useKairya } from '../features/kairya'
import { SubjectForm, SubjectTree, useSubjects, type SubjectRead } from '../features/subjects'
import { useAudio } from '../shared/audio/useAudio'
import { LoadFailureMessage } from '../shared/i18n/LoadFailureMessage'
import { useLocale } from '../shared/i18n/useLocale'
import { useT } from '../shared/i18n/useT'
import { formatSnapshotTime } from '../shared/storage/snapshotCache'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort } from '../shared/types/activity'
import { ART, Button, Panel, Skeleton, StatusLine } from '../shared/ui'
import { AreaHero } from './AreaHero'
import { SUBJECTS_HEADING_ID } from './headings'

export interface SubjectsPageProps {
  scope?: SessionScope
  activity?: ActivityPort
  readOnly?: boolean
  onStartQuiz?: (subjectId: number) => void
}

/**
 * Área de Matérias e árvore de habilidades DAG (Frente 1 da Fase 4).
 */
export function Subjects({
  scope,
  activity,
  readOnly = false,
  onStartQuiz,
}: SubjectsPageProps = {}): ReactElement {
  const t = useT()
  const { locale } = useLocale()
  const { playSfx } = useAudio()
  const { dispatch } = useKairya()
  const subjects = useSubjects({ scope, activity, readOnly })
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<SubjectRead | null>(null)

  const formDisabled = subjects.mutationsDisabled

  function openCreate() {
    subjects.clearMutationError()
    setEditing(null)
    setCreating(true)
  }

  function openEdit(subject: SubjectRead) {
    subjects.clearMutationError()
    setCreating(false)
    setEditing(subject)
  }

  function renderContent(): ReactElement {
    switch (subjects.state.status) {
      case 'loading':
        return (
          <div data-testid="subjects-loading">
            <Skeleton lines={3} label={t('subjects.loading')} />
          </div>
        )

      case 'error':
        return (
          <div role="alert" data-testid="subjects-error">
            <Panel elevation="raised">
              <div className="flex flex-col items-start gap-3 text-sm">
                <div>
                  <p className="font-bold text-feedback-danger">{t('subjects.error.loadTitle')}</p>
                  <p className="mt-1">
                    <LoadFailureMessage
                      failure={subjects.state.failure}
                      unexpected="subjects.error.unexpectedLoad"
                    />
                  </p>
                </div>
                <Button data-testid="subjects-retry" onClick={() => void subjects.refresh()}>
                  {t('subjects.actions.retry')}
                </Button>
              </div>
            </Panel>
          </div>
        )

      case 'empty':
        return (
          <Panel elevation="surface">
            <div
              data-testid="subjects-empty"
              className="flex flex-col items-center gap-4 text-center"
            >
              <img
                src={ART.empty.subjects}
                alt={t('subjects.empty.artAlt')}
                width={160}
                height={160}
                loading="lazy"
                className="size-40 rounded-ui border border-border-subtle object-cover"
              />
              <h2 className="text-xl text-text-primary">{t('subjects.empty.title')}</h2>
              <p className="max-w-prose text-text-muted">{t('subjects.empty.body')}</p>
              <div>
                <Button
                  variant="primary"
                  disabled={formDisabled}
                  data-testid="subjects-empty-cta"
                  onClick={openCreate}
                >
                  {t('subjects.empty.cta')}
                </Button>
              </div>
            </div>
          </Panel>
        )

      case 'loaded':
        return (
          <SubjectTree
            subjects={subjects.state.subjects}
            missions={subjects.missions}
            decks={subjects.decks}
            disabled={formDisabled}
            onEdit={openEdit}
            onArchive={subjects.archiveSubject}
            onSetMastery={async (subjectId, masteryState) => {
              const ok = await subjects.setMasteryState(subjectId, masteryState)
              if (ok && masteryState === 'mastered') {
                playSfx('subject_unlock')
                dispatch({ type: 'say', topic: 'subjectMastered' })
              }
              return ok
            }}
            onSetPrerequisites={subjects.setPrerequisites}
            onAddLink={subjects.addLink}
            onRemoveLink={subjects.removeLink}
            onStartQuiz={onStartQuiz}
          />
        )
    }
  }

  return (
    <section data-testid="subjects-page" className="min-w-0">
      <AreaHero
        scene="subjects"
        headingId={SUBJECTS_HEADING_ID}
        title={t('subjects.page.title')}
        note={t('subjects.page.subtitle')}
      />

      <div className="flex min-w-0 flex-col gap-6">
        <div className="flex flex-wrap items-center justify-end gap-3">
          <Button
            variant="secondary"
            data-testid="subjects-refresh"
            onClick={() => void subjects.refresh()}
          >
            {t('subjects.actions.refresh')}
          </Button>
          <Button
            variant={subjects.state.status === 'loaded' ? 'primary' : 'secondary'}
            disabled={formDisabled}
            data-testid="subjects-new-button"
            onClick={openCreate}
          >
            {t('subjects.actions.add')}
          </Button>
        </div>

        {subjects.snapshotSyncedAt !== null && (
          <StatusLine tone="neutral" data-testid="offline-snapshot-badge">
            {t('shell.offlineSnapshot.badge', {
              time: formatSnapshotTime(subjects.snapshotSyncedAt, locale),
            })}
          </StatusLine>
        )}

        {subjects.isOffline && (
          <StatusLine tone="neutral" data-testid="subjects-offline-banner">
            {t('subjects.status.offline')}
          </StatusLine>
        )}

        {!subjects.isOffline && subjects.frozen && (
          <StatusLine tone="neutral" data-testid="subjects-readonly-banner">
            {t('subjects.status.readOnly')}
          </StatusLine>
        )}

        {subjects.mutationErrorKey !== null && (
          <p
            role="alert"
            data-testid="subjects-mutation-error"
            className="mb-4 rounded-ui border border-feedback-danger bg-bg-surface px-4 py-3 text-sm text-feedback-danger"
          >
            {t(subjects.mutationErrorKey)}
          </p>
        )}

        {creating && (
          <SubjectForm
            mode="create"
            submitting={subjects.mutating}
            disabled={formDisabled}
            onCancel={() => setCreating(false)}
            onSubmit={async (values) => {
              const ok = await subjects.createSubject(values)
              if (ok) {
                setCreating(false)
                playSfx('subject_unlock')
                dispatch({ type: 'say', topic: 'subjectUnlocked' })
              }
              return ok
            }}
          />
        )}

        {editing !== null && (
          <SubjectForm
            key={editing.id}
            mode="edit"
            initialSubject={editing}
            submitting={subjects.mutating}
            disabled={formDisabled}
            onCancel={() => setEditing(null)}
            onSubmit={async (values) => {
              const ok = await subjects.updateSubject(editing.id, values)
              if (ok) setEditing(null)
              return ok
            }}
          />
        )}

        {renderContent()}
      </div>
    </section>
  )
}
