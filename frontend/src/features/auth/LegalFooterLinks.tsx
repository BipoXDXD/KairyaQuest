import type { ReactElement } from 'react'
import { navigate } from '../../app/navigationStore'
import { APP_PATHS } from '../../app/routes'
import { useT } from '../../shared/i18n/useT'
import { shouldInterceptLinkClick } from '../../shared/ui/linkNavigation'

const LEGAL_LINKS = [
  { href: APP_PATHS.privacy, labelKey: 'legal.nav.privacy' },
  { href: APP_PATHS.terms, labelKey: 'legal.nav.terms' },
] as const

/** Links discretos de rodapé para Política de Privacidade e Termos de Uso. */
export function LegalFooterLinks(): ReactElement {
  const t = useT()

  return (
    <nav aria-label={t('legal.footer.navLabel')} className="flex flex-wrap items-center gap-4">
      {LEGAL_LINKS.map((item) => (
        <a
          key={item.href}
          href={item.href}
          onClick={(event) => {
            if (shouldInterceptLinkClick(event)) {
              event.preventDefault()
              navigate(item.href)
            }
          }}
          className="inline-flex min-h-11 items-center rounded-ui px-2 text-sm text-text-muted underline underline-offset-4 hover:text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {t(item.labelKey)}
        </a>
      ))}
    </nav>
  )
}
