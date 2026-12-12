import { useEffect, useId, useState } from 'react'
import { useActivity } from '../../shared/activity/useActivity'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import type { MeRead, SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import { Button, Panel, StatusLine } from '../../shared/ui'
import { AccountDeletionPanel } from './AccountDeletionPanel'
import { startAccountExport, useAccountExport } from './accountExport'

export interface DataPrivacySectionProps {
  scope: SessionScope
  account?: MeRead | null
  activity?: ActivityPort
  readOnly?: boolean
}

/** Aba "Seus dados": baixa o histórico em um arquivo JSON e pede a exclusão da conta. */
export function DataPrivacySection({
  scope,
  account,
  activity,
  readOnly = false,
}: DataPrivacySectionProps) {
  const t = useT()
  const headingId = useId()
  const noteId = useId()
  const { port, snapshot } = useActivity(activity)
  const download = useAccountExport(scope.sessionId)
  const [offline, setOffline] = useState(() => !navigator.onLine)

  useEffect(() => {
    const onLineChanged = () => setOffline(!navigator.onLine)
    window.addEventListener('online', onLineChanged)
    window.addEventListener('offline', onLineChanged)
    return () => {
      window.removeEventListener('online', onLineChanged)
      window.removeEventListener('offline', onLineChanged)
    }
  }, [])

  const downloading = download.status === 'running'
  // `readOnly` é a trava da atualização do app, que também acontece online.
  const updating = snapshot.frozen || readOnly
  const blocked = !downloading && (offline || updating)

  function noteKey(): MessageKey | null {
    if (downloading) return 'auth.data.export.continues'
    if (offline) return 'auth.data.export.offline'
    return updating ? 'auth.data.export.updating' : null
  }
  const note = noteKey()

  return (
    <div className="flex flex-col gap-6">
      <Panel as="section" aria-labelledby={headingId} data-testid="account-data-section">
        <div className="flex flex-col gap-4">
          <h2 id={headingId} className="text-xl text-text-primary">
            {t('auth.data.export.title')}
          </h2>
          <div className="flex flex-col gap-2 text-sm text-text-muted">
            <p>{t('auth.data.export.contents')}</p>
            <p>{t('auth.data.export.notIncluded')}</p>
          </div>

          {download.status === 'failed' && (
            <p
              role="alert"
              data-testid="account-export-error"
              className="text-sm text-feedback-danger"
            >
              {t(download.errorKey)}
            </p>
          )}
          <div className={download.status === 'done' ? undefined : 'sr-only'}>
            <StatusLine
              tone={download.status === 'done' ? 'success' : 'neutral'}
              data-testid="account-export-status"
            >
              {download.status === 'done'
                ? t('auth.data.export.saved', { filename: download.result })
                : ''}
            </StatusLine>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="primary"
              loading={downloading}
              disabled={blocked}
              aria-describedby={note === null ? undefined : noteId}
              data-testid="account-export-download"
              onClick={() => void startAccountExport(scope, port)}
            >
              {t(downloading ? 'auth.data.export.downloading' : 'auth.data.export.download')}
            </Button>
            {note !== null && (
              <p id={noteId} className="text-sm text-text-muted">
                {t(note)}
              </p>
            )}
          </div>
        </div>
      </Panel>
      <AccountDeletionPanel
        scope={scope}
        email={account?.email}
        port={port}
        offline={offline}
        updating={updating}
      />
    </div>
  )
}
