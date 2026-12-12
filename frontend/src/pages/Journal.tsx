import type { Ref } from 'react'
import {
  StudyJournalPanel,
  WeeklySummaryPanel,
  type StudyJournalPanelHandle,
  type WeeklySummaryPanelProps,
} from '../features/progression'
import { useT } from '../shared/i18n/useT'
import { ErrorBoundary } from '../shared/ui'
import { AreaHero } from './AreaHero'
import { JOURNAL_HEADING_ID } from './headings'

export interface JournalProps extends WeeklySummaryPanelProps {
  ref?: Ref<StudyJournalPanelHandle>
}

/**
 * Área de Diário de Estudo: cabeçalho da área, o resumo da semana e o painel
 * unificado de linha do tempo.
 */
export function Journal({ ref, scope, ...week }: JournalProps) {
  const t = useT()
  return (
    <section data-testid="journal-page" className="min-w-0">
      <AreaHero
        scene="journal"
        headingId={JOURNAL_HEADING_ID}
        title={t('journal.page.title')}
        note={t('journal.page.subtitle')}
      />
      {/* Próprio da semana: se ela quebrar, a linha do tempo continua. */}
      <div className="mb-6">
        <ErrorBoundary headingLevel={2}>
          <WeeklySummaryPanel scope={scope} {...week} />
        </ErrorBoundary>
      </div>
      <StudyJournalPanel ref={ref} scope={scope} />
    </section>
  )
}
