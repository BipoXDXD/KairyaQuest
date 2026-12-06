import { ApiError, MUTATION_TIMEOUT_MS, postJson, requestJson } from '../../shared/api/client'
import {
  assertSessionContext,
  SessionChangedError,
  type SessionContext,
} from '../../shared/api/sessionContext'
import {
  DRAFT_TTL_MS,
  invalidLocalData,
  record,
  type DraftCodec,
} from '../../shared/storage/codecs'
import { discardDraft, readDraft, saveDraft } from '../../shared/storage/draftRepository'
import {
  listOperations,
  prepareOperation,
  settleOperation,
  type PendingOperation,
} from '../../shared/storage/pendingOperations'
import type { SessionScope } from '../../shared/types/account'
import { MAX_DIFFICULTY } from '../../shared/types/mission'
import { canonicalPlanJson, creationFingerprint } from './planCreationFingerprint'
import type { WeekChoice } from './planDates'
import type { Plan, PlanCreateBody } from './types'

/**
 * O teto de cada texto, em unidades UTF-16 (`String.length`): a mesma conta do
 * `maxLength` do campo e do contador. Espelha
 * `TAMANHO_MAXIMO_DO_TEXTO_DO_PLANO` do backend, que responde 422 acima dele;
 * `tests/unit/test_limite_do_texto_do_plano.py` prende os dois valores.
 */
export const MAX_TEXT_LENGTH = 500

/** A partir de quantos caracteres o contador aparece: 90% do teto. */
export const COUNTER_VISIBLE_FROM = (MAX_TEXT_LENGTH * 9) / 10

export const DAYS_IN_PLAN = 7
/**
 * Os pisos espelham `DIFICULDADE_MINIMA` e `MINUTOS_MINIMOS` do backend, e o
 * teto de minutos, `MINUTOS_DO_DIA`; o teto da dificuldade e o
 * `MAX_DIFFICULTY` de `shared/types/mission.ts`, a unica declaracao dele no
 * front. `tests/unit/test_paridade_dos_limites.py` prende todos.
 */
export const MIN_DIFFICULTY = 1
export const MIN_MINUTES = 1
/** Minutos de um dia (`MINUTOS_DO_DIA`, no backend). */
export const MAX_MINUTES = 1440

/** 2 de 5: nem facil demais nem puxado, para o primeiro plano nao assustar. */
export const DEFAULT_DIFFICULTY = 2
/** Um pomodoro: o tamanho que a voz da Kairya ja promete ("vinte minutos contam"). */
export const DEFAULT_MINUTES = '25'

export const WEEKLY_PLAN_DRAFT_KEY = 'weekly-plan:composer'
export const WEEKLY_PLAN_OPERATION_PREFIX = 'weekly-plan:'

/** Os minutos ficam como texto: o campo numerico vazio e um estado valido do rascunho. */
export interface DayDraft {
  instructions: string
  criterion: string
  difficulty: number
  minutes: string
}

export interface TrialDraft {
  instructions: string
  criterion: string
  minutes: string
}

export interface PlanDraft {
  week: WeekChoice
  days: DayDraft[]
  trial: TrialDraft
}

/** Rascunho persistido com `weekStart` civil absoluto (`YYYY-MM-DD`, segunda-feira). */
export interface StoredWeekPlanDraft {
  weekStart: string
  days: DayDraft[]
  trial: TrialDraft
}

/** Resposta de `GET /api/plans/receipt?week_start=YYYY-MM-DD` (contrato A6). */
export interface PlanCreationReceipt {
  plan_id: number
  week_start: string
  creation_fingerprint: string | null
}

export type ReceiptCheckResult =
  | { status: 'confirmed'; receipt: PlanCreationReceipt }
  | { status: 'not_found' }
  | { status: 'missing_fingerprint'; receipt: PlanCreationReceipt }
  | { status: 'fingerprint_mismatch'; receipt: PlanCreationReceipt }

export type DraftWriteState = 'idle' | 'saving' | 'saved' | 'error'

