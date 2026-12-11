import { useEffect, useId, useRef, useState } from 'react'
import { ApiError } from '../../shared/api/client'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { downloadFile } from '../../shared/lib/downloadFile'
import type { MeRead, SessionScope } from '../../shared/types/account'
import { Button, Panel, StatusLine } from '../../shared/ui'
import { fetchAccountExport } from './privacyApi'

export interface DataPrivacySectionProps {
  scope: SessionScope
  account?: MeRead | null
  readOnly?: boolean
}

function exportErrorKey(error: unknown): MessageKey {
  if (error instanceof ApiError) {
    if (error.status === 429) return 'auth.data.export.error.rateLimited'
    if (error.kind === 'network' || error.kind === 'timeout' || error.kind === 'interrupted') {
      return 'auth.data.export.error.network'
    }
  }
  return 'auth.data.export.error.generic'
}

/** Aba "Seus dados": baixa o histórico da conta em um arquivo JSON. */
export function DataPrivacySection({ scope, readOnly = false }: DataPrivacySectionProps) {
  const t = useT()
  const headingId = useId()
  const blockedId = useId()
  // O estado só muda no próximo render; a ref barra o segundo clique na hora.
  const inFlight = useRef(false)
  const [offline, setOffline] = useState(() => !navigator.onLine)
  const [downloading, setDownloading] = useState(false)
  const [savedFilename, setSavedFilename] = useState<string | null>(null)
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null)

  useEffect(() => {
    const onLineChanged = () => setOffline(!navigator.onLine)
    window.addEventListener('online', onLineChanged)
    window.addEventListener('offline', onLineChanged)
    return () => {
      window.removeEventListener('online', onLineChanged)
      window.removeEventListener('offline', onLineChanged)
    }
  }, [])

  // `readOnly` é a trava da atualização do app, que também acontece online.
  const blockedKey: MessageKey | null = offline
    ? 'auth.data.export.offline'
    : readOnly
      ? 'auth.data.export.updating'
      : null

  async function handleDownload() {
    if (inFlight.current) return
    inFlight.current = true
    setDownloading(true)
    setSavedFilename(null)
    setErrorKey(null)
    try {
      const { content, filename } = await fetchAccountExport(scope)
      downloadFile({ content, filename, mediaType: 'application/json' })
      setSavedFilename(filename)
    } catch (error) {
      setErrorKey(exportErrorKey(error))
    } finally {
      inFlight.current = false
      setDownloading(false)
    }
  }

  return (
    <Panel as="section" aria-labelledby={headingId} data-testid="account-data-section">
      <div className="flex flex-col gap-4">
        <h2 id={headingId} className="text-xl text-text-primary">
          {t('auth.data.export.title')}
        </h2>
        <div className="flex flex-col gap-2 text-sm text-text-muted">
          <p>{t('auth.data.export.contents')}</p>
          <p>{t('auth.data.export.notIncluded')}</p>
        </div>

        {errorKey !== null && (
          <p
            role="alert"
            data-testid="account-export-error"
            className="text-sm text-feedback-danger"
          >
            {t(errorKey)}
          </p>
        )}
        <div className={savedFilename === null ? 'sr-only' : undefined}>
          <StatusLine
            tone={savedFilename === null ? 'neutral' : 'success'}
            data-testid="account-export-status"
          >
            {savedFilename === null ? '' : t('auth.data.export.saved', { filename: savedFilename })}
          </StatusLine>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            loading={downloading}
            disabled={blockedKey !== null}
            aria-describedby={blockedKey === null ? undefined : blockedId}
            data-testid="account-export-download"
            onClick={() => void handleDownload()}
          >
            {t(downloading ? 'auth.data.export.downloading' : 'auth.data.export.download')}
          </Button>
          {blockedKey !== null && (
            <p id={blockedId} className="text-sm text-text-muted">
              {t(blockedKey)}
            </p>
          )}
        </div>
      </div>
    </Panel>
  )
}
