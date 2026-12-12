import { ApiError } from './client'

/**
 * Confere o formato das respostas da API na borda. Campo a mais é aceito e
 * descartado, para o servidor poder evoluir antes da tela; campo ausente ou de
 * outro tipo vira `ApiError` de `kind` `format`.
 */
export type Decoder<T> = (value: unknown) => T

/** Sem o valor recebido: ele pode ser texto do aluno, e o erro pode ir a um log. */
function invalidFormat(): never {
  throw new ApiError('A resposta chegou num formato inesperado.', 200, null, { kind: 'format' })
}

export const text: Decoder<string> = (value) =>
  typeof value === 'string' ? value : invalidFormat()

export const integer: Decoder<number> = (value) =>
  Number.isSafeInteger(value) ? (value as number) : invalidFormat()

export const flag: Decoder<boolean> = (value) =>
  typeof value === 'boolean' ? value : invalidFormat()

export const instant: Decoder<string> = (value) => {
  const iso = text(value)
  return Number.isFinite(Date.parse(iso)) ? iso : invalidFormat()
}

/** Aceita `null`, e não a ausência: campo que some é contrato quebrado. */
export function nullable<T>(inner: Decoder<T>): Decoder<T | null> {
  return (value) => (value === null ? null : inner(value))
}

export function oneOf<const T extends string>(...values: T[]): Decoder<T> {
  return (value) => values.find((candidate) => candidate === value) ?? invalidFormat()
}

/** Um dos valores fixos que não são texto: versões numéricas, `deleted: true`. */
export function literal<const T extends number | boolean>(...values: T[]): Decoder<T> {
  return (value) => values.find((candidate) => candidate === value) ?? invalidFormat()
}

export function listOf<T>(inner: Decoder<T>): Decoder<T[]> {
  return (value) => (Array.isArray(value) ? value.map((item) => inner(item)) : invalidFormat())
}

export function object<T extends object>(shape: { [K in keyof T]-?: Decoder<T[K]> }): Decoder<T> {
  const fields = Object.entries(shape) as [string, Decoder<unknown>][]
  return (value) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalidFormat()
    const source = value as Record<string, unknown>
    const decoded = fields.map(([key, decode]) => [
      key,
      decode(Object.hasOwn(source, key) ? source[key] : undefined),
    ])
    // Campo opcional ausente fica de fora: a cópia offline recusa `undefined`.
    return Object.fromEntries(decoded.filter(([, field]) => field !== undefined)) as T
  }
}

export function decodeResponse<T>(decoder: Decoder<T>, value: unknown): T {
  return decoder(value)
}