export type TextField = 'instructions' | 'criterion'
export type DayField = TextField | 'difficulty' | 'minutes'
export type TrialField = TextField | 'minutes'

/** Por que um campo nao pode sair, como chave do catalogo resolve (`campaigns.form.error.*`). */
export type FieldError = 'required' | 'tooLong' | 'minutesRange' | 'invalidChars'

/**
 * Um campo invalido. `key` e a identidade do campo na tela (ex.: `day-0-minutes`,
 * `trial-criterion`); `day` e o indice do treino, ou `null` na prova.
 */
export interface FieldIssue {
  key: string
  day: number | null
  error: FieldError
}

export function dayFieldKey(day: number, field: DayField): string {
  return `day-${day}-${field}`
}

export function trialFieldKey(field: TrialField): string {
  return `trial-${field}`
}

function emptyDay(): DayDraft {
  return {
    instructions: '',
    criterion: '',
    difficulty: DEFAULT_DIFFICULTY,
    minutes: DEFAULT_MINUTES,
  }
}

/** O rascunho de abertura: esta semana, sete treinos em branco e a prova em branco. */
export function emptyDraft(): PlanDraft {
  return {
    week: 'current',
    days: Array.from({ length: DAYS_IN_PLAN }, emptyDay),
    trial: { instructions: '', criterion: '', minutes: DEFAULT_MINUTES },
  }
}

export function emptyStoredDraft(weekStart: string): StoredWeekPlanDraft {
  const base = emptyDraft()
  return {
    weekStart,
    days: base.days,
    trial: base.trial,
  }
}

export function toPlanDraft(stored: StoredWeekPlanDraft, week: WeekChoice = 'current'): PlanDraft {
  return {
    week,
    days: stored.days.map((day) => ({ ...day })),
    trial: { ...stored.trial },
  }
}

function textError(value: string): FieldError | null {
  // U+0000: o servidor o recusa (`rejeitar_nul`) e a coluna de texto nao o
  // guarda. Nao se remove em silencio: a pessoa e quem decide.
  if (value.includes('\u0000')) {
    return 'invalidChars'
  }
  const text = value.trim()
  if (text === '') {
    return 'required'
  }
  return text.length > MAX_TEXT_LENGTH ? 'tooLong' : null
}

function minutesError(value: string): FieldError | null {
  const text = value.trim()
  if (text === '') {
    return 'required'
  }
  // So digitos: "1e2" e "1.5" sao aceitos pelo campo numerico, mas nao sao
  // minutos inteiros que o usuario quis dizer.
  if (!/^\d+$/.test(text)) {
    return 'minutesRange'
  }
  const minutes = Number(text)
  return minutes < MIN_MINUTES || minutes > MAX_MINUTES ? 'minutesRange' : null
}

function difficultyError(value: number): FieldError | null {
  return Number.isInteger(value) && value >= MIN_DIFFICULTY && value <= MAX_DIFFICULTY
    ? null
    : 'required'
}

function dayIssues(day: DayDraft, index: number): FieldIssue[] {
  const checks: [DayField, FieldError | null][] = [
    ['instructions', textError(day.instructions)],
    ['criterion', textError(day.criterion)],
    ['difficulty', difficultyError(day.difficulty)],
    ['minutes', minutesError(day.minutes)],
  ]
  return checks.flatMap(([field, error]) =>
    error === null ? [] : [{ key: dayFieldKey(index, field), day: index, error }],
  )
}

function trialIssues(trial: TrialDraft): FieldIssue[] {
  const checks: [TrialField, FieldError | null][] = [
    ['instructions', textError(trial.instructions)],
    ['criterion', textError(trial.criterion)],
    ['minutes', minutesError(trial.minutes)],
  ]
  return checks.flatMap(([field, error]) =>
    error === null ? [] : [{ key: trialFieldKey(field), day: null, error }],
  )
}

