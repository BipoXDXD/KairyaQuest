import {
  useEffect,
  useId,
  useImperativeHandle,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type Ref,
} from 'react'
import { useAudio } from '../../shared/audio/useAudio'
import type { MessageKey } from '../../shared/i18n/catalog'
import { LoadFailureMessage } from '../../shared/i18n/LoadFailureMessage'
import { useT, type Translate } from '../../shared/i18n/useT'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import { Badge, Button, Panel, Skeleton, StatusLine } from '../../shared/ui'
import { useKairya } from '../kairya'
import { CosmeticEmblem } from './CosmeticEmblem'
import {
  isCosmeticRequirementKey,
  isEmblemCode,
  isTitleCode,
  type CosmeticItem,
  type CosmeticsRead,
  type CosmeticsUpdate,
  type EmblemCode,
  type TitleCode,
} from './cosmeticsApi'
import { useCosmetics, type CosmeticsSaveError, type CosmeticsState } from './useCosmetics'

export interface DojoCosmeticsPanelHandle {
  refresh: () => void
}

export interface DojoCosmeticsPanelProps {
  scope?: SessionScope
  activity?: ActivityPort
  readOnly?: boolean
  ref?: Ref<DojoCosmeticsPanelHandle>
}

export interface EquippedCosmeticBadgeHandle {
  refresh: () => void
}

export interface EquippedCosmeticBadgeProps {
  /** Quando informado, evita chamada duplicada ao endpoint de cosméticos. */
  cosmetics?: CosmeticsRead | null
  showWhenEmpty?: boolean
  ref?: Ref<EquippedCosmeticBadgeHandle>
}

const UNMANAGED_SNAPSHOT: ActivitySnapshot = Object.freeze({
  revision: 0,
  busy: false,
  frozen: false,
})
const noop = () => undefined
const unmanagedAcquire = () => noop
const UNMANAGED_ACTIVITY: ActivityPort = {
  getSnapshot: () => UNMANAGED_SNAPSHOT,
  subscribe: () => noop,
  tryStart: unmanagedAcquire,
  tryFreeze: unmanagedAcquire,
}

const SAVE_ERROR_KEY: Record<CosmeticsSaveError, MessageKey> = {
  locked: 'progression.cosmetics.error.locked',
  offline: 'progression.cosmetics.error.offline',
  failed: 'progression.cosmetics.error.saveFailed',
}

function titleText(code: string, t: Translate): { name: string; description: string } {
  if (!isTitleCode(code)) {
    return { name: code, description: '' }
  }
  return {
    name: t(`progression.cosmetics.items.${code}.name`),
    description: t(`progression.cosmetics.items.${code}.description`),
  }
}

function emblemText(code: string, t: Translate): { name: string; description: string } {
  if (!isEmblemCode(code)) {
    return { name: code, description: '' }
  }
  return {
    name: t(`progression.cosmetics.items.${code}.name`),
    description: t(`progression.cosmetics.items.${code}.description`),
  }
}

function itemText(item: CosmeticItem, t: Translate): { name: string; description: string } {
  return item.kind === 'title' ? titleText(item.code, t) : emblemText(item.code, t)
}

function requirementText(key: string, t: Translate): string {
  if (!isCosmeticRequirementKey(key)) return key
  return t(`progression.cosmetics.requirements.${key}`)
}

