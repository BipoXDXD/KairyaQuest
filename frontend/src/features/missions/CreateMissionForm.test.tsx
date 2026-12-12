import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiTimeoutError } from '../../shared/api/client'
import { setSessionContext } from '../../shared/api/sessionContext'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import type { Mission } from '../../shared/types/mission'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import * as missionsApi from './api'
import { CreateMissionForm } from './CreateMissionForm'
import * as createMissionDraft from './createMissionDraft'
import {
  emptyCreateMissionDraft,
  readCreateMissionDraft,
  saveCreateMissionDraft,
} from './createMissionDraft'

const scopeA: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

const createdMission: Mission = {
  id: 99,
  instructions: 'Revisar árvores binárias',
  completion_criterion: 'Implementar travessia em ordem',
  difficulty: 3,
  estimated_minutes: 45,
  mission_type: 'avulsa',
  day: null,
  deadline: '2030-01-10T15:00:00Z',
  state: 'pendente',
  availability: 'disponivel',
  started_at: null,
  completed_at: null,
  xp: 100,
  actual_duration_minutes: null,
  verification: null,
  evidence: null,
  evaluation: null,
  reschedules: [],
}

let db: LocalDatabase

beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = await openLocalDatabase()
  await db.activateSession(scopeA)
  setSessionContext({ scope: scopeA, csrfToken: 'csrf-create' })
})

