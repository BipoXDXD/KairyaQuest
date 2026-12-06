import { useId, useSyncExternalStore } from 'react'
import { useT } from '../shared/i18n/useT'
import type { MessageKey } from '../shared/i18n/catalog'
import { Button, Panel } from '../shared/ui'
import type { UpdateController, UpdateInput, UpdateState } from './updateController'

export type UpdateNoticeProps =
  | {
      registration: 'registered'
      controller: Pick<UpdateController, 'getSnapshot' | 'subscribe' | 'requestUpdate'>
      input: UpdateInput
    }
  | { registration: 'unsupported' | 'failed' }

const MESSAGE: Record<UpdateState['status'], MessageKey> = {
  idle: 'pwa.update.available',
  available: 'pwa.update.available',
  checking: 'pwa.update.checking',
  saving: 'pwa.update.saving',
  activating: 'pwa.update.activating',
  activated: 'pwa.update.activating',
  busy: 'pwa.update.busy',
  'save-failed': 'pwa.update.saveFailed',
  error: 'pwa.update.error',
}

/** Composição por P2: uma instância por documento; nenhum registro ou flush automático. */
export function UpdateNotice(props: UpdateNoticeProps) {
  const t = useT()
  const title = useId()
  if (props.registration === 'registered')
    return <RegisteredNotice controller={props.controller} input={props.input} />
  return (
    <Panel as="section" aria-labelledby={title}>
      <div className="flex flex-col gap-2">
        <h2 id={title}>{t('pwa.update.unavailableTitle')}</h2>
        <p className="text-text-muted">
          {t(
            props.registration === 'failed'
              ? 'pwa.update.registrationFailed'
              : 'pwa.update.unsupported',
          )}
        </p>
      </div>
    </Panel>
  )
}

function RegisteredNotice({
  controller,
  input,
}: Omit<Extract<UpdateNoticeProps, { registration: 'registered' }>, 'registration'>) {
  const t = useT()
  const title = useId()
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const visible = state.status !== 'idle'
  const loading =
    state.status === 'checking' ||
    state.status === 'saving' ||
    state.status === 'activating' ||
    state.status === 'activated'
  const key =
    state.status === 'busy' && state.reason === 'other-windows'
      ? 'pwa.update.otherWindows'
      : MESSAGE[state.status]
  const message = t(key)
  return (
    <>
      <p role="status" className="sr-only" aria-atomic="true">
        {visible ? message : ''}
      </p>
      {visible && (
        <Panel as="section" aria-labelledby={title}>
          <div className="flex flex-col items-start gap-3">
            <div className="flex flex-col gap-2">
              <h2 id={title}>{t('pwa.update.title')}</h2>
              <p className="text-text-muted">{message}</p>
            </div>
            <Button
              loading={loading}
              onClick={() => {
                void controller.requestUpdate(input).catch(() => undefined)
              }}
            >
              {t('pwa.update.action')}
            </Button>
          </div>
        </Panel>
      )}
    </>
  )
}
