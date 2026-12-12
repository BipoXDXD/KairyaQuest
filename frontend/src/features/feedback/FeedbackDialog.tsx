import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
  type SyntheticEvent,
} from 'react'
import type { Area } from '../../app/areas'
import { ApiError } from '../../shared/api/client'
import type { MessageKey } from '../../shared/i18n/catalog'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import type { SessionScope } from '../../shared/types/account'
import { Button, Field } from '../../shared/ui'
import { MAX_FEEDBACK_LENGTH, sendFeedback } from './feedbackApi'

export interface FeedbackDialogProps {
  open: boolean
  /** A tela aberta, que vai junto com o texto. */
  screen: Area
  scope: SessionScope
  onClose: () => void
}

/** Um envio que pode ter chegado. Repetir leva a mesma chave e a mesma tela. */
interface Attempt {
  id: string
  screen: Area
}

function failureKey(error: unknown): MessageKey {
  if (!navigator.onLine) return 'feedback.error.offline'
  if (!(error instanceof ApiError)) return 'feedback.error.generic'
  if (error.kind === 'network') return 'feedback.error.offline'
  if (error.status === 429) {
    return error.code === 'rate_limited' ? 'feedback.error.rate' : 'feedback.error.hourly'
  }
  return error.status === 422 ? 'feedback.error.rejected' : 'feedback.error.generic'
}

/**
 * Enviar opinião. O texto sobrevive a fechar o diálogo, enquanto o app estiver
 * aberto, e some na troca de conta: por isso o rascunho mora acima do
 * `<dialog>`, numa instância por sessão.
 */
export function FeedbackDialog(props: FeedbackDialogProps): ReactElement {
  const { accountId, epoch } = props.scope
  return <FeedbackSession key={JSON.stringify([accountId, epoch])} {...props} />
}

function FeedbackSession({ open, screen, scope, onClose }: FeedbackDialogProps) {
  const [body, setBody] = useState('')
  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const [failure, setFailure] = useState<MessageKey | null>(null)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)

  async function submit() {
    if (!navigator.onLine) {
      setFailure('feedback.error.offline')
      return
    }
    const current = attempt ?? { id: crypto.randomUUID(), screen }
    setAttempt(current)
    setFailure(null)
    setSent(false)
    setSending(true)
    try {
      await sendFeedback(
        { operation_id: current.id, body: body.trim(), screen: current.screen },
        scope,
      )
      setBody('')
      setAttempt(null)
      setSent(true)
    } catch (error) {
      setFailure(failureKey(error))
      if (error instanceof ApiError && error.code === 'feedback_operation_reused') setAttempt(null)
    } finally {
      setSending(false)
    }
  }

  if (!open) return null
  return (
    <OpenFeedbackDialog
      body={body}
      screen={attempt?.screen ?? screen}
      failure={failure}
      sending={sending}
      sent={sent}
      onChange={(text) => {
        setBody(text)
        setAttempt(null)
        setFailure(null)
        setSent(false)
      }}
      onSubmit={() => void submit()}
      onClose={() => {
        setSent(false)
        onClose()
      }}
    />
  )
}

function OpenFeedbackDialog({
  body,
  screen,
  failure,
  sending,
  sent,
  onChange,
  onSubmit,
  onClose,
}: {
  body: string
  screen: Area
  failure: MessageKey | null
  sending: boolean
  sent: boolean
  onChange: (text: string) => void
  onSubmit: () => void
  onClose: () => void
}) {
  const t = useT()
  const { locale } = useLocale()
  const titleId = useId()
  const counterId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const previous = document.activeElement
    const dialog = dialogRef.current!
    dialog.showModal()
    dialog.querySelector('textarea')!.focus()
    return () => {
      dialog.close()
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [])

  // O Enviar fica desabilitado com o campo vazio: o foco não pode ficar nele.
  useEffect(() => {
    if (sent) closeRef.current!.focus()
  }, [sent])

  // Mesmo par do `ConfirmDialog`: um `cancel` não cancelável vem seguido de
  // `close`, e um `close` com o diálogo já reaberto não é fechamento.
  function handleCancelEvent(event: SyntheticEvent<HTMLDialogElement>) {
    if (!event.cancelable) return
    event.preventDefault()
    onClose()
  }
  function handleCloseEvent(event: SyntheticEvent<HTMLDialogElement>) {
    if (!event.currentTarget.open) onClose()
  }

  const length = Array.from(body.trim()).length
  const over = length - MAX_FEEDBACK_LENGTH
  const blocked = length === 0 || over > 0
  const tooLongKey = plural(locale, over, {
    one: 'feedback.tooLong.one',
    other: 'feedback.tooLong.other',
  })

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!blocked && !sending) onSubmit()
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancelEvent}
      onClose={handleCloseEvent}
      className="m-auto w-full max-w-md rounded-ui border border-border-strong bg-bg-raised p-6 text-text-primary backdrop:bg-bg-canvas/80 max-sm:mx-4 max-sm:w-auto max-sm:max-w-none"
    >
      <h2 id={titleId} className="text-xl">
        {t('feedback.title')}
      </h2>
      <form noValidate onSubmit={handleSubmit} className="mt-4 flex flex-col gap-2">
        <Field
          label={t('feedback.label')}
          help={t('feedback.notice', { screen: t(`shell.area.${screen}`) })}
          error={over > 0 ? t(tooLongKey, { count: over, max: MAX_FEEDBACK_LENGTH }) : undefined}
        >
          {(control) => (
            <textarea
              {...control}
              rows={5}
              value={body}
              readOnly={sending}
              aria-describedby={`${control['aria-describedby']!} ${counterId}`}
              onChange={(event) => onChange(event.target.value)}
            />
          )}
        </Field>
        {/* Fora de região viva: o leitor de tela o lê no campo, não a cada tecla. */}
        <p id={counterId} className="text-right text-sm text-text-muted">
          {t('feedback.counter', { count: length, max: MAX_FEEDBACK_LENGTH })}
        </p>
        {failure !== null && (
          <p role="alert" className="text-sm text-feedback-danger">
            {t(failure)}
          </p>
        )}
        <p role="status" data-testid="feedback-status" className="text-sm text-feedback-success">
          {sent && t('feedback.sent')}
        </p>
        <div className="mt-2 flex flex-wrap justify-end gap-3">
          <Button ref={closeRef} onClick={onClose}>
            {t('feedback.close')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            data-testid="feedback-send"
            loading={sending}
            disabled={blocked}
          >
            {t(sending ? 'feedback.sending' : 'feedback.send')}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
