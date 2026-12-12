import {
  MUTATION_TIMEOUT_MS,
  deleteJson,
  patchJson,
  postJson,
  putJson,
  requestJson,
} from '../../shared/api/client'
import {
  decodeResponse,
  flag,
  instant,
  integer,
  listOf,
  literal,
  nullable,
  object,
  oneOf,
  text,
} from '../../shared/api/decode'
import { snapshotScope } from '../../shared/storage/codecs'
import type { SessionScope } from '../../shared/types/account'
import type { Mission } from '../../shared/types/mission'
import type {
  PrerequisitesUpdate,
  SubjectArchiveRead,
  SubjectBlockedBy,
  SubjectCreate,
  SubjectDeckOption,
  SubjectLinkCreate,
  SubjectLinkDeleteRead,
  SubjectLinkRead,
  SubjectMissionOption,
  SubjectPatch,
  SubjectRead,
} from './types'

const subjectLink = object<SubjectLinkRead>({
  id: integer,
  mission_id: nullable(integer),
  deck_id: nullable(integer),
  title: text,
})

const subject = object<SubjectRead>({
  id: integer,
  title: text,
  description: text,
  mastery_state: oneOf('not_started', 'studying', 'mastered'),
  prerequisites: listOf(integer),
  blocked_by: listOf(object<SubjectBlockedBy>({ id: integer, title: text })),
  is_unlocked: flag,
  depth: integer,
  linked_missions_count: integer,
  linked_decks_count: integer,
  links: listOf(subjectLink),
  created_at: instant,
  updated_at: instant,
})

const subjectArchive = object<SubjectArchiveRead>({ id: integer, archived_at: instant })

const subjectLinkDelete = object<SubjectLinkDeleteRead>({
  id: integer,
  subject_id: integer,
  deleted: literal(true),
})

function assertPositiveId(id: number): number {
  if (!Number.isInteger(id) || id < 1) {
    throw new RangeError(`Identificador de recurso inválido: ${String(id)}.`)
  }
  return id
}

function capturedOptions(scope?: SessionScope): { scope?: SessionScope } {
  return scope === undefined ? {} : { scope: snapshotScope(scope) }
}

/** Lista matérias ativas do estudante ordenadas pelo DAG no servidor. */
export async function listSubjects(
  scope?: SessionScope,
  signal?: AbortSignal,
): Promise<SubjectRead[]> {
  return decodeResponse(
    listOf(subject),
    await requestJson('/subjects', signal, capturedOptions(scope)),
  )
}

/** Cria uma nova matéria para a conta autenticada. */
export async function createSubject(
  scope: SessionScope | undefined,
  body: SubjectCreate,
): Promise<SubjectRead> {
  return decodeResponse(
    subject,
    await postJson('/subjects', body, {
      ...capturedOptions(scope),
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Atualiza título, descrição ou estado de domínio de uma matéria. */
export async function updateSubject(
  scope: SessionScope | undefined,
  subjectId: number,
  body: SubjectPatch,
): Promise<SubjectRead> {
  const validId = assertPositiveId(subjectId)
  return decodeResponse(
    subject,
    await patchJson(`/subjects/${String(validId)}`, body, {
      ...capturedOptions(scope),
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Arquiva logicamente uma matéria, removendo bloqueios de dependentes ativos. */
export async function archiveSubject(
  scope: SessionScope | undefined,
  subjectId: number,
): Promise<SubjectArchiveRead> {
  const validId = assertPositiveId(subjectId)
  return decodeResponse(
    subjectArchive,
    await deleteJson(`/subjects/${String(validId)}`, {
      ...capturedOptions(scope),
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Substitui os pré-requisitos diretos de uma matéria garantindo ausência de ciclos. */
export async function updateSubjectPrerequisites(
  scope: SessionScope | undefined,
  subjectId: number,
  prerequisiteIds: number[],
): Promise<SubjectRead> {
  const validId = assertPositiveId(subjectId)
  const payload: PrerequisitesUpdate = {
    prerequisite_ids: prerequisiteIds.map(assertPositiveId),
  }
  return decodeResponse(
    subject,
    await putJson(`/subjects/${String(validId)}/prerequisites`, payload, {
      ...capturedOptions(scope),
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Vincula uma missão ou baralho ativo à matéria. */
export async function addSubjectLink(
  scope: SessionScope | undefined,
  subjectId: number,
  body: SubjectLinkCreate,
): Promise<SubjectLinkRead> {
  const validId = assertPositiveId(subjectId)
  return decodeResponse(
    subjectLink,
    await postJson(`/subjects/${String(validId)}/links`, body, {
      ...capturedOptions(scope),
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Remove o vínculo entre a matéria e uma missão ou baralho. */
export async function removeSubjectLink(
  scope: SessionScope | undefined,
  subjectId: number,
  linkId: number,
): Promise<SubjectLinkDeleteRead> {
  const validSubjectId = assertPositiveId(subjectId)
  const validLinkId = assertPositiveId(linkId)
  return decodeResponse(
    subjectLinkDelete,
    await deleteJson(`/subjects/${String(validSubjectId)}/links/${String(validLinkId)}`, {
      ...capturedOptions(scope),
      timeoutMs: MUTATION_TIMEOUT_MS,
    }),
  )
}

/** Lista missões do usuário para seleção em vínculos de matéria. */
export async function listLinkableMissions(
  scope?: SessionScope,
  signal?: AbortSignal,
): Promise<SubjectMissionOption[]> {
  const missions = decodeResponse(
    listOf(object<Pick<Mission, 'id' | 'instructions'>>({ id: integer, instructions: text })),
    await requestJson('/missions', signal, capturedOptions(scope)),
  )
  return missions.map((mission) => ({ id: mission.id, title: mission.instructions }))
}

/** Lista baralhos ativos do usuário para seleção em vínculos de matéria. */
export async function listLinkableDecks(
  scope?: SessionScope,
  signal?: AbortSignal,
): Promise<SubjectDeckOption[]> {
  const response = decodeResponse(
    object<{ items: SubjectDeckOption[] }>({
      items: listOf(object<SubjectDeckOption>({ id: integer, title: text })),
    }),
    await requestJson('/flashcards/decks?limit=100', signal, capturedOptions(scope)),
  )
  return response.items
}
