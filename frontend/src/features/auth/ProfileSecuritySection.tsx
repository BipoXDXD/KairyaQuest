import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { ApiError } from '../../shared/api/client'
import { updateCsrfToken } from '../../shared/api/sessionContext'
import type { MessageKey } from '../../shared/i18n/catalog'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import type { MeRead, SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import { Button, Field, Panel, StatusLine } from '../../shared/ui'
import * as api from './api'
import {
  MAX_DISPLAY_NAME_LENGTH,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  authErrorKey,
  displayNameValidationKey,
  isAsciiPrintableNoSpace,
  passwordValidationKey,
} from './authUi'
import { PasswordField } from './PasswordField'
import { PasswordRequirements } from './PasswordRequirements'
import type { SessionStore } from './sessionStore'

export interface ProfileSecuritySectionProps {
  scope: SessionScope
  account?: MeRead | null
  activity?: ActivityPort
  store?: SessionStore
  readOnly?: boolean
  onPasswordChanged?: (revokedSessions: number) => void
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

function profileErrorKey(error: unknown): MessageKey {
  if (error instanceof ApiError && (error.status === 400 || error.status === 422)) {
    return 'auth.profile.error.invalid'
  }
  return authErrorKey(error, 'generic')
}

function passwordErrorKey(error: unknown): MessageKey {
  if (error instanceof ApiError) {
    if (error.status === 400 && error.code === 'password_not_configured') {
      return 'auth.security.error.passwordlessAccount'
    }
    if (
      error.status === 401 ||
      error.status === 403 ||
      (error.status === 400 &&
        (error.code === 'invalid_auth_token' || error.code === 'invalid_credentials'))
    ) {
      return 'auth.security.error.wrongCurrentPassword'
    }
    if (error.status === 400 || error.status === 422) {
      return 'auth.security.error.rejected'
    }
  }
  return authErrorKey(error, 'generic')
}

export function ProfileSecuritySection(props: ProfileSecuritySectionProps) {
  const { scope } = props
  return (
    <ScopedProfileSecuritySection
      key={`${scope.accountId}:${scope.sessionId}:${String(scope.epoch)}:${scope.offlineUntil}`}
      {...props}
    />
  )
}

function ScopedProfileSecuritySection({
  scope,
  account = null,
  activity = UNMANAGED_ACTIVITY,
  store,
  readOnly = false,
  onPasswordChanged,
}: ProfileSecuritySectionProps) {
  const t = useT()
  const { locale } = useLocale()
  const profileHeadingId = useId()
  const securityHeadingId = useId()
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

  const [editedDisplayName, setEditedDisplayName] = useState<string | null>(null)
  const displayName = editedDisplayName ?? account?.display_name ?? ''
  const [profileAttempted, setProfileAttempted] = useState(false)
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileSaved, setProfileSaved] = useState(false)
  const [profileFailureKey, setProfileFailureKey] = useState<MessageKey | null>(null)

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [passwordAttempted, setPasswordAttempted] = useState(false)
  const [savingPassword, setSavingPassword] = useState(false)
  const [revokedCount, setRevokedCount] = useState<number | null>(null)
  const [passwordFailureKey, setPasswordFailureKey] = useState<MessageKey | null>(null)

  const frozen = activitySnapshot.frozen || readOnly
  const controlsDisabled = frozen || offline

  const displayNameIssue = displayNameValidationKey(displayName)
  const displayNameFieldError =
    profileAttempted && displayNameIssue !== null ? t(displayNameIssue) : undefined

  const currentPasswordIssue: MessageKey | null =
    currentPassword === ''
      ? 'auth.validation.currentPasswordRequired'
      : !isAsciiPrintableNoSpace(currentPassword)
        ? 'auth.validation.passwordInvalidChars'
        : null
  const newPasswordIssue: MessageKey | null =
    passwordValidationKey(newPassword) ??
    (newPassword === currentPassword ? 'auth.validation.passwordSameAsCurrent' : null)

  const currentPasswordFieldError =
    passwordAttempted && currentPasswordIssue !== null ? t(currentPasswordIssue) : undefined
  const newPasswordFieldError =
    passwordAttempted && newPasswordIssue !== null ? t(newPasswordIssue) : undefined

  async function handleProfileSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (savingProfile || savingPassword || controlsDisabled) return
    setProfileAttempted(true)
    setProfileFailureKey(null)
    setProfileSaved(false)
    if (displayNameIssue !== null) return

    const release = activity.tryStart()
    if (release === null) {
      setProfileFailureKey('auth.error.generic')
      return
    }
    setSavingProfile(true)
    try {
      const updated = await api.updateProfileDisplayName(displayName.trim(), scope)
      if (!mountedRef.current) return
      store?.updateAccountDisplayName(updated.display_name, scope)
      setEditedDisplayName(updated.display_name)
      setProfileAttempted(false)
      setProfileSaved(true)
    } catch (error) {
      if (mountedRef.current) {
        setProfileFailureKey(profileErrorKey(error))
      }
    } finally {
      release()
      if (mountedRef.current) setSavingProfile(false)
    }
  }

  async function handlePasswordSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (savingPassword || savingProfile || controlsDisabled) return
    setPasswordAttempted(true)
    setPasswordFailureKey(null)
    setRevokedCount(null)
    if (currentPasswordIssue !== null || newPasswordIssue !== null) return

    const release = activity.tryStart()
    if (release === null) {
      setPasswordFailureKey('auth.error.generic')
      return
    }
    setSavingPassword(true)
    try {
      const result = await api.changePassword(
        { current_password: currentPassword, new_password: newPassword },
        scope,
      )
      if (!mountedRef.current) return
      if (store !== undefined) {
        store.rotateCsrfToken(result.csrf_token, scope)
      } else {
        updateCsrfToken(result.csrf_token, scope)
      }
      setCurrentPassword('')
      setNewPassword('')
      setPasswordAttempted(false)
      setRevokedCount(result.revoked_sessions)
      onPasswordChanged?.(result.revoked_sessions)
    } catch (error) {
      if (mountedRef.current) {
        setCurrentPassword('')
        setNewPassword('')
        setPasswordFailureKey(passwordErrorKey(error))
      }
    } finally {
      release()
      if (mountedRef.current) setSavingPassword(false)
    }
  }

  const revokedStatus =
    revokedCount === null
      ? null
      : {
          key: plural(locale, revokedCount, {
            zero: 'auth.security.changed.zero',
            one: 'auth.security.changed.one',
            other: 'auth.security.changed.other',
          }),
          count: revokedCount,
        }

  return (
    <div className="flex flex-col gap-6" data-testid="auth-profile-security">
      <Panel as="section" aria-labelledby={profileHeadingId} data-testid="auth-profile-panel">
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h2 id={profileHeadingId} className="text-xl text-text-primary">
              {t('auth.profile.title')}
            </h2>
            <p className="text-sm text-text-muted">{t('auth.profile.subtitle')}</p>
          </div>

          {account?.email && (
            <p className="text-sm text-text-muted" data-testid="auth-profile-email">
              {t('auth.profile.emailLabel')}:{' '}
              <span className="text-text-primary">{account.email}</span>
            </p>
          )}

          <form
            noValidate
            data-testid="auth-profile-form"
            onSubmit={(event) => void handleProfileSubmit(event)}
            className="flex flex-col gap-4"
          >
            <Field label={t('auth.field.displayName')} error={displayNameFieldError}>
              {(control) => (
                <input
                  {...control}
                  type="text"
                  autoComplete="name"
                  maxLength={MAX_DISPLAY_NAME_LENGTH}
                  disabled={controlsDisabled || savingProfile}
                  data-testid="profile-display-name-input"
                  value={displayName}
                  onChange={(event) => {
                    setEditedDisplayName(event.target.value)
                    setProfileSaved(false)
                    setProfileFailureKey(null)
                  }}
                />
              )}
            </Field>

            {profileFailureKey !== null && (
              <p
                role="alert"
                data-testid="profile-save-error"
                className="text-sm text-feedback-danger"
              >
                {t(profileFailureKey)}
              </p>
            )}

            <div className={profileSaved ? undefined : 'sr-only'}>
              <StatusLine
                tone={profileSaved ? 'success' : 'neutral'}
                data-testid="profile-save-status"
              >
                {profileSaved ? t('auth.profile.saved') : ''}
              </StatusLine>
            </div>

            <div className="flex flex-wrap gap-3">
              <Button
                type="submit"
                variant="primary"
                loading={savingProfile}
                disabled={controlsDisabled || savingPassword}
                data-testid="profile-save-submit"
              >
                {t(savingProfile ? 'auth.profile.submitting' : 'auth.profile.submit')}
              </Button>
            </div>
          </form>
        </div>
      </Panel>

      <Panel as="section" aria-labelledby={securityHeadingId} data-testid="auth-security-panel">
        <div className="flex flex-col gap-4">
          <h2 id={securityHeadingId} className="text-xl text-text-primary">
            {t('auth.security.title')}
          </h2>

          <p
            data-testid="password-revocation-warning"
            className="rounded-ui border border-border-strong bg-bg-raised p-3 text-sm text-text-primary"
          >
            {t('auth.security.revocationWarning')}
          </p>

          <form
            noValidate
            data-testid="auth-password-change-form"
            onSubmit={(event) => void handlePasswordSubmit(event)}
            className="flex flex-col gap-4"
          >
            <PasswordField
              label={t('auth.field.currentPassword')}
              autoComplete="current-password"
              maxLength={MAX_PASSWORD_LENGTH}
              disabled={controlsDisabled || savingPassword}
              data-testid="security-current-password"
              value={currentPassword}
              onChange={(next) => {
                setCurrentPassword(next)
                setPasswordFailureKey(null)
              }}
              error={currentPasswordFieldError}
            />

            <div className="flex flex-col gap-2">
              <PasswordField
                label={t('auth.field.newPassword')}
                autoComplete="new-password"
                minLength={MIN_PASSWORD_LENGTH}
                maxLength={MAX_PASSWORD_LENGTH}
                disabled={controlsDisabled || savingPassword}
                data-testid="security-new-password"
                value={newPassword}
                onChange={(next) => {
                  setNewPassword(next)
                  setPasswordFailureKey(null)
                }}
                error={newPasswordFieldError}
              />
              <PasswordRequirements
                password={newPassword}
                data-testid="security-password-requirements"
              />
            </div>

            {passwordFailureKey !== null && (
              <p
                role="alert"
                data-testid="security-password-error"
                className="text-sm text-feedback-danger"
              >
                {t(passwordFailureKey)}
              </p>
            )}

            <div className={revokedStatus !== null ? undefined : 'sr-only'}>
              <StatusLine
                tone={revokedStatus !== null ? 'success' : 'neutral'}
                data-testid="security-password-status"
              >
                {revokedStatus !== null ? t(revokedStatus.key, { count: revokedStatus.count }) : ''}
              </StatusLine>
            </div>

            <div className="flex flex-wrap gap-3">
              <Button
                type="submit"
                variant="secondary"
                loading={savingPassword}
                disabled={controlsDisabled || savingProfile}
                data-testid="security-password-submit"
              >
                {t(savingPassword ? 'auth.security.submitting' : 'auth.security.submit')}
              </Button>
            </div>
          </form>
        </div>
      </Panel>
    </div>
  )
}
