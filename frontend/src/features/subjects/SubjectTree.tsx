import { useState } from 'react'
import { useT } from '../../shared/i18n/useT'
import { Badge, Button, ConfirmDialog, Panel, type BadgeTone } from '../../shared/ui'
import { SubjectLinksPanel } from './SubjectLinksPanel'
import type {
  MasteryState,
  SubjectDeckOption,
  SubjectLinkCreate,
  SubjectMissionOption,
  SubjectRead,
} from './types'

const MASTERY_STATES: readonly MasteryState[] = ['not_started', 'studying', 'mastered']

const MASTERY_TONE: Record<MasteryState, BadgeTone> = {
  not_started: 'neutral',
  studying: 'action',
  mastered: 'success',
}

export interface SubjectTreeProps {
  subjects: SubjectRead[]
  missions: SubjectMissionOption[]
  decks: SubjectDeckOption[]
  disabled: boolean
  onEdit: (subject: SubjectRead) => void
  onArchive: (subjectId: number) => Promise<boolean>
  onSetMastery: (subjectId: number, state: MasteryState) => Promise<boolean>
  onSetPrerequisites: (subjectId: number, prerequisiteIds: number[]) => Promise<boolean>
  onAddLink: (subjectId: number, body: SubjectLinkCreate) => Promise<boolean>
  onRemoveLink: (subjectId: number, linkId: number) => Promise<boolean>
  onStartQuiz?: (subjectId: number) => void
}

interface SubjectNodeCardProps {
  subject: SubjectRead
  allSubjects: SubjectRead[]
  missions: SubjectMissionOption[]
  decks: SubjectDeckOption[]
  disabled: boolean
  onEdit: (subject: SubjectRead) => void
  onRequestArchive: (subject: SubjectRead) => void
  onSetMastery: (subjectId: number, state: MasteryState) => Promise<boolean>
  onSetPrerequisites: (subjectId: number, prerequisiteIds: number[]) => Promise<boolean>
  onAddLink: (subjectId: number, body: SubjectLinkCreate) => Promise<boolean>
  onRemoveLink: (subjectId: number, linkId: number) => Promise<boolean>
  onStartQuiz?: (subjectId: number) => void
}

