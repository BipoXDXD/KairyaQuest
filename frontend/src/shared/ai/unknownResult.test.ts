import { describe, expect, it } from 'vitest'
import { ApiError, ApiTimeoutError } from '../api/client'
import { AiQueueError } from './aiQueue'
import { AiQueueLeftError } from './useAiTurn'
import { resultMayExist } from './unknownResult'

describe('resultMayExist', () => {
  it('retorna false para recusas definitivas apos consulta mesmo com before=true', () => {
    expect(
      resultMayExist(new ApiError('indisponivel', 503, 'flashcard_sugestao_indisponivel'), true),
    ).toBe(false)
    expect(resultMayExist(new ApiError('limite', 429, 'ai_limit_exceeded'), true)).toBe(false)
    expect(resultMayExist(new ApiError('grande', 422, 'ai_request_too_large'), true)).toBe(false)
    expect(resultMayExist(new ApiError('reuso', 409, 'flashcard_operacao_reutilizada'), true)).toBe(
      false,
    )
    expect(resultMayExist(new ApiError('reuso ia', 409, 'ai_operation_reused'), true)).toBe(false)
    expect(resultMayExist(new ApiError('reuso op', 409, 'operacao_reutilizada'), true)).toBe(false)
  })

  it('provedor_nao_configurado retorna false quando before=false e preserva before=true', () => {
    expect(
      resultMayExist(new ApiError('sem provedor', 503, 'provedor_nao_configurado'), false),
    ).toBe(false)
    expect(
      resultMayExist(new ApiError('sem provedor', 503, 'provedor_nao_configurado'), true),
    ).toBe(true)
  })

  it('mantem before em erros nao-ApiError ou 4xx sem recusa definitiva, e retorna true em timeout/5xx sem code', () => {
    expect(resultMayExist(new AiQueueError('full'), true)).toBe(false)
    expect(resultMayExist(new AiQueueLeftError(), false)).toBe(false)
    expect(resultMayExist(new ApiTimeoutError(), false)).toBe(true)
    expect(resultMayExist(new ApiError('erro 500', 500, null), false)).toBe(true)
    expect(resultMayExist(new ApiError('em andamento', 409, 'avaliacao_em_andamento'), false)).toBe(
      true,
    )
    expect(resultMayExist(new ApiError('reuso', 409, 'operacao_reutilizada'), false)).toBe(false)
  })
})
