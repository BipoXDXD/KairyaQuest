import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import {
  addSubjectLink,
  archiveSubject,
  createSubject,
  listLinkableDecks,
  listLinkableMissions,
  listSubjects,
  removeSubjectLink,
  updateSubject,
  updateSubjectPrerequisites,
} from './index'

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const sampleSubject = {
  id: 1,
  title: 'Cálculo I',
  description: 'Limites',
  mastery_state: 'not_started' as const,
  prerequisites: [],
  blocked_by: [],
  is_unlocked: true,
  depth: 0,
  linked_missions_count: 0,
  linked_decks_count: 0,
  links: [],
  created_at: '2026-12-07T10:00:00Z',
  updated_at: '2026-12-07T10:00:00Z',
}

beforeEach(() => {
  setSessionContext({ scope, csrfToken: 'csrf-subjects' })
})

afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('features/subjects/api', () => {
  it('executa CRUD, pré-requisitos, vínculos e listagens auxiliares com scope', async () => {
    const fetchMock = routeFetch({
      'GET /api/subjects': () => Response.json([sampleSubject]),
      'POST /api/subjects': () => Response.json(sampleSubject, { status: 201 }),
      'PATCH /api/subjects/1': () => Response.json({ ...sampleSubject, mastery_state: 'studying' }),
      'PUT /api/subjects/2/prerequisites': () =>
        Response.json({ ...sampleSubject, id: 2, prerequisites: [1], depth: 1 }),
      'POST /api/subjects/1/links': () =>
        Response.json({ id: 10, mission_id: 5, deck_id: null, title: 'Lista 1' }, { status: 201 }),
      'DELETE /api/subjects/1/links/10': () =>
        Response.json({ id: 10, subject_id: 1, deleted: true }),
      'DELETE /api/subjects/1': () => Response.json({ id: 1, archived_at: '2026-12-07T11:00:00Z' }),
      'GET /api/missions': () => Response.json([{ id: 5, instructions: 'Resolver lista 1' }]),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({
          items: [{ id: 8, title: 'Baralho Derivadas' }],
          next_cursor: null,
          total_decks: 1,
        }),
    })

    expect(await listSubjects(scope)).toEqual([sampleSubject])
    expect(await createSubject(scope, { title: 'Cálculo I', description: 'Limites' })).toEqual(
      sampleSubject,
    )
    expect(await updateSubject(scope, 1, { mastery_state: 'studying' })).toMatchObject({
      mastery_state: 'studying',
    })
    expect(await updateSubjectPrerequisites(scope, 2, [1])).toMatchObject({
      id: 2,
      prerequisites: [1],
      depth: 1,
    })
    expect(await addSubjectLink(scope, 1, { mission_id: 5 })).toEqual({
      id: 10,
      mission_id: 5,
      deck_id: null,
      title: 'Lista 1',
    })
    expect(await removeSubjectLink(scope, 1, 10)).toEqual({
      id: 10,
      subject_id: 1,
      deleted: true,
    })
    expect(await archiveSubject(scope, 1)).toEqual({
      id: 1,
      archived_at: '2026-12-07T11:00:00Z',
    })
    expect(await listLinkableMissions(scope)).toEqual([{ id: 5, title: 'Resolver lista 1' }])
    expect(await listLinkableDecks(scope)).toEqual([{ id: 8, title: 'Baralho Derivadas' }])

    expect(jsonBody(requestsTo(fetchMock, 'PUT /api/subjects/2/prerequisites')[0])).toEqual({
      prerequisite_ids: [1],
    })
  })

  it('funciona sem scope explícito usando o contexto de sessão', async () => {
    routeFetch({
      'GET /api/subjects': () => Response.json([]),
      'POST /api/subjects': () => Response.json(sampleSubject, { status: 201 }),
      'PATCH /api/subjects/1': () => Response.json(sampleSubject),
      'PUT /api/subjects/1/prerequisites': () => Response.json(sampleSubject),
      'POST /api/subjects/1/links': () =>
        Response.json({ id: 1, mission_id: null, deck_id: 3, title: 'Baralho' }, { status: 201 }),
      'DELETE /api/subjects/1/links/1': () =>
        Response.json({ id: 1, subject_id: 1, deleted: true }),
      'DELETE /api/subjects/1': () => Response.json({ id: 1, archived_at: '2026-12-07T11:00:00Z' }),
      'GET /api/missions': () => Response.json([]),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
    })

    expect(await listSubjects()).toEqual([])
    expect(await createSubject(undefined, { title: 'Cálculo I' })).toEqual(sampleSubject)
    expect(await updateSubject(undefined, 1, { title: 'Cálculo I' })).toEqual(sampleSubject)
    expect(await updateSubjectPrerequisites(undefined, 1, [])).toEqual(sampleSubject)
    expect(await addSubjectLink(undefined, 1, { deck_id: 3 })).toMatchObject({ deck_id: 3 })
    expect(await removeSubjectLink(undefined, 1, 1)).toMatchObject({ deleted: true })
    expect(await archiveSubject(undefined, 1)).toMatchObject({ id: 1 })
    expect(await listLinkableMissions()).toEqual([])
    expect(await listLinkableDecks()).toEqual([])
  })

  it('rejeita identificadores inválidos antes de chamar a rede', async () => {
    await expect(updateSubject(scope, 0, { title: 'X' })).rejects.toThrow(RangeError)
    await expect(archiveSubject(scope, -1)).rejects.toThrow(RangeError)
    await expect(updateSubjectPrerequisites(scope, 1, [1.5])).rejects.toThrow(RangeError)
    await expect(removeSubjectLink(scope, 1, 0)).rejects.toThrow(RangeError)
  })
})

