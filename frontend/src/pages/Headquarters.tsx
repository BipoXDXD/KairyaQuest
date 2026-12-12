import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from 'react'
import { useKairya } from '../features/kairya'
import {
  CycleSection,
  type Cycle,
  type CycleSectionHandle,
  MissionList,
  type MissionListHandle,
} from '../features/missions'
import {
  EquippedCosmeticBadge,
  ProgressPanel,
  type CosmeticsRead,
  type EquippedCosmeticBadgeHandle,
  type Progress,
  type ProgressPanelHandle,
  type ProgressSummary,
  StudySummaryPanel,
  type StudySummaryPanelHandle,
} from '../features/progression'
import { ReminderOffer } from '../features/reminders'
import { KairyaCheckInBanner } from '../features/tutoring'
import { ApiError, subscribeJsonReadError, subscribeJsonReadSuccess } from '../shared/api/client'
import type { MessageKey } from '../shared/i18n/catalog'
import { useLocale } from '../shared/i18n/useLocale'
import { useT } from '../shared/i18n/useT'
import { formatCivilDate } from '../shared/lib/civilDate'
import { formatDeadline } from '../shared/lib/deadline'
import {
  formatSnapshotTime,
  isFiniteNumber,
  isRecordValue,
  isValidCivilDate,
  isValidIsoDate,
  loadSnapshot,
  saveSnapshot,
  type StoredSnapshot,
} from '../shared/storage/snapshotCache'
import type { SessionScope } from '../shared/types/account'
import type { ActivityPort } from '../shared/types/activity'
import type { Mission } from '../shared/types/mission'
import { ART, Badge, FocusLanternMedia, Panel, ProgressBar, StatusLine } from '../shared/ui'
import { AreaHero } from './AreaHero'
import { HEADQUARTERS_HEADING_ID } from './headings'

export interface HeadquartersHandle {
  refresh: () => void
}

interface HeadquartersSnapshot {
  missions: Mission[]
  cycle: Cycle
  progress: Progress
  summary: ProgressSummary
  cosmetics: CosmeticsRead
}

const MISSION_STATE_KEY: Record<Mission['state'], MessageKey> = {
  pendente: 'missions.state.pending',
  em_andamento: 'missions.state.inProgress',
  concluida: 'missions.state.completed',
}

function isMissionSnapshotItem(value: unknown): value is Mission {
  if (!isRecordValue(value)) return false
  return (
    isFiniteNumber(value.id) &&
    typeof value.instructions === 'string' &&
    typeof value.completion_criterion === 'string' &&
    isValidIsoDate(value.deadline) &&
    typeof value.state === 'string' &&
    value.state in MISSION_STATE_KEY
  )
}

function validateHeadquartersSnapshot(value: unknown): HeadquartersSnapshot | null {
  if (!isRecordValue(value)) return null
  if (!Array.isArray(value.missions) || !value.missions.every(isMissionSnapshotItem)) return null
  if (
    !isRecordValue(value.cycle) ||
    !isValidCivilDate(value.cycle.today) ||
    (value.cycle.mission !== null && !isMissionSnapshotItem(value.cycle.mission))
  ) {
    return null
  }
  if (
    !isRecordValue(value.progress) ||
    !isFiniteNumber(value.progress.level) ||
    !isFiniteNumber(value.progress.xp_total) ||
    !isFiniteNumber(value.progress.level_floor_xp) ||
    !isFiniteNumber(value.progress.next_level_xp)
  ) {
    return null
  }
  if (
    !isRecordValue(value.summary) ||
    !isFiniteNumber(value.summary.streak) ||
    !isFiniteNumber(value.summary.focus_seconds_7d) ||
    !isFiniteNumber(value.summary.missions_completed_7d) ||
    !isFiniteNumber(value.summary.flashcards_due)
  ) {
    return null
  }
  if (!isRecordValue(value.cosmetics)) return null
  return {
    missions: value.missions,
    cycle: value.cycle as unknown as Cycle,
    progress: value.progress as unknown as Progress,
    summary: value.summary as unknown as ProgressSummary,
    cosmetics: value.cosmetics as unknown as CosmeticsRead,
  }
}

