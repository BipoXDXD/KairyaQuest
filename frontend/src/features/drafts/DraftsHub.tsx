import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button, ConfirmDialog, Panel } from '../../shared/ui'
import { useT } from '../../shared/i18n/useT'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useLocale } from '../../shared/i18n/useLocale'
import { formatDeadline } from '../../shared/lib/deadline'
import {
  discardDraft,
  listDrafts,
  type DraftKind,
  type DraftSummary,
} from '../../shared/storage/draftRepository'
import { listOperations, type PendingOperation } from '../../shared/storage/pendingOperations'
import { getLocalLogoutSummary } from '../../shared/storage/localSessionBridge'
import { LocalStorageError } from '../../shared/storage/types'
import { PersistenceConflictError } from '../../shared/storage/codecs'
import { removeLocalDownloads, PendingReviewsError } from './downloads'
import type { DraftsHubProps } from './types'

type Data = {
  drafts: DraftSummary[]
  operations: Pick<
    PendingOperation,
    'kind' | 'resourceKey' | 'operationId' | 'createdAt' | 'state'
  >[]
  downloads: number
  reviews: number
}
type OperationGroup = { kind: DraftKind; resourceKey: string; entries: Data['operations'] }
function operationGroups(operations: Data['operations']): OperationGroup[] {
  const groups = new Map<string, OperationGroup>()
  for (const operation of operations) {
    const key = JSON.stringify([operation.kind, operation.resourceKey])
    let group = groups.get(key)
    if (group === undefined) {
      group = { kind: operation.kind, resourceKey: operation.resourceKey, entries: [] }
      groups.set(key, group)
    }
    group.entries.push(operation)
  }
  return [...groups.values()]
}
type Selection = { draft: DraftSummary } | { downloads: number }
const LABELS: Record<DraftKind, MessageKey> = {
  'tutor-message': 'drafts.kind.tutor',
  evidence: 'drafts.kind.evidence',
  reschedule: 'drafts.kind.reschedule',
  'weekly-plan': 'drafts.kind.weekly',
  'card-editor': 'drafts.kind.card',
  'card-suggestion': 'drafts.kind.suggestion',
}
const ERRORS: Partial<Record<LocalStorageError['code'], MessageKey>> = {
  quota_exceeded: 'drafts.error.quota',
  future_schema: 'drafts.error.schema',
  invalid_schema: 'drafts.error.schema',
  upgrade_blocked: 'drafts.error.blocked',
  stale_session: 'drafts.error.scope',
  session_expired: 'drafts.error.scope',
  revision_conflict: 'drafts.error.conflict',
  access_denied: 'drafts.error.access',
  unavailable: 'drafts.error.access',
}
const ACTION_UNAVAILABLE = Symbol('action_unavailable')
function errorKey(error: unknown): MessageKey {
  if (error === ACTION_UNAVAILABLE) return 'drafts.error.busy'
  if (error instanceof PendingReviewsError) return 'drafts.error.reviews'
  return error instanceof LocalStorageError
    ? (ERRORS[error.code] ?? 'drafts.error.generic')
    : 'drafts.error.generic'
}
const releaseUnmanaged = () => undefined

