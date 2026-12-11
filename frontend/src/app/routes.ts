/** Paths públicos da aplicação; dados privados nunca fazem parte destes literais. */
export const APP_PATHS = {
  headquarters: '/headquarters',
  campaigns: '/campaigns',
  subjects: '/subjects',
  flashcards: '/flashcards',
  journal: '/journal',
  drafts: '/drafts',
  login: '/account/login',
  register: '/account/register',
  verifyEmail: '/account/verify-email',
  forgotPassword: '/account/forgot-password',
  resetPassword: '/account/reset-password',
  deleteAccount: '/account/delete',
  sessions: '/account/sessions',
  privacy: '/privacy',
  terms: '/terms',
} as const

export type AppRoute =
  | Readonly<{ kind: 'headquarters' }>
  | Readonly<{ kind: 'campaigns' }>
  | Readonly<{ kind: 'subjects' }>
  | Readonly<{ kind: 'flashcards'; deckId: number | null }>
  | Readonly<{ kind: 'journal' }>
  | Readonly<{ kind: 'drafts' }>
  | Readonly<{ kind: 'login' }>
  | Readonly<{ kind: 'register' }>
  | Readonly<{ kind: 'verify-email' }>
  | Readonly<{ kind: 'forgot-password' }>
  | Readonly<{ kind: 'reset-password' }>
  | Readonly<{ kind: 'delete-account' }>
  | Readonly<{ kind: 'sessions' }>
  | Readonly<{ kind: 'privacy' }>
  | Readonly<{ kind: 'terms' }>
  | Readonly<{ kind: 'not-found' }>

/**
 * Reconhece paths internos sem a normalização permissiva de URL (dot segments,
 * barras invertidas ou percent-encoding). Query e fragmento não entram na rota.
 */
export function parseAppRoute(input: string): AppRoute {
  const pathname = input.split(/[?#]/u, 1)[0]
  switch (pathname) {
    case '/':
    case APP_PATHS.headquarters:
      return { kind: 'headquarters' }
    case APP_PATHS.campaigns:
      return { kind: 'campaigns' }
    case APP_PATHS.subjects:
      return { kind: 'subjects' }
    case APP_PATHS.flashcards:
      return { kind: 'flashcards', deckId: null }
    case APP_PATHS.journal:
      return { kind: 'journal' }
    case APP_PATHS.drafts:
      return { kind: 'drafts' }
    case APP_PATHS.login:
      return { kind: 'login' }
    case APP_PATHS.register:
      return { kind: 'register' }
    case APP_PATHS.verifyEmail:
      return { kind: 'verify-email' }
    case APP_PATHS.forgotPassword:
      return { kind: 'forgot-password' }
    case APP_PATHS.resetPassword:
      return { kind: 'reset-password' }
    case APP_PATHS.deleteAccount:
      return { kind: 'delete-account' }
    case APP_PATHS.sessions:
      return { kind: 'sessions' }
    case APP_PATHS.privacy:
    case '/privacidade':
      return { kind: 'privacy' }
    case APP_PATHS.terms:
    case '/termos':
      return { kind: 'terms' }
  }

  const deckPrefix = `${APP_PATHS.flashcards}/`
  if (pathname.startsWith(deckPrefix)) {
    const identifier = pathname.slice(deckPrefix.length)
    const deckId = Number(identifier)
    if (Number.isSafeInteger(deckId) && deckId > 0 && String(deckId) === identifier) {
      return { kind: 'flashcards', deckId }
    }
  }
  return { kind: 'not-found' }
}

/** Retorno após autenticação: só área de produto canônica, sem dados na URL. */
export function safeReturnPath(input: string | null | undefined): string {
  if (!input || /[?#]/u.test(input)) return APP_PATHS.headquarters

  switch (parseAppRoute(input).kind) {
    case 'headquarters':
      return APP_PATHS.headquarters
    case 'campaigns':
    case 'subjects':
    case 'flashcards':
    case 'journal':
    case 'drafts':
      return input
    default:
      return APP_PATHS.headquarters
  }
}

/**
 * Converte aliases legais em português (`/privacidade`, `/termos`) para o path
 * canônico em inglês (`/privacy`, `/terms`); retorna `null` nos demais casos.
 */
export function canonicalLegalAlias(input: string): string | null {
  const pathname = input.split(/[?#]/u, 1)[0]
  if (pathname === '/privacidade') return APP_PATHS.privacy
  if (pathname === '/termos') return APP_PATHS.terms
  return null
}
