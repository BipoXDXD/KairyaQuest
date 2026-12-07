import { plural } from '../shared/i18n/plural'
import { useLocale } from '../shared/i18n/useLocale'
import { useT } from '../shared/i18n/useT'

export interface OfflineStatusBannerProps {
  offline: boolean
  pendingSyncCount?: number
}

/**
 * Indicador discreto de modo offline ou revisoes locais aguardando
 * sincronizacao. Oculto quando online e sem pendencias para evitar ruido visual.
 */
export function OfflineStatusBanner({ offline, pendingSyncCount = 0 }: OfflineStatusBannerProps) {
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

  return (
    <p
      role="status"
      data-testid="offline-status-banner"
      className="rounded-ui border border-border-subtle bg-bg-surface p-3 text-sm text-text-muted"
    >
      {message}
    </p>
  )
}
