import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KairyaBubble } from '../features/kairya'
import type { SubjectRead } from '../features/subjects'
import { setSessionContext } from '../shared/api/sessionContext'
import { openLocalDatabase } from '../shared/storage/localDatabase'
import type { SessionScope } from '../shared/types/account'
import { fakeAudio, memoryStorage } from '../test/audioDoubles'
import { routeFetch } from '../test/fetchRoutes'
import { flushPendingEffects } from '../test/flushEffects'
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
    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading).toHaveAttribute('id', SUBJECTS_HEADING_ID)
    expect(heading).toHaveAttribute('tabindex', '-1')
    expect(heading.closest('header')).toHaveClass('area-hero', 'area-hero--subjects')

    // Estado de erro -> Tentar novamente -> Vazio
    await screen.findByTestId('subjects-error')
    failLoad = false
    fireEvent.click(screen.getByTestId('subjects-retry'))
    await screen.findByTestId('subjects-empty')
    const emptyArt = screen.getByAltText(
      'Pergaminho de habilidades ainda em branco sobre mesa de estudo',
    )
    expect(emptyArt).toHaveAttribute('src', '/art/empty/subjects.webp')
    expect(emptyArt).toHaveClass('rounded-ui', 'border', 'border-border-subtle')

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

  it('toca subject_unlock e falas da Kairya ao desbloquear ou dominar materia, sem tocar em falha ou estudo', async () => {
    let subjects: SubjectRead[] = []
    let failCreate = true
    let failMaster = true

    routeFetch({
      'GET /api/subjects': () => Response.json(subjects),
      'GET /api/missions': () => Response.json([]),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
      'POST /api/subjects': () => {
        if (failCreate) {
          failCreate = false
          return Response.json({ detail: 'erro', code: null }, { status: 500 })
        }
        const created: SubjectRead = {
          id: 1,
          title: 'Estruturas de Dados',
          description: '',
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
      'PATCH /api/subjects/1': (init) => {
        const body =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as { mastery_state?: SubjectRead['mastery_state'] })
            : {}
        if (body.mastery_state === 'mastered' && failMaster) {
          failMaster = false
          return Response.json({ detail: 'erro', code: null }, { status: 500 })
        }
        subjects = [{ ...subjects[0], mastery_state: body.mastery_state ?? 'studying' }]
        return Response.json(subjects[0])
      },
    })

    const played: string[] = []
    renderWithI18n(
      <>
        <KairyaBubble />
        <Subjects scope={scope} />
      </>,
      {
        audio: {
          storage: memoryStorage({
            'kairyaquest.soundInvite': '1',
            'kairyaquest.sound': JSON.stringify({ voice: true, sfx: true }),
          }),
          createElement: () => {
            const element = fakeAudio()
            const origPlay = element.play
            element.play = vi.fn(() => {
              played.push(element.src)
              return origPlay()
            })
            return element
          },
        },
      },
    )

    await screen.findByTestId('subjects-empty')
    fireEvent.click(screen.getByTestId('subjects-empty-cta'))
    fireEvent.change(screen.getByTestId('subject-title-input'), {
      target: { value: 'Estruturas de Dados' },
    })

    // Falha ao criar: nao dispara SFX nem voz
    await act(async () => {
      fireEvent.submit(screen.getByTestId('subject-form'))
    })
    await screen.findByTestId('subjects-mutation-error')
    flushPendingEffects()
    expect(played).toHaveLength(0)

    // Criacao bem-sucedida: toca subject_unlock e fala subjectUnlocked
    await act(async () => {
      fireEvent.submit(screen.getByTestId('subject-form'))
    })
    await screen.findByTestId('subject-tree')
    await waitFor(() => {
      expect(played).toEqual([
        '/audio/sfx/subject_unlock.mp3',
        '/audio/pt-BR/subject_unlocked_1.mp3',
      ])
    })

    // Mudar para "Estudando" nao toca subject_unlock nem subjectMastered
    const beforeStudying = played.length
    await act(async () => {
      fireEvent.click(screen.getByTestId('subject-mastery-1-studying'))
    })
    await waitFor(() =>
      expect(screen.getByTestId('subject-mastery-badge-1')).toHaveTextContent('Estudando'),
    )
    flushPendingEffects()
    expect(played).toHaveLength(beforeStudying)

    // Falha ao marcar como dominada nao toca SFX nem voz
    await act(async () => {
      fireEvent.click(screen.getByTestId('subject-mastery-1-mastered'))
    })
    await screen.findByTestId('subjects-mutation-error')
    flushPendingEffects()
    expect(played).toHaveLength(beforeStudying)

    // Dominar com sucesso toca subject_unlock e fala subjectMastered
    await act(async () => {
      fireEvent.click(screen.getByTestId('subject-mastery-1-mastered'))
    })
    await waitFor(() =>
      expect(screen.getByTestId('subject-mastery-badge-1')).toHaveTextContent('Dominada'),
    )
    await waitFor(() => {
      expect(played.slice(beforeStudying)).toEqual([
        '/audio/sfx/subject_unlock.mp3',
        '/audio/pt-BR/subject_mastered_1.mp3',
      ])
    })
  })

  it('repassa onStartQuiz para o botão "Fazer simulado" de cada matéria', async () => {
    const subject: SubjectRead = {
      id: 12,
      title: 'Banco de dados',
      description: '',
      mastery_state: 'studying',
      prerequisites: [],
      blocked_by: [],
      is_unlocked: true,
      depth: 0,
      linked_missions_count: 0,
      linked_decks_count: 1,
      links: [],
      created_at: '2026-12-07T10:00:00Z',
      updated_at: '2026-12-07T10:00:00Z',
    }
    routeFetch({
      'GET /api/subjects': () => Response.json([subject]),
      'GET /api/missions': () => Response.json([]),
      'GET /api/flashcards/decks?limit=100': () =>
        Response.json({ items: [], next_cursor: null, total_decks: 0 }),
    })

    const onStartQuiz = vi.fn()
    renderWithI18n(<Subjects scope={scope} onStartQuiz={onStartQuiz} />)

    const button = await screen.findByRole('button', { name: 'Fazer simulado de Banco de dados' })
    fireEvent.click(button)
    expect(onStartQuiz).toHaveBeenCalledExactlyOnceWith(12)
  })
})
