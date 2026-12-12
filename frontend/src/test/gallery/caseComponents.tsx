import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { WeekPlanEntry, WeekPlanForm } from '../../features/campaigns'
import { KairyaPresenceProvider } from '../../features/kairya'
import { EvidenceForm, MissionList, type EvidenceDraft } from '../../features/missions'
import { WeeklySummaryPanel } from '../../features/progression'
import { QueueNotice, QuotaLine } from '../../shared/ai'
import { setSessionContext } from '../../shared/api/sessionContext'
import { AudioProvider } from '../../shared/audio/AudioProvider'
import {
  RescheduleProposalCard,
  useActionKeys,
  type ActionState,
  type RescheduleMissionAction,
} from '../../features/tutoring'
import { I18nContext } from '../../shared/i18n/i18nContext'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { openLocalDatabase } from '../../shared/storage/localDatabase'
import type { SessionScope } from '../../shared/types/account'
import { Badge, type BadgeTone } from '../../shared/ui/Badge'
import { Button, type ButtonVariant } from '../../shared/ui/Button'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { EmptyState, type EmptyArt } from '../../shared/ui/EmptyState'
import { ErrorBoundary } from '../../shared/ui/ErrorBoundary'
import { Field } from '../../shared/ui/Field'
import { IconButton } from '../../shared/ui/IconButton'
import { LanguageSwitcher } from '../../shared/ui/LanguageSwitcher'
import { NavTabs } from '../../shared/ui/NavTabs'
import { Panel, type Elevation } from '../../shared/ui/Panel'
import { ProgressBar } from '../../shared/ui/ProgressBar'
import { Skeleton } from '../../shared/ui/Skeleton'
import { SoundToggle, type SoundChannel } from '../../shared/ui/SoundToggle'
import { SpeechBubble, type SpeechTone } from '../../shared/ui/SpeechBubble'
import { StatusLine, type StatusTone } from '../../shared/ui/StatusLine'

// Os componentes de cada caso da galeria. Todo texto vem do catálogo, como no
// app; a galeria reaproveita chaves que já existem em vez de criar chaves só de
// teste no catálogo de produção.

type ButtonState = 'default' | 'disabled' | 'loading'

export function ButtonCase({ variant, state }: { variant: ButtonVariant; state: ButtonState }) {
  const t = useT()
  return (
    <Button variant={variant} disabled={state === 'disabled'} loading={state === 'loading'}>
      {t('ui.dialog.cancel')}
    </Button>
  )
}

function GalleryIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor">
      <circle cx="12" cy="12" r="8" strokeWidth="2" />
    </svg>
  )
}

type IconButtonState = 'default' | 'pressed' | 'disabled' | 'loading'

export function IconButtonCase({ state }: { state: IconButtonState }) {
  const t = useT()
  return (
    <IconButton
      label={t('shell.locale.label')}
      icon={<GalleryIcon />}
      onClick={() => undefined}
      pressed={state === 'pressed' ? true : undefined}
      disabled={state === 'disabled'}
      loading={state === 'loading'}
    />
  )
}

/** `pending`: o `onConfirm` nunca resolve, e o spec clica para ver o "confirmando". */
export function ConfirmDialogCase({ pending }: { pending: boolean }) {
  const t = useT()
  return (
    <ConfirmDialog
      open
      title={t('shell.locale.label')}
      body={t('shell.locale.saveFailed', { language: t('shell.locale.en') })}
      confirmLabel={t('shell.locale.en')}
      onConfirm={() => (pending ? new Promise<void>(() => undefined) : undefined)}
      onCancel={() => undefined}
    />
  )
}

/** Painel como `section` nomeada, para o axe ver o landmark com nome. */
export function PanelCase({ elevation, glow = false }: { elevation: Elevation; glow?: boolean }) {
  const t = useT()
  const titleId = useId()
  return (
    <Panel as="section" elevation={elevation} glow={glow} aria-labelledby={titleId}>
      <h2 id={titleId}>{t('shell.locale.label')}</h2>
      <p>{t('shell.locale.saveFailed', { language: t('shell.locale.en') })}</p>
    </Panel>
  )
}

export function BadgeCase({ tone }: { tone: BadgeTone }) {
  const t = useT()
  return <Badge tone={tone}>{t('shell.locale.en')}</Badge>
}

const PROGRESS_MAX = 200

export function ProgressBarCase({ value }: { value: number }) {
  const t = useT()
  return (
    <ProgressBar
      value={value}
      max={PROGRESS_MAX}
      label={t('shell.locale.label')}
      valueText={`${value} / ${PROGRESS_MAX}`}
    />
  )
}

