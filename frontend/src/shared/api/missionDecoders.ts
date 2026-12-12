import type {
  Availability,
  EvaluationSummary,
  Evidence,
  FocusSummary,
  Mission,
  Reschedule,
} from '../types/mission'
import type { MissionCompletion, Reward, UnlockedAchievement } from '../types/reward'
import { instant, integer, listOf, nullable, object, oneOf, text, type Decoder } from './decode'

export const availability: Decoder<Availability> = oneOf(
  'fora_do_plano',
  'bloqueada',
  'disponivel',
  'concluida',
  'perdida',
  'expirada',
)

const evaluation = object<EvaluationSummary>({
  state: oneOf('avaliando', 'concluida', 'falhou'),
  verdict: nullable(oneOf('atende', 'parcial', 'nao_atende')),
  feedback: nullable(text),
  error_code: nullable(text),
  model: text,
  finished_at: nullable(instant),
})

const reschedule = object<Reschedule>({
  previous_deadline: instant,
  new_deadline: instant,
  reason: oneOf('dificuldade', 'falta_de_tempo', 'mudanca_de_prioridade'),
  origin: oneOf('usuario', 'kairya'),
  rescheduled_at: instant,
})

const focus = object<FocusSummary>({
  state: oneOf('idle', 'running', 'paused', 'completed'),
  accumulated_seconds: integer,
  active_started_at: nullable(instant),
})

/** Os dois campos que os tipos declaram opcionais: um backend anterior os omite. */
function optional<T>(inner: Decoder<T>): Decoder<T | undefined> {
  return (value) => (value === undefined ? undefined : inner(value))
}

const MISSION_SHAPE: { [K in keyof Mission]-?: Decoder<Mission[K]> } = {
  id: integer,
  instructions: text,
  completion_criterion: text,
  difficulty: integer,
  estimated_minutes: integer,
  mission_type: oneOf('avulsa', 'diaria', 'especial'),
  day: nullable(text),
  deadline: instant,
  state: oneOf('pendente', 'em_andamento', 'concluida'),
  availability,
  started_at: nullable(instant),
  completed_at: nullable(instant),
  xp: integer,
  actual_duration_minutes: nullable(integer),
  verification: nullable(oneOf('autodeclarada', 'com_evidencia')),
  evidence: nullable(object<Evidence>({ text, link: nullable(text) })),
  evaluation: nullable(evaluation),
  reschedules: listOf(reschedule),
  focus: optional(focus),
}

const reward = object<Reward>({
  xp_awarded: integer,
  xp_total: integer,
  level_before: integer,
  level_after: integer,
  achievements_unlocked: listOf(
    object<UnlockedAchievement>({ code: text, title: text, description: text }),
  ),
})

export const mission: Decoder<Mission> = object(MISSION_SHAPE)

export const missionCompletion: Decoder<MissionCompletion> = object<MissionCompletion>({
  ...MISSION_SHAPE,
  reward: optional(nullable(reward)),
})
