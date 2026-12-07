import type { MessageKey } from '../shared/i18n/catalog'
import { APP_PATHS } from './routes'

/**
 * As áreas privadas da aplicação, na ordem da navegação lateral.
 * No celular (`< lg`), `primary` ocupa a barra inferior fixa de 5 colunas e
 * `utility` aparece no cabeçalho do `<nav>` para manter todos os alvos >= 44px.
 */
export type Area =
  'headquarters' | 'campaigns' | 'subjects' | 'flashcards' | 'journal' | 'drafts' | 'sessions'

export type AreaGroup = 'primary' | 'utility'

export const AREAS: readonly { id: Area; path: string; labelKey: MessageKey; group: AreaGroup }[] =
  [
    {
      id: 'headquarters',
      path: APP_PATHS.headquarters,
      labelKey: 'shell.area.headquarters',
      group: 'primary',
    },
    {
      id: 'campaigns',
      path: APP_PATHS.campaigns,
      labelKey: 'shell.area.campaigns',
      group: 'primary',
    },
    {
      id: 'subjects',
      path: APP_PATHS.subjects,
      labelKey: 'shell.area.subjects',
      group: 'primary',
    },
    {
      id: 'flashcards',
      path: APP_PATHS.flashcards,
      labelKey: 'shell.area.flashcards',
      group: 'primary',
    },
    {
      id: 'journal',
      path: APP_PATHS.journal,
      labelKey: 'shell.area.journal',
      group: 'primary',
    },
    { id: 'drafts', path: APP_PATHS.drafts, labelKey: 'shell.area.drafts', group: 'utility' },
    { id: 'sessions', path: APP_PATHS.sessions, labelKey: 'shell.area.sessions', group: 'utility' },
  ]