/** A chave desmonta estado e resultados tardios ao mudar qualquer campo da identidade. */
export function DraftsHub(props: DraftsHubProps) {
  const { scope } = props
  return (
    <ScopedDraftsHub
      key={JSON.stringify([scope.accountId, scope.sessionId, scope.epoch, scope.offlineUntil])}
      {...props}
    />
  )
}
function ScopedDraftsHub({ scope, onOpen, readOnly = false, tryStartAction }: DraftsHubProps) {
  const t = useT()
  const { locale } = useLocale()
  const titleId = useId()
  const refreshRef = useRef<HTMLButtonElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const selectionTrigger = useRef<HTMLButtonElement | null>(null)
  const active = useRef(true)
  const inFlight = useRef(false)
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<MessageKey | null>(null)
  const [message, setMessage] = useState<MessageKey | null>(null)
  const [busy, setBusy] = useState(true)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [offline, setOffline] = useState(!navigator.onLine)

  const execute = useCallback(async (action: () => Promise<void>, release: () => void) => {
    try {
      await action()
    } catch (failure) {
      if (active.current) {
        setSelection(null)
        setError(errorKey(failure))
      }
    } finally {
      inFlight.current = false
      release()
      if (active.current) setBusy(false)
    }
  }, [])
  const acquire = useCallback(
    () => (readOnly ? null : tryStartAction === undefined ? releaseUnmanaged : tryStartAction()),
    [readOnly, tryStartAction],
  )
  const perform = useCallback(
    async (action: () => Promise<void>) => {
      if (inFlight.current) return
      const release = acquire()
      if (release === null) {
        setError('drafts.error.busy')
        return
      }
      inFlight.current = true
      setBusy(true)
      setError(null)
      setMessage(null)
      await execute(action, release)
    },
    [acquire, execute],
  )

  const load = useCallback(async () => {
    const [draftsResult, operationsResult, summaryResult] = await Promise.allSettled([
      listDrafts(scope),
      listOperations(scope),
      getLocalLogoutSummary(scope),
    ])
    if (draftsResult.status === 'rejected') throw draftsResult.reason
    if (operationsResult.status === 'rejected') throw operationsResult.reason
    if (summaryResult.status === 'rejected') throw summaryResult.reason
    const drafts = draftsResult.value
    const operations = operationsResult.value
    const summary = summaryResult.value
    if (active.current) {
      setError(null)
      setData({
        drafts,
        operations: operations.map(({ kind, resourceKey, operationId, createdAt, state }) => ({
          kind,
          resourceKey,
          operationId,
          createdAt,
          state,
        })),
        downloads: summary.downloadedDecks,
        reviews: summary.reviewEvents,
      })
    }
  }, [scope])

  useEffect(() => {
    active.current = true
    if (!inFlight.current) {
      const release = acquire()
      if (release === null) {
        void execute(async () => {
          throw ACTION_UNAVAILABLE
        }, releaseUnmanaged)
      } else {
        inFlight.current = true
        void execute(load, release)
      }
    }
    return () => {
      active.current = false
    }
  }, [acquire, execute, load])
  useEffect(() => {
    const changed = () => setOffline(!navigator.onLine)
    window.addEventListener('online', changed)
    window.addEventListener('offline', changed)
    return () => {
      window.removeEventListener('online', changed)
      window.removeEventListener('offline', changed)
    }
  }, [])
  useEffect(() => {
    if (message !== null) refreshRef.current?.focus()
  }, [message])

  useEffect(() => {
    if (selection !== null || busy) return
    const trigger = selectionTrigger.current
    if (trigger !== null) {
      selectionTrigger.current = null
      if (trigger.disabled) headingRef.current?.focus()
      else trigger.focus()
    }
  }, [selection, busy])

  async function select(next: Selection, trigger: HTMLButtonElement) {
    await perform(async () => {
      selectionTrigger.current = trigger
      await getLocalLogoutSummary(scope)
      if (active.current) setSelection(next)
    })
  }
  async function confirm(chosen: Selection) {
    await perform(async () => {
      if ('draft' in chosen)
        await discardDraft(scope, chosen.draft.resourceKey, chosen.draft.revision)
      else await removeLocalDownloads(scope, chosen.downloads)
      if (active.current) {
        selectionTrigger.current = null
        setSelection(null)
        await load()
        if (active.current)
          setMessage('draft' in chosen ? 'drafts.discarded' : 'drafts.downloadsRemoved')
      }
    })
  }
  async function openDraft(draft: DraftSummary) {
    await perform(async () => {
      const current = await listDrafts(scope)
      if (
        !current.some(
          (entry) => entry.resourceKey === draft.resourceKey && entry.revision === draft.revision,
        )
      )
        throw new PersistenceConflictError('revision_conflict')
      if (active.current) await onOpen({ kind: draft.kind, resourceKey: draft.resourceKey })
    })
  }
  async function openOperation(operation: OperationGroup) {
    await perform(async () => {
      const current = await listOperations(scope)
      if (
        !current.some(
          (entry) => entry.kind === operation.kind && entry.resourceKey === operation.resourceKey,
        )
      )
        throw new PersistenceConflictError('revision_conflict')
      if (active.current) await onOpen({ kind: operation.kind, resourceKey: operation.resourceKey })
    })
  }
  return (
    <section aria-labelledby={titleId} className="space-y-6 text-text-primary">
      <header className="space-y-3">
        <h2 ref={headingRef} id={titleId} tabIndex={-1} className="text-2xl">
          {t('drafts.title')}
        </h2>
        <p className="text-text-muted">{t('drafts.intro')}</p>
        <p className="text-text-muted">{t('drafts.expiry')}</p>
        {offline && <p>{t('drafts.offline')}</p>}
        {readOnly && <p>{t('drafts.readOnly')}</p>}
        <Button
          ref={refreshRef}
          disabled={busy || readOnly}
          onClick={() => {
            void perform(load)
          }}
        >
          {t('drafts.refresh')}
        </Button>
      </header>
      <p role="status" className="text-feedback-success">
        {message === null ? '' : t(message)}
      </p>
      {error !== null && (
        <p role="alert" className="text-feedback-danger">
          {t(error)}
        </p>
      )}
      {data === null ? (
        error === null && <p>{t('drafts.loading')}</p>
      ) : (
        <>
          <Panel>
            <h3 className="text-xl">{t('drafts.available')}</h3>
            {data.drafts.length === 0 ? (
              <p className="mt-3 text-text-muted">{t('drafts.empty')}</p>
            ) : (
              <ul aria-label={t('drafts.available')} className="divide-y divide-border-subtle">
                {data.drafts.map((draft, index) => (
                  <li
                    key={draft.resourceKey}
                    className="flex flex-wrap items-center justify-between gap-3 py-4"
                  >
                    <div className="min-w-0 space-y-1">
                      <h4 className="text-lg">{t(LABELS[draft.kind])}</h4>
                      <p className="text-text-muted">
                        {t('drafts.updated', { date: formatDeadline(draft.updatedAt, locale) })}
                      </p>
                      <p className="text-text-muted">
                        {t('drafts.expires', { date: formatDeadline(draft.expiresAt, locale) })}
                      </p>
                      <p className="text-feedback-success">{t('drafts.saved')}</p>
                    </div>
                    <div className="flex flex-wrap gap-3">
                      <Button
                        aria-label={`${t('drafts.openAction')}: ${t(LABELS[draft.kind])} (${index + 1})`}
                        disabled={busy || readOnly}
                        onClick={() => {
                          void openDraft(draft)
                        }}
                      >
                        {t('drafts.openAction')}
                      </Button>
                      <Button
                        variant="tertiary"
                        aria-label={`${t('drafts.confirm')}: ${t(LABELS[draft.kind])} (${index + 1})`}
                        disabled={busy || readOnly}
                        onClick={(event) => {
                          void select({ draft }, event.currentTarget)
                        }}
                      >
                        {t('drafts.confirm')}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel>
            <h3 className="text-xl">{t('drafts.operations')}</h3>
            <p className="mt-3 text-text-muted">{t('drafts.operationsHelp')}</p>
            {data.operations.length === 0 ? (
              <p className="mt-3">{t('drafts.noOperations')}</p>
            ) : (
              <ul aria-label={t('drafts.operations')} className="divide-y divide-border-subtle">
                {operationGroups(data.operations).map((group, groupIndex) => (
                  <li
                    key={JSON.stringify([group.kind, group.resourceKey])}
                    className="space-y-3 py-4"
                  >
                    <h4 className="text-lg">{t(LABELS[group.kind])}</h4>
                    <ul className="space-y-3">
                      {group.entries.map((operation, index) => (
                        <li key={operation.operationId}>
                          <p>
                            {t('drafts.operation', {
                              kind: t(LABELS[operation.kind]),
                              number: index + 1,
                            })}
                          </p>
                          <p>
                            {t(
                              operation.state === 'unknown' ? 'drafts.unknown' : 'drafts.prepared',
                            )}
                          </p>
                          <p className="text-text-muted">
                            {t('drafts.created', {
                              date: formatDeadline(operation.createdAt, locale),
                            })}
                          </p>
                        </li>
                      ))}
                    </ul>
                    <Button
                      aria-label={`${t('drafts.resumeAction')}: ${t(LABELS[group.kind])} (${groupIndex + 1})`}
                      disabled={busy || readOnly}
                      onClick={() => {
                        void openOperation(group)
                      }}
                    >
                      {t('drafts.resumeAction')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel>
            <h3 className="text-xl">{t('drafts.downloads')}</h3>
            <p className="mt-3 text-text-muted">
              {t('drafts.downloadSummary', { downloads: data.downloads, reviews: data.reviews })}
            </p>
            {data.reviews > 0 && <p className="mt-3">{t('drafts.error.reviews')}</p>}
            <div className="mt-3">
              <Button
                disabled={busy || readOnly || data.downloads === 0 || data.reviews > 0}
                onClick={(event) => {
                  void select({ downloads: data.downloads }, event.currentTarget)
                }}
              >
                {t('drafts.removeDownloads')}
              </Button>
            </div>
          </Panel>
        </>
      )}
      {selection !== null && (
        <ConfirmDialog
          open
          title={t('draft' in selection ? 'drafts.confirmTitle' : 'drafts.confirmDownloadsTitle')}
          body={t('draft' in selection ? 'drafts.confirmBody' : 'drafts.confirmDownloadsBody')}
          confirmLabel={t('draft' in selection ? 'drafts.confirm' : 'drafts.confirmDownloads')}
          onCancel={() => setSelection(null)}
          onConfirm={() => confirm(selection)}
        />
      )}
    </section>
  )
}