export function StatusLineCase({ tone }: { tone: StatusTone }) {
  const t = useT()
  return (
    <StatusLine tone={tone}>
      {t('shell.locale.saveFailed', { language: t('shell.locale.en') })}
    </StatusLine>
  )
}

/** As linhas são visíveis: a guarda do spec procura um descendente visível. */
export function SkeletonCase() {
  return <Skeleton />
}

export function SpeechBubbleCase({ tone }: { tone: SpeechTone }) {
  const t = useT()
  return (
    <SpeechBubble speaker={t('shell.locale.label')} tone={tone}>
      {t('shell.locale.saveFailed', { language: t('shell.locale.en') })}
    </SpeechBubble>
  )
}

export function EmptyStateCase({ art }: { art: EmptyArt }) {
  const t = useT()
  return (
    <EmptyState
      art={art}
      title={t('shell.locale.label')}
      body={t('shell.locale.saveFailed', { language: t('shell.locale.en') })}
      action={<Button variant="primary">{t('ui.dialog.cancel')}</Button>}
    />
  )
}

type FieldState = 'default' | 'help' | 'error' | 'raised'

export function FieldCase({ state }: { state: FieldState }) {
  const t = useT()
  const field = (
    <Field
      label={t('shell.locale.label')}
      help={state === 'help' || state === 'error' ? t('ui.loading') : undefined}
      error={
        state === 'error'
          ? t('shell.locale.saveFailed', { language: t('shell.locale.en') })
          : undefined
      }
    >
      {(control) => <input type="text" {...control} />}
    </Field>
  )
  return state === 'raised' ? <Panel elevation="raised">{field}</Panel> : field
}

type GalleryTab = 'pt' | 'en'

export function NavTabsCase() {
  const t = useT()
  const [active, setActive] = useState<GalleryTab>('pt')
  return (
    <NavTabs<GalleryTab>
      items={[
        { id: 'pt', label: t('shell.locale.ptBR') },
        { id: 'en', label: t('shell.locale.en') },
      ]}
      active={active}
      onSelect={setActive}
    />
  )
}

/**
 * `saveFails`: o `setLocale` rejeita, como faria um PATCH com 503, e o spec
 * clica em EN para ver a falha. O `I18nProvider` desta base ainda grava só no
 * navegador; a falha vem deste contexto, e não de uma rota interceptada.
 */
export function LanguageSwitcherCase({ saveFails }: { saveFails: boolean }) {
  const outer = useLocale()
  const value = useMemo(
    () =>
      saveFails
        ? {
            locale: outer.locale,
            setLocale: () => Promise.reject(new Error('galeria: falha simulada ao salvar')),
          }
        : outer,
    [outer, saveFails],
  )
  return (
    <I18nContext value={value}>
      <LanguageSwitcher />
    </I18nContext>
  )
}

export function SoundToggleCase({ channel, pressed }: { channel: SoundChannel; pressed: boolean }) {
  const [on, setOn] = useState(pressed)
  return <SoundToggle channel={channel} pressed={on} onPressedChange={setOn} />
}

function noop(): void {
  // A galeria mede o estado em repouso: nenhum dos avisos do formulário importa.
}

/**
 * O `h2` só para leitor de tela faz o papel do título da trilha, que na tela
 * real vem antes do formulário (`h3`): sem ele o axe acusa pulo de nível.
 */
function PlanContext({ children }: { children: ReactNode }) {
  const t = useT()
  return (
    <>
      <h2 className="sr-only">{t('campaigns.lantern.title')}</h2>
      {children}
    </>
  )
}

/** O estado vazio da trilha: o botão que abre o formulário. A Kairya é do pai real, e aqui vem pelo provider. */
export function WeekPlanEntryCase() {
  return (
    <KairyaPresenceProvider greeting={false}>
      <PlanContext>
        <WeekPlanEntry onCreated={noop} onExists={noop} />
      </PlanContext>
    </KairyaPresenceProvider>
  )
}

/**
 * O formulário aberto. O erro de campo, o envio e a falha vêm de interações do
 * spec (clicar em "Criar plano", com o `POST /api/plans` interceptado), pela
 * mesma decisão N3 dos outros casos: a API do componente não ganha prop só
 * para a galeria.
 */
export function WeekPlanFormCase() {
  return (
    <PlanContext>
      <WeekPlanForm onCreated={noop} onExists={noop} onCancel={noop} />
    </PlanContext>
  )
}

