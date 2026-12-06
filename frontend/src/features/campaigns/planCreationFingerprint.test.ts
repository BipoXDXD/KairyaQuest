import { describe, expect, it } from 'vitest'
import { readSource } from '../../test/readSource'
import { canonicalPlanJson, creationFingerprint } from './planCreationFingerprint'
import type { PlanCreateBody } from './types'

interface FingerprintFixture {
  name: string
  input: Record<string, unknown>
  normalized: PlanCreateBody
  canonical_json: string
  sha256: string
}

const fixtures = JSON.parse(
  readSource('../tests/fixtures/plan_creation_fingerprints.json'),
) as FingerprintFixture[]

describe('planCreationFingerprint', () => {
  it('carrega os tres vetores compartilhados da fixture A6', () => {
    expect(fixtures.map((item) => item.name)).toEqual(['integers', 'unicode', 'unicode-decomposed'])
  })

  it.each(fixtures)(
    'produz JSON canonico e SHA-256 exatos para o vetor $name',
    async ({ normalized, canonical_json, sha256 }) => {
      expect(canonicalPlanJson(normalized)).toBe(canonical_json)
      await expect(creationFingerprint(normalized)).resolves.toBe(sha256)
    },
  )

  it('nao aplica trim nem normalizacao NFC/NFD e preserva ordem dos sete dias', async () => {
    const unicode = fixtures.find((item) => item.name === 'unicode')!
    const decomposed = fixtures.find((item) => item.name === 'unicode-decomposed')!

    const unicodeHash = await creationFingerprint(unicode.normalized)
    const decomposedHash = await creationFingerprint(decomposed.normalized)
    expect(unicodeHash).not.toBe(decomposedHash)

    const trimmedCopy: PlanCreateBody = {
      ...unicode.normalized,
      days: unicode.normalized.days.map((day, index) =>
        index === 0 ? { ...day, instructions: day.instructions.trim() } : { ...day },
      ),
    }
    await expect(creationFingerprint(trimmedCopy)).resolves.not.toBe(unicode.sha256)

    const reorderedDays: PlanCreateBody = {
      ...unicode.normalized,
      days: [
        unicode.normalized.days[1]!,
        unicode.normalized.days[0]!,
        ...unicode.normalized.days.slice(2),
      ],
    }
    await expect(creationFingerprint(reorderedDays)).resolves.not.toBe(unicode.sha256)
  })

  it('ignora campos extras fora do contrato ao canonicalizar o corpo', async () => {
    const base = fixtures[0]!
    const withExtras = {
      ...base.normalized,
      extra_field: 'ignored',
      days: base.normalized.days.map((day) => ({ ...day, extra: 123 })),
      bonus: { ...base.normalized.bonus, difficulty: 5 },
    } as unknown as PlanCreateBody

    expect(canonicalPlanJson(withExtras)).toBe(base.canonical_json)
    await expect(creationFingerprint(withExtras)).resolves.toBe(base.sha256)
  })
})
