import { useState, type ReactElement } from 'react'
import { SubjectForm, SubjectTree, useSubjects, type SubjectRead } from '../features/subjects'
import { LoadFailureMessage } from '../shared/i18n/LoadFailureMessage'
import { useLocale } from '../shared/i18n/useLocale'
import { useT } from '../shared/i18n/useT'
import { formatSnapshotTime } from '../shared/storage/snapshotCache'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort } from '../shared/types/activity'
import { Button, EmptyState, Panel, Skeleton, StatusLine } from '../shared/ui'
import { SUBJECTS_HEADING_ID } from './headings'

export interface SubjectsPageProps {
  scope?: SessionScope
  activity?: ActivityPort
  readOnly?: boolean
}

/**
 * Área de Matérias e árvore de habilidades DAG (Frente 1 da Fase 4).
 */
export function Subjects({
  scope,
  activity,
  readOnly = false,
}: SubjectsPageProps = {}): ReactElement {
  const t = useT()
  const { locale } = useLocale()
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
            <EmptyState
              art="missions"
              title={t('subjects.empty.title')}
              body={t('subjects.empty.body')}
              data-testid="subjects-empty"
              action={
                <Button
                  variant="primary"
                  disabled={formDisabled}
                  data-testid="subjects-empty-cta"
                  onClick={openCreate}
                >
                  {t('subjects.empty.cta')}
                </Button>
              }
            />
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
            onSetMastery={subjects.setMasteryState}
            onSetPrerequisites={subjects.setPrerequisites}
            onAddLink={subjects.addLink}
            onRemoveLink={subjects.removeLink}
          />
        )
    }
  }

  return (
    <section data-testid="subjects-page" className="flex min-w-0 flex-col gap-6">
      <header>
        <Panel elevation="surface">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1
                id={SUBJECTS_HEADING_ID}
                tabIndex={-1}
                className="rounded-ui text-2xl text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring lg:text-3xl"
              >
                {t('subjects.page.title')}
              </h1>
              <p className="mt-2 text-sm text-text-muted">{t('subjects.page.subtitle')}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                data-testid="subjects-refresh"
                onClick={() => void subjects.refresh()}
              >
                {t('subjects.actions.refresh')}
              </Button>
              <Button
                variant="primary"
                disabled={formDisabled}
                data-testid="subjects-new-button"
                onClick={openCreate}
              >
                {t('subjects.actions.add')}
              </Button>
            </div>
          </div>
        </Panel>
      </header>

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
            if (ok) setCreating(false)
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
    </section>
  )
}
