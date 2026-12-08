/**
 * Os `id` dos titulos de nivel 1 das areas.
 *
 * Depois de navegar, o `App` leva o foco ao titulo da area aberta: sem troca
 * de URL nem de documento, e o foco que diz ao leitor de tela que o conteudo
 * mudou. Os `id` sao das paginas, e moram aqui (e nao no `App`) para o `App`
 * importa-los na direcao certa -- app -> pages, nunca o contrario.
 */
export const HEADQUARTERS_HEADING_ID = 'headquarters-title'
export const CAMPAIGNS_HEADING_ID = 'campaigns-title'
export const SUBJECTS_HEADING_ID = 'subjects-title'
export const FLASHCARDS_HEADING_ID = 'flashcards-title'
export const JOURNAL_HEADING_ID = 'journal-title'
export const DRAFTS_HEADING_ID = 'drafts-title'
export const SESSIONS_HEADING_ID = 'sessions-title'
export const ACCOUNT_HEADING_ID = 'account-title'
export const LEGAL_HEADING_ID = 'legal-title'
export const NOT_FOUND_HEADING_ID = 'not-found-title'
