import { plural } from '../shared/i18n/plural'
import { useLocale } from '../shared/i18n/useLocale'
import { useT } from '../shared/i18n/useT'
import { Button } from '../shared/ui'

export interface OfflineStatusBannerProps {
  offline: boolean
  pendingSyncCount?: number
  onRetrySync?: () => void
  syncing?: boolean
}

/**
 * Indicador discreto de modo offline ou revisoes locais aguardando
 * sincronizacao. Oculto quando online e sem pendencias para evitar ruido visual.
 */
export function OfflineStatusBanner({
  offline,
  pendingSyncCount = 0,
  onRetrySync,
  syncing = false,
}: OfflineStatusBannerProps) {
  const t = useT()
  const { locale } = useLocale()

  if (!offline && pendingSyncCount <= 0) {
    return null
  }

  let message: string
  if (offline && pendingSyncCount > 0) {
    const key = plural(locale, pendingSyncCount, {
      one: 'shell.offlineBanner.offlineWithPending.one',
      other: 'shell.offlineBanner.offlineWithPending.other',
    })
    message = t(key, { count: pendingSyncCount })
  } else if (offline) {
    message = t('shell.offlineNotice')
  } else {
    const key = plural(locale, pendingSyncCount, {
      one: 'shell.offlineBanner.pending.one',
      other: 'shell.offlineBanner.pending.other',
    })
    message = t(key, { count: pendingSyncCount })
  }

  const idleActionLabel =
    pendingSyncCount > 0
      ? t('shell.offlineBanner.retrySync')
      : t('shell.offlineBanner.retryReconnect')

  return (
    <div
      data-testid="offline-status-banner"
      className="flex flex-wrap items-center justify-between gap-3 rounded-ui border border-border-subtle bg-bg-surface p-3 text-sm text-text-muted"
    >
      <p role="status" className="min-w-0 flex-1">
        {message}
      </p>
      {onRetrySync !== undefined && (
        <Button
          variant="secondary"
          data-testid="offline-sync-retry"
          loading={syncing}
          onClick={onRetrySync}
        >
          {syncing ? t('shell.offlineBanner.syncing') : idleActionLabel}
        </Button>
      )}
    </div>
  )
}
