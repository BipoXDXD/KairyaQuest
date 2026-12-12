import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { ApiError } from '../../shared/api/client'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import { Badge, Button, Field, Panel, Skeleton, StatusLine } from '../../shared/ui'
import { useKairya } from '../kairya'
import {
  fetchCoachingPreferences,
  updateCoachingPreferences,
  type CoachingIntensity,
  type CoachingPreferencesRead,
} from './preferencesApi'

export interface CoachingPreferencesSectionProps {
  scope: SessionScope
  activity?: ActivityPort
  readOnly?: boolean
  /** Chamado depois de cada gravação aceita. */
  onSaved?: () => void
}

const DEFAULT_QUIET_START_HOUR = 22
const DEFAULT_QUIET_END_HOUR = 7

const INTENSITY_OPTIONS: readonly {
  value: CoachingIntensity
  labelKey: MessageKey
  descriptionKey: MessageKey
}[] = [
  {
    value: 'gentle',
    labelKey: 'auth.prefs.intensity.gentle',
    descriptionKey: 'auth.prefs.intensity.gentleDesc',
  },
  {
    value: 'balanced',
    labelKey: 'auth.prefs.intensity.balanced',
    descriptionKey: 'auth.prefs.intensity.balancedDesc',
  },
  {
    value: 'firm',
    labelKey: 'auth.prefs.intensity.firm',
    descriptionKey: 'auth.prefs.intensity.firmDesc',
  },
]

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, hour) => ({
  value: hour,
  label: `${String(hour).padStart(2, '0')}:00`,
}))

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

export function CoachingPreferencesSection(props: CoachingPreferencesSectionProps) {
  const { scope } = props
  return (
    <ScopedCoachingPreferencesSection
      key={`${scope.accountId}:${scope.sessionId}:${String(scope.epoch)}:${scope.offlineUntil}`}
      {...props}
    />
  )
}