const TRANSPORT_ERROR_KINDS: ReadonlySet<string> = new Set(['network', 'timeout', 'interrupted'])

function isTransportError(error: unknown): boolean {
  if (!navigator.onLine) return true
  return error instanceof ApiError && TRANSPORT_ERROR_KINDS.has(error.kind)
}

function OfflineHeadquartersSnapshot({
  snapshot,
}: {
  snapshot: StoredSnapshot<HeadquartersSnapshot>
}): ReactElement {
  const t = useT()
  const { locale } = useLocale()
  const { missions, cycle, progress, summary, cosmetics } = snapshot.payload
  const span = Math.max(1, progress.next_level_xp - progress.level_floor_xp)
  const into = Math.max(0, progress.xp_total - progress.level_floor_xp)

  return (
    <div className="flex flex-col gap-6" data-testid="headquarters-offline-view">
      <div className="flex flex-col gap-2">
        <StatusLine tone="neutral" data-testid="offline-snapshot-badge">
          {t('shell.offlineSnapshot.badge', {
            time: formatSnapshotTime(snapshot.syncedAt, locale),
          })}
        </StatusLine>
        <p className="text-sm text-text-muted">{t('headquarters.offline.readOnly')}</p>
      </div>

      <Panel as="section" aria-labelledby="hq-offline-progress-heading" data-testid="progress">
        <div className="flex flex-col gap-2">
          <h2 id="hq-offline-progress-heading" className="text-lg text-text-primary">
            {t('progression.panel.title')}
          </h2>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p data-testid="progress-level" className="font-display text-2xl text-text-primary">
              {t('progression.level', { level: progress.level })}
            </p>
            <p data-testid="progress-total" className="text-sm text-text-primary">
              {t('progression.xpTotal', { xp: progress.xp_total })}
            </p>
          </div>
          <ProgressBar
            value={into}
            max={span}
            label={t('progression.bar.label', { level: progress.level + 1 })}
            valueText={t('progression.bar.valueText', { into: String(into), span: String(span) })}
          />
        </div>
      </Panel>

      <Panel as="section" elevation="sunken" data-testid="cycle">
        <div className="flex flex-col gap-2">
          <h2 className="text-lg text-text-primary">{t('missions.cycle.title')}</h2>
          <p className="text-sm text-text-muted">
            {t('missions.cycle.today', { date: formatCivilDate(cycle.today, locale) })}
          </p>
          {cycle.mission === null ? (
            <p className="text-sm text-text-primary">{t('headquarters.offline.noDaily')}</p>
          ) : (
            <p className="text-sm font-bold text-text-primary">{cycle.mission.instructions}</p>
          )}
        </div>
      </Panel>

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
                <EquippedCosmeticBadge cosmetics={cosmetics} />
              </div>
            </div>
          </div>
        </Panel>
      </div>

      <Panel as="section" aria-labelledby="hq-offline-summary-heading" data-testid="study-summary">
        <div className="flex flex-col gap-3">
          <h2 id="hq-offline-summary-heading" className="text-lg text-text-primary">
            {t('progression.summary.title')}
          </h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-ui bg-bg-raised p-4">
              <p className="text-sm text-text-muted">{t('progression.summary.focusTime')}</p>
              <p className="font-display text-xl text-text-primary">
                {t('progression.summary.durationMinutes', {
                  minutes: Math.floor(summary.focus_seconds_7d / 60),
                })}
              </p>
            </div>
            <div className="rounded-ui bg-bg-raised p-4">
              <p className="text-sm text-text-muted">
                {t('progression.summary.missionsCompleted')}
              </p>
              <p className="font-display text-xl text-text-primary">
                {summary.missions_completed_7d}
              </p>
            </div>
            <div className="rounded-ui bg-bg-raised p-4">
              <p className="text-sm text-text-muted">{t('progression.summary.flashcardsTitle')}</p>
              <p className="font-display text-xl text-text-primary">
                {t('progression.summary.flashcardsDue', { count: summary.flashcards_due })}
              </p>
            </div>
          </div>
        </div>
      </Panel>

      <Panel as="section" data-testid="missions">
        <div className="flex flex-col gap-3">
          <h2 className="text-lg text-text-primary">{t('missions.list.title')}</h2>
          {missions.length === 0 ? (
            <p className="text-sm text-text-muted">{t('headquarters.offline.noMissions')}</p>
          ) : (
            <ul role="list" data-testid="missions-list" className="flex flex-col gap-3">
              {missions.map((mission) => (
                <li
                  key={mission.id}
                  data-testid="mission-item"
                  className="flex flex-col gap-2 rounded-ui border border-border-subtle bg-bg-raised p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-base font-bold text-text-primary">
                      {mission.instructions}
                    </h3>
                    <Badge tone={mission.state === 'concluida' ? 'success' : 'neutral'}>
                      {t(MISSION_STATE_KEY[mission.state])}
                    </Badge>
                  </div>
                  <p className="text-sm text-text-muted">{mission.completion_criterion}</p>
                  <p className="text-xs text-text-muted">
                    {formatDeadline(mission.deadline, locale)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Panel>
    </div>
  )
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
  onConfigureReminders,
}: {
  ref?: Ref<HeadquartersHandle>
  hidden?: boolean
  scope?: SessionScope
  activity?: ActivityPort
  onOpenFlashcards?: () => void
  onTalkToKairya?: () => void
  onConfigureReminders?: () => void
} = {}) {
  const t = useT()
  const { dispatch } = useKairya()
  const board = useRef<MissionListHandle>(null)
  const progress = useRef<ProgressPanelHandle>(null)
  const studySummary = useRef<StudySummaryPanelHandle>(null)
  const cosmeticBadge = useRef<EquippedCosmeticBadgeHandle>(null)
  const cycle = useRef<CycleSectionHandle>(null)
  const [checkInRefresh, setCheckInRefresh] = useState(0)
  const [offlineSnapshot, setOfflineSnapshot] =
    useState<StoredSnapshot<HeadquartersSnapshot> | null>(null)
  const wasHidden = useRef(hidden)
  const hiddenRef = useRef(hidden)
  const offlineSnapshotRef = useRef(offlineSnapshot)
  const capturedRef = useRef<Partial<HeadquartersSnapshot>>({})

  useEffect(() => {
    hiddenRef.current = hidden
  }, [hidden])

  useEffect(() => {
    offlineSnapshotRef.current = offlineSnapshot
  }, [offlineSnapshot])

  useEffect(() => {
    if (scope === undefined) return
    let active = true
    capturedRef.current = {}

    const activateOfflineFallback = () => {
      void loadSnapshot(scope, 'headquarters', validateHeadquartersSnapshot).then((cached) => {
        if (active && cached !== null) {
          setOfflineSnapshot(cached)
        }
      })
    }

    if (!navigator.onLine) {
      activateOfflineFallback()
    }

    const unsubscribeSuccess = subscribeJsonReadSuccess((path, data) => {
      if (path === '/missions') capturedRef.current.missions = data as Mission[]
      else if (path === '/cycle') capturedRef.current.cycle = data as Cycle
      else if (path === '/progress') capturedRef.current.progress = data as Progress
      else if (path === '/progress/summary') capturedRef.current.summary = data as ProgressSummary
      else if (path === '/progress/cosmetics') capturedRef.current.cosmetics = data as CosmeticsRead
      else return

      const current = capturedRef.current
      if (
        current.missions !== undefined &&
        current.cycle !== undefined &&
        current.progress !== undefined &&
        current.summary !== undefined &&
        current.cosmetics !== undefined
      ) {
        void saveSnapshot(scope, 'headquarters', {
          missions: current.missions,
          cycle: current.cycle,
          progress: current.progress,
          summary: current.summary,
          cosmetics: current.cosmetics,
        })
      }
    })

    const unsubscribeError = subscribeJsonReadError((path, error) => {
      if (hiddenRef.current) return
      if (
        path !== '/missions' &&
        path !== '/cycle' &&
        path !== '/progress' &&
        path !== '/progress/summary' &&
        path !== '/progress/cosmetics'
      ) {
        return
      }
      if (isTransportError(error)) {
        activateOfflineFallback()
      }
    })

    return () => {
      active = false
      unsubscribeSuccess()
      unsubscribeError()
    }
  }, [scope])

  const refreshProgress = useCallback(() => {
    progress.current?.refresh()
    studySummary.current?.refresh()
    cosmeticBadge.current?.refresh()
    setCheckInRefresh((n) => n + 1)
  }, [])
  const refresh = useCallback(() => {
    if (offlineSnapshot !== null) {
      if (navigator.onLine) {
        setOfflineSnapshot(null)
      }
      return
    }
    board.current?.reload()
    cycle.current?.refresh()
    refreshProgress()
  }, [offlineSnapshot, refreshProgress])
  const focusMission = useCallback((missionId: number) => {
    if (!Number.isSafeInteger(missionId) || missionId < 1) return
    const heading = document.querySelector<HTMLElement>(
      `[data-mission-id="${missionId}"] h3, [data-mission-id="${missionId}"] h4`,
    )
    heading?.focus()
  }, [])
  const handleTalkToKairya = useMemo(
    () =>
      onTalkToKairya === undefined
        ? undefined
        : () => {
            dispatch({ type: 'say', topic: 'checkinPrompt' })
            onTalkToKairya()
          },
    [dispatch, onTalkToKairya],
  )
  useImperativeHandle(ref, () => ({ refresh }), [refresh])
  useEffect(() => {
    // A navegação dentro da mesma aba não emite focus/visibilitychange.
    // Só o retorno atualiza: a montagem inicial já carrega cada feature.
    const returning = wasHidden.current && !hidden
    wasHidden.current = hidden
    if (returning) {
      if (offlineSnapshotRef.current !== null && navigator.onLine) {
        void Promise.resolve().then(() => {
          setOfflineSnapshot(null)
        })
        return
      }
      cycle.current?.refresh()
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
      {offlineSnapshot !== null ? (
        <OfflineHeadquartersSnapshot snapshot={offlineSnapshot} />
      ) : (
        <div className="flex flex-col gap-6 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6">
          <section
            data-testid="hq-action-column"
            aria-label={t('headquarters.columns.action')}
            className="flex min-w-0 flex-col gap-6 lg:col-span-8"
          >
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
              onTalkToKairya={handleTalkToKairya}
              offer={
                scope !== undefined &&
                onConfigureReminders !== undefined && (
                  <ReminderOffer
                    scope={scope}
                    refreshSignal={checkInRefresh}
                    onConfigure={onConfigureReminders}
                  />
                )
              }
            />
            <MissionList
              ref={board}
              scope={scope}
              activity={activity}
              onMissionCompleted={refreshProgress}
            />
          </section>

          <section
            data-testid="hq-status-column"
            aria-label={t('headquarters.columns.status')}
            className="flex min-w-0 flex-col gap-6 lg:col-span-4"
          >
            <ProgressPanel ref={progress} />
            <div data-testid="hq-dojo-banner">
              <Panel elevation="surface">
                <div className="flex items-center gap-4">
                  <div
                    data-testid="hq-dojo-lantern-frame"
                    className="size-16 shrink-0 overflow-hidden rounded-ui border border-border-subtle bg-bg-canvas motion-safe:shadow-glow-lantern"
                  >
                    <FocusLanternMedia alt={t('headquarters.dojo.lanternAlt')} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="font-display text-lg text-text-primary">
                      {t('headquarters.dojo.title')}
                    </h2>
                    <p className="mt-1 text-sm text-text-muted">
                      {t('headquarters.dojo.subtitle')}
                    </p>
                    <div className="mt-2">
                      <EquippedCosmeticBadge ref={cosmeticBadge} />
                    </div>
                  </div>
                </div>
              </Panel>
            </div>
            <StudySummaryPanel ref={studySummary} />
          </section>
        </div>
      )}
    </section>
  )
}
