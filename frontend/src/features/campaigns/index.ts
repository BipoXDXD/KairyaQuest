// Superfície pública da feature: as outras áreas importam só daqui.
export { LanternTrail, type LanternTrailHandle } from './LanternTrail'
export { WeekPlanEntry } from './WeekPlanEntry'
export { WeekPlanForm, type WeekPlanFormProps } from './WeekPlanForm'
export { canonicalPlanJson, creationFingerprint } from './planCreationFingerprint'
export {
  WEEKLY_PLAN_DRAFT_KEY,
  WEEKLY_PLAN_OPERATION_PREFIX,
  weekPlanDraftCodec,
  type PlanCreationReceipt,
  type StoredWeekPlanDraft,
} from './weekPlanDraft'
export type { PlanCreateBody } from './types'
