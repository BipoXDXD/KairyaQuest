import type { ReactElement } from 'react'
import { plural } from '../i18n/plural'
import { useLocale } from '../i18n/useLocale'
import { useT } from '../i18n/useT'
import type { AiQuota } from './quotaApi'

/**
 * Quantos pedidos à Kairya restam hoje, ou por que não há mais. Não é região
 * viva: a mesma linha aparece em vários cartões, e o leitor de tela ouviria
 * todas a cada pedido. Quem a usa liga o campo ou o botão a ela por `id`.
 */
export function QuotaLine({
  quota,
  id,
}: {
  quota: AiQuota | null
  id?: string
}): ReactElement | null {
  const t = useT()
  const { locale } = useLocale()
  if (quota === null) return null
  const { limit, remaining } = quota
  const exhausted = limit > 0 && remaining === 0
  if (exhausted || quota.service_exhausted) {
    return (
      <p id={id} data-testid="ai-quota" className="text-sm text-text-primary">
        {exhausted ? t('ai.quota.exhausted', { limit }) : t('ai.quota.serviceExhausted')}
      </p>
    )
  }
  if (limit === 0) return null
  const remainingKey = plural(locale, remaining, {
    one: 'ai.quota.remaining.one',
    other: 'ai.quota.remaining.other',
  })
  return (
    <p id={id} data-testid="ai-quota" className="text-sm text-text-muted">
      <span className="text-text-primary">{t(remainingKey, { count: remaining, limit })}</span>
      {'. '}
      {t('ai.quota.help')}
    </p>
  )
}
