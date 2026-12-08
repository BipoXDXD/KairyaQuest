import type { Ref } from 'react'
import { StudyJournalPanel, type StudyJournalPanelHandle } from '../features/progression'
import { useT } from '../shared/i18n/useT'
import type { SessionScope } from '../shared/types/account'
import { AreaHero } from './AreaHero'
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
    <section data-testid="journal-page" className="min-w-0">
      <AreaHero
        scene="journal"
        headingId={JOURNAL_HEADING_ID}
        title={t('journal.page.title')}
        note={t('journal.page.subtitle')}
      />
      <StudyJournalPanel ref={ref} scope={scope} />
    </section>
  )
}