function ScopedCoachingPreferencesSection({
  scope,
  activity = UNMANAGED_ACTIVITY,
  readOnly = false,
  onSaved,
}: CoachingPreferencesSectionProps) {
  const t = useT()
  const { dispatch } = useKairya()
  const headingId = useId()
  const intensityLegendId = useId()
  const activitySnapshot = useSyncExternalStore(activity.subscribe, activity.getSnapshot)

  const [offline, setOffline] = useState(() => !navigator.onLine)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    const onLineChanged = () => setOffline(!navigator.onLine)
    window.addEventListener('online', onLineChanged)
    window.addEventListener('offline', onLineChanged)
    return () => {
      mountedRef.current = false
      window.removeEventListener('online', onLineChanged)
      window.removeEventListener('offline', onLineChanged)
    }
  }, [])

  const [loadState, setLoadState] = useState<'loading' | 'error' | 'loaded'>('loading')
  const [reloadToken, setReloadToken] = useState(0)

  const [intensity, setIntensity] = useState<CoachingIntensity>('balanced')
  const [remindersPaused, setRemindersPaused] = useState(false)
  const [quietEnabled, setQuietEnabled] = useState(false)
  const [quietStartHour, setQuietStartHour] = useState(DEFAULT_QUIET_START_HOUR)
  const [quietEndHour, setQuietEndHour] = useState(DEFAULT_QUIET_END_HOUR)
  const [isQuietNow, setIsQuietNow] = useState(false)

  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [validationError, setValidationError] = useState(false)
  const [saveErrorKey, setSaveErrorKey] = useState<MessageKey | null>(null)

  function applyPreferences(prefs: CoachingPreferencesRead) {
    setIntensity(prefs.intensity)
    setRemindersPaused(prefs.reminders_paused)
    setQuietEnabled(prefs.quiet_start_hour !== null)
    setQuietStartHour(prefs.quiet_start_hour ?? DEFAULT_QUIET_START_HOUR)
    setQuietEndHour(prefs.quiet_end_hour ?? DEFAULT_QUIET_END_HOUR)
    setIsQuietNow(prefs.is_quiet_now)
  }

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    void fetchCoachingPreferences(controller.signal)
      .then((prefs) => {
        if (!active) return
        applyPreferences(prefs)
        setLoadState('loaded')
      })
      .catch(() => {
        if (!active) return
        setLoadState('error')
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [reloadToken])

  const controlsDisabled = activitySnapshot.frozen || readOnly || offline

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || controlsDisabled) return
    setSaved(false)
    setSaveErrorKey(null)
    if (quietEnabled && quietStartHour === quietEndHour) {
      setValidationError(true)
      return
    }
    setValidationError(false)

    const release = activity.tryStart()
    if (release === null) {
      setSaveErrorKey('auth.prefs.saveError')
      return
    }
    setSaving(true)
    try {
      const updated = await updateCoachingPreferences(
        {
          intensity,
          reminders_paused: remindersPaused,
          quiet_start_hour: quietEnabled ? quietStartHour : null,
          quiet_end_hour: quietEnabled ? quietEndHour : null,
        },
        scope,
      )
      if (!mountedRef.current) return
      applyPreferences(updated)
      setSaved(true)
      dispatch({ type: 'say', topic: 'prefsSaved' })
      onSaved?.()
    } catch (error) {
      if (mountedRef.current) {
        setSaveErrorKey(
          error instanceof ApiError && (error.kind === 'network' || error.kind === 'timeout')
            ? 'auth.error.offline'
            : 'auth.prefs.saveError',
        )
      }
    } finally {
      release()
      if (mountedRef.current) setSaving(false)
    }
  }

  return (
    <Panel as="section" aria-labelledby={headingId} data-testid="coaching-preferences-section">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 id={headingId} className="text-xl text-text-primary">
              {t('auth.prefs.title')}
            </h2>
            <p className="text-sm text-text-muted">{t('auth.prefs.subtitle')}</p>
          </div>
          {loadState === 'loaded' && isQuietNow && (
            <Badge tone="neutral" data-testid="coaching-prefs-quiet-active">
              {t('auth.prefs.quiet.activeNow')}
            </Badge>
          )}
        </div>

        {loadState === 'loading' && <Skeleton lines={3} label={t('auth.prefs.loading')} />}

        {loadState === 'error' && (
          <div className="flex flex-col items-start gap-3">
            <p
              role="alert"
              data-testid="coaching-prefs-load-error"
              className="text-sm text-feedback-danger"
            >
              {t('auth.prefs.loadFailed')}
            </p>
            <Button
              variant="secondary"
              data-testid="coaching-prefs-retry"
              onClick={() => {
                setLoadState('loading')
                setReloadToken((token) => token + 1)
              }}
            >
              {t('auth.prefs.retry')}
            </Button>
          </div>
        )}

        {loadState === 'loaded' && (
          <form
            noValidate
            data-testid="coaching-prefs-form"
            onSubmit={(event) => void handleSubmit(event)}
            className="flex flex-col gap-6"
          >
            <div className="flex flex-col gap-2">
              <p id={intensityLegendId} className="font-body text-base font-bold text-text-primary">
                {t('auth.prefs.intensity.legend')}
              </p>
              <p className="text-sm text-text-muted">{t('auth.prefs.intensity.help')}</p>
              <div
                role="group"
                aria-labelledby={intensityLegendId}
                className="flex flex-wrap gap-2"
              >
                {INTENSITY_OPTIONS.map((option) => {
                  const selected = intensity === option.value
                  return (
                    <button
                      key={option.value}
                      type="button"
                      data-testid={`coaching-prefs-intensity-${option.value}`}
                      aria-pressed={selected}
                      disabled={controlsDisabled || saving}
                      onClick={() => {
                        setIntensity(option.value)
                        setSaved(false)
                        setSaveErrorKey(null)
                      }}
                      className={`inline-flex min-h-11 items-center justify-center rounded-pill border px-4 font-body text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-60 ${
                        selected
                          ? 'border-transparent bg-action-primary text-text-on-action'
                          : 'border-border-strong bg-bg-raised text-text-primary hover:border-text-primary'
                      }`}
                    >
                      {t(option.labelKey)}
                    </button>
                  )
                })}
              </div>
              <ul
                data-testid="coaching-prefs-intensity-guide"
                className="flex flex-col gap-1 text-sm text-text-muted"
              >
                {INTENSITY_OPTIONS.map((option) => (
                  <li key={option.value}>
                    {t('auth.prefs.intensity.item', {
                      label: t(option.labelKey),
                      description: t(option.descriptionKey),
                    })}
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex flex-col gap-2 rounded-ui border border-border-subtle bg-bg-raised p-4">
              <label className="flex min-h-11 cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  data-testid="coaching-prefs-pause-toggle"
                  checked={remindersPaused}
                  disabled={controlsDisabled || saving}
                  onChange={(event) => {
                    setRemindersPaused(event.target.checked)
                    setSaved(false)
                    setSaveErrorKey(null)
                  }}
                  className="h-6 w-6 shrink-0 accent-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                />
                <span className="font-body text-base font-bold text-text-primary">
                  {t('auth.prefs.pause.label')}
                </span>
              </label>
              <p data-testid="coaching-prefs-pause-reassurance" className="text-sm text-text-muted">
                {t('auth.prefs.pause.reassurance')}
              </p>
            </div>

            <fieldset className="flex flex-col gap-3 rounded-ui border border-border-subtle bg-bg-raised p-4">
              <legend className="px-2 font-body text-base font-bold text-text-primary">
                {t('auth.prefs.quiet.legend')}
              </legend>
              <p className="text-sm text-text-muted">{t('auth.prefs.quiet.help')}</p>
              <label className="flex min-h-11 cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  data-testid="coaching-prefs-quiet-toggle"
                  checked={quietEnabled}
                  disabled={controlsDisabled || saving}
                  onChange={(event) => {
                    setQuietEnabled(event.target.checked)
                    setValidationError(false)
                    setSaved(false)
                    setSaveErrorKey(null)
                  }}
                  className="h-6 w-6 shrink-0 accent-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                />
                <span className="font-body text-base text-text-primary">
                  {t('auth.prefs.quiet.toggle')}
                </span>
              </label>

              {quietEnabled && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label={t('auth.prefs.quiet.startLabel')}>
                    {(control) => (
                      <select
                        {...control}
                        data-testid="coaching-prefs-quiet-start"
                        disabled={controlsDisabled || saving}
                        value={String(quietStartHour)}
                        onChange={(event) => {
                          setQuietStartHour(Number(event.target.value))
                          setValidationError(false)
                          setSaved(false)
                          setSaveErrorKey(null)
                        }}
                      >
                        {HOUR_OPTIONS.map((opt) => (
                          <option key={opt.value} value={String(opt.value)}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>

                  <Field
                    label={t('auth.prefs.quiet.endLabel')}
                    error={validationError ? t('auth.prefs.quiet.equalError') : undefined}
                  >
                    {(control) => (
                      <select
                        {...control}
                        data-testid="coaching-prefs-quiet-end"
                        disabled={controlsDisabled || saving}
                        value={String(quietEndHour)}
                        onChange={(event) => {
                          setQuietEndHour(Number(event.target.value))
                          setValidationError(false)
                          setSaved(false)
                          setSaveErrorKey(null)
                        }}
                      >
                        {HOUR_OPTIONS.map((opt) => (
                          <option key={opt.value} value={String(opt.value)}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                </div>
              )}
            </fieldset>

            {saveErrorKey !== null && (
              <p
                role="alert"
                data-testid="coaching-prefs-save-error"
                className="text-sm text-feedback-danger"
              >
                {t(saveErrorKey)}
              </p>
            )}

            <StatusLine
              tone={saved ? 'success' : 'neutral'}
              data-testid="coaching-prefs-save-status"
            >
              {saved ? t('auth.prefs.saved') : ''}
            </StatusLine>

            <div className="flex flex-wrap gap-3">
              <Button
                type="submit"
                variant="primary"
                loading={saving}
                disabled={controlsDisabled}
                data-testid="coaching-prefs-save"
              >
                {t(saving ? 'auth.prefs.saving' : 'auth.prefs.save')}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Panel>
  )
}
