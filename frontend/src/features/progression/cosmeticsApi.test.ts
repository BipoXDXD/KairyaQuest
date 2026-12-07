import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../shared/api/client'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import {
  EMBLEM_CODES,
  TITLE_CODES,
  fetchCosmetics,
  isCosmeticRequirementKey,
  isEmblemCode,
  isTitleCode,
  parseCosmeticsRead,
  updateCosmetics,
  type CosmeticsRead,
} from './cosmeticsApi'

const validCosmetics: CosmeticsRead = {
  equipped_title_code: 'title_initiate',
  equipped_emblem_code: null,
  titles: TITLE_CODES.map((code, index) => ({
    code,
    kind: 'title',
    requirement_key: index === 0 ? 'level_1' : 'level_10',
    unlocked: index === 0,
    equipped: index === 0,
  })),
  emblems: EMBLEM_CODES.map((code, index) => ({
    code,
    kind: 'emblem',
    requirement_key: index === 0 ? 'level_1' : 'level_20',
    unlocked: index === 0,
    equipped: false,
  })),
  updated_at: '2026-12-07T15:00:00Z',
}

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.unstubAllGlobals()
})

describe('cosmeticsApi', () => {
  it('busca e valida o catalogo de cosmeticos', async () => {
    const fetchMock = routeFetch({
      'GET /api/progress/cosmetics': () => Response.json(validCosmetics),
    })

    const data = await fetchCosmetics()
    expect(data).toEqual(validCosmetics)
    expect(requestsTo(fetchMock, 'GET /api/progress/cosmetics')).toHaveLength(1)
  })

  it('envia PATCH com scope e valida o retorno', async () => {
    setSessionContext({ scope, csrfToken: 'csrf-cosmetics' })
    const updated: CosmeticsRead = {
      ...validCosmetics,
      equipped_emblem_code: 'emblem_lantern_seed',
    }
    const fetchMock = routeFetch({
      'PATCH /api/progress/cosmetics': () => Response.json(updated),
    })

    const result = await updateCosmetics({ equipped_emblem_code: 'emblem_lantern_seed' }, scope)
    expect(result).toEqual(updated)
    expect(jsonBody(requestsTo(fetchMock, 'PATCH /api/progress/cosmetics')[0])).toEqual({
      equipped_emblem_code: 'emblem_lantern_seed',
    })
  })

  it('reconhece codigos e requirement_keys validos', () => {
    expect(isTitleCode('title_initiate')).toBe(true)
    expect(isTitleCode('unknown')).toBe(false)
    expect(isEmblemCode('emblem_star_seal')).toBe(true)
    expect(isEmblemCode('unknown')).toBe(false)
    expect(isCosmeticRequirementKey('level_10')).toBe(true)
    expect(isCosmeticRequirementKey('unknown')).toBe(false)
  })

  it.each<unknown>([
    null,
    [],
    { ...validCosmetics, equipped_title_code: 123 },
    { ...validCosmetics, equipped_title_code: '' },
    { ...validCosmetics, equipped_emblem_code: false },
    { ...validCosmetics, titles: 'not-array' },
    { ...validCosmetics, emblems: null },
    { ...validCosmetics, updated_at: '' },
    { ...validCosmetics, updated_at: 'not-a-date' },
    { ...validCosmetics, updated_at: 42 },
    { ...validCosmetics, titles: [null] },
    { ...validCosmetics, titles: [{ ...validCosmetics.titles[0], code: '' }] },
    { ...validCosmetics, titles: [{ ...validCosmetics.titles[0], kind: 'emblem' }] },
    { ...validCosmetics, titles: [{ ...validCosmetics.titles[0], requirement_key: '' }] },
    { ...validCosmetics, titles: [{ ...validCosmetics.titles[0], unlocked: 'yes' }] },
    { ...validCosmetics, titles: [{ ...validCosmetics.titles[0], equipped: 1 }] },
    { ...validCosmetics, emblems: [{ ...validCosmetics.emblems[0], kind: 'title' }] },
  ])('rejeita payload invalido com ApiError kind=format', (payload) => {
    let caught: unknown
    try {
      parseCosmeticsRead(payload)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ApiError)
    expect((caught as ApiError).kind).toBe('format')
  })

  it('aceita updated_at nulo', () => {
    expect(parseCosmeticsRead({ ...validCosmetics, updated_at: null }).updated_at).toBeNull()
  })
})
