import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { ART, Badge, Button, ConfirmDialog, Panel, Skeleton } from '../../shared/ui'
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
  'create-mission': 'drafts.kind.createMission',
}
const KIND_ORDER: readonly DraftKind[] = [
  'tutor-message',
  'evidence',
  'reschedule',
  'weekly-plan',
  'card-editor',
  'card-suggestion',
  'create-mission',
]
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
  const loaded = useRef(false)
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<MessageKey | null>(null)
  const [message, setMessage] = useState<MessageKey | null>(null)
  const [busy, setBusy] = useState(true)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [kindFilter, setKindFilter] = useState<'all' | DraftKind>('all')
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
        setSelection(null)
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
      loaded.current = true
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
    if (!loaded.current && !inFlight.current) {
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
  const draftsList = data?.drafts ?? []
  const kindCounts = new Map<DraftKind, number>()
  for (const draft of draftsList) {
    kindCounts.set(draft.kind, (kindCounts.get(draft.kind) ?? 0) + 1)
  }
  const filterKinds = KIND_ORDER.filter((kind) => kindCounts.has(kind) || kindFilter === kind)
  const visibleDrafts =
    kindFilter === 'all' ? draftsList : draftsList.filter((draft) => draft.kind === kindFilter)

  return (
    <section aria-labelledby={titleId} className="space-y-6 text-text-primary">
      <Panel elevation="surface">
        <header className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-2">
              <h2 ref={headingRef} id={titleId} tabIndex={-1} className="text-2xl">
                {t('drafts.title')}
              </h2>
              <p className="max-w-prose text-text-muted">{t('drafts.intro')}</p>
              <p className="max-w-prose text-sm text-text-muted">{t('drafts.expiry')}</p>
            </div>
            <Button
              ref={refreshRef}
              variant="secondary"
              disabled={busy || readOnly}
              onClick={() => {
                void perform(load)
              }}
            >
              {t('drafts.refresh')}
            </Button>
          </div>
          {(offline || readOnly) && (
            <div className="flex flex-col gap-2">
              {offline && (
                <p className="rounded-ui border border-border-subtle bg-bg-raised p-3 text-sm text-text-muted">
                  {t('drafts.offline')}
                </p>
              )}
              {readOnly && (
                <p className="rounded-ui border border-border-strong bg-bg-raised p-3 text-sm text-feedback-danger">
                  {t('drafts.readOnly')}
                </p>
              )}
            </div>
          )}
        </header>
      </Panel>
      <p role="status" className="text-feedback-success">
        {message === null ? '' : t(message)}
      </p>
      {error !== null && (
        <Panel elevation="raised">
          <p role="alert" className="text-sm text-feedback-danger">
            {t(error)}
          </p>
        </Panel>
      )}
      {data === null ? (
        error === null && (
          <Panel>
            <Skeleton lines={3} label={t('drafts.loading')} />
          </Panel>
        )
      ) : (
        <>
          <Panel>
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xl">{t('drafts.available')}</h3>
                {data.drafts.length > 0 && (
                  <Badge tone="neutral">{String(data.drafts.length)}</Badge>
                )}
              </div>
              {data.drafts.length > 0 && (
                <div
                  role="group"
                  aria-label={t('drafts.filter.label')}
                  data-testid="drafts-filter-bar"
                  className="flex flex-wrap gap-2"
                >
                  <button
                    type="button"
                    aria-pressed={kindFilter === 'all'}
                    onClick={() => setKindFilter('all')}
                    className={`min-h-11 rounded-pill border px-4 py-2 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ${
                      kindFilter === 'all'
                        ? 'border-transparent bg-action-primary text-text-on-action'
                        : 'border-border-strong bg-bg-surface text-text-primary hover:bg-bg-raised'
                    }`}
                  >
                    {t('drafts.filter.all', { count: data.drafts.length })}
                  </button>
                  {filterKinds.map((kind) => {
                    const count = kindCounts.get(kind) ?? 0
                    const selected = kindFilter === kind
                    return (
                      <button
                        key={kind}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setKindFilter(kind)}
                        className={`min-h-11 rounded-pill border px-4 py-2 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ${
                          selected
                            ? 'border-transparent bg-action-primary text-text-on-action'
                            : 'border-border-strong bg-bg-surface text-text-primary hover:bg-bg-raised'
                        }`}
                      >
                        {`${t(LABELS[kind])} (${count})`}
                      </button>
                    )
                  })}
                </div>
              )}
              {data.drafts.length === 0 ? (
                <div
                  data-testid="drafts-empty"
                  className="flex flex-col items-center gap-4 text-center"
                >
                  <img
                    src={ART.empty.drafts}
                    alt={t('drafts.empty.artAlt')}
                    width={160}
                    height={160}
                    loading="lazy"
                    className="size-40 rounded-ui border border-border-subtle object-cover"
                  />
                  <h3 className="text-xl text-text-primary">{t('drafts.emptyTitle')}</h3>
                  <p className="max-w-prose text-text-muted">{t('drafts.empty')}</p>
                </div>
              ) : visibleDrafts.length === 0 ? (
                <div className="flex flex-col items-start gap-3 rounded-ui border border-border-subtle bg-bg-raised p-4">
                  <p className="text-text-muted">{t('drafts.filter.empty')}</p>
                  <Button variant="secondary" onClick={() => setKindFilter('all')}>
                    {t('drafts.filter.clear')}
                  </Button>
                </div>
              ) : (
                <ul aria-label={t('drafts.available')} className="grid gap-4 sm:grid-cols-2">
                  {visibleDrafts.map((draft, index) => (
                    <li
                      key={draft.resourceKey}
                      className="flex flex-col justify-between gap-4 rounded-ui border border-border-subtle bg-bg-raised p-4"
                    >
                      <div className="min-w-0 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-lg">{t(LABELS[draft.kind])}</h4>
                          <Badge tone="success">{t('drafts.saved')}</Badge>
                        </div>
                        <p className="text-sm text-text-muted">
                          {t('drafts.updated', { date: formatDeadline(draft.updatedAt, locale) })}
                        </p>
                        <p className="text-sm text-text-muted">
                          {t('drafts.expires', { date: formatDeadline(draft.expiresAt, locale) })}
                        </p>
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
            </div>
          </Panel>
          <Panel>
            <h3 className="text-xl">{t('drafts.operations')}</h3>
            <p className="mt-3 text-text-muted">{t('drafts.operationsHelp')}</p>
            {data.operations.length === 0 ? (
              <p className="mt-3 text-text-muted">{t('drafts.noOperations')}</p>
            ) : (
              <ul aria-label={t('drafts.operations')} className="mt-4 flex flex-col gap-4">
                {operationGroups(data.operations).map((group, groupIndex) => (
                  <li
                    key={JSON.stringify([group.kind, group.resourceKey])}
                    className="space-y-3 rounded-ui border border-border-subtle bg-bg-raised p-4"
                  >
                    <h4 className="text-lg">{t(LABELS[group.kind])}</h4>
                    <ul className="space-y-3">
                      {group.entries.map((operation, index) => (
                        <li
                          key={operation.operationId}
                          className="space-y-1 rounded-ui border border-border-subtle bg-bg-surface p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-bold">
                              {t('drafts.operation', {
                                kind: t(LABELS[operation.kind]),
                                number: index + 1,
                              })}
                            </p>
                            <Badge tone={operation.state === 'unknown' ? 'danger' : 'action'}>
                              {t(
                                operation.state === 'unknown'
                                  ? 'drafts.unknown'
                                  : 'drafts.prepared',
                              )}
                            </Badge>
                          </div>
                          <p className="text-sm text-text-muted">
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
