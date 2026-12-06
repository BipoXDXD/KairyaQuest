import { useId, useSyncExternalStore } from 'react'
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
  if (state.installed) return null
  return (
    <Panel as="section" aria-labelledby={title}>
      <div className="flex flex-col items-start gap-3">
        <h2 id={title}>{t('pwa.install.title')}</h2>
        <p role="status" aria-atomic="true" className="text-text-muted">
          {t(MESSAGE[state.status])}
        </p>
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
        <details className="w-full min-w-0">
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
