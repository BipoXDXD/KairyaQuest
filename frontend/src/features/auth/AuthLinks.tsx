import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { shouldInterceptLinkClick } from '../../shared/ui/linkNavigation'

export interface AuthLinkItem {
  href: string
  labelKey: MessageKey
}

export interface AuthLinksProps {
  items: readonly AuthLinkItem[]
  onNavigate?: (path: string) => void
}

/** Barra padronizada de navegação secundária entre rotas públicas de conta. */
export function AuthLinks({ items, onNavigate }: AuthLinksProps) {
  const t = useT()
  if (items.length === 0) return null

  return (
    <div className="flex flex-wrap gap-3 border-t border-border-subtle pt-4">
      {items.map((item) => (
        <a
          key={item.href}
          href={item.href}
          onClick={(event) => {
            if (onNavigate !== undefined && shouldInterceptLinkClick(event)) {
              event.preventDefault()
              onNavigate(item.href)
            }
          }}
          className="inline-flex min-h-11 items-center rounded-ui px-2 text-sm font-bold text-action-primary underline underline-offset-4 hover:text-action-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t(item.labelKey)}
        </a>
      ))}
    </div>
  )
}
