import { expect, it } from 'vitest'
import { ApiError } from '../api/client'
import { translate } from './catalog'
import { limitReachedKey } from './limitText'

it.each([
  ['limite_de_missoes', 'Conclua uma', 'Complete one'],
  ['limite_de_baralhos', 'Arquive um', 'Archive one'],
  ['limite_de_cartoes', 'Arquive cartões', 'Archive cards'],
])('%s diz o que fazer nos dois idiomas', (code, pt, en) => {
  const key = limitReachedKey(new ApiError('x', 422, code))
  expect(key).not.toBeNull()
  expect(translate('pt-BR', key!)).toContain(pt)
  expect(translate('en', key!)).toContain(en)
})

it.each([
  ['outro code', new ApiError('x', 422, 'toString')],
  ['422 sem code', new ApiError('x', 422, null)],
  ['erro que não é da API', new Error('x')],
  ['sem erro', null],
])('%s não é limite', (_case, error) => {
  expect(limitReachedKey(error)).toBeNull()
})
