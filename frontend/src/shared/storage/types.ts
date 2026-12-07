export type LocalStoreName =
  | 'drafts'
  | 'pending_operations'
  | 'downloaded_decks'
  | 'review_events'
  | 'cached_snapshots'
  | 'local_session'
  | 'pending_revocations'

export type LocalStorageErrorCode =
  | 'unavailable'
  | 'access_denied'
  | 'quota_exceeded'
  | 'future_schema'
  | 'invalid_schema'
  | 'upgrade_blocked'
  | 'open_failed'
  | 'stale_session'
  | 'session_expired'
  | 'transaction_aborted'
  | 'transaction_inactive'
  | 'revision_conflict'
  | 'operation_conflict'

export class LocalStorageError extends Error {
  readonly code: LocalStorageErrorCode

  constructor(code: LocalStorageErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
    this.name = 'LocalStorageError'
  }
}
