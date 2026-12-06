import type { MessageKey } from '../shared/i18n/catalog'
import { APP_PATHS } from './routes'

/**
 * As áreas privadas da aplicação, na ordem da navegação lateral.
 */
export type Area = 'headquarters' | 'campaigns' | 'flashcards' | 'drafts' | 'sessions'

export const AREAS: readonly { id: Area; path: string; labelKey: MessageKey }[] = [
  { id: 'headquarters', path: APP_PATHS.headquarters, labelKey: 'shell.area.headquarters' },
  { id: 'campaigns', path: APP_PATHS.campaigns, labelKey: 'shell.area.campaigns' },
  { id: 'flashcards', path: APP_PATHS.flashcards, labelKey: 'shell.area.flashcards' },
  { id: 'drafts', path: APP_PATHS.drafts, labelKey: 'shell.area.drafts' },
  { id: 'sessions', path: APP_PATHS.sessions, labelKey: 'shell.area.sessions' },
]