afterEach(() => {
  db.close()
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function futureDeadlineInput(): string {
  const future = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000)
  return `${future.getUTCFullYear()}-${String(future.getUTCMonth() + 1).padStart(2, '0')}-${String(future.getUTCDate()).padStart(2, '0')}T12:00`
}

describe('CreateMissionForm', () => {
  it('abre inline, aplica presets Tiimo, valida limites e envia com Idempotency-Key limpando rascunho no sucesso', async () => {
    const fetchMock = routeFetch({
      'POST /api/missions': () => Response.json(createdMission, { status: 201 }),
    })
    const onCreated = vi.fn()
    const view = renderWithI18n(<CreateMissionForm scope={scopeA} onCreated={onCreated} />)

    fireEvent.click(screen.getByTestId('create-mission-toggle'))
    expect(screen.getByTestId('create-mission-form')).toBeVisible()
    expect((await axe.run(view.container)).violations).toEqual([])

    // Submeter vazio exibe erros por campo sem chamar a API
    fireEvent.submit(screen.getByTestId('create-mission-form'))
    expect(screen.getAllByText('Preencha este campo.')).toHaveLength(2)
    expect(screen.getByText('Informe a data e a hora do prazo.')).toBeVisible()
    expect(requestsTo(fetchMock, 'POST /api/missions')).toHaveLength(0)

    // Preenche e seleciona preset 45m + dificuldade 3
    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: 'Revisar árvores binárias' },
    })
    fireEvent.change(screen.getByTestId('create-mission-criterion'), {
      target: { value: 'Implementar travessia em ordem' },
    })
    fireEvent.click(screen.getByTestId('create-mission-preset-45'))
    expect(screen.getByTestId('create-mission-minutes')).toHaveValue(45)
    fireEvent.click(screen.getByTestId('create-mission-difficulty-3'))
    fireEvent.change(screen.getByTestId('create-mission-deadline'), {
      target: { value: futureDeadlineInput() },
    })

    // Rascunho foi persistido no IndexedDB para accountId:epoch
    await waitFor(async () => {
      const saved = await readCreateMissionDraft(scopeA)
      expect(saved?.payload.instructions).toBe('Revisar árvores binárias')
      expect(saved?.payload.estimatedMinutes).toBe('45')
    })

    await act(async () => {
      fireEvent.submit(screen.getByTestId('create-mission-form'))
    })

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith(createdMission)
    })
    const calls = requestsTo(fetchMock, 'POST /api/missions')
    expect(calls).toHaveLength(1)
    expect(new Headers(calls[0].headers).get('Idempotency-Key')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    )
    expect(jsonBody(calls[0])).toMatchObject({
      instructions: 'Revisar árvores binárias',
      completion_criterion: 'Implementar travessia em ordem',
      difficulty: 3,
      estimated_minutes: 45,
    })
    expect(screen.getByTestId('create-mission-status')).toHaveTextContent(
      'Missão criada e adicionada ao quadro.',
    )
    // Rascunho foi limpo no IndexedDB após criação
    await waitFor(async () => {
      expect(await readCreateMissionDraft(scopeA)).toBeNull()
    })
  })

  it('restaura rascunho salvo de accountId:epoch e permite descartar', async () => {
    await saveCreateMissionDraft(
      scopeA,
      {
        instructions: 'Rascunho salvo',
        completionCriterion: 'Critério salvo',
        difficulty: 4,
        estimatedMinutes: '30',
        deadlineCivil: futureDeadlineInput(),
      },
      null,
    )

    renderWithI18n(<CreateMissionForm scope={scopeA} onCreated={vi.fn()} />)

    // Abre automaticamente ao encontrar rascunho salvo
    await waitFor(() => {
      expect(screen.getByTestId('create-mission-instructions')).toHaveValue('Rascunho salvo')
    })
    expect(screen.getByTestId('create-mission-minutes')).toHaveValue(30)

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-mission-discard'))
    })
    expect(screen.getByTestId('create-mission-instructions')).toHaveValue('')
    await waitFor(async () => {
      expect(await readCreateMissionDraft(scopeA)).toBeNull()
    })
  })

  describe.each([
    ['create-mission-instructions', 'create-mission-criterion'],
    ['create-mission-criterion', 'create-mission-instructions'],
  ])('limite de 500 caracteres em %s', (longField, otherField) => {
    it('avisa ao colar, não envia, foca o campo e libera ao encurtar', async () => {
      const fetchMock = routeFetch({
        'POST /api/missions': () => Response.json(createdMission, { status: 201 }),
      })
      const onCreated = vi.fn()
      const view = renderWithI18n(<CreateMissionForm defaultOpen onCreated={onCreated} />)
      const field = screen.getByTestId(longField)
      const pasted = 'a'.repeat(501)

      fireEvent.change(screen.getByTestId(otherField), { target: { value: 'Outro campo' } })
      fireEvent.change(screen.getByTestId('create-mission-deadline'), {
        target: { value: futureDeadlineInput() },
      })
      fireEvent.change(field, { target: { value: pasted } })

      expect(field).toHaveValue(pasted)
      expect(field).toBeInvalid()
      expect(field).toHaveAccessibleDescription(/Passou 1 caractere do limite de 500\.$/)
      expect((await axe.run(view.container)).violations).toEqual([])

      fireEvent.submit(screen.getByTestId('create-mission-form'))
      expect(field).toHaveFocus()
      expect(requestsTo(fetchMock, 'POST /api/missions')).toHaveLength(0)

      fireEvent.change(field, { target: { value: 'a'.repeat(500) } })
      expect(field).toBeValid()
      expect(screen.queryByText('Passou 1 caractere do limite de 500.')).not.toBeInTheDocument()
      fireEvent.submit(screen.getByTestId('create-mission-form'))
      await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
      expect(requestsTo(fetchMock, 'POST /api/missions')).toHaveLength(1)
    })
  })

  it.each([
    ['instructions', 'O que você vai estudar: Use até 500 caracteres.'],
    ['criterion', 'Critério de conclusão: Use até 500 caracteres.'],
  ])('anuncia o limite de %s uma vez por aparição, e não a cada tecla', (name, message) => {
    renderWithI18n(<CreateMissionForm defaultOpen onCreated={vi.fn()} />)
    const field = screen.getByTestId(`create-mission-${name}`)
    const region = within(screen.getByTestId(`create-mission-${name}-limit`)).getByRole('status')
    const type = (length: number) =>
      fireEvent.change(field, { target: { value: 'a'.repeat(length) } })
    const observer = new MutationObserver(() => undefined)
    observer.observe(region, { childList: true, characterData: true, subtree: true })

    type(500)
    expect(region).toHaveTextContent(/^$/)
    expect(observer.takeRecords()).toHaveLength(0)

    type(501)
    expect(region).toHaveTextContent(message)
    expect(observer.takeRecords()).not.toHaveLength(0)
    type(502)
    type(503)
    expect(observer.takeRecords()).toHaveLength(0)

    type(500)
    expect(region).toHaveTextContent(/^$/)
    observer.takeRecords()
    type(501)
    expect(region).toHaveTextContent(message)
    expect(observer.takeRecords()).not.toHaveLength(0)
    observer.disconnect()
  })

  it('a região do limite existe com o formulário fechado e só fala com ele aberto', () => {
    renderWithI18n(<CreateMissionForm onCreated={vi.fn()} />)
    const region = within(screen.getByTestId('create-mission-instructions-limit')).getByRole(
      'status',
    )
    expect(region).toHaveTextContent(/^$/)

    const toggle = screen.getByTestId('create-mission-toggle')
    fireEvent.click(toggle)
    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: 'a'.repeat(501) },
    })
    expect(region).toHaveTextContent('Use até 500 caracteres.')
    fireEvent.click(toggle)
    expect(region).toHaveTextContent(/^$/)
    fireEvent.click(toggle)
    expect(region).toHaveTextContent('Use até 500 caracteres.')
  })

  it('a cada envio recusado o foco vai ao primeiro campo com erro', () => {
    renderWithI18n(<CreateMissionForm defaultOpen onCreated={vi.fn()} />)
    const form = screen.getByTestId('create-mission-form')

    fireEvent.submit(form)
    expect(screen.getByTestId('create-mission-instructions')).toHaveFocus()

    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: 'Tarefa' },
    })
    fireEvent.change(screen.getByTestId('create-mission-criterion'), {
      target: { value: 'Critério' },
    })
    fireEvent.submit(form)
    expect(screen.getByTestId('create-mission-deadline')).toHaveFocus()
  })

  it.each([
    [
      'pt-BR' as const,
      'Descreva a tarefa com clareza, em até 500 caracteres.',
      'Como você saberá que concluiu, em até 500 caracteres.',
      'Passou 1 caractere do limite de 500.',
      'Passaram 12 caracteres do limite de 500.',
    ],
    [
      'en' as const,
      'Describe the task clearly, in up to 500 characters.',
      "How you'll know it's done, in up to 500 characters.",
      '1 character over the 500 limit.',
      '12 characters over the 500 limit.',
    ],
  ])('diz o limite na ajuda e no erro (%s)', (locale, instructions, criterion, one, other) => {
    renderWithI18n(<CreateMissionForm defaultOpen onCreated={vi.fn()} />, { locale })
    expect(screen.getByText(instructions)).toBeVisible()
    expect(screen.getByText(criterion)).toBeVisible()
    expect(screen.queryByText(one)).not.toBeInTheDocument()

    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: 'a'.repeat(501) },
    })
    expect(screen.getByText(one)).toBeVisible()
    // Emojis e espacos em volta: conta o texto aparado, em pontos de codigo.
    fireEvent.change(screen.getByTestId('create-mission-criterion'), {
      target: { value: `  ${'😀'.repeat(512)} ` },
    })
    expect(screen.getByText(other)).toBeVisible()
  })

  it('rascunho salvo com 600 caracteres reabre inteiro, editável e com erro', async () => {
    const long = 'a'.repeat(600)
    await saveCreateMissionDraft(scopeA, { ...emptyCreateMissionDraft(), instructions: long }, null)
    renderWithI18n(<CreateMissionForm scope={scopeA} onCreated={vi.fn()} />)

    const field = await screen.findByTestId('create-mission-instructions')
    expect(field).toHaveValue(long)
    expect(field).toBeEnabled()
    expect(field).toHaveAccessibleDescription(/Passaram 100 caracteres do limite de 500\.$/)
    // Os campos que a pessoa ainda nao tentou enviar seguem sem cobranca.
    expect(screen.queryByText('Preencha este campo.')).not.toBeInTheDocument()

    fireEvent.change(field, { target: { value: 'Texto curto' } })
    expect(field).toBeValid()
    await waitFor(async () => {
      expect((await readCreateMissionDraft(scopeA))?.payload.instructions).toBe('Texto curto')
    })
  })

  it('retém a mesma Idempotency-Key em falha repetível e gera nova se o usuário editar ou 409', async () => {
    let mode: 'network' | 'reused' | 'ok' = 'network'
    const fetchMock = routeFetch({
      'POST /api/missions': () => {
        if (mode === 'network') return Promise.reject(new TypeError('offline'))
        if (mode === 'reused') {
          return Response.json(
            { code: 'chave_de_idempotencia_reutilizada', detail: 'reused' },
            { status: 409 },
          )
        }
        return Response.json(createdMission, { status: 201 })
      },
    })
    const onCreated = vi.fn()
    renderWithI18n(<CreateMissionForm defaultOpen onCreated={onCreated} />)

    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: 'Tarefa A' },
    })
    fireEvent.change(screen.getByTestId('create-mission-criterion'), {
      target: { value: 'Critério A' },
    })
    fireEvent.change(screen.getByTestId('create-mission-deadline'), {
      target: { value: futureDeadlineInput() },
    })

    await act(async () => {
      fireEvent.submit(screen.getByTestId('create-mission-form'))
    })
    expect(await screen.findByTestId('create-mission-error')).toHaveTextContent(
      /Sem conexão com o servidor/,
    )

    // Retry sem editar mantém exatamente a mesma Idempotency-Key
    mode = 'reused'
    await act(async () => {
      fireEvent.submit(screen.getByTestId('create-mission-form'))
    })
    const callsAfterRetry = requestsTo(fetchMock, 'POST /api/missions')
    expect(callsAfterRetry).toHaveLength(2)
    const firstKey = new Headers(callsAfterRetry[0].headers).get('Idempotency-Key')
    const secondKey = new Headers(callsAfterRetry[1].headers).get('Idempotency-Key')
    expect(firstKey).toBe(secondKey)
    expect(await screen.findByTestId('create-mission-error')).toHaveTextContent(
      /chave desta tentativa/,
    )

    // Próximo envio após 409 gera nova chave e conclui
    mode = 'ok'
    await act(async () => {
      fireEvent.submit(screen.getByTestId('create-mission-form'))
    })
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    const callsAfterSuccess = requestsTo(fetchMock, 'POST /api/missions')
    expect(new Headers(callsAfterSuccess[2].headers).get('Idempotency-Key')).not.toBe(firstKey)
  })

  it('cobre erros de validação de minutos/prazo, erros HTTP 422/500, loading, frozen e falha de IndexedDB', async () => {
    let resolvePost!: (res: Response) => void
    let postBehavior:
      'pending' | 'estimate422' | 'deadline422' | 'limit422' | 'generic422' | 'server500' =
      'pending'
    const fetchMock = routeFetch({
      'POST /api/missions': () => {
        if (postBehavior === 'pending') {
          return new Promise<Response>((resolve) => {
            resolvePost = resolve
          })
        }
        if (postBehavior === 'estimate422') {
          return Response.json(
            { code: 'estimativa_fora_do_limite', detail: 'bad' },
            { status: 422 },
          )
        }
        if (postBehavior === 'deadline422') {
          return Response.json({ code: 'prazo_fora_do_limite', detail: 'bad' }, { status: 422 })
        }
        if (postBehavior === 'limit422') {
          return Response.json({ code: 'limite_de_missoes', detail: 'bad' }, { status: 422 })
        }
        if (postBehavior === 'generic422') {
          return Response.json({ detail: 'bad' }, { status: 422 })
        }
        return Response.json({ detail: 'err' }, { status: 500 })
      },
    })

    const snap: ActivitySnapshot = { revision: 0, busy: false, frozen: false }
    const activity: ActivityPort = {
      getSnapshot: () => snap,
      subscribe: () => () => undefined,
      tryStart: () => () => undefined,
      tryFreeze: () => null,
    }

    renderWithI18n(<CreateMissionForm defaultOpen activity={activity} onCreated={vi.fn()} />, {
      locale: 'en',
    })

    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: 'Study physics' },
    })
    fireEvent.change(screen.getByTestId('create-mission-criterion'), {
      target: { value: 'Solve 10 problems' },
    })
    fireEvent.change(screen.getByTestId('create-mission-minutes'), {
      target: { value: '1441' },
    })
    fireEvent.change(screen.getByTestId('create-mission-deadline'), {
      target: { value: '2020-01-01T10:00' },
    })
    fireEvent.submit(screen.getByTestId('create-mission-form'))
    expect(screen.getByText(/between 1 and 1440 minutes/i)).toBeVisible()
    expect(screen.getByText(/must be in the future/i)).toBeVisible()

    // Corrige campos e entra em loading
    fireEvent.change(screen.getByTestId('create-mission-minutes'), { target: { value: '60' } })
    fireEvent.change(screen.getByTestId('create-mission-deadline'), {
      target: { value: futureDeadlineInput() },
    })
    fireEvent.submit(screen.getByTestId('create-mission-form'))
    expect(screen.getByTestId('create-mission-submit')).toHaveAttribute('aria-busy', 'true')
    // Segundo submit enquanto envia é ignorado
    fireEvent.submit(screen.getByTestId('create-mission-form'))
    expect(requestsTo(fetchMock, 'POST /api/missions')).toHaveLength(1)

    await act(async () => {
      resolvePost(Response.json({ code: 'estimativa_fora_do_limite' }, { status: 422 }))
    })
    expect(await screen.findByTestId('create-mission-error')).toHaveTextContent(/1 and 1440/)

    postBehavior = 'deadline422'
    await act(async () => {
      fireEvent.submit(screen.getByTestId('create-mission-form'))
    })
    expect(await screen.findByTestId('create-mission-error')).toHaveTextContent(/365 days/)

    postBehavior = 'limit422'
    await act(async () => {
      fireEvent.submit(screen.getByTestId('create-mission-form'))
    })
    expect(await screen.findByTestId('create-mission-error')).toHaveTextContent(/50 open/)
    expect(screen.getByTestId('create-mission-instructions')).toHaveValue('Study physics')

    postBehavior = 'generic422'
    await act(async () => {
      fireEvent.submit(screen.getByTestId('create-mission-form'))
    })
    expect(await screen.findByTestId('create-mission-error')).toHaveTextContent(/not accepted/)

    postBehavior = 'server500'
    await act(async () => {
      fireEvent.submit(screen.getByTestId('create-mission-form'))
    })
    expect(await screen.findByTestId('create-mission-error')).toHaveTextContent(/Retrying is safe/)

    // Botão de fechar funciona
    fireEvent.click(screen.getByTestId('create-mission-toggle'))
    expect(screen.queryByTestId('create-mission-form')).not.toBeInTheDocument()
  })

  it('trata falha ao ler ou gravar rascunho em IndexedDB e modo frozen', async () => {
    const frozenSnap: ActivitySnapshot = { revision: 0, busy: false, frozen: true }
    const frozenActivity: ActivityPort = {
      getSnapshot: () => frozenSnap,
      subscribe: () => () => undefined,
      tryStart: () => null,
      tryFreeze: () => null,
    }
    const invalidScope: SessionScope = { ...scopeA, epoch: 999 }
    const frozenView = renderWithI18n(
      <CreateMissionForm scope={invalidScope} activity={frozenActivity} onCreated={vi.fn()} />,
    )
    expect(await screen.findByTestId('create-mission-draft-error')).toBeVisible()
    fireEvent.click(screen.getByTestId('create-mission-toggle'))
    expect(screen.getByTestId('create-mission-submit')).toBeDisabled()
    frozenView.unmount()

    // Validação extra: invalidChars, nonexistentTime, deadlineTooFar e erro de timeout/save
    let rejectPost!: (err: unknown) => void
    let resolvePost!: (res: Response) => void
    let postStep = 0
    routeFetch({
      'POST /api/missions': () => {
        postStep++
        if (postStep === 1) {
          return new Promise<Response>((resolve) => {
            resolvePost = resolve
          })
        }
        return new Promise<Response>((_, reject) => {
          rejectPost = reject
        })
      },
    })

    const v2 = renderWithI18n(<CreateMissionForm scope={scopeA} defaultOpen onCreated={vi.fn()} />)
    await waitFor(() =>
      expect(screen.queryByTestId('create-mission-draft-loading')).not.toBeInTheDocument(),
    )

    // Digita e apaga antes de revision existir -> empty com revisionRef null
    const saveSpy = vi.spyOn(createMissionDraft, 'saveCreateMissionDraft')
    saveSpy.mockRejectedValueOnce(new Error('idb write fail'))
    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: 'abc' },
    })
    expect(await screen.findByTestId('create-mission-draft-error')).toBeVisible()
    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: '' },
    })
    saveSpy.mockRestore()

    // Validação invalidChars + nonexistentTime + deadlineTooFar
    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: 'bad\u0000text' },
    })
    fireEvent.change(screen.getByTestId('create-mission-criterion'), {
      target: { value: 'Crit' },
    })
    const tooFar = new Date(Date.now() + 400 * 24 * 60 * 60 * 1000)
    const tooFarCivil = `${tooFar.getUTCFullYear()}-${String(tooFar.getUTCMonth() + 1).padStart(2, '0')}-${String(tooFar.getUTCDate()).padStart(2, '0')}T12:00`
    fireEvent.change(screen.getByTestId('create-mission-deadline'), {
      target: { value: tooFarCivil },
    })
    fireEvent.submit(screen.getByTestId('create-mission-form'))
    expect(screen.getByText(/caracteres inválidos/i)).toBeVisible()
    expect(screen.getAllByText(/365 dias/).length).toBeGreaterThanOrEqual(2)

    fireEvent.change(screen.getByTestId('create-mission-deadline'), {
      target: { value: '2018-11-04T00:30' },
    })
    fireEvent.submit(screen.getByTestId('create-mission-form'))
    expect(screen.getByText(/não existe no horário de Brasília/i)).toBeVisible()

    // Corrige campos e aciona timeout (ApiTimeoutError) e erro não-ApiError
    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: 'Revisar grafos' },
    })
    fireEvent.change(screen.getByTestId('create-mission-deadline'), {
      target: { value: futureDeadlineInput() },
    })
    await waitFor(() => expect(screen.getByTestId('create-mission-draft-saved')).toBeVisible())
    vi.spyOn(missionsApi, 'createMission').mockRejectedValueOnce(new ApiTimeoutError())
    await act(async () => {
      fireEvent.submit(screen.getByTestId('create-mission-form'))
    })
    expect(await screen.findByTestId('create-mission-error')).toHaveTextContent(
      /Não foi possível confirmar se a missão foi criada/i,
    )

    vi.spyOn(missionsApi, 'createMission').mockRejectedValueOnce(new Error('non-api-create'))
    await act(async () => {
      fireEvent.submit(screen.getByTestId('create-mission-form'))
    })
    expect(await screen.findByTestId('create-mission-error')).toHaveTextContent(
      /Não foi possível confirmar se a missão foi criada/i,
    )

    // Unmount após sucesso de POST (antes e depois de writeChain)
    fireEvent.submit(screen.getByTestId('create-mission-form'))
    v2.unmount()
    await act(async () => {
      resolvePost(Response.json(createdMission, { status: 201 }))
    })

    // Unmount após sucesso de POST, durante discardCreateMissionDraft
    let resolveDiscard!: () => void
    const discardSpy = vi
      .spyOn(createMissionDraft, 'discardCreateMissionDraft')
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveDiscard = resolve
          }),
      )
    let resolvePost2!: (res: Response) => void
    routeFetch({
      'POST /api/missions': () =>
        new Promise<Response>((resolve) => {
          resolvePost2 = resolve
        }),
    })
    const v3 = renderWithI18n(<CreateMissionForm scope={scopeA} defaultOpen onCreated={vi.fn()} />)
    await waitFor(() =>
      expect(screen.queryByTestId('create-mission-draft-loading')).not.toBeInTheDocument(),
    )
    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: 'Revisar grafos' },
    })
    fireEvent.change(screen.getByTestId('create-mission-criterion'), {
      target: { value: 'Crit' },
    })
    fireEvent.change(screen.getByTestId('create-mission-deadline'), {
      target: { value: futureDeadlineInput() },
    })
    await waitFor(() => expect(screen.getByTestId('create-mission-draft-saved')).toBeVisible())
    fireEvent.submit(screen.getByTestId('create-mission-form'))
    await act(async () => {
      resolvePost2(Response.json(createdMission, { status: 201 }))
    })
    await waitFor(() => expect(discardSpy).toHaveBeenCalledTimes(1))
    v3.unmount()
    await act(async () => {
      resolveDiscard()
      await Promise.resolve()
    })
    discardSpy.mockRestore()

    // Unmount durante rejeição do POST e durante read/save de rascunho
    let resolveRead!: (v: Awaited<ReturnType<typeof readCreateMissionDraft>>) => void
    let rejectRead!: (err: unknown) => void
    const readSpy = vi.spyOn(createMissionDraft, 'readCreateMissionDraft')
    readSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve
        }),
    )
    const v4 = renderWithI18n(<CreateMissionForm scope={scopeA} onCreated={vi.fn()} />)
    v4.unmount()
    await act(async () => {
      resolveRead(null)
    })

    readSpy.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectRead = reject
        }),
    )
    const v5 = renderWithI18n(<CreateMissionForm scope={scopeA} onCreated={vi.fn()} />)
    v5.unmount()
    await act(async () => {
      rejectRead(new Error('abort'))
    })
    readSpy.mockRestore()

    let rejectSave!: (err: unknown) => void
    const saveSpy2 = vi.spyOn(createMissionDraft, 'saveCreateMissionDraft').mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectSave = reject
        }),
    )
    routeFetch({
      'POST /api/missions': () =>
        new Promise<Response>((_, reject) => {
          rejectPost = reject
        }),
    })
    const v6 = renderWithI18n(<CreateMissionForm scope={scopeA} defaultOpen onCreated={vi.fn()} />)
    await waitFor(() =>
      expect(screen.queryByTestId('create-mission-draft-loading')).not.toBeInTheDocument(),
    )
    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: 'Revisar grafos v6' },
    })
    await waitFor(() => expect(saveSpy2).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByTestId('create-mission-criterion'), {
      target: { value: 'Crit' },
    })
    fireEvent.change(screen.getByTestId('create-mission-deadline'), {
      target: { value: futureDeadlineInput() },
    })
    fireEvent.submit(screen.getByTestId('create-mission-form'))
    v6.unmount()
    await act(async () => {
      rejectPost(new TypeError('offline'))
      rejectSave(new Error('save after unmount'))
      await Promise.resolve()
    })
    saveSpy2.mockRestore()

    // Envelope vazio salvo não abre formulário automaticamente + unmount antes de empty com revisionRef null
    const freshScope: SessionScope = { ...scopeA, epoch: 2 }
    await db.activateSession(freshScope)
    await saveCreateMissionDraft(freshScope, emptyCreateMissionDraft(), null)
    const v7 = renderWithI18n(<CreateMissionForm scope={freshScope} onCreated={vi.fn()} />)
    await waitFor(() =>
      expect(screen.queryByTestId('create-mission-draft-loading')).not.toBeInTheDocument(),
    )
    expect(screen.queryByTestId('create-mission-form')).not.toBeInTheDocument()
    v7.unmount()

    const unmountedEmptyScope: SessionScope = { ...scopeA, epoch: 3 }
    await db.activateSession(unmountedEmptyScope)
    let rejectSave3!: (err: unknown) => void
    const saveSpy3 = vi.spyOn(createMissionDraft, 'saveCreateMissionDraft').mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectSave3 = reject
        }),
    )
    const v8 = renderWithI18n(
      <CreateMissionForm scope={unmountedEmptyScope} defaultOpen onCreated={vi.fn()} />,
    )
    await waitFor(() =>
      expect(screen.queryByTestId('create-mission-draft-loading')).not.toBeInTheDocument(),
    )
    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: 'temp' },
    })
    await waitFor(() => expect(saveSpy3).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByTestId('create-mission-instructions'), {
      target: { value: '' },
    })
    v8.unmount()
    await act(async () => {
      rejectSave3(new Error('late save fail'))
      await Promise.resolve()
    })
    saveSpy3.mockRestore()
  })
})
