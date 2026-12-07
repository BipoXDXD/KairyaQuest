import { ApiError, MUTATION_TIMEOUT_MS, patchJson, requestJson } from '../../shared/api/client'
import type { SessionScope } from '../../shared/types/account'

export const TITLE_CODES = [
  'title_initiate',
  'title_keeper',
  'title_week_guard',
  'title_veteran',
  'title_partner',
  'title_scholar',
] as const

export const EMBLEM_CODES = [
  'emblem_lantern_seed',
  'emblem_first_flame',
  'emblem_seven_moons',
  'emblem_steel_quill',
  'emblem_kairya_crest',
  'emblem_star_seal',
] as const

export type TitleCode = (typeof TITLE_CODES)[number]
export type EmblemCode = (typeof EMBLEM_CODES)[number]
export type CosmeticKind = 'title' | 'emblem'

export const COSMETIC_REQUIREMENT_KEYS = [
  'level_1',
  'level_10',
  'level_20',
  'achievement_first_steps',
  'achievement_streak_7',
  'achievement_veteran_10',
  'achievement_kairya_partnership',
] as const

export type CosmeticRequirementKey = (typeof COSMETIC_REQUIREMENT_KEYS)[number]

export interface CosmeticItem {
  code: string
  kind: CosmeticKind
  requirement_key: string
  unlocked: boolean
  equipped: boolean
}

export interface CosmeticsRead {
  equipped_title_code: string | null
  equipped_emblem_code: string | null
  titles: CosmeticItem[]
  emblems: CosmeticItem[]
  updated_at: string | null
}

export interface CosmeticsUpdate {
  equipped_title_code?: TitleCode | null
  equipped_emblem_code?: EmblemCode | null
}

const SUCCESS_STATUS = 200

function formatError(): ApiError {
  return new ApiError(
    'A resposta de cosméticos chegou num formato inesperado.',
    SUCCESS_STATUS,
    null,
    {
      kind: 'format',
    },
  )
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isNullableNonEmptyString(value: unknown): value is string | null {
  return value === null || isNonEmptyString(value)
}

function isUpdatedAt(value: unknown): value is string | null {
  if (value === null) return true
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value))
}

function parseCosmeticItem(raw: unknown, expectedKind: CosmeticKind): CosmeticItem {
  if (!isObjectRecord(raw)) throw formatError()
  if (
    !isNonEmptyString(raw.code) ||
    raw.kind !== expectedKind ||
    !isNonEmptyString(raw.requirement_key) ||
    typeof raw.unlocked !== 'boolean' ||
    typeof raw.equipped !== 'boolean'
  ) {
    throw formatError()
  }
  return {
    code: raw.code,
    kind: expectedKind,
    requirement_key: raw.requirement_key,
    unlocked: raw.unlocked,
    equipped: raw.equipped,
  }
}

export function isTitleCode(code: string): code is TitleCode {
  return (TITLE_CODES as readonly string[]).includes(code)
}

export function isEmblemCode(code: string): code is EmblemCode {
  return (EMBLEM_CODES as readonly string[]).includes(code)
}

export function isCosmeticRequirementKey(key: string): key is CosmeticRequirementKey {
  return (COSMETIC_REQUIREMENT_KEYS as readonly string[]).includes(key)
}

/** Valida na fronteira o contrato de `GET/PATCH /api/progress/cosmetics`. */
export function parseCosmeticsRead(raw: unknown): CosmeticsRead {
  if (!isObjectRecord(raw)) throw formatError()
  if (
    !isNullableNonEmptyString(raw.equipped_title_code) ||
    !isNullableNonEmptyString(raw.equipped_emblem_code) ||
    !Array.isArray(raw.titles) ||
    !Array.isArray(raw.emblems) ||
    !isUpdatedAt(raw.updated_at)
  ) {
    throw formatError()
  }
  return {
    equipped_title_code: raw.equipped_title_code,
    equipped_emblem_code: raw.equipped_emblem_code,
    titles: raw.titles.map((item) => parseCosmeticItem(item, 'title')),
    emblems: raw.emblems.map((item) => parseCosmeticItem(item, 'emblem')),
    updated_at: raw.updated_at,
  }
}

/** Busca o catálogo e o loadout de cosméticos (`GET /api/progress/cosmetics`). */
export async function fetchCosmetics(signal?: AbortSignal): Promise<CosmeticsRead> {
  return parseCosmeticsRead(await requestJson<unknown>('/progress/cosmetics', signal))
}

/** Atualiza o loadout de cosméticos (`PATCH /api/progress/cosmetics`). */
export async function updateCosmetics(
  payload: CosmeticsUpdate,
  scope?: SessionScope,
): Promise<CosmeticsRead> {
  return parseCosmeticsRead(
    await patchJson<unknown>('/progress/cosmetics', payload, {
      timeoutMs: MUTATION_TIMEOUT_MS,
      scope,
    }),
  )
}