/** O `h2` do painel da Kairya, que na tela real vem antes do cartão (`h3`). */
function TutorContext({ children }: { children: ReactNode }) {
  const t = useT()
  return (
    <>
      <h2 className="sr-only">{t('tutoring.name')}</h2>
      {children}
    </>
  )
}

/**
 * O cartão de reagendamento em cada estado gravado da ação. Os estados em voo
 * e as falhas ("confirmando", "recusando" e as duas falhas) vêm do spec, que
 * clica em Confirmar ou Recusar com o POST interceptado.
 */
export function RescheduleProposalCase({ state }: { state: ActionState }) {
  const keys = useActionKeys()
  const action: RescheduleMissionAction = {
    id: 31,
    kind: 'reschedule_mission',
    state,
    payload: {
      mission_id: 12,
      new_deadline: '2026-10-05T21:00:00Z',
      reason: 'falta_de_tempo',
      instructions: 'Resumir o capítulo 3',
      previous_deadline: '2026-10-02T21:00:00Z',
    },
    mission_id: state === 'executada' ? 12 : null,
    error_code: state === 'falhou' ? 'reagendamento_invalido' : null,
  }
  return (
    <TutorContext>
      <RescheduleProposalCard
        action={action}
        keys={keys}
        onChanged={noop}
        onMissionCreated={noop}
        onRefresh={noop}
        boardHref="#missions-heading"
      />
    </TutorContext>
  )
}

/** O formulário de evidência, controlado como no cartão da missão. */
export function EvidenceFormCase({
  draft: initial,
  retryPending = false,
}: {
  draft: EvidenceDraft
  retryPending?: boolean
}) {
  const [draft, setDraft] = useState(initial)
  return (
    <EvidenceForm draft={draft} onChange={setDraft} disabled={false} retryPending={retryPending} />
  )
}

/**
 * O quadro de missões inteiro, como o Quartel-General o monta. As missões vêm
 * do `GET /api/missions` que o spec intercepta antes de abrir a página; os
 * estados em voo e as falhas, de um clique com o POST interceptado.
 */
export function MissionListCase() {
  // `storage={null}`: som desligado e nenhum arquivo de audio baixado.
  return (
    <AudioProvider storage={null}>
      <KairyaPresenceProvider greeting={false}>
        <MissionList />
      </KairyaPresenceProvider>
    </AudioProvider>
  )
}

/** A semana do Diário; os dados vêm do `GET /api/progress/weekly` interceptado. */
export function WeekSummaryCase({
  scope,
  isOffline = false,
}: {
  scope?: SessionScope
  isOffline?: boolean
}) {
  return (
    <WeeklySummaryPanel
      scope={scope}
      isOffline={isOffline}
      onOpenHeadquarters={noop}
      onOpenFlashcards={noop}
      onOpenMission={noop}
      onPlanWithKairya={noop}
    />
  )
}

const GALLERY_SCOPE: SessionScope = {
  accountId: 'gallery-account',
  sessionId: 'gallery-session',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

/** Com sessão local ativa, para a semana carregada virar cópia neste navegador. */
export function WeekSummaryOfflineCase() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let active = true
    void openLocalDatabase().then(async (database) => {
      await database.activateSession(GALLERY_SCOPE)
      database.close()
      if (!active) return
      setSessionContext({ scope: GALLERY_SCOPE, csrfToken: null })
      setReady(true)
    })
    return () => {
      active = false
    }
  }, [])
  return ready ? <WeekSummaryCase scope={GALLERY_SCOPE} isOffline /> : <Skeleton />
}

export function AiQueueCase({ ahead }: { ahead: number }) {
  const returnFocusTo = useRef<HTMLElement>(null)
  return <QueueNotice ahead={ahead} onCancel={() => undefined} returnFocusTo={returnFocusTo} />
}

export function AiQuotaCase({
  used,
  serviceExhausted = false,
}: {
  used: number
  serviceExhausted?: boolean
}) {
  return (
    <QuotaLine
      quota={{
        limit: 6,
        used,
        remaining: 6 - used,
        resets_at: '2035-01-02T03:00:00Z',
        service_exhausted: serviceExhausted,
      }}
    />
  )
}

function Broken({ error }: { error: Error }): ReactNode {
  throw error
}

export function ErrorBoundaryCase({ error }: { error: Error }) {
  // Nível 2: a página da galeria já tem o título principal.
  return (
    <ErrorBoundary headingLevel={2}>
      <Broken error={error} />
    </ErrorBoundary>
  )
}
