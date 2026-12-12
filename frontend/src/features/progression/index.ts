// Superfície pública da feature: as outras áreas importam só daqui.
export { CosmeticEmblem, type CosmeticEmblemProps, type EmblemSize } from './CosmeticEmblem'
export {
  DojoCosmeticsPanel,
  EquippedCosmeticBadge,
  type DojoCosmeticsPanelHandle,
  type DojoCosmeticsPanelProps,
  type EquippedCosmeticBadgeHandle,
  type EquippedCosmeticBadgeProps,
} from './DojoCosmeticsPanel'
export {
  EMBLEM_CODES,
  TITLE_CODES,
  type CosmeticItem,
  type CosmeticKind,
  type CosmeticsRead,
  type CosmeticsUpdate,
  type EmblemCode,
  type TitleCode,
} from './cosmeticsApi'
export { ProgressPanel, type ProgressPanelHandle } from './ProgressPanel'
export { StudyAnalyticsPanel, type StudyAnalyticsPanelHandle } from './StudyAnalyticsPanel'
export { StudyJournalPanel, type StudyJournalPanelHandle } from './StudyJournalPanel'
export { StudySummaryPanel, type StudySummaryPanelHandle } from './StudySummaryPanel'
export { WeeklySummaryPanel, type WeeklySummaryPanelProps } from './WeeklySummaryPanel'
export type {
  FetchStudyJournalParams,
  JournalEntry,
  JournalFilterKind,
  JournalKind,
  JournalMetadataValue,
  JournalPage,
  JournalWindowDays,
} from './journalApi'
export type {
  AnalyticsWindowDays,
  DailyActivity,
  DeckRetention,
  DueForecastDay,
  IntensityLevel,
  Progress,
  ProgressAnalytics,
  ProgressSummary,
} from './types'
