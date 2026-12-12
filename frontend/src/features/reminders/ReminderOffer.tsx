import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useT } from '../../shared/i18n/useT'
import type { SessionScope } from '../../shared/types/account'
import { Button } from '../../shared/ui'
import { fetchReminders, updateReminders } from './remindersApi'

export interface ReminderOfferProps {
  scope: SessionScope
  onConfigure: () => void
  /** Mude o valor para conferir de novo: o aluno pode ter ativado em outra tela. */
  refreshSignal?: number
}

/** A linha do check-in que oferece os lembretes, uma única vez por conta. */
export function ReminderOffer({ scope, onConfigure, refreshSignal = 0 }: ReminderOfferProps) {
  const t = useT()
  const questionId = useId()
  const closed = useRef(false)
  const [shown, setShown] = useState<'nothing' | 'offer' | 'dismissed'>('nothing')

  useEffect(() => {
    if (closed.current) return
    let current = true
    void fetchReminders(scope)
      .then(({ show_offer }) => {
        if (current && !closed.current) setShown(show_offer ? 'offer' : 'nothing')
      })
      .catch(() => undefined) // É só um convite: sem resposta, a tela fica como está.
    return () => {
      current = false
    }
  }, [scope, refreshSignal])

  /** Vale na hora. Se a gravação falhar, a oferta volta em outra abertura. */
  function close(next: 'nothing' | 'dismissed') {
    closed.current = true
    setShown(next)
    void updateReminders(scope, { offer_dismissed: true }).catch(() => undefined)
  }

  const takeFocus = useCallback((note: HTMLParagraphElement | null) => note?.focus(), [])

  if (shown === 'nothing') return null
  if (shown === 'dismissed')
    return (
      <p ref={takeFocus} tabIndex={-1} className="sr-only">
        {t('reminders.offer.dismissed')}
      </p>
    )
  return (
    <div
      role="group"
      aria-labelledby={questionId}
      data-testid="reminder-offer"
      className="flex flex-wrap items-center gap-3 border-t border-border-subtle pt-3"
    >
      <p id={questionId} className="text-sm text-text-primary">
        {t('reminders.offer.question')}
      </p>
      <Button
        onClick={() => {
          close('nothing')
          onConfigure()
        }}
      >
        {t('reminders.offer.configure')}
      </Button>
      <Button variant="tertiary" onClick={() => close('dismissed')}>
        {t('reminders.offer.notNow')}
      </Button>
    </div>
  )
}
