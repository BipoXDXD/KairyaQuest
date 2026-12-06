import { useId } from 'react'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { Badge, Button, Panel, StatusLine } from '../../shared/ui'
import type { LocalConflictReason, StoredPendingReview } from './codecs'
import { SyncBlockedByUpdateError } from './outbox'
import type { SyncSummary } from './storage'

export interface SyncStatusProps {
  isOffline: boolean
  pendingCount: number
  conflicts: StoredPendingReview[]
  receiptCount: number
  syncing: boolean
  syncError: unknown
  lastSummary: SyncSummary | null
  frozen: boolean
  onSync: () => void
  onDiscardConflict: (operationId: string) => void
}

const CONFLICT_REASON_KEY: Record<LocalConflictReason, MessageKey> = {
  content_changed: 'flashcards.sync.conflictReason.content_changed',
  review_changed: 'flashcards.sync.conflictReason.review_changed',
  card_missing: 'flashcards.sync.conflictReason.card_missing',
}

function pendingTextKey(count: number): MessageKey {
  if (count === 0) return 'flashcards.sync.pending.zero'
  return count === 1 ? 'flashcards.sync.pending.one' : 'flashcards.sync.pending.other'
}

function conflictsTextKey(count: number): MessageKey {
  if (count === 0) return 'flashcards.sync.conflicts.zero'
  return count === 1 ? 'flashcards.sync.conflicts.one' : 'flashcards.sync.conflicts.other'
}

function syncErrorKey(error: unknown): MessageKey {
  if (error instanceof SyncBlockedByUpdateError) {
    return 'flashcards.sync.error.frozen'
  }
  return 'flashcards.sync.error.failed'
}

export function SyncStatus({
  isOffline,
  pendingCount,
  conflicts,
  receiptCount,
  syncing,
  syncError,
  lastSummary,
  frozen,
  onSync,
  onDiscardConflict,
}: SyncStatusProps) {
  const t = useT()
  const titleId = useId()

  const statusTone = syncError !== null ? 'danger' : lastSummary !== null ? 'success' : 'neutral'
  const statusText =
    syncError !== null
      ? t(syncErrorKey(syncError))
      : lastSummary !== null
        ? t('flashcards.sync.result', {
            confirmed: lastSummary.confirmed,
            conflicts: lastSummary.conflicts,
            pending: lastSummary.pending,
          })
        : ''

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="flashcards-sync-status">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id={titleId} className="text-xl text-text-primary">
              {t('flashcards.sync.title')}
            </h2>
            <Badge tone={isOffline ? 'danger' : 'success'}>
              {t(isOffline ? 'flashcards.sync.network.offline' : 'flashcards.sync.network.online')}
            </Badge>
          </div>
          <Button
            variant="primary"
            loading={syncing}
            disabled={frozen || isOffline || pendingCount === 0}
            onClick={onSync}
          >
            {t(syncing ? 'flashcards.sync.syncing' : 'flashcards.sync.action')}
          </Button>
        </div>

        <div className="flex flex-wrap gap-3">
          <Badge tone={pendingCount > 0 ? 'action' : 'neutral'}>
            {t(pendingTextKey(pendingCount), { count: pendingCount })}
          </Badge>
          <Badge tone={conflicts.length > 0 ? 'danger' : 'neutral'}>
            {t(conflictsTextKey(conflicts.length), { count: conflicts.length })}
          </Badge>
          {receiptCount > 0 && (
            <Badge tone="success">
              {t('flashcards.sync.receipts.other', { count: receiptCount })}
            </Badge>
          )}
        </div>

        {isOffline && <p className="text-sm text-text-muted">{t('flashcards.sync.offlineHint')}</p>}

        {syncError !== null ? (
          <p role="alert" className="text-sm text-feedback-danger">
            {t(syncErrorKey(syncError))}
          </p>
        ) : (
          <StatusLine tone={statusTone}>{statusText}</StatusLine>
        )}

        {conflicts.length > 0 && (
          <div className="flex flex-col gap-3 border-t border-border-subtle pt-4">
            <h3 className="text-lg text-text-primary">{t('flashcards.sync.conflictsTitle')}</h3>
            <ul className="flex flex-col gap-3">
              {conflicts.map((conflict) => {
                const reasonKey = CONFLICT_REASON_KEY[conflict.conflict_reason!]
                return (
                  <li
                    key={conflict.event.operation_id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-ui border border-border-subtle bg-bg-raised p-3"
                  >
                    <p className="text-sm text-text-primary">
                      {t('flashcards.sync.conflictItem', {
                        cardId: conflict.event.card_id,
                        reason: t(reasonKey),
                      })}
                    </p>
                    <Button
                      variant="secondary"
                      disabled={frozen || syncing}
                      onClick={() => onDiscardConflict(conflict.event.operation_id)}
                    >
                      {t('flashcards.sync.discardConflict')}
                    </Button>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>
    </Panel>
  )
}
