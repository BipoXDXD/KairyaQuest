import { describe, expect, it } from 'vitest'
import { ApiError } from './client'
import {
  decodeResponse,
  flag,
  instant,
  integer,
  listOf,
  literal,
  nullable,
  object,
  oneOf,
  text,
  type Decoder,
} from './decode'

const FORMAT_ERROR = expect.objectContaining({ kind: 'format', status: 200 }) as ApiError

describe('decodeResponse', () => {
  it('aceita campo a mais e o descarta', () => {
    expect(decodeResponse(object({ id: integer }), { id: 1, novo: true })).toEqual({ id: 1 })
  })

  it.each([null, [], 'x', {}, { id: '1' }, { id: 1.5 }, { id: NaN }])('recusa %j', (value) => {
    expect(() => decodeResponse(object({ id: integer }), value)).toThrowError(FORMAT_ERROR)
  })

  it.each<[string, Decoder<unknown>, unknown, unknown[]]>([
    ['text', text, '', [1, null, undefined]],
    ['integer', integer, -3, ['1', Infinity, 2 ** 60, undefined]],
    ['flag', flag, false, [0, 'true', null, undefined]],
    ['instant', instant, '2026-09-20T13:00:00Z', ['', 'amanhã', 0, null]],
    ['oneOf', oneOf('a', 'b'), 'b', ['c', '', null, undefined]],
    ['literal', literal(0, 1), 0, [2, '0', false, undefined]],
    ['nullable', nullable(text), null, [undefined, 1]],
    ['nullable com valor', nullable(text), 'x', [undefined]],
    ['listOf', listOf(integer), [1, 2], [{}, null, [1, '2'], [undefined]]],
  ])('%s', (_name, decoder, valid, invalid) => {
    expect(decodeResponse(decoder, valid)).toEqual(valid)
    for (const value of invalid) {
      expect(() => decodeResponse(decoder, value)).toThrowError(FORMAT_ERROR)
    }
  })

  it('campo opcional ausente continua ausente, e não vira chave com undefined', () => {
    const optionalText: Decoder<string | undefined> = (value) =>
      value === undefined ? undefined : text(value)
    const shape = object<{ id: number; note?: string }>({ id: integer, note: optionalText })
    expect(decodeResponse(shape, { id: 1 })).toStrictEqual({ id: 1 })
    expect(decodeResponse(shape, { id: 1, note: 'x' })).toStrictEqual({ id: 1, note: 'x' })
  })

  it('o erro não carrega o valor recebido', () => {
    try {
      decodeResponse(object({ items: listOf(object({ id: integer })) }), {
        items: [{ id: 'segredo do aluno' }],
      })
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError)
      const { message, cause } = error as ApiError
      expect(message).not.toContain('segredo')
      expect(cause).toBeUndefined()
    }
  })

  it('__proto__ no JSON não altera o resultado nem supre um campo que falta', () => {
    const shape = object({ id: integer })
    const extra = decodeResponse(shape, JSON.parse('{"id":1,"__proto__":{"admin":true}}'))
    expect(Object.getPrototypeOf(extra)).toBe(Object.prototype)
    expect(extra).toEqual({ id: 1 })
    expect('admin' in extra).toBe(false)
    expect(() => decodeResponse(shape, Object.create({ id: 1 }))).toThrowError(FORMAT_ERROR)
  })
})
