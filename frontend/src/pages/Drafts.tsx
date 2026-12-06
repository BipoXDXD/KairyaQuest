import { useMemo } from 'react'
import { DraftsHub, type DraftEditorTarget } from '../features/drafts'
import { useT } from '../shared/i18n/useT'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort } from '../shared/types/activity'
import { Panel } from '../shared/ui'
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
    <section data-testid="drafts-page" className="flex min-w-0 flex-col gap-6">
      <header>
        <Panel elevation="surface">
          <h1
            id={DRAFTS_HEADING_ID}
            tabIndex={-1}
            className="rounded-ui text-2xl text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring lg:text-3xl"
          >
            {t('drafts.page.title')}
          </h1>
          <p className="mt-2 text-sm text-text-muted">{t('drafts.page.subtitle')}</p>
        </Panel>
      </header>
      <DraftsHub
        scope={scope}
        onOpen={onOpen}
        readOnly={readOnly}
        tryStartAction={tryStartAction}
      />
    </section>
  )
}
