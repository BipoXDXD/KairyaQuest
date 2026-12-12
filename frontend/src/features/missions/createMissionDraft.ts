import { saoPauloCivilToIso } from '../../shared/lib/deadline'
import {
  DRAFT_TTL_MS,
  invalidLocalData,
  record,
  type DraftCodec,
} from '../../shared/storage/codecs'
import {
  discardDraft,
  readDraft,
  saveDraft,
  type DraftEnvelope,
} from '../../shared/storage/draftRepository'
import type { SessionScope } from '../../shared/types/account'
import {
  MAX_DEADLINE_DAYS,
  MAX_DIFFICULTY,
  MAX_ESTIMATE_MINUTES,
  MAX_MISSION_TEXT_LENGTH,
  MIN_ESTIMATE_MINUTES,
  type MissionCreateInput,
} from '../../shared/types/mission'

export const MIN_CREATE_DIFFICULTY = 1
export const DEFAULT_CREATE_DIFFICULTY = 2
export const DEFAULT_CREATE_MINUTES = '25'
export const QUICK_DURATION_PRESETS = [15, 30, 45, 60] as const

const MS_PER_DAY = 24 * 60 * 60 * 1000

/** Estado editável do formulário de criação manual de missão avulsa. */
export interface CreateMissionDraft {
  instructions: string
  completionCriterion: string
  difficulty: number
  estimatedMinutes: string
  deadlineCivil: string
}

export type CreateMissionField =
  'instructions' | 'completionCriterion' | 'difficulty' | 'estimatedMinutes' | 'deadlineCivil'

export type CreateMissionFieldError =
  | 'required'
  | 'invalidChars'
  | 'tooLong'
  | 'minutesRange'
  | 'missingDeadline'
  | 'nonexistentTime'
  | 'deadlinePast'
  | 'deadlineTooFar'

export type CreateMissionValidationErrors = Partial<
  Record<CreateMissionField, CreateMissionFieldError>
>

/** Cria um rascunho inicial vazio com dificuldade e duração padrão. */
export function emptyCreateMissionDraft(): CreateMissionDraft {
  return {
    instructions: '',
    completionCriterion: '',
    difficulty: DEFAULT_CREATE_DIFFICULTY,
    estimatedMinutes: DEFAULT_CREATE_MINUTES,
    deadlineCivil: '',
  }
}

/** Indica se o rascunho permanece idêntico ao estado inicial vazio. */
export function isCreateMissionDraftEmpty(draft: CreateMissionDraft): boolean {
  return (
    draft.instructions === '' &&
    draft.completionCriterion === '' &&
    draft.difficulty === DEFAULT_CREATE_DIFFICULTY &&
    draft.estimatedMinutes === DEFAULT_CREATE_MINUTES &&
    draft.deadlineCivil === ''
  )
}

/** Chave do rascunho em IndexedDB isolada por `accountId:epoch`. */
export function createMissionDraftKey(scope: SessionScope): string {
  return `create-mission:${scope.accountId}:${String(scope.epoch)}`
}

function decodeDraft(value: unknown): CreateMissionDraft {
  const data = record(value)
  if (
    Object.keys(data).length !== 5 ||
    typeof data.instructions !== 'string' ||
    typeof data.completionCriterion !== 'string' ||
    typeof data.difficulty !== 'number' ||
    !Number.isSafeInteger(data.difficulty) ||
    data.difficulty < MIN_CREATE_DIFFICULTY ||
    data.difficulty > MAX_DIFFICULTY ||
    typeof data.estimatedMinutes !== 'string' ||
    typeof data.deadlineCivil !== 'string'
  ) {
    return invalidLocalData()
  }
  return {
    instructions: data.instructions,
    completionCriterion: data.completionCriterion,
    difficulty: data.difficulty,
    estimatedMinutes: data.estimatedMinutes,
    deadlineCivil: data.deadlineCivil,
  }
}

export const createMissionDraftCodec: DraftCodec<CreateMissionDraft> = {
  decode: decodeDraft,
  encode: decodeDraft,
}

/** Quantos caracteres o texto aparado passa do limite; zero ou menos, se cabe. */
export function missionTextExcess(value: string): number {
  // Pontos de codigo, e nao `length`: a API conta um emoji como um caractere.
  return Array.from(value.trim()).length - MAX_MISSION_TEXT_LENGTH
}

