import { useEffect, useId, useRef, useState } from 'react'
import { ApiError } from '../../shared/api/client'
import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { Button, Panel } from '../../shared/ui'
import { getCsrf } from './api'
import { AuthLinks } from './AuthLinks'
import { extractAndStripHashToken } from './authUi'
import { confirmAccountDeletion } from './privacyApi'
import type { SessionStore } from './sessionStore'

export interface DeleteAccountProps {
  store: SessionStore
  homeHref: string
  loginHref: string
  accountHref: string
  onNavigate: (path: string) => void
}

/** `missing`: a página abriu sem token. `invalid`: o servidor recusou o token. */
type View = 'confirm' | 'deleted' | 'invalid' | 'missing'

const TITLE_KEY: Record<View, MessageKey> = {
  confirm: 'auth.delete.title',
  deleted: 'auth.delete.deletedTitle',
  invalid: 'auth.delete.invalidTitle',
  missing: 'auth.delete.missingTitle',
}

/** Repetir não muda a resposta: o link venceu (400) ou chegou cortado (422). */
function isInvalidLink(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 400 || error.status === 422)
}

function deletionErrorKey(error: unknown): MessageKey {
  if (error instanceof ApiError) {
    if (error.status === 429) return 'auth.error.rateLimited'
    if (error.kind === 'network' || error.kind === 'timeout' || error.kind === 'interrupted') {
      return 'auth.delete.error.network'
    }
  }
  return 'auth.delete.error.generic'
}

/**
 * Página pública do link de exclusão. Abrir não apaga nada: só o botão envia o
 * pedido. Depois que o servidor confirma, nada aqui diz que a exclusão falhou.
 */
export function DeleteAccount({
  store,
  homeHref,
  loginHref,
  accountHref,
  onNavigate,
}: DeleteAccountProps) {
  const t = useT()
  const titleId = useId()
  const titleRef = useRef<HTMLHeadingElement>(null)
  // O estado só muda no próximo render; a ref barra o segundo clique na hora.
  const inFlight = useRef(false)
  const [token, setToken] = useState(() => extractAndStripHashToken())
  const [view, setView] = useState<View>(token === null ? 'missing' : 'confirm')
  const [submitting, setSubmitting] = useState(false)
  const [cleanupFailed, setCleanupFailed] = useState(false)
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null)

  // Com token, só se sai de `confirm` pela resposta do servidor. O botão focado
  // some nessa troca, e o foco vai para o título do resultado.
  const answered = token !== null && view !== 'confirm'
  useEffect(() => {
    if (answered) titleRef.current?.focus()
  }, [answered])

  // Abrir outro link na mesma aba só muda o fragmento e não remonta a página. O
  // token sai da URL sempre, mas um envio em andamento termina com o link dele.
  useEffect(() => {
    const onHashChange = () => {
      const nextToken = extractAndStripHashToken()
      if (nextToken === null || inFlight.current) return
      setToken(nextToken)
      setView('confirm')
      setErrorKey(null)
      setCleanupFailed(false)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  async function handleConfirm(activeToken: string) {
    if (inFlight.current) return
    inFlight.current = true
    setSubmitting(true)
    setErrorKey(null)
    try {
      const { accountId } = await confirmAccountDeletion(activeToken, await getCsrf())
      setView('deleted')
      // Sem `await`: um banco local travado não pode segurar o aviso de sucesso.
      void store.purgeDeletedAccount(accountId).catch(() => setCleanupFailed(true))
    } catch (error) {
      if (isInvalidLink(error)) setView('invalid')
      else setErrorKey(deletionErrorKey(error))
    } finally {
      inFlight.current = false
      setSubmitting(false)
    }
  }

  return (
    <Panel as="section" aria-labelledby={titleId} data-testid="auth-delete-account">
      <div className="flex flex-col gap-4">
        <h2
          id={titleId}
          ref={titleRef}
          tabIndex={-1}
          className="rounded-ui font-display text-2xl text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t(TITLE_KEY[view])}
        </h2>

        {view === 'deleted' && (
          <>
            <p className="text-base text-text-primary">{t('auth.delete.deletedBody')}</p>
            {cleanupFailed && (
              <p role="alert" className="text-sm text-feedback-danger">
                {t('auth.delete.cleanupFailed')}
              </p>
            )}
            <p className="text-sm text-text-muted">{t('auth.delete.otherDevices')}</p>
            <AuthLinks
              items={[{ href: loginHref, labelKey: 'auth.delete.toLogin' }]}
              onNavigate={onNavigate}
            />
          </>
        )}

        {(view === 'invalid' || view === 'missing') && (
          <>
            <p className="text-base text-text-primary">
              {t(view === 'missing' ? 'auth.delete.missingBody' : 'auth.delete.invalidBody')}
            </p>
            <AuthLinks
              items={[{ href: accountHref, labelKey: 'auth.delete.toAccount' }]}
              onNavigate={onNavigate}
            />
          </>
        )}

        {view === 'confirm' && token !== null && (
          <>
            <p className="text-base text-text-primary">{t('auth.delete.warning')}</p>
            {errorKey !== null && (
              <p role="alert" className="text-sm text-feedback-danger">
                {t(errorKey)}
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              <Button
                variant="danger-confirm"
                loading={submitting}
                onClick={() => void handleConfirm(token)}
              >
                {t(submitting ? 'auth.delete.confirming' : 'auth.delete.confirm')}
              </Button>
              <Button disabled={submitting} onClick={() => onNavigate(homeHref)}>
                {t('auth.delete.keep')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Panel>
  )
}
