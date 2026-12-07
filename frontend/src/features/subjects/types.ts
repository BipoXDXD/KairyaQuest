/** Contratos HTTP e tipos da feature de matérias (DAG). */

export type MasteryState = 'not_started' | 'studying' | 'mastered'

export const MAX_SUBJECT_TITLE_LENGTH = 120
export const MAX_SUBJECT_DESCRIPTION_LENGTH = 500

export interface SubjectBlockedBy {
  id: number
  title: string
}

export interface SubjectLinkRead {
  id: number
  mission_id: number | null
  deck_id: number | null
  title: string
}

export interface SubjectRead {
  id: number
  title: string
  description: string
  mastery_state: MasteryState
  prerequisites: number[]
  blocked_by: SubjectBlockedBy[]
  is_unlocked: boolean
  depth: number
  linked_missions_count: number
  linked_decks_count: number
  links: SubjectLinkRead[]
  created_at: string
  updated_at: string
}

export interface SubjectCreate {
  title: string
  description?: string
  mastery_state?: MasteryState
}

export interface SubjectPatch {
  title?: string
  description?: string
  mastery_state?: MasteryState
}

export interface PrerequisitesUpdate {
  prerequisite_ids: number[]
}

export type SubjectLinkCreate =
  { mission_id: number; deck_id?: null } | { deck_id: number; mission_id?: null }

export interface SubjectArchiveRead {
  id: number
  archived_at: string
}

export interface SubjectLinkDeleteRead {
  id: number
  subject_id: number
  deleted: true
}

export interface SubjectMissionOption {
  id: number
  title: string
}

export interface SubjectDeckOption {
  id: number
  title: string
}
