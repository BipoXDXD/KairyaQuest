import type { Ref } from 'react'
import { StudyJournalPanel, type StudyJournalPanelHandle } from '../features/progression'
import { useT } from '../shared/i18n/useT'
import type { SessionScope } from '../shared/types/account'
import { Panel } from '../shared/ui'
import { JOURNAL_HEADING_ID } from './headings'

/**
 * Área de Diário de Estudo: cabeçalho da área e painel unificado de linha do tempo.
 */
export function Journal({
  ref,
  scope,
}: {
  ref?: Ref<StudyJournalPanelHandle>
  scope?: SessionScope
} = {}) {
  const t = useT()
  return (
    <section data-testid="journal-page" className="flex min-w-0 flex-col gap-6">
      <header>
        <Panel elevation="surface">
          <h1
            id={JOURNAL_HEADING_ID}
            tabIndex={-1}
            className="rounded-ui text-2xl text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring lg:text-3xl"
          >
            {t('journal.page.title')}
          </h1>
          <p className="mt-2 text-sm text-text-muted">{t('journal.page.subtitle')}</p>
        </Panel>
      </header>
      <StudyJournalPanel ref={ref} scope={scope} />
    </section>
  )
}
