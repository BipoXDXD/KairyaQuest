import { describe, expect, it } from 'vitest'
import type { StoredPendingReview } from './codecs'
import { compareCardVersion, mergeAuthoritativeCard, reconcileDeckState } from './reconcile'
import type { CardRead } from './types'

function makeCard(overrides: Partial<CardRead> = {}): CardRead {
  return {
    id: 10,
    deck_id: 1,
    question: 'Pergunta original',
    answer: 'Resposta original',
    subject: 'Tema',
    content_version: 1,
    review_version: 10,
    step: 0,
    due_at: '2026-12-04T10:00:00Z',
    created_at: '2026-12-04T09:00:00Z',
    last_reviewed_at: null,
    ...overrides,
  }
}

function makePending(
  seq: number,
  opId: string,
  expectedContent: number,
  expectedReview: number,
  result: 'again' | 'remembered',
  at: string,
): StoredPendingReview {
  return {
    schema_version: 1,
    state: 'pending',
    deck_id: 1,
    sequence: seq,
    conflict_reason: null,
    event: {
      operation_id: opId,
      card_id: 10,
      expected_content_version: expectedContent,
      expected_review_version: expectedReview,
      result,
      reviewed_at: at,
    },
  }
}

describe('flashcards/reconcile', () => {
  it('mergeAuthoritativeCard nunca retrocede content_version ou review_version', () => {
    const v12 = makeCard({ content_version: 1, review_version: 12, step: 2 })
    const v11 = makeCard({ content_version: 1, review_version: 11, step: 1 })
    const v20 = makeCard({ content_version: 2, review_version: 0, step: 0 })

    expect(compareCardVersion(v12, v11)).toBeGreaterThan(0)
    expect(compareCardVersion(v20, v12)).toBeGreaterThan(0)
    expect(mergeAuthoritativeCard(v12, v11).review_version).toBe(12)
    expect(mergeAuthoritativeCard(v11, v12).review_version).toBe(12)
    expect(mergeAuthoritativeCard(v12, v20).content_version).toBe(2)
    expect(mergeAuthoritativeCard(undefined, v11).review_version).toBe(11)
  })

  it('reaplica eventos compativeis preservando IDs/corpos e marca cadeia incompativel como conflito', () => {
    const auth = makeCard({ content_version: 1, review_version: 11, step: 1 })
    const compat = makePending(
      2,
      '22222222-2222-4222-8222-222222222222',
      1,
      11,
      'remembered',
      '2026-12-04T12:00:00Z',
    )

    const ok = reconcileDeckState({
      authoritativeCards: [auth],
      pendingRecords: [compat],
    })
    expect(ok.reconciledRecords[0]?.state).toBe('pending')
    expect(ok.projectedCards[0]?.review_version).toBe(12)
    expect(ok.projectedCards[0]?.step).toBe(2)

    const newContent = makeCard({
      content_version: 2,
      review_version: 12,
      question: 'Editada',
      step: 0,
    })
    const chained = makePending(
      3,
      '33333333-3333-4333-8333-333333333333',
      1,
      12,
      'again',
      '2026-12-04T12:05:00Z',
    )
    const conflicted = reconcileDeckState({
      authoritativeCards: [newContent],
      pendingRecords: [compat, chained],
    })
    expect(conflicted.reconciledRecords.map((r) => [r.state, r.conflict_reason])).toEqual([
      ['conflict', 'content_changed'],
      ['conflict', 'content_changed'],
    ])
    expect(conflicted.reconciledRecords[0]?.event).toEqual(compat.event)
    expect(conflicted.projectedCards[0]?.content_version).toBe(2)
    expect(conflicted.projectedCards[0]?.review_version).toBe(12)
  })

  it('marca review_changed e card_missing quando revisao diverge ou cartao sumiu', () => {
    const auth = makeCard({ content_version: 1, review_version: 12 })
    const oldReview = makePending(
      1,
      '11111111-1111-4111-8111-111111111111',
      1,
      10,
      'remembered',
      '2026-12-04T11:00:00Z',
    )
    const missingCard = {
      ...oldReview,
      event: { ...oldReview.event, card_id: 999 },
    }

    const res1 = reconcileDeckState({ authoritativeCards: [auth], pendingRecords: [oldReview] })
    expect(res1.reconciledRecords[0]?.state).toBe('conflict')
    expect(res1.reconciledRecords[0]?.conflict_reason).toBe('review_changed')

    const res2 = reconcileDeckState({ authoritativeCards: [auth], pendingRecords: [missingCard] })
    expect(res2.reconciledRecords[0]?.state).toBe('conflict')
    expect(res2.reconciledRecords[0]?.conflict_reason).toBe('card_missing')
  })

  it('clampa clock skew local sem falhar quando reviewed_at e anterior ao lowerBound', () => {
    const auth = makeCard({
      created_at: '2026-12-04T12:00:00Z',
      last_reviewed_at: '2026-12-04T12:00:00Z',
      review_version: 10,
      step: 0,
    })
    const skewed = makePending(
      1,
      '11111111-1111-4111-8111-111111111111',
      1,
      10,
      'remembered',
      '2026-12-01T10:00:00Z',
    )
    const res = reconcileDeckState({ authoritativeCards: [auth], pendingRecords: [skewed] })
    expect(res.projectedCards[0]?.last_reviewed_at).toBe('2026-12-04T12:00:00Z')
    expect(res.projectedCards[0]?.due_at).toBe('2026-12-05T12:00:00Z')
  })

  it('conserva conflitos locais ja marcados sem reabrir nem sobrescrever', () => {
    const auth = makeCard({ content_version: 2, review_version: 11 })
    const existingConflict: StoredPendingReview = {
      ...makePending(
        1,
        '11111111-1111-4111-8111-111111111111',
        1,
        10,
        'remembered',
        '2026-12-04T11:00:00Z',
      ),
      state: 'conflict',
      conflict_reason: 'content_changed',
    }
    const res = reconcileDeckState({
      authoritativeCards: [auth],
      pendingRecords: [existingConflict],
    })
    expect(res.reconciledRecords).toEqual([existingConflict])
    expect(res.projectedCards[0]?.content_version).toBe(2)
  })
})
