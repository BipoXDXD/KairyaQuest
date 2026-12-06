import { describe, expect, it } from 'vitest'
import type { SessionScope } from '../../shared/types/account'
import {
  assertReviewResult,
  assertUtcInstant,
  assertUuid,
  decodeCardRead,
  decodeDeckRead,
  decodeDeckRecord,
  decodeReviewEvent,
  decodeReviewReceipt,
  decodeReviewRecord,
  deckResourceKey,
  eventResourceKey,
  hasBlockingReviewRecords,
  snapshotDeckSnapshot,
  snapshotSyncRead,
} from './codecs'
import type { CardRead, DeckSnapshot, SyncRead } from './types'

const scope: SessionScope = {
  accountId: 'user-1',
  sessionId: '11111111-1111-4111-8111-111111111111',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

function makeCard(overrides: Partial<CardRead> = {}): CardRead {
  return {
    id: 10,
    deck_id: 1,
    question: 'O que e closure?',
    answer: 'Funcao que captura escopo lexico.',
    subject: 'JS',
    content_version: 1,
    review_version: 0,
    step: 0,
    due_at: '2026-12-04T12:00:00Z',
    created_at: '2026-12-04T10:00:00Z',
    last_reviewed_at: null,
    ...overrides,
  }
}

function makeSnapshot(overrides: Partial<DeckSnapshot> = {}): DeckSnapshot {
  return {
    schema_version: 1,
    schedule_version: 1,
    account_id: 'user-1',
    generated_at: '2026-12-04T12:00:00Z',
    deck: {
      id: 1,
      title: 'Fundamentos',
      mission_id: null,
      content_version: 1,
      created_at: '2026-12-04T09:00:00Z',
      updated_at: '2026-12-04T09:00:00Z',
    },
    cards: [makeCard()],
    ...overrides,
  }
}

describe('flashcards/codecs', () => {
  it('snapshotDeckSnapshot copia profundamente e recusa conta divergente, NUL ou campo extra', () => {
    const snap = makeSnapshot()
    const captured = snapshotDeckSnapshot(scope, snap)
    snap.cards[0]!.question = 'mutado depois'
    expect(captured.cards[0]!.question).toBe('O que e closure?')

    expect(() => snapshotDeckSnapshot(scope, makeSnapshot({ account_id: 'other-user' }))).toThrow()
    expect(() =>
      snapshotDeckSnapshot(scope, makeSnapshot({ cards: [makeCard({ question: 'a\u0000b' })] })),
    ).toThrow()
    expect(() =>
      snapshotDeckSnapshot(scope, {
        ...makeSnapshot(),
        extra: true,
      } as unknown as DeckSnapshot),
    ).toThrow()
    expect(() =>
      snapshotDeckSnapshot(scope, makeSnapshot({ cards: [makeCard({ id: 0 })] })),
    ).toThrow()
    expect(() =>
      snapshotDeckSnapshot(
        scope,
        makeSnapshot({ cards: [makeCard({ step: 7 as unknown as CardRead['step'] })] }),
      ),
    ).toThrow()
    expect(() =>
      snapshotDeckSnapshot(scope, makeSnapshot({ cards: [makeCard({ question: ' ' })] })),
    ).toThrow()
    expect(() =>
      snapshotDeckSnapshot(
        scope,
        makeSnapshot({ cards: [makeCard({ answer: 'a'.repeat(4001) })] }),
      ),
    ).toThrow()
  })

  it('snapshotSyncRead valida resultados, motivos e cartoes estritamente', () => {
    const sync: SyncRead = {
      schema_version: 1,
      schedule_version: 1,
      generated_at: '2026-12-04T13:00:00Z',
      results: [
        {
          operation_id: '22222222-2222-4222-8222-222222222222',
          card_id: 10,
          status: 'applied',
          reason: null,
          effective_at: '2026-12-04T12:30:00Z',
          received_at: '2026-12-04T13:00:00Z',
        },
        {
          operation_id: '33333333-3333-4333-8333-333333333333',
          card_id: 10,
          status: 'conflict',
          reason: 'content_changed',
          effective_at: null,
          received_at: '2026-12-04T13:00:00Z',
        },
      ],
      cards: [makeCard({ review_version: 1, step: 1, last_reviewed_at: '2026-12-04T12:30:00Z' })],
    }

    const captured = snapshotSyncRead(sync)
    expect(captured.results).toHaveLength(2)

    expect(() =>
      snapshotSyncRead({
        ...sync,
        schema_version: 2 as unknown as 1,
      }),
    ).toThrow()

    expect(() =>
      snapshotSyncRead({
        ...sync,
        results: [
          {
            operation_id: 'not-a-uuid',
            card_id: 10,
            status: 'applied',
            reason: null,
            effective_at: '2026-12-04T12:30:00Z',
            received_at: '2026-12-04T13:00:00Z',
          },
        ],
      }),
    ).toThrow()

    expect(() =>
      snapshotSyncRead({
        ...sync,
        results: [
          {
            operation_id: '22222222-2222-4222-8222-222222222222',
            card_id: 10,
            status: 'applied',
            reason: 'content_changed',
            effective_at: '2026-12-04T12:30:00Z',
            received_at: '2026-12-04T13:00:00Z',
          },
        ],
      }),
    ).toThrow()

    expect(() =>
      snapshotSyncRead({
        ...sync,
        results: [
          {
            operation_id: '22222222-2222-4222-8222-222222222222',
            card_id: 10,
            status: 'conflict',
            reason: null,
            effective_at: null,
            received_at: '2026-12-04T13:00:00Z',
          },
        ],
      }),
    ).toThrow()
  })

  it('decodeDeckRecord e decodeReviewRecord validam chave do recurso e formato armazenado', () => {
    const validDeck = {
      schema_version: 1,
      schedule_version: 1,
      account_id: 'user-1',
      updated_at: '2026-12-04T12:00:00Z',
      authoritative: {
        deck: makeSnapshot().deck,
        cards: [makeCard()],
      },
      projected: {
        cards: [makeCard()],
      },
    }
    expect(decodeDeckRecord(validDeck, scope, deckResourceKey(1)).authoritative.deck.id).toBe(1)
    expect(() => decodeDeckRecord(validDeck, scope, deckResourceKey(2))).toThrow()

    const pending = {
      schema_version: 1,
      state: 'pending',
      deck_id: 1,
      sequence: 1,
      conflict_reason: null,
      event: {
        operation_id: '44444444-4444-4444-8444-444444444444',
        card_id: 10,
        expected_content_version: 1,
        expected_review_version: 0,
        result: 'remembered',
        reviewed_at: '2026-12-04T12:15:00Z',
      },
    }
    expect(
      decodeReviewRecord(pending, eventResourceKey('44444444-4444-4444-8444-444444444444')).state,
    ).toBe('pending')
    expect(() =>
      decodeReviewRecord(pending, eventResourceKey('55555555-5555-4555-8555-555555555555')),
    ).toThrow()
    expect(() => decodeReviewRecord({ ...pending, sequence: 0 })).toThrow()
  })

  it('hasBlockingReviewRecords distingue recibos confirmados de pendencias, conflitos e desconhecidos', () => {
    const confirmedReceipt = {
      schema_version: 1,
      state: 'receipt',
      deck_id: 1,
      sequence: 1,
      event: {
        operation_id: '22222222-2222-4222-8222-222222222222',
        card_id: 10,
        expected_content_version: 1,
        expected_review_version: 0,
        result: 'remembered',
        reviewed_at: '2026-12-04T12:30:00Z',
      },
      receipt: {
        operation_id: '22222222-2222-4222-8222-222222222222',
        card_id: 10,
        status: 'applied',
        reason: null,
        effective_at: '2026-12-04T12:30:00Z',
        received_at: '2026-12-04T13:00:00Z',
      },
    }
    const serverConflictReceipt = {
      ...confirmedReceipt,
      sequence: 2,
      event: {
        ...confirmedReceipt.event,
        operation_id: '33333333-3333-4333-8333-333333333333',
      },
      receipt: {
        operation_id: '33333333-3333-4333-8333-333333333333',
        card_id: 10,
        status: 'conflict',
        reason: 'review_changed',
        effective_at: null,
        received_at: '2026-12-04T13:00:00Z',
      },
    }
    const pending = {
      schema_version: 1,
      state: 'pending',
      deck_id: 1,
      sequence: 3,
      conflict_reason: null,
      event: {
        operation_id: '44444444-4444-4444-8444-444444444444',
        card_id: 10,
        expected_content_version: 1,
        expected_review_version: 1,
        result: 'again',
        reviewed_at: '2026-12-04T13:10:00Z',
      },
    }
    const localConflict = {
      ...pending,
      state: 'conflict',
      conflict_reason: 'content_changed',
    }

    expect(hasBlockingReviewRecords([])).toBe(false)
    expect(hasBlockingReviewRecords([confirmedReceipt, serverConflictReceipt])).toBe(false)
    expect(hasBlockingReviewRecords([confirmedReceipt, pending])).toBe(true)
    expect(hasBlockingReviewRecords([confirmedReceipt, localConflict])).toBe(true)
    expect(hasBlockingReviewRecords([confirmedReceipt, { state: 'unrecognized' }])).toBe(true)
    expect(hasBlockingReviewRecords([pending], 2)).toBe(false)
    expect(hasBlockingReviewRecords([pending], 1)).toBe(true)
  })

  it('valida estritamente primitivos, formatos corrompidos e versoes invalidas em cada decoder', () => {
    expect(() => assertUuid('bad')).toThrow()
    expect(() => assertUtcInstant('2026-12-04')).toThrow()
    expect(() => assertReviewResult('other')).toThrow()

    const deckWithMission = decodeDeckRead({
      ...makeSnapshot().deck,
      mission_id: 42,
    })
    expect(deckWithMission.mission_id).toBe(42)
    expect(() => decodeDeckRead({ ...makeSnapshot().deck, title: 'x'.repeat(121) })).toThrow()

    const reviewedCard = decodeCardRead(makeCard({ last_reviewed_at: '2026-12-04T12:00:00Z' }))
    expect(reviewedCard.last_reviewed_at).toBe('2026-12-04T12:00:00Z')
    expect(() => decodeCardRead(makeCard({ review_version: -1 }))).toThrow()

    expect(() =>
      decodeReviewEvent({
        operation_id: '44444444-4444-4444-8444-444444444444',
        card_id: 10,
        expected_content_version: 1,
        expected_review_version: -1,
        result: 'again',
        reviewed_at: '2026-12-04T12:00:00Z',
      }),
    ).toThrow()

    expect(
      decodeReviewReceipt({
        operation_id: '22222222-2222-4222-8222-222222222222',
        card_id: 10,
        status: 'conflict',
        reason: 'review_changed',
        effective_at: '2026-12-04T12:00:00Z',
        received_at: '2026-12-04T12:01:00Z',
      }).effective_at,
    ).toBe('2026-12-04T12:00:00Z')
    expect(() =>
      decodeReviewReceipt({
        operation_id: '22222222-2222-4222-8222-222222222222',
        card_id: 10,
        status: 'unknown',
        reason: null,
        effective_at: null,
        received_at: '2026-12-04T12:01:00Z',
      }),
    ).toThrow()

    expect(() =>
      snapshotDeckSnapshot(scope, makeSnapshot({ schema_version: 2 as unknown as 1 })),
    ).toThrow()
    expect(() =>
      snapshotDeckSnapshot(scope, makeSnapshot({ cards: [makeCard({ deck_id: 99 })] })),
    ).toThrow()
    expect(() =>
      snapshotSyncRead({
        schema_version: 1,
        schedule_version: 1,
        generated_at: '2026-12-04T12:00:00Z',
        results: 'not-array',
        cards: [],
      }),
    ).toThrow()

    expect(() =>
      decodeDeckRecord(
        {
          schema_version: 2,
          schedule_version: 1,
          account_id: 'user-1',
          updated_at: '2026-12-04T12:00:00Z',
          authoritative: { deck: makeSnapshot().deck, cards: [] },
          projected: { cards: [] },
        },
        scope,
      ),
    ).toThrow()
    expect(() =>
      decodeDeckRecord(
        {
          schema_version: 1,
          schedule_version: 1,
          account_id: 'user-1',
          updated_at: '2026-12-04T12:00:00Z',
          authoritative: { deck: makeSnapshot().deck, cards: 'bad' },
          projected: { cards: [] },
        },
        scope,
      ),
    ).toThrow()

    expect(() => decodeReviewRecord({ schema_version: 2 })).toThrow()
    expect(() =>
      decodeReviewRecord({
        schema_version: 1,
        state: 'unknown',
        deck_id: 1,
        sequence: 1,
        conflict_reason: null,
        event: {
          operation_id: '44444444-4444-4444-8444-444444444444',
          card_id: 10,
          expected_content_version: 1,
          expected_review_version: 0,
          result: 'again',
          reviewed_at: '2026-12-04T12:00:00Z',
        },
      }),
    ).toThrow()
    expect(() =>
      decodeReviewRecord({
        schema_version: 1,
        state: 'pending',
        deck_id: 1,
        sequence: 1,
        conflict_reason: 'content_changed',
        event: {
          operation_id: '44444444-4444-4444-8444-444444444444',
          card_id: 10,
          expected_content_version: 1,
          expected_review_version: 0,
          result: 'again',
          reviewed_at: '2026-12-04T12:00:00Z',
        },
      }),
    ).toThrow()
    expect(() =>
      decodeReviewRecord({
        schema_version: 1,
        state: 'conflict',
        deck_id: 1,
        sequence: 1,
        conflict_reason: 'other',
        event: {
          operation_id: '44444444-4444-4444-8444-444444444444',
          card_id: 10,
          expected_content_version: 1,
          expected_review_version: 0,
          result: 'again',
          reviewed_at: '2026-12-04T12:00:00Z',
        },
      }),
    ).toThrow()
    expect(() =>
      decodeReviewRecord({
        schema_version: 1,
        state: 'receipt',
        deck_id: 1,
        sequence: 1,
        event: {
          operation_id: '44444444-4444-4444-8444-444444444444',
          card_id: 10,
          expected_content_version: 1,
          expected_review_version: 0,
          result: 'again',
          reviewed_at: '2026-12-04T12:00:00Z',
        },
        receipt: {
          operation_id: '55555555-5555-4555-8555-555555555555',
          card_id: 10,
          status: 'applied',
          reason: null,
          effective_at: '2026-12-04T12:00:00Z',
          received_at: '2026-12-04T12:01:00Z',
        },
      }),
    ).toThrow()
  })
})
