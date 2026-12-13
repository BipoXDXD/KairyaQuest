import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import type { WriteStatus } from './writeQueue'

interface SaveNoticeProps {
  status: WriteStatus
  retryingText: MessageKey
}

/** "Salvando" e "Salvo" só aparecem; o leitor de tela é avisado quando algo não salva. */
export function SaveNotice({ status, retryingText }: SaveNoticeProps) {
  const t = useT()
  return (
    <div className="min-h-6 text-sm text-text-muted">
      {status === 'saving' && <p>{t('quiz.save.saving')}</p>}
      {status === 'saved' && <p>{t('quiz.save.saved')}</p>}
      <div role="status" className="text-text-primary">
        {status === 'retrying' && <p>{t(retryingText)}</p>}
      </div>
    </div>
  )
}
