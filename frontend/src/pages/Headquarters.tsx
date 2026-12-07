import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import {
  CycleSection,
  type CycleSectionHandle,
  MissionList,
  type MissionListHandle,
} from '../features/missions'
import {
  EquippedCosmeticBadge,
  ProgressPanel,
  type EquippedCosmeticBadgeHandle,
  type ProgressPanelHandle,
  StudySummaryPanel,
  type StudySummaryPanelHandle,
} from '../features/progression'
import { KairyaCheckInBanner } from '../features/tutoring'
import { useT } from '../shared/i18n/useT'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort } from '../shared/types/activity'
import { ART, Panel } from '../shared/ui'
import { AreaHero } from './AreaHero'
import { HEADQUARTERS_HEADING_ID } from './headings'

export interface HeadquartersHandle {
  refresh: () => void
}

/**
 * Quartel-General — a tela inicial.
 *
 * A pagina COMPOE: ela decide o layout e junta as features, e nao contem regra
 * nenhuma (`docs/ARCHITECTURE.md` §3). Quem busca as missoes, decide os estados
 * e traduz o dado e a feature `missions` -- que nao sabe que esta pagina
 * existe. E por isso que trocar esta pagina nao mexe na feature.
 *
 * O `main`, o `KairyaBubble` e o `TutorPanel` moram na raiz (`App.tsx`) para
 * continuarem montados e visiveis tambem em Campanhas; o `App` chama
 * `HeadquartersHandle.refresh()` pelo `ref` quando a Kairya confirma uma acao.
 *
 * `hidden`: o `App` OCULTA esta secao quando Campanhas esta aberta, em vez de
 * desmonta-la -- ao voltar, o retorno atualiza ciclo e progresso em silencio.
 */
export function Headquarters({
  ref,
  hidden = false,
  scope,
  activity,
  onOpenFlashcards,
  onTalkToKairya,
}: {
  ref?: Ref<HeadquartersHandle>
  hidden?: boolean
  scope?: SessionScope
  activity?: ActivityPort
  onOpenFlashcards?: () => void
  onTalkToKairya?: () => void
} = {}) {
  const t = useT()
  const board = useRef<MissionListHandle>(null)
  const progress = useRef<ProgressPanelHandle>(null)
  const studySummary = useRef<StudySummaryPanelHandle>(null)
  const cosmeticBadge = useRef<EquippedCosmeticBadgeHandle>(null)
  const cycle = useRef<CycleSectionHandle>(null)
  const [checkInRefresh, setCheckInRefresh] = useState(0)
  const wasHidden = useRef(hidden)
  const refreshProgress = useCallback(() => {
    progress.current!.refresh()
    studySummary.current!.refresh()
    cosmeticBadge.current!.refresh()
    setCheckInRefresh((n) => n + 1)
  }, [])
  const refresh = useCallback(() => {
    board.current!.reload()
    cycle.current!.refresh()
    refreshProgress()
  }, [refreshProgress])
  const focusMission = useCallback((missionId: number) => {
    if (!Number.isSafeInteger(missionId) || missionId < 1) return
    const heading = document.querySelector<HTMLElement>(
      `[data-mission-id="${missionId}"] h3, [data-mission-id="${missionId}"] h4`,
    )
    heading?.focus()
  }, [])
  useImperativeHandle(ref, () => ({ refresh }), [refresh])
  useEffect(() => {
    // A navegação dentro da mesma aba não emite focus/visibilitychange.
    // Só o retorno atualiza: a montagem inicial já carrega cada feature.
    const returning = wasHidden.current && !hidden
    wasHidden.current = hidden
    if (returning) {
      cycle.current!.refresh()
      refreshProgress()
    }
  }, [hidden, refreshProgress])
  return (
    <section hidden={hidden} data-testid="headquarters">
      <AreaHero
        scene="hq"
        headingId={HEADQUARTERS_HEADING_ID}
        title={t('headquarters.header.title')}
        note={t('headquarters.header.subtitle')}
      />
      <ProgressPanel ref={progress} />
      <CycleSection
        ref={cycle}
        scope={scope}
        activity={activity}
        onMissionCompleted={refreshProgress}
      />
      <KairyaCheckInBanner
        refreshSignal={checkInRefresh}
        onOpenMission={focusMission}
        onOpenFlashcards={onOpenFlashcards}
        onTalkToKairya={onTalkToKairya}
      />
      <div className="flex flex-col gap-2">
        <div data-testid="hq-dojo-banner">
          <Panel elevation="surface">
            <div className="flex items-center gap-4">
              <div
                data-testid="hq-dojo-lantern-frame"
                className="size-16 shrink-0 overflow-hidden rounded-ui border border-border-subtle bg-bg-canvas motion-safe:shadow-glow-lantern"
              >
                <img
                  src={ART.focus.lanternStill}
                  alt=""
                  width={64}
                  height={64}
                  loading="lazy"
                  className="size-full object-cover"
                />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="font-display text-lg text-text-primary">
                  {t('headquarters.dojo.title')}
                </h2>
                <p className="mt-1 text-sm text-text-muted">{t('headquarters.dojo.subtitle')}</p>
                <div className="mt-2">
                  <EquippedCosmeticBadge ref={cosmeticBadge} />
                </div>
              </div>
            </div>
          </Panel>
        </div>
        <StudySummaryPanel ref={studySummary} />
        <MissionList
          ref={board}
          scope={scope}
          activity={activity}
          onMissionCompleted={refreshProgress}
        />
      </div>
    </section>
  )
}
