// Superfície pública da feature subjects: páginas e outras features importam apenas daqui.
export { SubjectForm, type SubjectFormProps } from './SubjectForm'
export { SubjectLinksPanel, type SubjectLinksPanelProps } from './SubjectLinksPanel'
export { SubjectTree, type SubjectTreeProps } from './SubjectTree'
export {
  addSubjectLink,
  archiveSubject,
  createSubject,
  listLinkableDecks,
  listLinkableMissions,
  listSubjects,
  removeSubjectLink,
  updateSubject,
  updateSubjectPrerequisites,
} from './api'
export { useSubjects, type SubjectsViewState, type UseSubjectsOptions } from './useSubjects'
export {
  MAX_SUBJECT_DESCRIPTION_LENGTH,
  MAX_SUBJECT_TITLE_LENGTH,
  type MasteryState,
  type PrerequisitesUpdate,
  type SubjectArchiveRead,
  type SubjectBlockedBy,
  type SubjectCreate,
  type SubjectDeckOption,
  type SubjectLinkCreate,
  type SubjectLinkDeleteRead,
  type SubjectLinkRead,
  type SubjectMissionOption,
  type SubjectPatch,
  type SubjectRead,
} from './types'