function SubjectNodeCard({
  subject,
  allSubjects,
  missions,
  decks,
  disabled,
  onEdit,
  onRequestArchive,
  onSetMastery,
  onSetPrerequisites,
  onAddLink,
  onRemoveLink,
  onStartQuiz,
}: SubjectNodeCardProps) {
  const t = useT()
  const [prereqsOpen, setPrereqsOpen] = useState(false)
  const [linksOpen, setLinksOpen] = useState(false)
  const [draftPrereqs, setDraftPrereqs] = useState<number[]>(subject.prerequisites)

  const titleById = new Map(allSubjects.map((item) => [item.id, item.title]))
  const candidates = allSubjects.filter((item) => item.id !== subject.id)
  const blockedHintId = `subject-blocked-hint-${String(subject.id)}`

  function togglePrereqPanel() {
    setDraftPrereqs(subject.prerequisites)
    setPrereqsOpen((open) => !open)
  }

  function toggleDraftPrereq(candidateId: number) {
    setDraftPrereqs((current) =>
      current.includes(candidateId)
        ? current.filter((id) => id !== candidateId)
        : [...current, candidateId],
    )
  }

  async function savePrereqs() {
    const ok = await onSetPrerequisites(subject.id, draftPrereqs)
    if (ok) setPrereqsOpen(false)
  }

  return (
    <Panel
      as="article"
      elevation="surface"
      glow={subject.mastery_state === 'mastered'}
      data-testid={`subject-card-${String(subject.id)}`}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-xl text-text-primary">{subject.title}</h3>
            {subject.description !== '' && (
              <p className="text-sm text-text-muted">{subject.description}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Badge
              tone={MASTERY_TONE[subject.mastery_state]}
              data-testid={`subject-mastery-badge-${String(subject.id)}`}
            >
              {t(`subjects.mastery.${subject.mastery_state}`)}
            </Badge>
            <Badge
              tone={subject.is_unlocked ? 'success' : 'danger'}
              data-testid={`subject-lock-badge-${String(subject.id)}`}
            >
              {subject.is_unlocked ? t('subjects.lock.unlocked') : t('subjects.lock.blocked')}
            </Badge>
          </div>
        </div>

        {subject.blocked_by.length > 0 && (
          <div
            id={blockedHintId}
            role="note"
            data-testid={`subject-blocked-note-${String(subject.id)}`}
            className="rounded-ui border border-border-strong bg-bg-raised p-3 text-sm text-feedback-danger"
          >
            <p>
              {t('subjects.lock.blockedBy', {
                titles: subject.blocked_by.map((item) => item.title).join(', '),
              })}
            </p>
            <p className="mt-1 text-text-muted">{t('subjects.lock.masterDisabledHint')}</p>
          </div>
        )}

        <div className="flex flex-col gap-2">
          <p className="text-sm text-text-muted">
            {subject.prerequisites.length === 0
              ? t('subjects.prerequisites.none')
              : `${t('subjects.prerequisites.title')}: ${subject.prerequisites
                  .map((id) => titleById.get(id) ?? String(id))
                  .join(', ')}`}
          </p>
          <p className="text-sm text-text-muted">
            {t('subjects.links.summary', {
              missions: subject.linked_missions_count,
              decks: subject.linked_decks_count,
            })}
          </p>
        </div>

        <div
          role="group"
          aria-label={t('subjects.tree.masteryGroupLabel', { title: subject.title })}
          className="flex flex-wrap gap-2"
        >
          {MASTERY_STATES.map((stateValue) => {
            const active = subject.mastery_state === stateValue
            const blockedMaster = stateValue === 'mastered' && !subject.is_unlocked
            return (
              <Button
                key={stateValue}
                variant={active ? 'primary' : 'secondary'}
                aria-pressed={active}
                aria-describedby={blockedMaster ? blockedHintId : undefined}
                disabled={disabled || blockedMaster}
                data-testid={`subject-mastery-${String(subject.id)}-${stateValue}`}
                onClick={() => void onSetMastery(subject.id, stateValue)}
              >
                {t(`subjects.mastery.${stateValue}`)}
              </Button>
            )
          })}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            aria-label={t('subjects.actions.startQuizOf', { title: subject.title })}
            data-testid={`subject-start-quiz-${String(subject.id)}`}
            onClick={() => onStartQuiz?.(subject.id)}
          >
            {t('subjects.actions.startQuiz')}
          </Button>
          <Button
            variant="secondary"
            aria-expanded={prereqsOpen}
            data-testid={`subject-toggle-prereqs-${String(subject.id)}`}
            onClick={togglePrereqPanel}
          >
            {prereqsOpen
              ? t('subjects.actions.hidePanel')
              : t('subjects.actions.managePrerequisites')}
          </Button>
          <Button
            variant="secondary"
            aria-expanded={linksOpen}
            data-testid={`subject-toggle-links-${String(subject.id)}`}
            onClick={() => setLinksOpen((open) => !open)}
          >
            {linksOpen ? t('subjects.actions.hidePanel') : t('subjects.actions.manageLinks')}
          </Button>
          <Button
            variant="secondary"
            disabled={disabled}
            data-testid={`subject-edit-${String(subject.id)}`}
            onClick={() => onEdit(subject)}
          >
            {t('subjects.actions.edit')}
          </Button>
          <Button
            variant="tertiary"
            disabled={disabled}
            data-testid={`subject-archive-${String(subject.id)}`}
            onClick={() => onRequestArchive(subject)}
          >
            {t('subjects.actions.archive')}
          </Button>
        </div>

        {prereqsOpen && (
          <div
            data-testid={`subject-prereqs-panel-${String(subject.id)}`}
            className="flex flex-col gap-3 border-t border-border-subtle pt-4"
          >
            <h4 className="text-base font-bold text-text-primary">
              {t('subjects.prerequisites.title')}
            </h4>
            {candidates.length === 0 ? (
              <p className="text-sm text-text-muted">
                {t('subjects.prerequisites.emptyCandidates')}
              </p>
            ) : (
              <>
                <ul role="list" className="flex flex-col gap-2">
                  {candidates.map((candidate) => {
                    const checked = draftPrereqs.includes(candidate.id)
                    return (
                      <li key={candidate.id}>
                        <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-ui border border-border-subtle bg-bg-canvas px-3 py-2 text-sm text-text-primary">
                          <input
                            type="checkbox"
                            className="size-6 shrink-0 accent-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                            checked={checked}
                            disabled={disabled}
                            data-testid={`subject-prereq-checkbox-${String(subject.id)}-${String(candidate.id)}`}
                            onChange={() => toggleDraftPrereq(candidate.id)}
                          />
                          <span>{candidate.title}</span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
                <div>
                  <Button
                    variant="primary"
                    disabled={disabled}
                    data-testid={`subject-save-prereqs-${String(subject.id)}`}
                    onClick={() => void savePrereqs()}
                  >
                    {t('subjects.actions.savePrerequisites')}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {linksOpen && (
          <SubjectLinksPanel
            subjectId={subject.id}
            links={subject.links}
            missions={missions}
            decks={decks}
            disabled={disabled}
            onAddLink={onAddLink}
            onRemoveLink={onRemoveLink}
          />
        )}
      </div>
    </Panel>
  )
}

/**
 * Mapa visual em níveis topológicos (`depth`) do DAG de matérias.
 */
export function SubjectTree({
  subjects,
  missions,
  decks,
  disabled,
  onEdit,
  onArchive,
  onSetMastery,
  onSetPrerequisites,
  onAddLink,
  onRemoveLink,
  onStartQuiz,
}: SubjectTreeProps) {
  const t = useT()
  const [archivingSubject, setArchivingSubject] = useState<SubjectRead | null>(null)

  const byDepth = new Map<number, SubjectRead[]>()
  for (const subject of subjects) {
    const group = byDepth.get(subject.depth) ?? []
    group.push(subject)
    byDepth.set(subject.depth, group)
  }
  const levels = [...byDepth.entries()].sort((a, b) => a[0] - b[0])

  return (
    <div data-testid="subject-tree" className="flex flex-col gap-6">
      {levels.map(([depth, items]) => {
        const headingId = `subjects-level-${String(depth)}`
        return (
          <Panel
            key={depth}
            as="section"
            elevation="sunken"
            aria-labelledby={headingId}
            data-testid={`subject-level-${String(depth)}`}
          >
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id={headingId} className="text-xl text-text-primary">
                  {t('subjects.tree.levelHeading', { depth })}
                </h2>
                <Badge tone="neutral">
                  {items.length === 1
                    ? t('subjects.tree.levelCount.one')
                    : t('subjects.tree.levelCount.other', { count: items.length })}
                </Badge>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                {items.map((subject) => (
                  <SubjectNodeCard
                    key={subject.id}
                    subject={subject}
                    allSubjects={subjects}
                    missions={missions}
                    decks={decks}
                    disabled={disabled}
                    onEdit={onEdit}
                    onRequestArchive={setArchivingSubject}
                    onSetMastery={onSetMastery}
                    onSetPrerequisites={onSetPrerequisites}
                    onAddLink={onAddLink}
                    onRemoveLink={onRemoveLink}
                    onStartQuiz={onStartQuiz}
                  />
                ))}
              </div>
            </div>
          </Panel>
        )
      })}

      {archivingSubject !== null ? (
        <ConfirmDialog
          open
          title={t('subjects.archive.title')}
          body={t('subjects.archive.body', { title: archivingSubject.title })}
          confirmLabel={t('subjects.archive.confirm')}
          onCancel={() => setArchivingSubject(null)}
          onConfirm={async () => {
            const ok = await onArchive(archivingSubject.id)
            if (ok) setArchivingSubject(null)
          }}
        />
      ) : null}
    </div>
  )
}
