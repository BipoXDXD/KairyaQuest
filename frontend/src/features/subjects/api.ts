import {
  MUTATION_TIMEOUT_MS,
  deleteJson,
  patchJson,
  postJson,
  putJson,
  requestJson,
} from '../../shared/api/client'
import { snapshotScope } from '../../shared/storage/codecs'
import type { SessionScope } from '../../shared/types/account'
import type { Mission } from '../../shared/types/mission'
import type { DeckListRead } from '../flashcards'
import type {
  PrerequisitesUpdate,
  SubjectArchiveRead,
  SubjectCreate,
  SubjectDeckOption,
  SubjectLinkCreate,
  SubjectLinkDeleteRead,
  SubjectLinkRead,
  SubjectMissionOption,
  SubjectPatch,
  SubjectRead,
} from './types'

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
  return requestJson<SubjectRead[]>('/subjects', signal, capturedOptions(scope))
}

/** Cria uma nova matéria para a conta autenticada. */
export async function createSubject(
  scope: SessionScope | undefined,
  body: SubjectCreate,
): Promise<SubjectRead> {
  return postJson<SubjectRead>('/subjects', body, {
    ...capturedOptions(scope),
    timeoutMs: MUTATION_TIMEOUT_MS,
  })
}

/** Atualiza título, descrição ou estado de domínio de uma matéria. */
export async function updateSubject(
  scope: SessionScope | undefined,
  subjectId: number,
  body: SubjectPatch,
): Promise<SubjectRead> {
  const validId = assertPositiveId(subjectId)
  return patchJson<SubjectRead>(`/subjects/${String(validId)}`, body, {
    ...capturedOptions(scope),
    timeoutMs: MUTATION_TIMEOUT_MS,
  })
}

/** Arquiva logicamente uma matéria, removendo bloqueios de dependentes ativos. */
export async function archiveSubject(
  scope: SessionScope | undefined,
  subjectId: number,
): Promise<SubjectArchiveRead> {
  const validId = assertPositiveId(subjectId)
  return deleteJson<SubjectArchiveRead>(`/subjects/${String(validId)}`, {
    ...capturedOptions(scope),
    timeoutMs: MUTATION_TIMEOUT_MS,
  })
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
  return putJson<SubjectRead>(`/subjects/${String(validId)}/prerequisites`, payload, {
    ...capturedOptions(scope),
    timeoutMs: MUTATION_TIMEOUT_MS,
  })
}

/** Vincula uma missão ou baralho ativo à matéria. */
export async function addSubjectLink(
  scope: SessionScope | undefined,
  subjectId: number,
  body: SubjectLinkCreate,
): Promise<SubjectLinkRead> {
  const validId = assertPositiveId(subjectId)
  return postJson<SubjectLinkRead>(`/subjects/${String(validId)}/links`, body, {
    ...capturedOptions(scope),
    timeoutMs: MUTATION_TIMEOUT_MS,
  })
}

/** Remove o vínculo entre a matéria e uma missão ou baralho. */
export async function removeSubjectLink(
  scope: SessionScope | undefined,
  subjectId: number,
  linkId: number,
): Promise<SubjectLinkDeleteRead> {
  const validSubjectId = assertPositiveId(subjectId)
  const validLinkId = assertPositiveId(linkId)
  return deleteJson<SubjectLinkDeleteRead>(
    `/subjects/${String(validSubjectId)}/links/${String(validLinkId)}`,
    { ...capturedOptions(scope), timeoutMs: MUTATION_TIMEOUT_MS },
  )
}

/** Lista missões do usuário para seleção em vínculos de matéria. */
export async function listLinkableMissions(
  scope?: SessionScope,
  signal?: AbortSignal,
): Promise<SubjectMissionOption[]> {
  const missions = await requestJson<Mission[]>('/missions', signal, capturedOptions(scope))
  return missions.map((mission) => ({ id: mission.id, title: mission.instructions }))
}

/** Lista baralhos ativos do usuário para seleção em vínculos de matéria. */
export async function listLinkableDecks(
  scope?: SessionScope,
  signal?: AbortSignal,
): Promise<SubjectDeckOption[]> {
  const response = await requestJson<DeckListRead>(
    '/flashcards/decks?limit=100',
    signal,
    capturedOptions(scope),
  )
  return response.items.map((deck) => ({ id: deck.id, title: deck.title }))
}
