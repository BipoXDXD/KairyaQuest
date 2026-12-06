import { expectTypeOf, it } from 'vitest'
import type {
  CardInput,
  CardPatch,
  CardRead,
  CardsCreate,
  CardsCreated,
  DeckCreate,
  DeckListRead,
  DeckRead,
  DeckSnapshot,
  DeckSummaryRead,
  ReviewEvent,
  ReviewReceipt,
  ReviewResult,
  ReviewSync,
  SuggestionCreate,
  SuggestionRead,
  SyncRead,
} from './types'

it('mantém os contratos de conteúdo separados da prática', () => {
  expectTypeOf<CardPatch>().toExtend<CardInput>()
  expectTypeOf<CardRead>().toExtend<CardInput>()
  expectTypeOf<CardRead['step']>().toEqualTypeOf<0 | 1 | 2 | 3 | 4 | 5>()
  expectTypeOf<CardRead['last_reviewed_at']>().toEqualTypeOf<string | null>()
  expectTypeOf<ReviewEvent['result']>().toEqualTypeOf<ReviewResult>()
  expectTypeOf<ReviewResult>().toEqualTypeOf<'again' | 'remembered'>()
  expectTypeOf<ReviewSync['events']>().toEqualTypeOf<ReviewEvent[]>()
  expectTypeOf<ReviewReceipt['reason']>().toEqualTypeOf<
    null | 'content_changed' | 'review_changed'
  >()
})

it('separa recibos imutáveis do estado corrente e da identidade pública', () => {
  expectTypeOf<SyncRead['results']>().toEqualTypeOf<ReviewReceipt[]>()
  expectTypeOf<SyncRead['cards']>().toEqualTypeOf<CardRead[]>()
  expectTypeOf<DeckSnapshot['account_id']>().toEqualTypeOf<string>()
  expectTypeOf<DeckSnapshot['deck']>().toEqualTypeOf<DeckRead>()
  expectTypeOf<DeckSnapshot['schema_version']>().toEqualTypeOf<1>()
  expectTypeOf<DeckSnapshot['schedule_version']>().toEqualTypeOf<1>()
  expectTypeOf<DeckCreate['mission_id']>().toEqualTypeOf<number | null>()
  expectTypeOf<CardsCreate['cards']>().toEqualTypeOf<CardInput[]>()
  expectTypeOf<CardsCreated['card_ids']>().toEqualTypeOf<number[]>()
  expectTypeOf<SuggestionRead['candidates']>().toEqualTypeOf<CardInput[]>()
  expectTypeOf<SuggestionCreate['count']>().toEqualTypeOf<number>()
  expectTypeOf<DeckSummaryRead>().toExtend<DeckRead>()
  expectTypeOf<DeckSummaryRead['card_count']>().toEqualTypeOf<number>()
  expectTypeOf<DeckSummaryRead['due_count']>().toEqualTypeOf<number>()
  expectTypeOf<DeckListRead['items']>().toEqualTypeOf<DeckSummaryRead[]>()
  expectTypeOf<DeckListRead['next_cursor']>().toEqualTypeOf<string | null>()
})
