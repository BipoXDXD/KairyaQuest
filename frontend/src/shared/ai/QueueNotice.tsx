import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type RefObject,
} from 'react'
import { plural } from '../i18n/plural'
import { useLocale } from '../i18n/useLocale'
import { useT } from '../i18n/useT'
import { Button } from '../ui/Button'

/** O leitor de tela só anuncia o que muda numa região viva que já existia. */
const ANNOUNCE_DELAY_MS = 100

/** Lê o `ref` na hora da saída: quem recebe o foco pode ter mudado na espera. */
function focusCurrent(target: RefObject<HTMLElement | null>): void {
  target.current?.focus()
}

/**
 * A espera pela vez: só a posição, sem contagem regressiva, para o leitor de
 * tela falar quando a fila anda e não a cada segundo.
 */
export function QueueNotice({
  ahead,
  onCancel,
  returnFocusTo,
}: {
  ahead: number
  onCancel: () => void
  /** Precisa aceitar foco na hora da saída: ocupado, sim; `disabled`, não. */
  returnFocusTo: RefObject<HTMLElement | null>
}): ReactElement {
  const t = useT()
  const { locale } = useLocale()
  const [announced, setAnnounced] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setAnnounced(true), ANNOUNCE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])

  const notice = useRef<HTMLDivElement>(null)
  // O aviso some com o Cancelar dentro. Se o foco estava nele, volta a quem
  // iniciou o pedido, em qualquer saída; quem já foi para outro lugar fica lá.
  useLayoutEffect(() => {
    const element = notice.current!
    return () => {
      if (element.contains(document.activeElement)) focusCurrent(returnFocusTo)
    }
  }, [returnFocusTo])

  const positionKey = plural(locale, ahead, {
    zero: 'ai.queue.next',
    one: 'ai.queue.ahead.one',
    other: 'ai.queue.ahead.other',
  })
  return (
    <div
      ref={notice}
      data-testid="ai-queue"
      className="flex flex-col items-start gap-2 rounded-ui border border-border-strong bg-bg-raised p-3 text-sm text-text-primary"
    >
      <div role="status" aria-live="polite" aria-atomic="true">
        {/* `invisible` guarda o espaço e fica fora da árvore de acessibilidade. */}
        <div className={announced ? undefined : 'invisible'}>
          {t('ai.queue.title')} {t(positionKey, { count: ahead })} {t('ai.queue.wait')}
        </div>
      </div>
      <Button variant="secondary" onClick={onCancel}>
        {t('ai.queue.cancel')}
      </Button>
    </div>
  )
}
