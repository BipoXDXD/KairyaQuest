import { afterEach, describe, expect, it, vi } from 'vitest'
import { routeFetch } from '../../test/fetchRoutes'
import { fetchAiQuota, quotaBlocks } from './quotaApi'
import fixture from './quota.fixture.json'

afterEach(() => vi.unstubAllGlobals())

describe('cota da Kairya', () => {
  it('lê o contrato', async () => {
    routeFetch({ 'GET /api/ai/quota': () => Response.json(fixture) })
    await expect(fetchAiQuota(undefined)).resolves.toEqual(fixture)
  })

  it.each([
    { ...fixture, remaining: '4' },
    { ...fixture, remaining: -1 },
    { ...fixture, resets_at: 'logo' },
    { ...fixture, service_exhausted: undefined },
    null,
  ])('recusa a resposta fora do contrato', async (body) => {
    routeFetch({ 'GET /api/ai/quota': () => Response.json(body) })
    await expect(fetchAiQuota(undefined)).rejects.toMatchObject({ kind: 'format' })
  })

  it('só bloqueia com cota lida e esgotada', () => {
    expect(quotaBlocks(null)).toBe(false)
    expect(quotaBlocks(fixture)).toBe(false)
    expect(quotaBlocks({ ...fixture, remaining: 0 })).toBe(true)
    expect(quotaBlocks({ ...fixture, service_exhausted: true })).toBe(true)
    // Sem limite por pessoa não há contador nem bloqueio: quem decide é o servidor.
    expect(quotaBlocks({ ...fixture, limit: 0, remaining: 0 })).toBe(false)
  })
})