/** Todos os campos invalidos, na ordem da tela: treinos de segunda a domingo, depois a prova. */
export function validateDraft(draft: PlanDraft): FieldIssue[] {
  return [...draft.days.flatMap(dayIssues), ...trialIssues(draft.trial)]
}

/** O treino esta pronto: nenhum dos quatro campos tem problema. */
export function isDayReady(day: DayDraft, index: number): boolean {
  return dayIssues(day, index).length === 0
}

/**
 * O dia nao foi tocado: sem texto e com os padroes de dificuldade e minutos.
 * So esses dias recebem a copia de segunda; um dia onde a pessoa ja mexeu em
 * qualquer coisa nao e sobrescrito.
 */
function isUntouched(day: DayDraft): boolean {
  return (
    day.instructions.trim() === '' &&
    day.criterion.trim() === '' &&
    day.difficulty === DEFAULT_DIFFICULTY &&
    day.minutes === DEFAULT_MINUTES
  )
}

/** Copia a segunda para os dias intocados; os demais ficam exatamente como estao. */
export function copyMondayToUntouched(draft: PlanDraft): PlanDraft {
  const [monday, ...others] = draft.days
  return {
    ...draft,
    days: [monday, ...others.map((day) => (isUntouched(day) ? { ...monday } : day))],
  }
}

/**
 * O corpo do POST, so com as chaves de `PlanCreateBody` e os textos sem as
 * pontas. Chame so com o rascunho valido (`validateDraft` vazio): e a fronteira
 * que converte texto de tela em numero.
 */
export function toPlanBody(draft: PlanDraft, weekStart: string): PlanCreateBody {
  return {
    week_start: weekStart,
    days: draft.days.map((day) => ({
      instructions: day.instructions.trim(),
      completion_criterion: day.criterion.trim(),
      difficulty: day.difficulty,
      estimated_minutes: Number(day.minutes.trim()),
    })),
    bonus: {
      instructions: draft.trial.instructions.trim(),
      completion_criterion: draft.trial.criterion.trim(),
      estimated_minutes: Number(draft.trial.minutes.trim()),
    },
  }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const SHA256_HEX = /^[0-9a-f]{64}$/

/** Verdadeiro apenas para uma segunda-feira civil valida (`YYYY-MM-DD`). */
export function isCivilMonday(value: string): boolean {
  if (!ISO_DATE.test(value)) {
    return false
  }
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  const utc = new Date(Date.UTC(year, month - 1, day, 12))
  return utc.toISOString().slice(0, 10) === value && utc.getUTCDay() === 1
}

function decodeStoredDay(value: unknown): DayDraft {
  const data = record(value)
  if (
    Object.keys(data).length !== 4 ||
    typeof data.instructions !== 'string' ||
    typeof data.criterion !== 'string' ||
    typeof data.minutes !== 'string' ||
    typeof data.difficulty !== 'number' ||
    difficultyError(data.difficulty) !== null
  ) {
    return invalidLocalData()
  }
  return {
    instructions: data.instructions,
    criterion: data.criterion,
    difficulty: data.difficulty,
    minutes: data.minutes,
  }
}

function decodeStoredTrial(value: unknown): TrialDraft {
  const data = record(value)
  if (
    Object.keys(data).length !== 3 ||
    typeof data.instructions !== 'string' ||
    typeof data.criterion !== 'string' ||
    typeof data.minutes !== 'string'
  ) {
    return invalidLocalData()
  }
  return {
    instructions: data.instructions,
    criterion: data.criterion,
    minutes: data.minutes,
  }
}

function decodeStoredDraft(value: unknown): StoredWeekPlanDraft {
  const data = record(value)
  if (
    Object.keys(data).length !== 3 ||
    typeof data.weekStart !== 'string' ||
    !isCivilMonday(data.weekStart) ||
    !Array.isArray(data.days) ||
    data.days.length !== DAYS_IN_PLAN
  ) {
    return invalidLocalData()
  }
  return {
    weekStart: data.weekStart,
    days: data.days.map(decodeStoredDay),
    trial: decodeStoredTrial(data.trial),
  }
}

export const weekPlanDraftCodec: DraftCodec<StoredWeekPlanDraft> = {
  decode: decodeStoredDraft,
  encode: decodeStoredDraft,
}

function isPersistableText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !value.includes('\u0000') &&
    value.length >= 1 &&
    value.length <= MAX_TEXT_LENGTH
  )
}

