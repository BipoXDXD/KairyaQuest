import { useId, useState } from 'react'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import { Button, ConfirmDialog, Panel, StatusLine } from '../../shared/ui'
import { startAccountDeletion, useAccountDeletion } from './accountDeletion'

interface AccountDeletionPanelProps {
  scope: SessionScope
  /** O endereço que recebe o link; ausente enquanto a conta não foi lida. */
  email: string | undefined
  port: ActivityPort
  offline: boolean
  updating: boolean
}

/** Painel "Excluir conta": pede por e-mail o link que confirma a exclusão. */
export function AccountDeletionPanel({
  scope,
  email,
  port,
  offline,
  updating,
}: AccountDeletionPanelProps) {
  const t = useT()
  const headingId = useId()
  const noteId = useId()
  const request = useAccountDeletion(scope.sessionId)
  const [confirming, setConfirming] = useState(false)

  const sending = request.status === 'running'
  const sent = request.status === 'done'
  const recipient = email ?? t('auth.data.deletion.accountEmail')
  // Frase própria sem o endereço: em português, "em" + "o e-mail" vira "no".
  const sentText =
    email === undefined
      ? t('auth.data.deletion.sentToAccount')
      : t('auth.data.deletion.sent', { email })

  function noteKey(): MessageKey | null {
    if (sending) return 'auth.data.deletion.continues'
    if (offline) return 'auth.data.deletion.offline'
    return updating ? 'auth.data.deletion.updating' : null
  }
  const note = noteKey()

  function requestKey(): MessageKey {
    if (sending) return 'auth.data.deletion.sending'
    return sent ? 'auth.data.deletion.requestAnother' : 'auth.data.deletion.request'
  }

  function handleConfirm() {
    // O diálogo sai já: com ele aberto, "Cancelar" pareceria desfazer o envio.
    setConfirming(false)
    void startAccountDeletion(scope, port)
  }

  return (
    <Panel as="section" aria-labelledby={headingId} data-testid="account-deletion-section">
      <div className="flex flex-col gap-4">
        <h2 id={headingId} className="text-xl text-text-primary">
          {t('auth.data.deletion.title')}
        </h2>
        <div className="flex flex-col gap-2 text-sm text-text-muted">
          <p>{t('auth.data.deletion.effect')}</p>
          <p>{t('auth.data.deletion.onlyEmail')}</p>
        </div>

        {request.status === 'failed' && (
          <p
            role="alert"
            data-testid="account-deletion-error"
            className="text-sm wrap-anywhere text-feedback-danger"
          >
            {t(request.errorKey)}
          </p>
        )}
        <div className={sent ? 'wrap-anywhere' : 'sr-only'}>
          <StatusLine tone={sent ? 'success' : 'neutral'} data-testid="account-deletion-status">
            {sent ? sentText : ''}
          </StatusLine>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            loading={sending}
            disabled={!sending && (offline || updating)}
            aria-describedby={note === null ? undefined : noteId}
            data-testid="account-deletion-request"
            onClick={() => setConfirming(true)}
          >
            {t(requestKey())}
          </Button>
          {note !== null && (
            <p id={noteId} className="text-sm text-text-muted">
              {t(note)}
            </p>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirming}
        title={t('auth.data.deletion.confirmTitle')}
        body={t('auth.data.deletion.confirmBody', { email: recipient })}
        confirmLabel={t('auth.data.deletion.confirmAction')}
        onConfirm={handleConfirm}
        onCancel={() => setConfirming(false)}
      />
    </Panel>
  )
}
