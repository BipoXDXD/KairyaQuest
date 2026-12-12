import type { EvaluationSummary } from '../types/mission'
import type { Reward } from '../types/reward'
import {
  instant,
  integer,
  listOf,
  nullable,
  object,
  oneOf,
  text,
  type Decoder,
} from '../api/decode'

/** Campo que o servidor pode não mandar. Presente, precisa ser do tipo certo. */
export const optional =
  <T>(inner: Decoder<T>): Decoder<T | undefined> =>
  (value) =>
    value === undefined ? undefined : inner(value)

/** O veredito da Kairya: vem do painel da missão e do cartão da conversa. */
export const evaluationSummary = object<EvaluationSummary>({
  state: oneOf('avaliando', 'concluida', 'falhou'),
  verdict: nullable(oneOf('atende', 'parcial', 'nao_atende')),
  feedback: nullable(text),
  error_code: nullable(text),
  model: text,
  finished_at: nullable(instant),
})

export const reward = object<Reward>({
  xp_awarded: integer,
  xp_total: integer,
  level_before: integer,
  level_after: integer,
  achievements_unlocked: listOf(object({ code: text, title: text, description: text })),
})
