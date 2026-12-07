import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubjectRead } from '../features/subjects'
import { setSessionContext } from '../shared/api/sessionContext'
import { openLocalDatabase } from '../shared/storage/localDatabase'
import type { SessionScope } from '../shared/types/account'
import { routeFetch } from '../test/fetchRoutes'
import { renderWithI18n } from '../test/i18n'
import { SUBJECTS_HEADING_ID } from './headings'
import { Subjects } from './Subjects'

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

beforeEach(() => {
  setSessionContext({ scope, csrfToken: 'csrf-subjects-page' })
})

afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('pages/Subjects', () => {
  it('cobre estados loading/empty/loaded/error/offline/readOnly, fluxo completo e axe', async () => {
    let subjects: SubjectRead[] = []
    let failLoad = true
    let failNextCreate = true
    let failNextPatch = true

    routeFetch({
      'GET /api/subjects': () =>
        failLoad
          ? Response.json({ detail: 'erro', code: null }, { status: 500 })
          : Response.json(subjects),
      'GET /api/missions': () => Response.json([{ id: 10, instructions: 'Missão Teste' }]),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({
          items: [{ id: 20, title: 'Baralho Teste' }],
          next_cursor: null,
          total_decks: 1,
        }),
      'POST /api/subjects': () => {
        if (failNextCreate) {
          failNextCreate = false
          return Response.json({ detail: 'erro', code: null }, { status: 500 })
        }
        const created: SubjectRead = {
          id: 1,
          title: 'Cálculo I',
          description: 'Base',
          mastery_state: 'not_started',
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
        subjects = [created]
        return Response.json(created, { status: 201 })
      },
      'PATCH /api/subjects/1': () => {
        if (failNextPatch) {
          failNextPatch = false
          return Response.json(
            { detail: 'pendente', code: 'prerequisito_pendente' },
            { status: 409 },
          )
        }
        subjects = [{ ...subjects[0], title: 'Cálculo I Editado', mastery_state: 'studying' }]
        return Response.json(subjects[0])
      },
      'PUT /api/subjects/1/prerequisites': () =>
        Response.json({ detail: 'ciclo', code: 'ciclo_de_prerequisitos' }, { status: 409 }),
      'DELETE /api/subjects/1': () => {
        subjects = []
        return Response.json({ id: 1, archived_at: '2026-12-07T11:00:00Z' })
      },
    })

    const view = renderWithI18n(<Subjects scope={scope} />)
    expect(screen.getByTestId('subjects-loading')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).toHaveAttribute('id', SUBJECTS_HEADING_ID)
    expect(screen.getByRole('heading', { level: 1 })).toHaveAttribute('tabindex', '-1')

    // Estado de erro -> Tentar novamente -> Vazio
    await screen.findByTestId('subjects-error')
    failLoad = false
    fireEvent.click(screen.getByTestId('subjects-retry'))
    await screen.findByTestId('subjects-empty')

    // Abre formulário pelo CTA do estado vazio: primeira tentativa falha, segunda cria
    fireEvent.click(screen.getByTestId('subjects-empty-cta'))
    fireEvent.change(screen.getByTestId('subject-title-input'), {
      target: { value: 'Cálculo I' },
    })
    fireEvent.change(screen.getByTestId('subject-description-input'), {
      target: { value: 'Base' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('subject-form'))
    })
    expect(await screen.findByTestId('subjects-mutation-error')).toBeVisible()

    await act(async () => {
      fireEvent.submit(screen.getByTestId('subject-form'))
    })
    await screen.findByTestId('subject-tree')

    // Edita matéria: primeira tentativa falha, segunda salva
    fireEvent.click(screen.getByTestId('subject-edit-1'))
    fireEvent.change(screen.getByTestId('subject-title-input'), {
      target: { value: 'Cálculo I Editado' },
    })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('subject-form'))
    })
    expect(await screen.findByTestId('subjects-mutation-error')).toBeVisible()

    await act(async () => {
      fireEvent.submit(screen.getByTestId('subject-form'))
    })
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 3, name: 'Cálculo I Editado' })).toBeVisible(),
    )

    // Botão Atualizar + abrir e cancelar novo formulário
    fireEvent.click(screen.getByTestId('subjects-new-button'))
    fireEvent.click(screen.getByTestId('subject-form-cancel'))
    fireEvent.click(screen.getByTestId('subjects-refresh'))
    fireEvent.click(screen.getByTestId('subject-edit-1'))
    fireEvent.click(screen.getByTestId('subject-form-cancel'))

    // Auditoria axe-core no estado carregado
    expect((await axe.run(view.container)).violations).toEqual([])

    // Arquiva matéria
    fireEvent.click(screen.getByTestId('subject-archive-1'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Arquivar matéria' }))
    })
    await screen.findByTestId('subjects-empty')

    // Banner readOnly
    view.rerender(<Subjects scope={scope} readOnly />)
    expect(screen.getByTestId('subjects-readonly-banner')).toBeVisible()

    // Banner offline
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(screen.getByTestId('subjects-offline-banner')).toBeVisible()
  })

  it('exibe offline-snapshot-badge em modo leitura quando carregado de snapshot offline e passa axe', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const db = await openLocalDatabase()
    await db.activateSession(scope)

    const sample: SubjectRead = {
      id: 9,
      title: 'Grafos Offline',
      description: 'Salva localmente',
      mastery_state: 'studying',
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
    let fail = false
    routeFetch({
      'GET /api/subjects': () =>
        fail ? Promise.reject(new TypeError('offline')) : Response.json([sample]),
      'GET /api/missions': () => Response.json([]),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
    })

    const online = renderWithI18n(<Subjects scope={scope} />)
    await screen.findByText('Grafos Offline')
    online.unmount()

    fail = true
    const offline = renderWithI18n(<Subjects scope={scope} />)
    const badge = await screen.findByTestId('offline-snapshot-badge')
    expect(badge).toHaveAttribute('role', 'status')
    expect(badge.textContent).toMatch(/Modo offline · salvo às \d{2}:\d{2}/)
    expect(screen.getByTestId('subjects-new-button')).toBeDisabled()
    expect((await axe.run(offline.container)).violations).toEqual([])
    db.close()
  })
})
