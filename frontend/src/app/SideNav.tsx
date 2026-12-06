import { SoundControls } from '../shared/audio/SoundControls'
import { useT } from '../shared/i18n/useT'
import { LanguageSwitcher } from '../shared/ui'
import { shouldInterceptLinkClick } from '../shared/ui/linkNavigation'
import { AREAS, type Area } from './areas'

interface SideNavProps {
  active: Area | null
  onNavigate: (area: Area) => void
}

const ITEM_CLASS =
  'flex min-h-11 w-full items-center gap-2 rounded-ui border-l-4 px-3 py-2 text-left font-body text-base transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring'
const CURRENT_CLASS = 'border-action-primary bg-bg-raised font-bold text-text-primary'
const OTHER_CLASS = 'border-transparent text-text-muted hover:bg-bg-surface hover:text-text-primary'

/**
 * Navegação entre áreas usando links reais (`<a href>`) com `aria-current="page"`.
 * Mantém um único landmark `<nav>` e preserva cliques modificados para abrir em nova aba.
 */
export function SideNav({ active, onNavigate }: SideNavProps) {
  const t = useT()
  return (
    <nav
      aria-label={t('shell.nav.label')}
      data-testid="side-nav"
      className="border-b border-border-subtle px-4 py-3 lg:sticky lg:top-0 lg:h-screen lg:w-56 lg:shrink-0 lg:border-r lg:border-b-0 lg:py-8"
    >
      <div className="mb-4 flex flex-wrap items-center gap-3 lg:mb-8">
        <div>
          <p className="font-display text-xl text-text-primary">{t('shell.brand.name')}</p>
          <p className="text-sm text-text-muted">{t('shell.brand.tagline')}</p>
        </div>
        <LanguageSwitcher />
        <SoundControls />
      </div>
      <ul className="flex flex-wrap gap-2 lg:flex-col">
        {AREAS.map((area) => {
          const current = area.id === active
          return (
            <li key={area.id}>
              <a
                href={area.path}
                data-testid={`nav-${area.id}`}
                aria-current={current ? 'page' : undefined}
                onClick={(event) => {
                  if (shouldInterceptLinkClick(event)) {
                    event.preventDefault()
                    onNavigate(area.id)
                  }
                }}
                className={`${ITEM_CLASS} ${current ? CURRENT_CLASS : OTHER_CLASS}`}
              >
                {current && (
                  <span
                    aria-hidden="true"
                    data-testid="nav-current-marker"
                    className="inline-flex shrink-0"
                  >
                    <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor">
                      <path d="M8 5v14l11-7z" />
                    </svg>
                  </span>
                )}
                {t(area.labelKey)}
              </a>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