function isValidMinutes(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= MIN_MINUTES &&
    value <= MAX_MINUTES
  )
}

function decodePlanCreateBody(value: unknown): PlanCreateBody {
  const data = record(value)
  if (
    Object.keys(data).length !== 3 ||
    typeof data.week_start !== 'string' ||
    !isCivilMonday(data.week_start) ||
    !Array.isArray(data.days) ||
    data.days.length !== DAYS_IN_PLAN
  ) {
    return invalidLocalData()
  }
  const days = data.days.map((item) => {
    const day = record(item)
    if (
      Object.keys(day).length !== 4 ||
      !isPersistableText(day.instructions) ||
      !isPersistableText(day.completion_criterion) ||
      typeof day.difficulty !== 'number' ||
      difficultyError(day.difficulty) !== null ||
      !isValidMinutes(day.estimated_minutes)
    ) {
      return invalidLocalData()
    }
    return {
      instructions: day.instructions,
      completion_criterion: day.completion_criterion,
      difficulty: day.difficulty,
      estimated_minutes: day.estimated_minutes,
    }
  })
  const bonus = record(data.bonus)
  if (
    Object.keys(bonus).length !== 3 ||
    !isPersistableText(bonus.instructions) ||
    !isPersistableText(bonus.completion_criterion) ||
    !isValidMinutes(bonus.estimated_minutes)
  ) {
    return invalidLocalData()
  }
  return {
    week_start: data.week_start,
    days,
    bonus: {
      instructions: bonus.instructions,
      completion_criterion: bonus.completion_criterion,
      estimated_minutes: bonus.estimated_minutes,
    },
  }
}

function unexpectedReceipt(): never {
  throw new ApiError('A resposta chegou num formato inesperado.', 200, null, { kind: 'format' })
}

/** Valida estritamente a resposta 200 de `GET /api/plans/receipt`. */
export function decodePlanReceipt(value: unknown, expectedWeekStart: string): PlanCreationReceipt {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return unexpectedReceipt()
  }
  const data = value as Record<string, unknown>
  if (
    Object.keys(data).length !== 3 ||
    typeof data.plan_id !== 'number' ||
    !Number.isSafeInteger(data.plan_id) ||
    data.plan_id < 1 ||
    data.week_start !== expectedWeekStart ||
    (data.creation_fingerprint !== null &&
      (typeof data.creation_fingerprint !== 'string' ||
        !SHA256_HEX.test(data.creation_fingerprint)))
  ) {
    return unexpectedReceipt()
  }
  return {
    plan_id: data.plan_id,
    week_start: data.week_start,
    creation_fingerprint: data.creation_fingerprint,
  }
}

export function receiptMatchesOperation(
  receipt: PlanCreationReceipt,
  fingerprint: string,
): boolean {
  return receipt.creation_fingerprint !== null && receipt.creation_fingerprint === fingerprint
}

function draftMatchesPlanBody(draft: StoredWeekPlanDraft, body: PlanCreateBody): boolean {
  if (draft.weekStart !== body.week_start) {
    return false
  }
  const asDraft = toPlanDraft(draft)
  if (validateDraft(asDraft).length > 0) {
    return false
  }
  return canonicalPlanJson(toPlanBody(asDraft, draft.weekStart)) === canonicalPlanJson(body)
}

function isDefinitivePlanRefusal(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.kind !== 'http') {
    return false
  }
  if (error.status === 422) {
    return true
  }
  if (error.status === 503 && error.code === 'banco_ocupado') {
    return true
  }
  return (
    error.status === 409 &&
    (error.code === 'plano_existente' ||
      error.code === 'semana_encerrada' ||
      error.code === 'semana_distante')
  )
}

