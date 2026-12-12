import type { ReactElement } from 'react'
import { SoundControls } from '../shared/audio/SoundControls'
import { useT } from '../shared/i18n/useT'
import { LanguageSwitcher } from '../shared/ui'
import { shouldInterceptLinkClick } from '../shared/ui/linkNavigation'
import { AREAS, type Area } from './areas'

interface SideNavProps {
  active: Area | null
  onNavigate: (area: Area) => void
  dueFlashcardsCount?: number
  /** Abre o diálogo de opinião. Ausente, o botão não aparece. */
  onFeedback?: () => void
}

const ITEM_CLASS =
  'flex min-h-11 min-w-0 w-full flex-col items-center justify-center gap-1 rounded-ui border-t-2 px-1 py-1 text-center font-body text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring lg:flex-row lg:justify-start lg:gap-2 lg:border-t-0 lg:border-l-4 lg:px-3 lg:py-2 lg:text-left lg:text-base'
const UTILITY_ITEM_CLASS =
  'flex min-h-11 min-w-0 w-full flex-row items-center justify-center gap-2 rounded-ui border-t-2 px-2 py-1 text-left font-body text-xs transition-colors sm:text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring lg:justify-start lg:border-t-0 lg:border-l-4 lg:px-3 lg:py-2 lg:text-base'
const CURRENT_CLASS = 'border-action-primary bg-bg-raised font-bold text-text-primary'
const OTHER_CLASS = 'border-transparent text-text-muted hover:bg-bg-raised hover:text-text-primary'

const AREA_ICON_PATH: Readonly<Record<Area, string>> = {
  headquarters: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1v-9.5Z',
  campaigns: 'M12 2 15 8l6 1-4.5 4.3L17.6 20 12 17l-5.6 3 1.1-6.7L3 9l6-1 3-6Z',
  subjects: 'M4 5a2 2 0 0 1 2-2h5v16H6a2 2 0 0 1-2-2V5Zm9-2h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5V3Z',
  flashcards:
    'M4 6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Zm4 4h6m-6 4h4',
  journal:
    'M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 5h6m-6 4h6m-6 4h4',
  drafts: 'M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm8 1v4h4M8 12h8M8 16h5',
  sessions: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0',
}

const FEEDBACK_ICON_PATH =
  'M5 4h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-8l-4 4v-4H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm4 6h6'

function NavIcon({ path }: { path: string }): ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d={path} />
    </svg>
  )
}

/**
 * Navegação entre áreas usando links reais (`<a href>`) com `aria-current="page"`.
 * Mantém um único landmark `<nav>`, rail lateral no desktop e barra inferior
 * de 5 colunas + atalhos superiores de Rascunhos/Conta no mobile (`390x844`).
 */
export function SideNav({ active, onNavigate, dueFlashcardsCount = 0, onFeedback }: SideNavProps) {
  const t = useT()
  const primaryAreas = AREAS.filter((area) => area.group === 'primary')
  const utilityAreas = AREAS.filter((area) => area.group === 'utility')

  const renderAreaLink = (area: (typeof AREAS)[number], baseClass: string) => {
    const current = area.id === active
    const label = t(area.labelKey)
    const dueBadge = area.id === 'flashcards' && dueFlashcardsCount > 0 ? dueFlashcardsCount : null
    const accessibleLabel =
      dueBadge === null ? undefined : `${label}, ${t('shell.nav.dueBadge', { count: dueBadge })}`
    return (
      <li key={area.id} className="min-w-0">
        <a
          href={area.path}
          data-testid={`nav-${area.id}`}
          aria-current={current ? 'page' : undefined}
          aria-label={accessibleLabel}
          onClick={(event) => {
            if (shouldInterceptLinkClick(event)) {
              event.preventDefault()
              onNavigate(area.id)
            }
          }}
          className={`${baseClass} ${current ? CURRENT_CLASS : OTHER_CLASS}`}
        >
          <span className="inline-flex shrink-0 items-center gap-1">
            {current && (
              <span
                aria-hidden="true"
                data-testid="nav-current-marker"
                className="hidden shrink-0 lg:inline-flex"
              >
                <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor">
                  <path d="M8 5v14l11-7z" />
                </svg>
              </span>
            )}
            <NavIcon path={AREA_ICON_PATH[area.id]} />
            {dueBadge !== null && (
              <span
                data-testid="nav-flashcards-due"
                aria-hidden="true"
                className="inline-flex items-center rounded-pill border border-action-primary px-1 text-xs font-bold text-action-primary lg:hidden"
              >
                {dueBadge}
              </span>
            )}
          </span>
          <span className="min-w-0 break-words lg:flex-1">{label}</span>
          {dueBadge !== null && (
            <span
              aria-hidden="true"
              className="hidden shrink-0 items-center rounded-pill border border-action-primary px-2 text-xs font-bold text-action-primary lg:inline-flex"
            >
              {dueBadge}
            </span>
          )}
        </a>
      </li>
    )
  }

  return (
    <nav
      aria-label={t('shell.nav.label')}
      data-testid="side-nav"
      className="border-b border-border-subtle bg-bg-surface px-3 py-2 lg:sticky lg:top-0 lg:flex lg:h-screen lg:overflow-y-auto lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-b-0 lg:px-4 lg:py-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 lg:mb-6 lg:flex-col lg:items-start lg:gap-3">
        <div className="min-w-0">
          <p className="truncate font-display text-lg text-text-primary lg:text-xl">
            {t('shell.brand.name')}
          </p>
          <p className="hidden text-sm text-text-muted lg:block">{t('shell.brand.tagline')}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <LanguageSwitcher />
          <SoundControls />
        </div>
      </div>
      <ul className="mobile-bottom-nav grid grid-cols-5 gap-1 max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-10 max-lg:border-t max-lg:border-border-subtle max-lg:bg-bg-surface max-lg:px-2 max-lg:pt-2 lg:flex lg:flex-col lg:gap-2">
        {primaryAreas.map((area) => renderAreaLink(area, ITEM_CLASS))}
      </ul>
      {/* Com a opinião são três na MESMA linha no celular: uma linha a mais
          empurraria o conteúdo da primeira dobra. */}
      <ul
        className={`mt-2 grid ${onFeedback === undefined ? 'grid-cols-2' : 'grid-cols-3'} gap-2 lg:mt-4 lg:flex lg:flex-col lg:gap-2`}
      >
        {utilityAreas.map((area) => renderAreaLink(area, UTILITY_ITEM_CLASS))}
        {onFeedback !== undefined && (
          <li className="min-w-0">
            <button
              type="button"
              data-testid="nav-feedback"
              onClick={onFeedback}
              className={`${UTILITY_ITEM_CLASS} ${OTHER_CLASS}`}
            >
              <NavIcon path={FEEDBACK_ICON_PATH} />
              <span className="min-w-0 break-words lg:flex-1">{t('feedback.open')}</span>
            </button>
          </li>
        )}
      </ul>
    </nav>
  )
}
