import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react'
import { flushSync } from 'react-dom'
import type { SessionStore } from '../features/auth'
import type { LanternTrailHandle } from '../features/campaigns'
import type { DraftEditorTarget } from '../features/drafts'
import {
  countLocalDueCards,
  listOutbox,
  syncPendingReviews,
  syncReviewsApi,
} from '../features/flashcards'
import { FeedbackDialog } from '../features/feedback'
import { KairyaBubble } from '../features/kairya'
import { TutorPanel, type TutorPanelHandle } from '../features/tutoring'
import { Campaigns } from '../pages/Campaigns'
import type { AccountTabId } from '../pages/AccountPages'
import type { FlashcardsSection } from '../pages/Flashcards'
import { Headquarters, type HeadquartersHandle } from '../pages/Headquarters'
import {
  CAMPAIGNS_HEADING_ID,
  DRAFTS_HEADING_ID,
  FLASHCARDS_HEADING_ID,
  HEADQUARTERS_HEADING_ID,
  JOURNAL_HEADING_ID,
  SESSIONS_HEADING_ID,
  SUBJECTS_HEADING_ID,
} from '../pages/headings'
import { InstallNotice } from '../pwa/InstallNotice'
import { UpdateNotice } from '../pwa/UpdateNotice'
import { ActivityCoordinator } from '../pwa/activityCoordinator'
import { InstallController } from '../pwa/installController'
import type { WorkerRegistrationResult } from '../pwa/registerWorker'
import { UpdateController } from '../pwa/updateController'
import { SoundInvite } from '../shared/audio/SoundInvite'
import { useAudio } from '../shared/audio/useAudio'
import { useT } from '../shared/i18n/useT'
import { flushLocalWrites } from '../shared/storage/localSessionBridge'
import type { MeRead, SessionScope } from '../shared/types/account'
import { ErrorBoundary, loadArea, StatusLine } from '../shared/ui'
import { OfflineStatusBanner } from './OfflineStatusBanner'
import { SideNav } from './SideNav'
import type { Area } from './areas'
import { openDraftEditor, type DraftEditors } from './draftEditors'
import { navigate } from './navigationStore'
import { APP_PATHS, type AppRoute } from './routes'
import { useAppRoute } from './useAppRoute'

const LazyFlashcards = lazy(() =>
  loadArea(import('../pages/Flashcards')).then((m) => ({ default: m.Flashcards })),
)
const LazyDrafts = lazy(() =>
  loadArea(import('../pages/Drafts')).then((m) => ({ default: m.Drafts })),
)
const LazySubjects = lazy(() =>
  loadArea(import('../pages/Subjects')).then((m) => ({ default: m.Subjects })),
)
const LazyJournal = lazy(() =>
  loadArea(import('../pages/Journal')).then((m) => ({ default: m.Journal })),
)
const LazySessionsPage = lazy(() =>
  loadArea(import('../pages/AccountPages')).then((m) => ({ default: m.SessionsPage })),
)
const LazyNotFoundPage = lazy(() =>
  loadArea(import('../pages/AccountPages')).then((m) => ({ default: m.NotFoundPage })),
)

function LazyRouteFocus({
  targetId,
  area,
  pendingRef,
}: {
  targetId: string
  area: Area
  pendingRef: RefObject<Area | null>
}) {
  useEffect(() => {
    if (pendingRef.current !== area) return
    pendingRef.current = null
    document.getElementById(targetId)?.focus()
  }, [area, pendingRef, targetId])
  return null
}

export interface AppShellProps {
  scope: SessionScope
  account?: MeRead | null
  offlineReady?: boolean
  offline?: boolean
  store?: SessionStore
  workerRegistration?: Promise<WorkerRegistrationResult> | WorkerRegistrationResult | null
  /** A área cujo título recebe o foco quando o app abre vindo de uma página pública. */
  initialFocus?: Area | null
  onLoggedOut?: () => void
}