const operationTasks = new Map<string, Promise<unknown>>()
function withWeekPlanOperation<T>(
  scope: SessionScope,
  operationId: string,
  work: () => Promise<T>,
): Promise<T> {
  const key = JSON.stringify([scope.accountId, operationId])
  const previous = operationTasks.get(key)
  const pending = previous === undefined ? Promise.resolve().then(work) : previous.then(work, work)
  operationTasks.set(key, pending)
  const release = () => {
    if (operationTasks.get(key) === pending) operationTasks.delete(key)
  }
  void pending.then(release, release)
  return pending
}

export type WeekPlanPendingEntry = Readonly<{
  operation: PendingOperation
  body: PlanCreateBody
}>

/** Sessao privada do plano semanal: hidrata rascunho absoluto e operacoes com escopo fixo. */
export class WeekPlanDraftSession {
  readonly scope: SessionScope
  readonly context: SessionContext
  ready = false
  error: unknown = null
  draft: StoredWeekPlanDraft | null = null
  storedRevision: number | null = null
  writeState: DraftWriteState = 'idle'
  writeError: unknown = null
  private active = true
  private editRevision = 0
  private pendingWrites = 0
  private tail: Promise<void> = Promise.resolve()
  private hydration: Promise<void> | undefined
  private readonly cancelled = new Set<() => void>()
  private readonly operations = new Map<string, WeekPlanPendingEntry>()

  constructor(scope: SessionScope, context: SessionContext) {
    this.scope = Object.freeze({ ...scope })
    this.context = context
  }

  mount(): void {
    this.active = true
  }

  unmount(): void {
    this.active = false
    for (const cancel of this.cancelled) cancel()
    this.cancelled.clear()
  }

  current(): boolean {
    if (!this.active) return false
    try {
      assertSessionContext(this.context, this.scope)
      return true
    } catch {
      return false
    }
  }

  assertCurrent(): void {
    if (!this.current()) throw new SessionChangedError()
  }

  hydrate(): Promise<void> {
    this.hydration ??= this.load()
    return this.hydration
  }

  private async load(): Promise<void> {
    const saved = await readDraft(this.scope, WEEKLY_PLAN_DRAFT_KEY, weekPlanDraftCodec)
    this.assertCurrent()
    const operations = await listOperations(this.scope)
    this.assertCurrent()
    const entries: WeekPlanPendingEntry[] = []
    for (const operation of operations.sort(
      (left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt),
    )) {
      if (operation.kind !== 'weekly-plan') continue
      const body = decodePlanCreateBody(operation.requestBody)
      if (operation.resourceKey !== `${WEEKLY_PLAN_OPERATION_PREFIX}${body.week_start}`) {
        return invalidLocalData()
      }
      if ((await creationFingerprint(body)) !== operation.fingerprint) {
        return invalidLocalData()
      }
      entries.push({ operation, body })
    }
    this.assertCurrent()
    for (const entry of entries) {
      this.operations.set(entry.operation.operationId, entry)
    }
    this.draft = saved?.payload ?? null
    this.storedRevision = saved?.revision ?? null
    this.writeState = saved === null ? 'idle' : 'saved'
    this.ready = true
  }

  allOperations(): WeekPlanPendingEntry[] {
    return [...this.operations.values()]
  }

  latestOperation(preferredResourceKey?: string): WeekPlanPendingEntry | null {
    const entries = this.allOperations()
    if (preferredResourceKey !== undefined) {
      const matching = entries.filter(
        (entry) => entry.operation.resourceKey === preferredResourceKey,
      )
      if (matching.length > 0) return matching.at(-1)!
    }
    return entries.at(-1) ?? null
  }

  private enqueue(work: () => Promise<void>, notify: () => void): void {
    this.pendingWrites += 1
    this.tail = this.tail
      .then(work)
      .then(
        () => {
          this.writeError = null
        },
        (error: unknown) => {
          this.writeError = error
          this.writeState = 'error'
        },
      )
      .finally(() => {
        this.pendingWrites -= 1
        if (this.current()) notify()
      })
  }

