import { useState } from 'react'
import { useT } from '../../shared/i18n/useT'
import { Badge, Button, Field } from '../../shared/ui'
import type {
  SubjectDeckOption,
  SubjectLinkCreate,
  SubjectLinkRead,
  SubjectMissionOption,
} from './types'

export interface SubjectLinksPanelProps {
  subjectId: number
  links: SubjectLinkRead[]
  missions: SubjectMissionOption[]
  decks: SubjectDeckOption[]
  disabled: boolean
  onAddLink: (subjectId: number, body: SubjectLinkCreate) => Promise<boolean>
  onRemoveLink: (subjectId: number, linkId: number) => Promise<boolean>
}

/**
 * Painel de vínculos de uma matéria com missões e baralhos de flashcards.
 */
export function SubjectLinksPanel({
  subjectId,
  links,
  missions,
  decks,
  disabled,
  onAddLink,
  onRemoveLink,
}: SubjectLinksPanelProps) {
  const t = useT()
  const [selectedMissionId, setSelectedMissionId] = useState('')
  const [selectedDeckId, setSelectedDeckId] = useState('')

  const linkedMissionIds = new Set(
    links.map((link) => link.mission_id).filter((id): id is number => id !== null),
  )
  const linkedDeckIds = new Set(
    links.map((link) => link.deck_id).filter((id): id is number => id !== null),
  )
  const availableMissions = missions.filter((mission) => !linkedMissionIds.has(mission.id))
  const availableDecks = decks.filter((deck) => !linkedDeckIds.has(deck.id))

  async function handleAddMission() {
    const ok = await onAddLink(subjectId, { mission_id: Number(selectedMissionId) })
    if (ok) setSelectedMissionId('')
  }

  async function handleAddDeck() {
    const ok = await onAddLink(subjectId, { deck_id: Number(selectedDeckId) })
    if (ok) setSelectedDeckId('')
  }

  return (
    <div
      data-testid={`subject-links-panel-${String(subjectId)}`}
      className="flex flex-col gap-4 border-t border-border-subtle pt-4"
    >
      <h4 className="text-base font-bold text-text-primary">{t('subjects.links.title')}</h4>

      {links.length === 0 ? (
        <p className="text-sm text-text-muted">{t('subjects.links.empty')}</p>
      ) : (
        <ul role="list" className="flex flex-col gap-2">
          {links.map((link) => (
            <li
              key={link.id}
              data-testid={`subject-link-item-${String(link.id)}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-border-subtle bg-bg-canvas px-3 py-2"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Badge tone={link.mission_id !== null ? 'action' : 'neutral'}>
                  {link.mission_id !== null
                    ? t('subjects.links.missionKind')
                    : t('subjects.links.deckKind')}
                </Badge>
                <span className="text-sm text-text-primary">{link.title}</span>
              </div>
              <Button
                variant="tertiary"
                disabled={disabled}
                data-testid={`subject-unlink-${String(link.id)}`}
                onClick={() => void onRemoveLink(subjectId, link.id)}
              >
                {t('subjects.links.remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-2">
          {availableMissions.length === 0 ? (
            <p className="text-sm text-text-muted">{t('subjects.links.noMissions')}</p>
          ) : (
            <>
              <Field label={t('subjects.links.missionLabel')}>
                {(control) => (
                  <select
                    {...control}
                    value={selectedMissionId}
                    disabled={disabled}
                    data-testid={`subject-mission-select-${String(subjectId)}`}
                    onChange={(event) => setSelectedMissionId(event.target.value)}
                  >
                    <option value="">{t('subjects.links.selectMission')}</option>
                    {availableMissions.map((mission) => (
                      <option key={mission.id} value={String(mission.id)}>
                        {mission.title}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <div>
                <Button
                  variant="secondary"
                  disabled={disabled || selectedMissionId === ''}
                  data-testid={`subject-add-mission-${String(subjectId)}`}
                  onClick={() => void handleAddMission()}
                >
                  {t('subjects.links.addMission')}
                </Button>
              </div>
            </>
          )}
        </div>

        <div className="flex flex-col gap-2">
          {availableDecks.length === 0 ? (
            <p className="text-sm text-text-muted">{t('subjects.links.noDecks')}</p>
          ) : (
            <>
              <Field label={t('subjects.links.deckLabel')}>
                {(control) => (
                  <select
                    {...control}
                    value={selectedDeckId}
                    disabled={disabled}
                    data-testid={`subject-deck-select-${String(subjectId)}`}
                    onChange={(event) => setSelectedDeckId(event.target.value)}
                  >
                    <option value="">{t('subjects.links.selectDeck')}</option>
                    {availableDecks.map((deck) => (
                      <option key={deck.id} value={String(deck.id)}>
                        {deck.title}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <div>
                <Button
                  variant="secondary"
                  disabled={disabled || selectedDeckId === ''}
                  data-testid={`subject-add-deck-${String(subjectId)}`}
                  onClick={() => void handleAddDeck()}
                >
                  {t('subjects.links.addDeck')}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
