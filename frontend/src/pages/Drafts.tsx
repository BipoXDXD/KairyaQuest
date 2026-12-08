import { useMemo } from 'react'
import { DraftsHub, type DraftEditorTarget } from '../features/drafts'
import { useT } from '../shared/i18n/useT'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort } from '../shared/types/activity'
import { AreaHero } from './AreaHero'
import { DRAFTS_HEADING_ID } from './headings'

export interface DraftsPageProps {
  scope: SessionScope
  activity?: ActivityPort
  readOnly?: boolean
  onOpen: (target: DraftEditorTarget) => void | Promise<void>
}

/**
 * Rascunhos e pendências locais no dispositivo.
 */
export function Drafts({ scope, activity, readOnly = false, onOpen }: DraftsPageProps) {
  const t = useT()
  const tryStartAction = useMemo(
    () => (activity ? () => activity.tryStart() : undefined),
    [activity],
  )
  return (
    <section data-testid="drafts-page" className="min-w-0">
      <AreaHero
        scene="drafts"
        headingId={DRAFTS_HEADING_ID}
        title={t('drafts.page.title')}
        note={t('drafts.page.subtitle')}
      />
      <DraftsHub
        scope={scope}
        onOpen={onOpen}
        readOnly={readOnly}
        tryStartAction={tryStartAction}
      />
    </section>
  )
}
