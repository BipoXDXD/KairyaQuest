import type { Ref } from 'react'
import type { Reward } from '../../shared/types/reward'
import type { CardRead } from '../flashcards'

/**
 * O contrato do simulado (`src/kairyaquest/modules/quizzes/schemas.py`). As chaves
 * estão em `snake_case` porque são as do payload.
 */

export type QuizMark = 'correct' | 'partial' | 'wrong'
export type QuizQuestionCount = 10 | 20 | 30
export type QuizMoment = 'quizStart' | 'quizTimeUp' | 'quizGrading' | 'quizDone' | 'quizRequeued'

export interface QuizCounts {
  correct: number
  partial: number
  wrong: number
}

/** Sem gabarito e sem id do cartão: a API só os manda depois da entrega. */
export interface QuizAnsweringItem {
  position: number
  question: string
  response: string | null
}

export interface QuizGradedItem extends QuizAnsweringItem {
  answer: string
  /** `null` enquanto falta marcar. */
  mark: QuizMark | null
}

interface QuizBase {
  id: number
  subject_id: number
  subject_title: string
  question_count: number
  started_at: string
  /** `null` no simulado sem tempo. */
  deadline_at: string | null
  server_now: string
}

export interface QuizAnswering extends QuizBase {
  state: 'answering'
  items: QuizAnsweringItem[]
}

export interface QuizGrading extends QuizBase {
  state: 'grading'
  items: QuizGradedItem[]
}

export interface QuizCompleted extends QuizBase {
  state: 'completed'
  /** Vazio 30 dias depois da conclusão; as contagens ficam. */
  items: QuizGradedItem[]
  completed_at: string
  requeued_at: string | null
  counts: QuizCounts
}

export type Quiz = QuizAnswering | QuizGrading | QuizCompleted

export interface QuizSubjectOption {
  id: number
  title: string
  available_cards: number
  has_deck: boolean
}

export interface OpenQuiz {
  id: number
  subject_title: string
  state: 'answering' | 'grading'
  question_count: number
  deadline_at: string | null
}

/** O último concluído, só enquanto ainda tem textos. */
export interface LatestQuiz {
  id: number
  subject_title: string
  completed_at: string
  counts: QuizCounts
}

export interface QuizOptions {
  subjects: QuizSubjectOption[]
  open: OpenQuiz | null
  latest: LatestQuiz | null
}

export interface QuizCreate {
  operation_id: string
  subject_id: number
  question_count: QuizQuestionCount
  timed: boolean
}

export interface QuizResponseSaved {
  position: number
  saved_at: string
}

export interface QuizMarkWrite {
  position: number
  mark: QuizMark
}

export interface QuizCompletion {
  quiz: QuizCompleted
  /** `null` quando não foi o primeiro simulado concluído do dia. */
  reward: Reward | null
}

export interface QuizRequeue {
  requeued: number
  skipped: number
  generated_at: string
  cards: CardRead[]
}

export interface QuizDiscard {
  id: number
  state: 'abandoned'
}

export interface QuizPanelHandle {
  flush: () => Promise<void>
  hasPendingWrites: () => boolean
}

export interface QuizPanelProps {
  isOffline: boolean
  readOnly: boolean
  initialSubjectId: number | null
  /** Envia a fila de revisões. `false`: não deu, e os errados não são trazidos. */
  onBeforeRequeue: () => Promise<boolean>
  onRequeued: (result: QuizRequeue) => Promise<void>
  onReward: () => void
  onCreateCards: () => void
  onOpenSubjects: () => void
  onMoment?: (moment: QuizMoment) => void
  ref?: Ref<QuizPanelHandle>
}