const sampleLink = { id: 10, mission_id: 5, deck_id: null, title: 'Lista 1' }
const richSubject = {
  ...sampleSubject,
  prerequisites: [2],
  blocked_by: [{ id: 2, title: 'Pré-cálculo' }],
  links: [sampleLink],
}

describe.each([
  ['listSubjects', 'GET /api/subjects', [richSubject], () => listSubjects(scope)],
  ['createSubject', 'POST /api/subjects', richSubject, () => createSubject(scope, { title: 'C' })],
  ['updateSubject', 'PATCH /api/subjects/1', richSubject, () => updateSubject(scope, 1, {})],
  [
    'updateSubjectPrerequisites',
    'PUT /api/subjects/1/prerequisites',
    richSubject,
    () => updateSubjectPrerequisites(scope, 1, [2]),
  ],
  [
    'addSubjectLink',
    'POST /api/subjects/1/links',
    sampleLink,
    () => addSubjectLink(scope, 1, { mission_id: 5 }),
  ],
  [
    'removeSubjectLink',
    'DELETE /api/subjects/1/links/10',
    { id: 10, subject_id: 1, deleted: true },
    () => removeSubjectLink(scope, 1, 10),
  ],
  [
    'archiveSubject',
    'DELETE /api/subjects/1',
    { id: 1, archived_at: '2026-12-07T11:00:00Z' },
    () => archiveSubject(scope, 1),
  ],
] as [string, string, object, () => Promise<unknown>][])(
  '%s confere a resposta',
  (_name, route, response, call) => {
    it('a resposta de exemplo passa inteira', async () => {
      routeFetch({ [route]: () => Response.json(response) })
      expect(await call()).toEqual(response)
    })

    it('sem qualquer campo obrigatório, é erro de formato', async () => {
      const [item] = Array.isArray(response) ? (response as object[]) : [response]
      for (const field of Object.keys(item)) {
        const broken = { ...item, [field]: undefined }
        routeFetch({ [route]: () => Response.json(Array.isArray(response) ? [broken] : broken) })
        await expect(call(), field).rejects.toMatchObject({ kind: 'format' })
      }
    })
  },
)

describe('opções de vínculo', () => {
  it.each([
    ['missões', 'GET /api/missions', [{ id: 5 }], () => listLinkableMissions(scope)],
    [
      'baralhos',
      'GET /api/flashcards/decks?limit=100',
      { items: [{ id: 8 }] },
      () => listLinkableDecks(scope),
    ],
  ])('%s sem título é erro de formato', async (_name, route, response, call) => {
    routeFetch({ [route]: () => Response.json(response) })
    await expect(call()).rejects.toMatchObject({ kind: 'format' })
  })
})
