import { describe, expect, it } from 'vitest'
import {
  cardEditorDraftCodec,
  emptyCardEditorDraft,
  emptySuggestionDraft,
  suggestionDraftCodec,
  validatePlainField,
} from './drafts'

describe('flashcards/drafts codecs e validacao', () => {
  it('codifica e decodifica rascunho de editor de cartao e recusa payload corrompido', () => {
    const valid = {
      ...emptyCardEditorDraft(4),
      mode: 'edit-card' as const,
      cardId: 12,
      expectedContentVersion: 3,
      question: 'Qual a complexidade?',
      answer: 'O(1)',
      subject: 'Hash',
      operationId: '11111111-1111-4111-8111-111111111111',
    }
    expect(cardEditorDraftCodec.decode(cardEditorDraftCodec.encode(valid))).toEqual(valid)

    expect(() => cardEditorDraftCodec.decode(null)).toThrow()
    expect(() => cardEditorDraftCodec.decode({ ...valid, mode: 'unknown' })).toThrow()
    expect(() => cardEditorDraftCodec.decode({ ...valid, extra: 1 })).toThrow()
    expect(() => cardEditorDraftCodec.decode({ ...valid, deckId: 0 })).toThrow()
    expect(() => cardEditorDraftCodec.decode({ ...valid, cardId: -2 })).toThrow()
    expect(() => cardEditorDraftCodec.decode({ ...valid, expectedContentVersion: 0 })).toThrow()
    expect(() => cardEditorDraftCodec.decode({ ...valid, operationId: 'nao-uuid' })).toThrow()
    expect(() => cardEditorDraftCodec.decode({ ...valid, question: 123 })).toThrow()
  })

  it('codifica e decodifica rascunho de sugestoes e recusa payload corrompido', () => {
    const valid = {
      ...emptySuggestionDraft(2),
      subject: 'Algebra',
      sourceText: 'Texto fonte valido.',
      count: 5,
      generateOperationId: '22222222-2222-4222-8222-222222222222',
      saveOperationId: '33333333-3333-4333-8333-333333333333',
      candidates: [{ id: 'c-1', selected: true, question: 'P', answer: 'R', subject: 'Algebra' }],
    }
    expect(suggestionDraftCodec.decode(suggestionDraftCodec.encode(valid))).toEqual(valid)

    expect(() => suggestionDraftCodec.decode({})).toThrow()
    expect(() => suggestionDraftCodec.decode({ ...valid, count: 0 })).toThrow()
    expect(() => suggestionDraftCodec.decode({ ...valid, count: 11 })).toThrow()
    expect(() => suggestionDraftCodec.decode({ ...valid, candidates: 'bad' })).toThrow()
    expect(() =>
      suggestionDraftCodec.decode({ ...valid, candidates: [{ id: '', selected: true }] }),
    ).toThrow()
    expect(() => suggestionDraftCodec.decode({ ...valid, extra: true })).toThrow()
  })

  it('valida campos simples com trim, limite e proibicao de NUL', () => {
    expect(validatePlainField('   ', 120)).toBe('required')
    expect(validatePlainField('a\u0000b', 120)).toBe('invalidChars')
    expect(validatePlainField('a'.repeat(121), 120)).toBe('tooLong')
    expect(validatePlainField('  Valido  ', 120)).toBeNull()
  })
})
