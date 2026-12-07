import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { MessageKey } from '../shared/i18n/catalog'
import { useT } from '../shared/i18n/useT'
import { Button, Panel } from '../shared/ui'
import type { InstallController, InstallStatus } from './installController'

export interface InstallNoticeProps {
  controller: Pick<InstallController, 'getSnapshot' | 'subscribe' | 'requestInstall'>
}

const MESSAGE: Record<InstallStatus, MessageKey> = {
  idle: 'pwa.install.description',
  prompting: 'pwa.install.prompting',
  accepted: 'pwa.install.accepted',
  dismissed: 'pwa.install.dismissed',
  completed: 'pwa.install.completed',
  error: 'pwa.install.error',
}

/** P2 compõe a oferta; instalação e disponibilidade offline são capacidades distintas. */
export function InstallNotice({ controller }: InstallNoticeProps) {
  const t = useT()
  const title = useId()
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const [dismissed, setDismissed] = useState(false)
  const detailsRef = useRef<HTMLDetailsElement>(null)

  useEffect(() => {
    if (state.iosSafari && detailsRef.current !== null) {
      detailsRef.current.open = true
    }
  }, [state.iosSafari])

  if (state.installed || dismissed) return null

  return (
    <Panel as="section" aria-labelledby={title} data-testid="pwa-install-notice">
      <div className="flex flex-col items-start gap-3">
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <h2 id={title}>{t('pwa.install.title')}</h2>
          <Button
            variant="secondary"
            data-testid="pwa-install-dismiss"
            onClick={() => setDismissed(true)}
          >
            {t('pwa.install.dismiss')}
          </Button>
        </div>
        <p role="status" aria-atomic="true" className="text-text-muted">
          {t(MESSAGE[state.status])}
        </p>
        {state.iosSafari && (
          <p data-testid="pwa-install-ios-hint" className="text-sm font-bold text-action-primary">
            {t('pwa.install.iosDirect')}
          </p>
        )}
        {state.available && (
          <Button
            loading={state.status === 'prompting'}
            onClick={() => {
              void controller.requestInstall()
            }}
          >
            {t('pwa.install.action')}
          </Button>
        )}
        <details ref={detailsRef} className="w-full min-w-0">
          <summary className="min-h-11 cursor-pointer rounded-ui py-3 text-action-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring">
            {t('pwa.install.helpTitle')}
          </summary>
          <div className="mt-2 flex flex-col gap-2 text-text-muted">
            <p>{t('pwa.install.android')}</p>
            <p>{t('pwa.install.ios')}</p>
          </div>
        </details>
      </div>
    </Panel>
  )
}
