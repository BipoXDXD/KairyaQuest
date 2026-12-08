import type { Ref } from 'react'
import { LanternTrail, type LanternTrailHandle } from '../features/campaigns'
import { StudyAnalyticsPanel } from '../features/progression'
import { useT } from '../shared/i18n/useT'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort } from '../shared/types/activity'
import { AreaHero } from './AreaHero'
import { CAMPAIGNS_HEADING_ID } from './headings'

/**
 * Campanhas — planos de estudo (README §7; spec do ciclo diario, "Campanhas
 * — a trilha").
 *
 * A pagina COMPOE, como o Quartel-General: o `main`, o titulo e a trilha de
 * lanternas da semana -- `<LanternTrail />`, de
 * `features/campaigns/LanternTrail.tsx`, com titulos a partir do `h2`.
 * `onOpenHeadquarters` e opcional e so atravessa: quem decide a navegacao e o
 * `App`, nao esta pagina; Campanhas repassa o callback, e a trilha decide
 * mostrar o botao "Ir ao Quartel-General" so quando ele existe e ha lanterna
 * pronta. `ref` encaminha `LanternTrailHandle` para sincronizacao apos acoes
 * confirmadas da Kairya.
 */
export function Campaigns({
  ref,
  onOpenHeadquarters,
  scope,
  activity,
  initialResourceKey,
}: {
  ref?: Ref<LanternTrailHandle>
  onOpenHeadquarters?: () => void
  scope?: SessionScope
  activity?: ActivityPort
  initialResourceKey?: string
} = {}) {
  const t = useT()
  return (
    <section data-testid="campaigns" className="campaigns-main">
      <AreaHero
        scene="campaigns"
        headingId={CAMPAIGNS_HEADING_ID}
        title={t('campaigns.page.title')}
        note={t('campaigns.page.subtitle')}
      />
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6">
        <div className="min-w-0 lg:col-span-7">
          <LanternTrail
            ref={ref}
            onOpenHeadquarters={onOpenHeadquarters}
            scope={scope}
            activity={activity}
            initialResourceKey={initialResourceKey}
          />
        </div>
        <div className="min-w-0 lg:col-span-5">
          <StudyAnalyticsPanel />
        </div>
      </div>
    </section>
  )
}
