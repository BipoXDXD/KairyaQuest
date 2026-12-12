import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
} from 'react'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { formatDeadline } from '../../shared/lib/deadline'
import { dropPushSubscription } from '../../shared/lib/pushSubscription'
import { settlesWithin } from '../../shared/lib/settlesWithin'
import { flushLocalWrites, type LocalLogoutSummary } from '../../shared/storage/localSessionBridge'
import type { MeRead, SessionRead, SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Panel,
  Skeleton,
  StatusLine,
} from '../../shared/ui'
import * as api from './api'
import { authErrorKey } from './authUi'
import { dispatchPendingRevocations } from './pendingRevocations'
import { sessionStore, type SessionStore } from './sessionStore'

const DROP_SUBSCRIPTION_LIMIT_MS = 1_000

export interface SessionListHandle {
  reload: () => void
}

export interface SessionListProps {
  ref?: Ref<SessionListHandle>
  scope: SessionScope
  account?: MeRead | null
  offlineReady?: boolean
  activity?: ActivityPort
  store?: SessionStore
  readOnly?: boolean
  onLoggedOut?: () => void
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

function ignoreAsyncError(): undefined {
  return undefined
}

function hasLocalItems(summary: LocalLogoutSummary): boolean {
  return (
    summary.drafts > 0 ||
    summary.pendingOperations > 0 ||
    summary.downloadedDecks > 0 ||
    summary.reviewEvents > 0 ||
    summary.pendingEditors > 0
  )
}

export function SessionList(props: SessionListProps) {
  const { scope } = props
  return (
    <ScopedSessionList
      key={`${scope.accountId}:${scope.sessionId}:${String(scope.epoch)}:${scope.offlineUntil}`}
      {...props}
    />
  )
}

function ScopedSessionList({
  ref,
  scope,
  account = null,
  offlineReady = false,
  activity = UNMANAGED_ACTIVITY,
  store = sessionStore,
  readOnly = false,
  onLoggedOut,
}: SessionListProps) {
  const t = useT()
  const { locale } = useLocale()
  const titleId = useId()
  const activitySnapshot = useSyncExternalStore(activity.subscribe, activity.getSnapshot)
  const frozen = activitySnapshot.frozen || readOnly

  const mountedRef = useRef(true)
  const updateIfMounted = useCallback((apply: () => void) => {
    if (mountedRef.current) apply()
  }, [])
  const [offline, setOffline] = useState(() => !navigator.onLine)
  const [sessions, setSessions] = useState<SessionRead[]>([])
  const [sessionsReady, setSessionsReady] = useState(false)
  const [loading, setLoading] = useState(() => navigator.onLine)
  const [loadErrorKey, setLoadErrorKey] = useState<MessageKey | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<MessageKey | null>(null)
  const [actionErrorKey, setActionErrorKey] = useState<MessageKey | null>(null)
  const [loggingOut, setLoggingOut] = useState(false)
  const [confirmState, setConfirmState] = useState<{
    mode: 'single' | 'all'
    summary: LocalLogoutSummary
  } | null>(null)

  const loadSessions = useCallback(async () => {
    if (!navigator.onLine) {
      setLoading(false)
      setSessionsReady(false)
      setSessions([])
      return
    }
    setLoading(true)
    setLoadErrorKey(null)
    try {
      const list = await api.getSessions()
      updateIfMounted(() => {
        setSessions(list)
        setSessionsReady(true)
      })
    } catch (error) {
      updateIfMounted(() => setLoadErrorKey(authErrorKey(error, 'generic')))
    } finally {
      updateIfMounted(() => setLoading(false))
    }
  }, [updateIfMounted])

  useImperativeHandle(
    ref,
    () => ({
      reload: () => {
        void loadSessions()
      },
    }),
    [loadSessions],
  )

  useEffect(() => {
    mountedRef.current = true
    const onLineChanged = () => setOffline(!navigator.onLine)
    window.addEventListener('online', onLineChanged)
    window.addEventListener('offline', onLineChanged)
    void (async () => {
      await Promise.resolve()
      if (!mountedRef.current) return
      await loadSessions()
    })()
    return () => {
      mountedRef.current = false
      window.removeEventListener('online', onLineChanged)
      window.removeEventListener('offline', onLineChanged)
    }
  }, [loadSessions])

  async function handleRevoke(sessionId: string) {
    const release = activity.tryStart()
    if (release === null) {
      setActionErrorKey('auth.error.generic')
      return
    }
    setActionErrorKey(null)
    setStatusMessage(null)
    setRevokingId(sessionId)
    try {
      await api.revokeSession(sessionId)
      updateIfMounted(() => {
        setSessions((prev) => prev.filter((item) => item.session_id !== sessionId))
        setStatusMessage('auth.sessions.revoked')
      })
    } catch {
      updateIfMounted(() => setActionErrorKey('auth.sessions.revokeError'))
    } finally {
      release()
      updateIfMounted(() => setRevokingId(null))
    }
  }

  async function performLogout(mode: 'single' | 'all') {
    const release = activity.tryStart()
    if (release === null) {
      setActionErrorKey('auth.sessions.logoutError')
      return
    }
    setLoggingOut(true)
    setActionErrorKey(null)
    try {
      await flushLocalWrites(scope).catch(ignoreAsyncError)
      let confirmed = false
      if (mode === 'all') {
        await api.logoutAll()
        confirmed = true
      } else if (navigator.onLine) {
        confirmed = await api.logout().then(
          () => true,
          () => false,
        )
      }
      // Sem a confirmação, o servidor ainda mandaria lembretes para quem já saiu.
      // Antes da limpeza local, que já mostra o login e convida a fechar o app; e
      // com teto, porque o navegador pode não responder.
      if (!confirmed) await settlesWithin(dropPushSubscription(), DROP_SUBSCRIPTION_LIMIT_MS)
      await store.localLogout(scope)
      if (navigator.onLine) {
        await dispatchPendingRevocations().catch(ignoreAsyncError)
      }
      updateIfMounted(() => {
        setConfirmState(null)
      })
      onLoggedOut?.()
    } catch {
      updateIfMounted(() => setActionErrorKey('auth.sessions.logoutError'))
    } finally {
      release()
      updateIfMounted(() => setLoggingOut(false))
    }
  }

  async function handleRequestLogout(mode: 'single' | 'all') {
    const release = activity.tryStart()
    if (release === null) {
      setActionErrorKey('auth.sessions.logoutError')
      return
    }
    setActionErrorKey(null)
    let summary: LocalLogoutSummary
    try {
      summary = await store.getLogoutSummary()
    } catch {
      updateIfMounted(() => setActionErrorKey('auth.sessions.logoutError'))
      return
    } finally {
      release()
    }
    if (!mountedRef.current) return
    if (hasLocalItems(summary)) {
      setConfirmState({ mode, summary })
      return
    }
    await performLogout(mode)
  }

  const offlineUntil = account?.offline_until ?? scope.offlineUntil

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="auth-session-list">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id={titleId} className="text-xl text-text-primary">
            {t('auth.sessions.title')}
          </h2>
          <Button
            variant="secondary"
            disabled={frozen || offline || loading}
            onClick={() => void loadSessions()}
          >
            {t('auth.sessions.retry')}
          </Button>
        </div>

        <p className="text-sm text-text-muted">
          {offlineReady
            ? t('auth.sessions.offlineCapability', {
                date: formatDeadline(offlineUntil, locale),
              })
            : t('auth.sessions.noOfflineCapability')}
        </p>

        {offline && <p className="text-sm text-text-muted">{t('auth.sessions.offline')}</p>}

        {actionErrorKey !== null && (
          <p role="alert" className="text-sm text-feedback-danger">
            {t(actionErrorKey)}
          </p>
        )}

        <StatusLine tone={statusMessage !== null ? 'success' : 'neutral'}>
          {statusMessage !== null ? t(statusMessage) : ''}
        </StatusLine>

        {loading && <Skeleton lines={2} label={t('auth.sessions.loading')} />}

        {!loading && loadErrorKey !== null && (
          <p role="alert" className="text-sm text-feedback-danger">
            {t('auth.sessions.loadFailed')}
          </p>
        )}

        {!loading &&
          loadErrorKey === null &&
          !offline &&
          sessionsReady &&
          (sessions.length === 0 ? (
            <EmptyState art="missions" title={t('auth.sessions.empty')} />
          ) : (
            <ul role="list" className="flex flex-col gap-3">
              {sessions.map((item) => (
                <li
                  key={item.session_id}
                  className="flex flex-col gap-3 rounded-ui border border-border-subtle bg-bg-raised p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex flex-col gap-1 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      {item.current && (
                        <Badge tone="success">{t('auth.sessions.currentBadge')}</Badge>
                      )}
                      <span className="text-text-primary">
                        {t('auth.sessions.createdAt')}: {formatDeadline(item.created_at, locale)}
                      </span>
                    </div>
                    <p className="text-text-muted">
                      {t('auth.sessions.lastSeenAt')}: {formatDeadline(item.last_seen_at, locale)}
                    </p>
                    <p className="text-text-muted">
                      {t('auth.sessions.expiresAt')}: {formatDeadline(item.expires_at, locale)}
                    </p>
                  </div>

                  {!item.current && (
                    <Button
                      variant="secondary"
                      disabled={frozen || revokingId !== null}
                      loading={revokingId === item.session_id}
                      onClick={() => void handleRevoke(item.session_id)}
                    >
                      {t(
                        revokingId === item.session_id
                          ? 'auth.sessions.revoking'
                          : 'auth.sessions.revoke',
                      )}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ))}

        <div className="flex flex-wrap gap-3 border-t border-border-subtle pt-4">
          <Button
            variant="secondary"
            disabled={frozen || loggingOut}
            loading={loggingOut}
            onClick={() => void handleRequestLogout('single')}
          >
            {t('auth.sessions.logout')}
          </Button>
          <Button
            variant="secondary"
            disabled={frozen || offline || loggingOut}
            loading={loggingOut}
            onClick={() => void handleRequestLogout('all')}
          >
            {t('auth.sessions.logoutAll')}
          </Button>
        </div>
      </div>

      {confirmState !== null && (
        <ConfirmDialog
          open
          title={t('auth.sessions.confirmTitle')}
          body={t('auth.sessions.confirmBody', {
            drafts: confirmState.summary.drafts,
            pending: confirmState.summary.pendingOperations + confirmState.summary.pendingEditors,
            downloads: confirmState.summary.downloadedDecks,
            reviews: confirmState.summary.reviewEvents,
          })}
          confirmLabel={t('auth.sessions.confirmAction')}
          onConfirm={() => performLogout(confirmState.mode)}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </Panel>
  )
}