const HEADING_OF: Record<Area, string> = {
  headquarters: HEADQUARTERS_HEADING_ID,
  campaigns: CAMPAIGNS_HEADING_ID,
  subjects: SUBJECTS_HEADING_ID,
  flashcards: FLASHCARDS_HEADING_ID,
  journal: JOURNAL_HEADING_ID,
  drafts: DRAFTS_HEADING_ID,
  sessions: SESSIONS_HEADING_ID,
}

function areaForRoute(route: AppRoute): Area | null {
  switch (route.kind) {
    case 'headquarters':
    case 'campaigns':
    case 'subjects':
    case 'flashcards':
    case 'journal':
    case 'drafts':
    case 'sessions':
      return route.kind
    default:
      return null
  }
}

type UpdateSlot =
  | { status: 'loading' }
  | { status: 'unsupported' | 'failed' }
  | { status: 'registered'; controller: UpdateController }

/**
 * Shell privado da conta autenticada: uma única árvore por `accountId + epoch`,
 * único `<main>`, único `TutorPanel`/`KairyaBubble`/`SoundInvite`, QG montado/oculto
 * sem receber foco quando oculto, e porta única de atividade + flushers R7.
 */
export function AppShell({
  scope,
  account = null,
  offlineReady = false,
  offline = false,
  store,
  workerRegistration = null,
  initialFocus = null,
  onLoggedOut,
}: AppShellProps) {
  const t = useT()
  const route = useAppRoute()
  const activeArea = areaForRoute(route)
  const { stopVoice } = useAudio()

  const headquarters = useRef<HeadquartersHandle>(null)
  const campaigns = useRef<LanternTrailHandle>(null)
  const tutorPanel = useRef<TutorPanelHandle>(null)
  const pendingLazyFocus = useRef<Area | null>(initialFocus)

  const [flashcardsSection, setFlashcardsSection] = useState<FlashcardsSection | undefined>(
    undefined,
  )
  const [quizSubjectId, setQuizSubjectId] = useState<number | null>(null)
  const [planResourceKey, setPlanResourceKey] = useState<string | undefined>(undefined)
  const [accountTab, setAccountTab] = useState<AccountTabId>('profile')
  const [dueFlashcardsCount, setDueFlashcardsCount] = useState(0)
  const [pendingSyncCount, setPendingSyncCount] = useState(0)
  const [syncingOffline, setSyncingOffline] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)

  useEffect(() => {
    let active = true
    void Promise.all([countLocalDueCards(scope), listOutbox(scope)])
      .then(([count, outbox]) => {
        if (active) {
          setDueFlashcardsCount(count)
          setPendingSyncCount(outbox.length)
        }
      })
      .catch(() => {
        if (active) {
          setDueFlashcardsCount(0)
          setPendingSyncCount(0)
        }
      })
    return () => {
      active = false
    }
  }, [scope, activeArea])

  const activity = useMemo(() => new ActivityCoordinator(), [])
  const activitySnapshot = useSyncExternalStore(activity.subscribe, activity.getSnapshot)

  const [browserOffline, setBrowserOffline] = useState(() => !navigator.onLine)
  useEffect(() => {
    const syncOnline = () => setBrowserOffline(!navigator.onLine)
    window.addEventListener('online', syncOnline)
    window.addEventListener('offline', syncOnline)
    return () => {
      window.removeEventListener('online', syncOnline)
      window.removeEventListener('offline', syncOnline)
    }
  }, [])

  const [installController, setInstallController] = useState<InstallController | null>(null)
  useEffect(() => {
    let active = true
    let created: InstallController | null = null
    void Promise.resolve().then(() => {
      if (!active) return
      created = new InstallController({
        target: window,
        navigator: navigator as { install?: () => Promise<unknown>; standalone?: boolean },
        media: window.matchMedia('(display-mode: standalone)'),
      })
      setInstallController(created)
    })
    return () => {
      active = false
      created?.dispose()
    }
  }, [])

  const [updateSlot, setUpdateSlot] = useState<UpdateSlot>({ status: 'loading' })
  useEffect(() => {
    let active = true
    let controller: UpdateController | null = null
    const setup = async () => {
      if (workerRegistration === null) {
        setUpdateSlot({ status: 'unsupported' })
        return
      }
      const result = await workerRegistration
      if (!active) return
      if (result.status !== 'registered' || !('serviceWorker' in navigator)) {
        setUpdateSlot({ status: result.status === 'failed' ? 'failed' : 'unsupported' })
        return
      }
      controller = new UpdateController({
        registration: result.registration,
        container: navigator.serviceWorker,
        activity,
        getScope: () => scope,
      })
      setUpdateSlot({ status: 'registered', controller })
    }
    void setup()
    return () => {
      active = false
      controller?.dispose()
    }
  }, [workerRegistration, activity, scope])

  const navigateArea = useCallback(
    (next: Area, options?: { clearDraftRouting?: boolean; accountTab?: AccountTabId }) => {
      stopVoice()
      flushSync(() => {
        if (options?.clearDraftRouting !== false) {
          setFlashcardsSection(undefined)
          setQuizSubjectId(null)
          setPlanResourceKey(undefined)
        }
        setAccountTab(options?.accountTab ?? 'profile')
        navigate(APP_PATHS[next])
      })
      const heading = document.getElementById(HEADING_OF[next])
      if (heading !== null) {
        pendingLazyFocus.current = null
        heading.focus()
      } else {
        pendingLazyFocus.current = next
      }
    },
    [stopVoice],
  )

  const handleOpenDraftTarget = useCallback(
    async (target: DraftEditorTarget) => {
      const openMissionDraft = (resourceKey: string) => {
        navigateArea('headquarters')
        const missionId = /^[^:]+:mission:(\d+)$/u.exec(resourceKey)?.[1]
        if (missionId !== undefined) {
          const item = document.querySelector<HTMLElement>(
            `[data-mission-id="${missionId}"] h3, [data-mission-id="${missionId}"] h4`,
          )
          item?.focus()
        }
      }
      const editors: DraftEditors = {
        'tutor-message': () => {
          tutorPanel.current?.open()
        },
        evidence: openMissionDraft,
        reschedule: openMissionDraft,
        'weekly-plan': (resourceKey) => {
          flushSync(() => {
            setPlanResourceKey(resourceKey)
            setFlashcardsSection(undefined)
            setQuizSubjectId(null)
          })
          navigateArea('campaigns', { clearDraftRouting: false })
        },
        'card-editor': () => {
          flushSync(() => {
            setFlashcardsSection('editor')
            setQuizSubjectId(null)
            setPlanResourceKey(undefined)
          })
          navigateArea('flashcards', { clearDraftRouting: false })
        },
        'card-suggestion': () => {
          flushSync(() => {
            setFlashcardsSection('suggestions')
            setQuizSubjectId(null)
            setPlanResourceKey(undefined)
          })
          navigateArea('flashcards', { clearDraftRouting: false })
        },
        'create-mission': () => {
          navigateArea('headquarters')
        },
      }
      await openDraftEditor(target, editors)
    },
    [navigateArea],
  )

  const handleActionConfirmed = useCallback(() => {
    headquarters.current?.refresh()
    campaigns.current?.refresh()
  }, [])

  const handleStartQuiz = useCallback(
    (subjectId: number) => {
      flushSync(() => {
        setFlashcardsSection('quiz')
        setQuizSubjectId(subjectId)
        setPlanResourceKey(undefined)
      })
      navigateArea('flashcards', { clearDraftRouting: false })
    },
    [navigateArea],
  )

  const handleRetrySync = useCallback(async () => {
    setSyncingOffline(true)
    try {
      await syncPendingReviews(scope, activity, (events, capturedScope) =>
        syncReviewsApi(capturedScope, { events }),
      )
      const [count, outbox] = await Promise.all([countLocalDueCards(scope), listOutbox(scope)])
      setDueFlashcardsCount(count)
      setPendingSyncCount(outbox.length)
      headquarters.current?.refresh()
      campaigns.current?.refresh()
    } catch {
      // Falha silenciosa: o banner permanece visível para nova tentativa.
    } finally {
      setBrowserOffline(!navigator.onLine)
      setSyncingOffline(false)
    }
  }, [activity, scope])

  const isOffline = offline || browserOffline

  return (
    <div className="min-h-screen bg-bg-canvas text-text-primary lg:flex">
      <SideNav
        active={activeArea}
        onNavigate={(area) => navigateArea(area)}
        dueFlashcardsCount={dueFlashcardsCount}
        onFeedback={activeArea === null ? undefined : () => setFeedbackOpen(true)}
      />
      <FeedbackDialog
        open={feedbackOpen && activeArea !== null}
        screen={activeArea ?? 'headquarters'}
        scope={scope}
        onClose={() => setFeedbackOpen(false)}
      />
      <div className="headquarters-layout min-w-0 flex-1 lg:flex">
        <main className="area-main area-main--fab-clearance mx-auto w-full min-w-0 max-w-6xl flex-1 px-4 pt-8 lg:px-6 lg:py-8 xl:p-8">
          {updateSlot.status === 'registered' && (
            <div className="mb-4">
              <UpdateNotice
                registration="registered"
                controller={updateSlot.controller}
                input={{
                  scope,
                  busy: activitySnapshot.busy,
                  flush: () => flushLocalWrites(scope),
                }}
              />
            </div>
          )}

          {(isOffline || pendingSyncCount > 0 || activitySnapshot.frozen) && (
            <div className="mb-4 flex flex-col gap-2">
              <OfflineStatusBanner
                offline={isOffline}
                pendingSyncCount={pendingSyncCount}
                syncing={syncingOffline}
                onRetrySync={() => {
                  void handleRetrySync()
                }}
              />
              {activitySnapshot.frozen && (
                <p
                  role="alert"
                  className="rounded-ui border border-border-strong bg-bg-raised p-3 text-sm text-feedback-danger"
                >
                  {t('shell.frozenNotice')}
                </p>
              )}
            </div>
          )}

          <SoundInvite />
          <KairyaBubble />

          <ErrorBoundary resetKey={route.kind}>
            <Headquarters
              ref={headquarters}
              hidden={route.kind !== 'headquarters'}
              scope={scope}
              activity={activity}
              onOpenFlashcards={() => navigateArea('flashcards')}
              onConfigureReminders={() => navigateArea('sessions', { accountTab: 'coaching' })}
              onTalkToKairya={() => tutorPanel.current?.open()}
            />
            {route.kind === 'headquarters' && (
              <LazyRouteFocus
                targetId={HEADQUARTERS_HEADING_ID}
                area="headquarters"
                pendingRef={pendingLazyFocus}
              />
            )}

            {route.kind === 'campaigns' && (
              <Campaigns
                ref={campaigns}
                scope={scope}
                activity={activity}
                initialResourceKey={planResourceKey}
                onOpenHeadquarters={() => navigateArea('headquarters')}
              />
            )}

            {route.kind === 'subjects' && (
              <Suspense fallback={<StatusLine>{t('ui.loading')}</StatusLine>}>
                <LazySubjects
                  scope={scope}
                  activity={activity}
                  readOnly={activitySnapshot.frozen}
                  onStartQuiz={handleStartQuiz}
                />
                <LazyRouteFocus
                  targetId={SUBJECTS_HEADING_ID}
                  area="subjects"
                  pendingRef={pendingLazyFocus}
                />
              </Suspense>
            )}

            {route.kind === 'journal' && (
              <Suspense fallback={<StatusLine>{t('ui.loading')}</StatusLine>}>
                <LazyJournal
                  scope={scope}
                  isOffline={isOffline}
                  onOpenHeadquarters={() => navigateArea('headquarters')}
                  onOpenFlashcards={() => navigateArea('flashcards')}
                  onOpenMission={(missionId) => {
                    navigateArea('headquarters')
                    // A missão do ciclo pode não estar no quadro: aí só navega.
                    document
                      .querySelector<HTMLElement>(
                        `[data-mission-id="${missionId}"] [data-testid="mission-instructions"]`,
                      )
                      ?.focus()
                  }}
                  onPlanWithKairya={() =>
                    tutorPanel.current?.open({ prefill: t('progression.week.plan.prompt') })
                  }
                />
                <LazyRouteFocus
                  targetId={JOURNAL_HEADING_ID}
                  area="journal"
                  pendingRef={pendingLazyFocus}
                />
              </Suspense>
            )}

            {route.kind === 'flashcards' && (
              <Suspense fallback={<StatusLine>{t('ui.loading')}</StatusLine>}>
                <LazyFlashcards
                  scope={scope}
                  activity={activity}
                  initialDeckId={route.deckId}
                  initialSection={flashcardsSection}
                  initialQuizSubjectId={quizSubjectId}
                  readOnly={activitySnapshot.frozen}
                  onDueCountChange={setDueFlashcardsCount}
                  onReward={() => headquarters.current?.refresh()}
                  onOpenSubjects={() => navigateArea('subjects')}
                />
                <LazyRouteFocus
                  targetId={FLASHCARDS_HEADING_ID}
                  area="flashcards"
                  pendingRef={pendingLazyFocus}
                />
              </Suspense>
            )}

            {route.kind === 'drafts' && (
              <Suspense fallback={<StatusLine>{t('ui.loading')}</StatusLine>}>
                <LazyDrafts
                  scope={scope}
                  activity={activity}
                  readOnly={activitySnapshot.frozen}
                  onOpen={handleOpenDraftTarget}
                />
                <LazyRouteFocus
                  targetId={DRAFTS_HEADING_ID}
                  area="drafts"
                  pendingRef={pendingLazyFocus}
                />
              </Suspense>
            )}

            {route.kind === 'sessions' && (
              <div className="flex flex-col gap-6">
                <Suspense fallback={<StatusLine>{t('ui.loading')}</StatusLine>}>
                  <LazySessionsPage
                    scope={scope}
                    account={account}
                    offlineReady={offlineReady}
                    activity={activity}
                    store={store}
                    readOnly={activitySnapshot.frozen}
                    initialTab={accountTab}
                    onLoggedOut={onLoggedOut}
                  />
                  <LazyRouteFocus
                    targetId={SESSIONS_HEADING_ID}
                    area="sessions"
                    pendingRef={pendingLazyFocus}
                  />
                </Suspense>
                {(updateSlot.status === 'unsupported' || updateSlot.status === 'failed') && (
                  <UpdateNotice registration={updateSlot.status} />
                )}
              </div>
            )}

            {route.kind === 'not-found' && (
              <Suspense fallback={<StatusLine>{t('ui.loading')}</StatusLine>}>
                <LazyNotFoundPage
                  homeHref={APP_PATHS.headquarters}
                  onNavigateHome={() => navigateArea('headquarters')}
                />
              </Suspense>
            )}
          </ErrorBoundary>

          {installController !== null && (
            <div className="mt-6">
              <InstallNotice controller={installController} />
            </div>
          )}
          <div aria-hidden="true" className="mb-4 h-16 lg:hidden" />
        </main>

        <TutorPanel
          ref={tutorPanel}
          scope={scope}
          activity={activity}
          onActionConfirmed={handleActionConfirmed}
          boardHref={route.kind === 'headquarters' ? '#missions-heading' : undefined}
          onGoToBoard={
            route.kind !== 'headquarters' ? () => navigateArea('headquarters') : undefined
          }
          campaignsHref={route.kind === 'campaigns' ? `#${CAMPAIGNS_HEADING_ID}` : undefined}
          onGoToCampaigns={route.kind !== 'campaigns' ? () => navigateArea('campaigns') : undefined}
        />
      </div>
    </div>
  )
}