function textIssue(value: string): CreateMissionFieldError | undefined {
  if (value.includes('\u0000')) {
    return 'invalidChars'
  }
  if (value.trim() === '') {
    return 'required'
  }
  return missionTextExcess(value) > 0 ? 'tooLong' : undefined
}

function minutesIssue(value: string): CreateMissionFieldError | undefined {
  const trimmed = value.trim()
  if (trimmed === '') {
    return 'required'
  }
  if (!/^\d+$/.test(trimmed)) {
    return 'minutesRange'
  }
  const minutes = Number(trimmed)
  return minutes < MIN_ESTIMATE_MINUTES || minutes > MAX_ESTIMATE_MINUTES
    ? 'minutesRange'
    : undefined
}

function deadlineIssue(civil: string, nowMs: number): CreateMissionFieldError | undefined {
  if (civil === '') {
    return 'missingDeadline'
  }
  const iso = saoPauloCivilToIso(civil)
  if (iso === null) {
    return 'nonexistentTime'
  }
  const instant = Date.parse(iso)
  if (instant <= nowMs) {
    return 'deadlinePast'
  }
  if (instant > nowMs + MAX_DEADLINE_DAYS * MS_PER_DAY) {
    return 'deadlineTooFar'
  }
  return undefined
}

/** Valida os campos do rascunho usando as mesmas regras de negócio da API. */
export function validateCreateMissionDraft(
  draft: CreateMissionDraft,
  nowMs: number,
): CreateMissionValidationErrors {
  const errors: CreateMissionValidationErrors = {}
  const instructionsError = textIssue(draft.instructions)
  if (instructionsError !== undefined) errors.instructions = instructionsError
  const criterionError = textIssue(draft.completionCriterion)
  if (criterionError !== undefined) errors.completionCriterion = criterionError
  if (
    !Number.isInteger(draft.difficulty) ||
    draft.difficulty < MIN_CREATE_DIFFICULTY ||
    draft.difficulty > MAX_DIFFICULTY
  ) {
    errors.difficulty = 'required'
  }
  const minutesError = minutesIssue(draft.estimatedMinutes)
  if (minutesError !== undefined) errors.estimatedMinutes = minutesError
  const deadlineError = deadlineIssue(draft.deadlineCivil, nowMs)
  if (deadlineError !== undefined) errors.deadlineCivil = deadlineError
  return errors
}

/** Converte um rascunho já validado para o payload de `POST /api/missions`. */
export function toMissionCreateInput(draft: CreateMissionDraft): MissionCreateInput {
  const deadline = saoPauloCivilToIso(draft.deadlineCivil)
  if (deadline === null) {
    throw new Error('Prazo inválido ao montar missão manual.')
  }
  return {
    instructions: draft.instructions.trim(),
    completion_criterion: draft.completionCriterion.trim(),
    difficulty: draft.difficulty,
    estimated_minutes: Number(draft.estimatedMinutes.trim()),
    deadline,
  }
}

/** Lê o rascunho salvo em IndexedDB para `accountId:epoch`, se houver. */
export function readCreateMissionDraft(
  scope: SessionScope,
): Promise<DraftEnvelope<CreateMissionDraft> | null> {
  return readDraft(scope, createMissionDraftKey(scope), createMissionDraftCodec)
}

/** Persiste o rascunho no IndexedDB sob a revisão esperada para `accountId:epoch`. */
export function saveCreateMissionDraft(
  scope: SessionScope,
  draft: CreateMissionDraft,
  expectedRevision: number | null,
): Promise<DraftEnvelope<CreateMissionDraft>> {
  const now = new Date()
  const updatedAt = now.toISOString()
  const expiresAt = new Date(now.getTime() + DRAFT_TTL_MS).toISOString()
  return saveDraft(
    scope,
    {
      kind: 'create-mission',
      resourceKey: createMissionDraftKey(scope),
      payload: draft,
      updatedAt,
      expiresAt,
    },
    expectedRevision,
    createMissionDraftCodec,
  )
}

/** Remove o rascunho de criação manual do IndexedDB após envio ou descarte. */
export function discardCreateMissionDraft(
  scope: SessionScope,
  expectedRevision: number,
): Promise<void> {
  return discardDraft(scope, createMissionDraftKey(scope), expectedRevision)
}
