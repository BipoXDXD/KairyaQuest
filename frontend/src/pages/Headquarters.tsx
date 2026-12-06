import { useCallback, useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import {
  CycleSection,
  type CycleSectionHandle,
  MissionList,
  type MissionListHandle,
} from '../features/missions'
import { ProgressPanel, type ProgressPanelHandle } from '../features/progression'
import { useT } from '../shared/i18n/useT'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort } from '../shared/types/activity'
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
}: {
  ref?: Ref<HeadquartersHandle>
  hidden?: boolean
  scope?: SessionScope
  activity?: ActivityPort
} = {}) {
  const t = useT()
  const board = useRef<MissionListHandle>(null)
  const progress = useRef<ProgressPanelHandle>(null)
  const cycle = useRef<CycleSectionHandle>(null)
  const wasHidden = useRef(hidden)
  const refreshProgress = useCallback(() => {
    progress.current!.refresh()
  }, [])
  const refresh = useCallback(() => {
    board.current!.reload()
    cycle.current!.refresh()
    progress.current!.refresh()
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
      <MissionList
        ref={board}
        scope={scope}
        activity={activity}
        onMissionCompleted={refreshProgress}
      />
    </section>
  )
}
