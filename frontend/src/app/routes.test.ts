import { describe, expect, it } from 'vitest'
import { canonicalLegalAlias, parseAppRoute, safeReturnPath } from './routes'

describe('parseAppRoute', () => {
  it.each([
    ['/', { kind: 'headquarters' }],
    ['/headquarters', { kind: 'headquarters' }],
    ['/campaigns', { kind: 'campaigns' }],
    ['/subjects', { kind: 'subjects' }],
    ['/flashcards', { kind: 'flashcards', deckId: null }],
    ['/flashcards/1', { kind: 'flashcards', deckId: 1 }],
    ['/flashcards/42', { kind: 'flashcards', deckId: 42 }],
    ['/flashcards/9007199254740991', { kind: 'flashcards', deckId: 9007199254740991 }],
    ['/journal', { kind: 'journal' }],
    ['/drafts', { kind: 'drafts' }],
    ['/account/login', { kind: 'login' }],
    ['/account/register', { kind: 'register' }],
    ['/account/verify-email', { kind: 'verify-email' }],
    ['/account/forgot-password', { kind: 'forgot-password' }],
    ['/account/reset-password', { kind: 'reset-password' }],
    ['/account/delete', { kind: 'delete-account' }],
    ['/account/delete#token=test-only', { kind: 'delete-account' }],
    ['/account/sessions', { kind: 'sessions' }],
    ['/privacy', { kind: 'privacy' }],
    ['/privacidade', { kind: 'privacy' }],
    ['/terms', { kind: 'terms' }],
    ['/termos', { kind: 'terms' }],
    ['/flashcards/42?view=study#card', { kind: 'flashcards', deckId: 42 }],
    ['/account/verify-email#token=test-only', { kind: 'verify-email' }],
  ])('reconhece a URL direta %s sem incluir query ou fragmento na rota', (input, expected) => {
    expect(parseAppRoute(input)).toEqual(expected)
  })

  it.each([
    '',
    'headquarters',
    '/missing',
    '/Headquarters',
    '/headquarters/',
    '/flashcards/',
    '/flashcards/0',
    '/flashcards/-1',
    '/flashcards/+1',
    '/flashcards/01',
    '/flashcards/1.0',
    '/flashcards/1e3',
    '/flashcards/Infinity',
    '/flashcards/NaN',
    '/flashcards/9007199254740992',
    '/flashcards/9999999999999999999999999999999999999',
    '/flashcards/42/extra',
    '/flashcards/42\n',
    '/flashcards/ 42',
    '/flashcards/42 ',
    '/flashcards/４２',
    '/flashcards/%34%32',
    '/%68eadquarters',
    '/flashcards/../headquarters',
    '/account/../headquarters',
    '/headquarters//',
    '//headquarters',
    '\\headquarters',
    '/\\headquarters',
    '/headquarters\\',
    'https://example.com/headquarters',
    'http://localhost:3000/headquarters',
    'javascript:alert(1)',
    ' /headquarters',
    '/headquarters\n',
    '/headquarters%3fview=study',
    '/headquarters%23card',
    '/%252f%252fexample.com',
  ])('identifica como inexistente uma rota inválida ou ambígua: %j', (input) => {
    expect(parseAppRoute(input)).toEqual({ kind: 'not-found' })
  })
})

describe('safeReturnPath', () => {
  it.each([
    ['/', '/headquarters'],
    ['/headquarters', '/headquarters'],
    ['/campaigns', '/campaigns'],
    ['/subjects', '/subjects'],
    ['/flashcards', '/flashcards'],
    ['/flashcards/42', '/flashcards/42'],
    ['/flashcards/9007199254740991', '/flashcards/9007199254740991'],
    ['/journal', '/journal'],
    ['/drafts', '/drafts'],
  ])('mantém o destino de produto canônico %s', (input, expected) => {
    expect(safeReturnPath(input)).toBe(expected)
  })

  it.each([
    null,
    undefined,
    '',
    '/missing',
    'headquarters',
    '/headquarters/',
    '/flashcards/0',
    '/flashcards/01',
    '/flashcards/9007199254740992',
    '/account/login',
    '/account/register',
    '/account/verify-email',
    '/account/delete',
    '/account/forgot-password',
    '/account/reset-password',
    '/account/sessions',
    '/privacy',
    '/privacidade',
    '/terms',
    '/termos',
    'https://example.com/campaigns',
    'http://localhost:3000/campaigns',
    '//example.com/campaigns',
    '///example.com/campaigns',
    '\\\\example.com/campaigns',
    '/\\example.com/campaigns',
    '/campaigns\\',
    '/%2f%2fexample.com',
    '/%252f%252fexample.com',
    '/%5cexample.com',
    '/%255cexample.com',
    '/%63ampaigns',
    '/flashcards/%34%32',
    '/flashcards/42%2f..',
    '/flashcards/../campaigns',
    '/campaigns?token=test-only',
    '/campaigns#draft=test-only',
    '/campaigns?',
    '/campaigns#',
    '/campaigns%3Ftoken=test-only',
    '/campaigns%23token=test-only',
    '/campaigns\n',
    '\t/campaigns',
  ])('troca retorno inválido, de acesso ou com dados pela área inicial: %j', (input) => {
    expect(safeReturnPath(input)).toBe('/headquarters')
  })
})

describe('canonicalLegalAlias', () => {
  it('resolve /privacidade e /termos para os paths canônicos em inglês', () => {
    expect(canonicalLegalAlias('/privacidade')).toBe('/privacy')
    expect(canonicalLegalAlias('/privacidade?lang=en')).toBe('/privacy')
    expect(canonicalLegalAlias('/termos')).toBe('/terms')
    expect(canonicalLegalAlias('/privacy')).toBeNull()
    expect(canonicalLegalAlias('/headquarters')).toBeNull()
  })
})