function CosmeticCard({
  item,
  controlsDisabled,
  saving,
  isPending,
  onToggle,
}: {
  item: CosmeticItem
  controlsDisabled: boolean
  saving: boolean
  isPending: boolean
  onToggle: (item: CosmeticItem) => void
}): ReactElement {
  const t = useT()
  const { name, description } = itemText(item, t)
  const statusTone = item.equipped ? 'action' : item.unlocked ? 'success' : 'neutral'
  const statusKey: MessageKey = item.equipped
    ? 'progression.cosmetics.status.equipped'
    : item.unlocked
      ? 'progression.cosmetics.status.unlocked'
      : 'progression.cosmetics.status.locked'
  const actionKey: MessageKey = item.equipped
    ? 'progression.cosmetics.action.unequip'
    : 'progression.cosmetics.action.equip'
  const actionAriaKey: MessageKey = item.equipped
    ? 'progression.cosmetics.action.unequipLabel'
    : 'progression.cosmetics.action.equipLabel'

  return (
    <li
      data-testid={`cosmetic-item-${item.code}`}
      data-unlocked={String(item.unlocked)}
      data-equipped={String(item.equipped)}
      className={`flex flex-col justify-between gap-3 rounded-ui border p-4 ${
        item.equipped
          ? 'border-action-primary bg-bg-raised'
          : item.unlocked
            ? 'border-border-subtle bg-bg-surface'
            : 'border-border-subtle bg-bg-canvas'
      }`}
    >
      <div className="flex items-start gap-3">
        {item.kind === 'emblem' && (
          <span
            className={`inline-flex shrink-0 items-center justify-center rounded-ui border p-2 ${
              item.equipped
                ? 'border-action-primary bg-bg-surface text-action-primary shadow-glow-lantern'
                : item.unlocked
                  ? 'border-border-strong bg-bg-raised text-action-primary'
                  : 'border-border-subtle bg-bg-raised text-text-muted opacity-60'
            }`}
          >
            <CosmeticEmblem code={item.code} size="lg" />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-text-primary">{name}</span>
            <Badge tone={statusTone} data-testid={`cosmetic-status-${item.code}`}>
              {t(statusKey)}
            </Badge>
          </div>
          {description !== '' && <p className="text-sm text-text-muted">{description}</p>}
          <p className="text-sm text-text-muted">
            {t('progression.cosmetics.requirementLabel', {
              requirement: requirementText(item.requirement_key, t),
            })}
          </p>
        </div>
      </div>

      <div className="flex justify-end">
        <Button
          variant="secondary"
          data-testid={`cosmetic-action-${item.code}`}
          aria-label={t(actionAriaKey, { name })}
          loading={isPending}
          disabled={!item.unlocked || controlsDisabled || (saving && !isPending)}
          onClick={() => onToggle(item)}
        >
          {t(actionKey)}
        </Button>
      </div>
    </li>
  )
}

function CurrentLoadoutSummary({ cosmetics }: { cosmetics: CosmeticsRead }): ReactElement {
  const t = useT()
  const equippedTitleName =
    cosmetics.equipped_title_code !== null
      ? titleText(cosmetics.equipped_title_code, t).name
      : t('progression.cosmetics.noneEquipped')
  const equippedEmblemName =
    cosmetics.equipped_emblem_code !== null
      ? emblemText(cosmetics.equipped_emblem_code, t).name
      : t('progression.cosmetics.noneEquipped')

  return (
    <div
      data-testid="cosmetics-current-loadout"
      className="flex flex-col gap-3 rounded-ui border border-border-subtle bg-bg-raised p-4"
    >
      <p className="font-bold text-text-primary">
        {t('progression.cosmetics.currentLoadoutTitle')}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-sm text-text-muted">
            {t('progression.cosmetics.currentTitleLabel')}
          </span>
          <span data-testid="cosmetics-equipped-title" className="font-bold text-text-primary">
            {equippedTitleName}
          </span>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-sm text-text-muted">
            {t('progression.cosmetics.currentEmblemLabel')}
          </span>
          <span
            data-testid="cosmetics-equipped-emblem"
            className="flex items-center gap-2 font-bold text-text-primary"
          >
            {cosmetics.equipped_emblem_code !== null && (
              <span className="inline-flex shrink-0 items-center justify-center rounded-ui border border-action-primary bg-bg-surface p-1 text-action-primary shadow-glow-lantern">
                <CosmeticEmblem code={cosmetics.equipped_emblem_code} size="md" />
              </span>
            )}
            <span>{equippedEmblemName}</span>
          </span>
        </div>
      </div>
    </div>
  )
}

function CosmeticsLoaded({
  cosmetics,
  refreshFailed,
  readOnly,
  controlsDisabled,
  saving,
  saved,
  saveError,
  pendingCode,
  onReload,
  onToggle,
}: {
  cosmetics: CosmeticsRead
  refreshFailed: boolean
  readOnly: boolean
  controlsDisabled: boolean
  saving: boolean
  saved: boolean
  saveError: CosmeticsSaveError | null
  pendingCode: string | null
  onReload: () => void
  onToggle: (item: CosmeticItem) => void
}): ReactElement {
  const t = useT()
  const titlesHeadingId = useId()
  const emblemsHeadingId = useId()

  return (
    <div className="flex flex-col gap-4">
      {refreshFailed && (
        <div
          role="alert"
          data-testid="cosmetics-stale"
          className="flex flex-wrap items-center justify-between gap-2 rounded-ui border border-border-subtle bg-bg-raised p-3 text-sm"
        >
          <p className="text-action-primary">{t('progression.cosmetics.refreshFailed')}</p>
          <Button data-testid="cosmetics-refresh" onClick={onReload}>
            {t('progression.cosmetics.refresh')}
          </Button>
        </div>
      )}

      {readOnly && (
        <p data-testid="cosmetics-readonly-notice" className="text-sm text-text-muted">
          {t('progression.cosmetics.readOnlyNotice')}
        </p>
      )}

      <CurrentLoadoutSummary cosmetics={cosmetics} />

      {saveError !== null && (
        <p role="alert" data-testid="cosmetics-save-error" className="text-sm text-feedback-danger">
          {t(SAVE_ERROR_KEY[saveError])}
        </p>
      )}

      <div className={saving || saved ? undefined : 'sr-only'}>
        <StatusLine tone={saved ? 'success' : 'neutral'} data-testid="cosmetics-save-status">
          {saving
            ? t('progression.cosmetics.saving')
            : saved
              ? t('progression.cosmetics.saved')
              : ''}
        </StatusLine>
      </div>

      <section aria-labelledby={titlesHeadingId} className="flex flex-col gap-3">
        <h3 id={titlesHeadingId} className="text-lg text-text-primary">
          {t('progression.cosmetics.titlesSection')}
        </h3>
        <ul role="list" className="grid gap-3 sm:grid-cols-2">
          {cosmetics.titles.map((item) => (
            <CosmeticCard
              key={item.code}
              item={item}
              controlsDisabled={controlsDisabled}
              saving={saving}
              isPending={pendingCode === item.code}
              onToggle={onToggle}
            />
          ))}
        </ul>
      </section>

      <section aria-labelledby={emblemsHeadingId} className="flex flex-col gap-3">
        <h3 id={emblemsHeadingId} className="text-lg text-text-primary">
          {t('progression.cosmetics.emblemsSection')}
        </h3>
        <ul role="list" className="grid gap-3 sm:grid-cols-2">
          {cosmetics.emblems.map((item) => (
            <CosmeticCard
              key={item.code}
              item={item}
              controlsDisabled={controlsDisabled}
              saving={saving}
              isPending={pendingCode === item.code}
              onToggle={onToggle}
            />
          ))}
        </ul>
      </section>
    </div>
  )
}

function CosmeticsBody({
  state,
  readOnly,
  controlsDisabled,
  saving,
  saved,
  saveError,
  pendingCode,
  onReload,
  onToggle,
}: {
  state: CosmeticsState
  readOnly: boolean
  controlsDisabled: boolean
  saving: boolean
  saved: boolean
  saveError: CosmeticsSaveError | null
  pendingCode: string | null
  onReload: () => void
  onToggle: (item: CosmeticItem) => void
}): ReactElement {
  const t = useT()
  switch (state.status) {
    case 'loading':
      return (
        <Skeleton
          lines={4}
          label={t('progression.cosmetics.loading')}
          data-testid="cosmetics-loading"
        />
      )
    case 'error':
      return (
        <div
          role="alert"
          data-testid="cosmetics-error"
          className="flex flex-col items-start gap-2 text-sm"
        >
          <p className="text-feedback-danger">
            <LoadFailureMessage
              failure={state.failure}
              unexpected="progression.cosmetics.unexpectedFailure"
            />
          </p>
          <Button data-testid="cosmetics-retry" onClick={onReload}>
            {t('progression.cosmetics.retry')}
          </Button>
        </div>
      )
    case 'loaded':
      return (
        <CosmeticsLoaded
          cosmetics={state.cosmetics}
          refreshFailed={state.refreshFailed}
          readOnly={readOnly}
          controlsDisabled={controlsDisabled}
          saving={saving}
          saved={saved}
          saveError={saveError}
          pendingCode={pendingCode}
          onReload={onReload}
          onToggle={onToggle}
        />
      )
  }
}

/**
 * Painel de seleção de cosméticos do dojo: exibe loadout atual, 6 títulos e 6
 * emblemas com requisito explícito, ações de equipar/desequipar e modo somente leitura.
 */
export function DojoCosmeticsPanel({
  scope,
  activity = UNMANAGED_ACTIVITY,
  readOnly = false,
  ref,
}: DojoCosmeticsPanelProps): ReactElement {
  const t = useT()
  const { playSfx } = useAudio()
  const { dispatch } = useKairya()
  const headingId = useId()
  const activitySnapshot = useSyncExternalStore(activity.subscribe, activity.getSnapshot)
  const [offline, setOffline] = useState(() => !navigator.onLine)
  const [pendingCode, setPendingCode] = useState<string | null>(null)
  const { state, saving, saved, saveError, reload, refresh, equip } = useCosmetics()

  useImperativeHandle(ref, () => ({ refresh }), [refresh])

  useEffect(() => {
    const onLineChanged = () => setOffline(!navigator.onLine)
    window.addEventListener('online', onLineChanged)
    window.addEventListener('offline', onLineChanged)
    return () => {
      window.removeEventListener('online', onLineChanged)
      window.removeEventListener('offline', onLineChanged)
    }
  }, [])

  const controlsDisabled = activitySnapshot.frozen || readOnly || offline

  function handleToggle(item: CosmeticItem): void {
    const release = activity.tryStart()
    if (release === null) return
    const equipping = !item.equipped
    const payload: CosmeticsUpdate =
      item.kind === 'title'
        ? { equipped_title_code: equipping ? (item.code as TitleCode) : null }
        : { equipped_emblem_code: equipping ? (item.code as EmblemCode) : null }

    setPendingCode(item.code)
    void equip(payload, scope)
      .then((ok) => {
        if (ok && equipping) {
          playSfx('cosmetic_equip')
          dispatch({ type: 'say', topic: 'cosmeticEquipped' })
        }
      })
      .finally(() => {
        release()
        setPendingCode(null)
      })
  }

  return (
    <Panel as="section" aria-labelledby={headingId} data-testid="dojo-cosmetics-panel">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={headingId} className="text-xl text-text-primary">
            {t('progression.cosmetics.title')}
          </h2>
          <p className="text-sm text-text-muted">{t('progression.cosmetics.subtitle')}</p>
        </div>
        <CosmeticsBody
          state={state}
          readOnly={readOnly}
          controlsDisabled={controlsDisabled}
          saving={saving}
          saved={saved}
          saveError={saveError}
          pendingCode={pendingCode}
          onReload={reload}
          onToggle={handleToggle}
        />
      </div>
    </Panel>
  )
}

/**
 * Selo compacto do título e emblema equipados para exibição no QG.
 * Aceita `cosmetics` diretamente para evitar requisições duplicadas.
 */
export function EquippedCosmeticBadge({
  cosmetics,
  showWhenEmpty = false,
  ref,
}: EquippedCosmeticBadgeProps): ReactElement | null {
  const t = useT()
  const { state, refresh } = useCosmetics({ enabled: cosmetics === undefined })

  useImperativeHandle(ref, () => ({ refresh }), [refresh])

  const resolved =
    cosmetics !== undefined ? cosmetics : state.status === 'loaded' ? state.cosmetics : null

  if (resolved === null) return null

  const titleCode = resolved.equipped_title_code
  const emblemCode = resolved.equipped_emblem_code

  if (titleCode === null && emblemCode === null) {
    if (!showWhenEmpty) return null
    return (
      <span
        data-testid="equipped-cosmetic-badge"
        data-empty="true"
        className="inline-flex items-center gap-2 rounded-pill border border-border-subtle bg-bg-raised px-3 py-1 text-sm text-text-muted"
      >
        {t('progression.cosmetics.noneEquipped')}
      </span>
    )
  }

  const parts: string[] = []
  if (titleCode !== null) parts.push(titleText(titleCode, t).name)
  if (emblemCode !== null) parts.push(emblemText(emblemCode, t).name)
  const summary = parts.join(' · ')

  return (
    <span
      data-testid="equipped-cosmetic-badge"
      aria-label={t('progression.cosmetics.badge.ariaLabel', { summary })}
      className="inline-flex items-center gap-2 rounded-pill border border-action-primary bg-bg-raised px-3 py-1 text-sm font-bold text-text-primary"
    >
      {emblemCode !== null && (
        <span className="text-action-primary">
          <CosmeticEmblem code={emblemCode} size="sm" />
        </span>
      )}
      {titleCode !== null && <span>{titleText(titleCode, t).name}</span>}
      {titleCode === null && emblemCode !== null && <span>{emblemText(emblemCode, t).name}</span>}
    </span>
  )
}