  save(payload: StoredWeekPlanDraft, notify: () => void): void {
    if (!this.ready || !this.current()) return
    const captured = weekPlanDraftCodec.decode(weekPlanDraftCodec.encode(payload))
    this.draft = captured
    const revision = (this.editRevision += 1)
    this.writeState = 'saving'
    this.writeError = null
    const now = Date.now()
    this.enqueue(async () => {
      this.assertCurrent()
      const saved = await saveDraft(
        this.scope,
        {
          kind: 'weekly-plan',
          resourceKey: WEEKLY_PLAN_DRAFT_KEY,
          payload: captured,
          updatedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + DRAFT_TTL_MS).toISOString(),
        },
        this.storedRevision,
        weekPlanDraftCodec,
      )
      this.storedRevision = saved.revision
      if (this.editRevision === revision) {
        this.writeState = 'saved'
      }
    }, notify)
  }

  discardComposerDraft(notify: () => void, expectedEdit?: number): void {
    if (
      !this.ready ||
      !this.current() ||
      (expectedEdit !== undefined && this.editRevision !== expectedEdit)
    ) {
      return
    }
    this.draft = null
    const revision = (this.editRevision += 1)
    this.writeState = 'saving'
    this.writeError = null
    this.enqueue(async () => {
      this.assertCurrent()
      const storedRevision = this.storedRevision
      if (storedRevision !== null) {
        await discardDraft(this.scope, WEEKLY_PLAN_DRAFT_KEY, storedRevision)
        this.storedRevision = null
      }
      if (this.editRevision === revision) {
        this.writeState = 'idle'
      }
    }, notify)
  }

  hasPendingDraftWrites(): boolean {
    return this.pendingWrites > 0 || this.writeError !== null
  }

  async flushDraftWrites(): Promise<void> {
    let pending: Promise<void>
    do {
      pending = this.tail
      await pending
    } while (pending !== this.tail)
    if (this.writeError !== null) throw this.writeError
  }

  private whileMounted<T>(pending: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const cancel = () => {
        this.cancelled.delete(cancel)
        reject(new SessionChangedError())
      }
      this.cancelled.add(cancel)
      void pending.then(
        (value) => {
          this.cancelled.delete(cancel)
          resolve(value)
        },
        (error: unknown) => {
          this.cancelled.delete(cancel)
          reject(error)
        },
      )
    })
  }

  private async runReceiptCheck(entry: WeekPlanPendingEntry): Promise<ReceiptCheckResult> {
    this.assertCurrent()
    try {
      const data = await this.whileMounted(
        requestJson<unknown>(
          `/plans/receipt?week_start=${encodeURIComponent(entry.body.week_start)}`,
          undefined,
          { scope: this.scope },
        ),
      )
      this.assertCurrent()
      const receipt = decodePlanReceipt(data, entry.body.week_start)
      if (!receiptMatchesOperation(receipt, entry.operation.fingerprint)) {
        return receipt.creation_fingerprint === null
          ? { status: 'missing_fingerprint', receipt }
          : { status: 'fingerprint_mismatch', receipt }
      }
      await settleOperation(this.scope, entry.operation.operationId)
      this.operations.delete(entry.operation.operationId)
      return { status: 'confirmed', receipt }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        return { status: 'not_found' }
      }
      throw error
    }
  }

  private async discardMatchingDraft(body: PlanCreateBody, notify: () => void): Promise<void> {
    if (this.draft !== null && draftMatchesPlanBody(this.draft, body)) {
      this.discardComposerDraft(notify)
      await this.flushDraftWrites()
    }
  }

  async checkReceipt(entry: WeekPlanPendingEntry, notify: () => void): Promise<ReceiptCheckResult> {
    return withWeekPlanOperation(this.scope, entry.operation.operationId, async () => {
      const result = await this.runReceiptCheck(entry)
      if (result.status === 'confirmed') {
        await this.discardMatchingDraft(entry.body, notify)
      }
      return result
    })
  }

  async submitNew(body: PlanCreateBody, notify: () => void): Promise<void> {
    const capturedBody = decodePlanCreateBody(body)
    const submittedEdit = this.editRevision
    await this.flushDraftWrites()
    this.assertCurrent()
    const fingerprint = await creationFingerprint(capturedBody)
    this.assertCurrent()
    const operation: PendingOperation = {
      ownerId: this.scope.accountId,
      kind: 'weekly-plan',
      resourceKey: `${WEEKLY_PLAN_OPERATION_PREFIX}${capturedBody.week_start}`,
      operationId: `plan:${capturedBody.week_start}:${fingerprint}`,
      requestBody: capturedBody,
      fingerprint,
      state: 'unknown',
      createdAt: new Date().toISOString(),
    }
    const entry: WeekPlanPendingEntry = { operation, body: capturedBody }
    await withWeekPlanOperation(this.scope, operation.operationId, async () => {
      this.assertCurrent()
      await prepareOperation(this.scope, operation)
      this.assertCurrent()
      this.operations.set(operation.operationId, entry)
      try {
        await this.whileMounted(
          postJson<Plan>('/plans', capturedBody, {
            timeoutMs: MUTATION_TIMEOUT_MS,
            scope: this.scope,
          }),
        )
      } catch (error) {
        if (this.current() && isDefinitivePlanRefusal(error)) {
          await settleOperation(this.scope, operation.operationId)
          this.operations.delete(operation.operationId)
        }
        throw error
      }
      this.assertCurrent()
      await settleOperation(this.scope, operation.operationId)
      this.operations.delete(operation.operationId)
      this.discardComposerDraft(notify, submittedEdit)
      await this.flushDraftWrites()
    })
  }

  async retryOperation(
    entry: WeekPlanPendingEntry,
    notify: () => void,
  ): Promise<ReceiptCheckResult> {
    return withWeekPlanOperation(this.scope, entry.operation.operationId, async () => {
      const initialCheck = await this.runReceiptCheck(entry)
      if (initialCheck.status !== 'not_found') {
        if (initialCheck.status === 'confirmed') {
          await this.discardMatchingDraft(entry.body, notify)
        }
        return initialCheck
      }
      const promoted: PendingOperation = { ...entry.operation, state: 'unknown' }
      await prepareOperation(this.scope, promoted)
      this.assertCurrent()
      this.operations.set(promoted.operationId, { ...entry, operation: promoted })
      try {
        await this.whileMounted(
          postJson<Plan>('/plans', entry.body, {
            timeoutMs: MUTATION_TIMEOUT_MS,
            scope: this.scope,
          }),
        )
      } catch (error) {
        if (error instanceof ApiError && error.status === 409 && error.code === 'plano_existente') {
          const afterConflict = await this.runReceiptCheck({ ...entry, operation: promoted })
          if (afterConflict.status === 'confirmed') {
            await this.discardMatchingDraft(entry.body, notify)
          }
          return afterConflict
        }
        if (this.current() && isDefinitivePlanRefusal(error)) {
          await settleOperation(this.scope, promoted.operationId)
          this.operations.delete(promoted.operationId)
        }
        throw error
      }
      this.assertCurrent()
      await settleOperation(this.scope, promoted.operationId)
      this.operations.delete(promoted.operationId)
      await this.discardMatchingDraft(entry.body, notify)
      return {
        status: 'confirmed',
        receipt: {
          plan_id: 0,
          week_start: entry.body.week_start,
          creation_fingerprint: promoted.fingerprint,
        },
      }
    })
  }

  async discardOperation(operationId: string): Promise<void> {
    await withWeekPlanOperation(this.scope, operationId, async () => {
      this.assertCurrent()
      await settleOperation(this.scope, operationId)
      this.operations.delete(operationId)
    })
  }
}
