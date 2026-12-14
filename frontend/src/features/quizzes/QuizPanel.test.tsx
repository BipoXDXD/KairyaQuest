import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import { audioSrc } from '../../shared/audio/audioSrc'
import { useAudio } from '../../shared/audio/useAudio'
import { fakeAudio, memoryStorage } from '../../test/audioDoubles'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import {
  ANSWERING,
  COMPLETED,
  COMPLETION,
  GRADING,
  OPTIONS,
  QUIZ_SCOPE,
  REQUEUE,
  quizError,
} from '../../test/quizServer'
import { renderPanel, renderQuiz, settle } from '../../test/renderQuiz'
import { QuizPanel } from './QuizPanel'
import type { QuizMoment, QuizOptions } from './types'

const LIST = 'GET /api/quizzes/options'
const FREE: QuizOptions = { ...OPTIONS, open: null }
const withCards = (available_cards: number, has_deck = true): QuizOptions => ({
  ...FREE,
  latest: null,
  subjects: [{ id: 3, title: 'Banco de dados', available_cards, has_deck }],
})
const options = (value: QuizOptions) => ({ [LIST]: () => Response.json(value) })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))
const sizes = () => screen.getAllByRole('radio').map((radio) => radio.parentElement?.textContent)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime('2026-12-12T14:02:30Z')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setSessionContext({ scope: null, csrfToken: null })
})

describe('montar', () => {
  it('carregando diz que está carregando', async () => {
    await renderPanel({ routes: { [LIST]: () => new Promise(() => undefined) } })
    expect(screen.getByText('Carregando o simulado…')).toHaveAttribute('role', 'status')
  })

  it('erro de carga tem "Tentar de novo", e o foco vai ao título', async () => {
    await renderPanel({
      routes: { [LIST]: (_i, call) => (call === 1 ? quizError(500) : Response.json(FREE)) },
    })
    expect(screen.getByRole('alert')).toHaveTextContent('O servidor não conseguiu')
    click('Tentar de novo')
    await settle()
    expect(screen.getByRole('heading', { name: 'Simulado' })).toHaveFocus()
  })

  it('ao abrir, não rouba o foco', async () => {
    await renderPanel({ routes: options(FREE) })
    expect(document.body).toHaveFocus()
  })

  it('nenhuma matéria: leva a Matérias', async () => {
    const { props } = await renderPanel({ routes: options({ ...FREE, subjects: [] }) })
    expect(screen.getByText('Crie uma matéria primeiro')).toBeVisible()
    click('Ir para Matérias')
    expect(props.onOpenSubjects).toHaveBeenCalledOnce()
  })

  it('matéria sem baralho: leva a Matérias e mostra 0 cartões no plural', async () => {
    const { props } = await renderPanel({ routes: options(withCards(0, false)) })
    expect(screen.getByText('0 cartões')).toBeVisible()
    expect(screen.getByText('Esta matéria ainda não tem baralho')).toBeVisible()
    click('Ir para Matérias')
    expect(props.onOpenSubjects).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: 'Começar simulado' })).toBeNull()
  })

  it('0 cartões em inglês usa plural', async () => {
    await renderPanel({ locale: 'en', routes: options(withCards(0, false)) })
    expect(screen.getByText('0 cards')).toBeVisible()
  })

  it.each([
    [3, 'Faltam 2 cartões para um simulado'],
    [4, 'Falta 1 cartão para um simulado'],
  ])('%i cartões: diz quantos faltam e leva a criar', async (cards, title) => {
    const { props } = await renderPanel({ routes: options(withCards(cards)) })
    expect(screen.getByText(title)).toBeVisible()
    click('Criar cartões')
    expect(props.onCreateCards).toHaveBeenCalledOnce()
  })

  it('7 cartões: uma opção só', async () => {
    await renderPanel({ routes: options(withCards(7)) })
    expect(sizes()).toEqual(['Todos os 7'])
    expect(screen.getByText('7 cartões')).toBeVisible()
    expect(screen.getByRole('checkbox', { name: 'Com tempo: 7 minutos' })).not.toBeChecked()
  })

  it('24 cartões: começa com o tamanho e o tempo escolhidos', async () => {
    const { fetchMock } = await renderPanel({
      routes: { ...options(withCards(24)), 'POST /api/quizzes': () => Response.json(ANSWERING) },
    })
    expect(sizes()).toEqual(['10', '20', 'Todos os 24'])
    expect(screen.getByRole('radio', { name: '10' })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: 'Todos os 24' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Com tempo: 24 minutos' }))
    click('Começar simulado')
    expect(button('Começar simulado')).toHaveAttribute('aria-busy', 'true')
    await settle()
    expect(requestsTo(fetchMock, 'POST /api/quizzes').map(jsonBody)).toEqual([
      expect.objectContaining({ subject_id: 3, question_count: 30, timed: true }),
    ])
    expect(screen.getByRole('heading', { name: 'Pergunta 3 de 5' })).toHaveFocus()
  })

  it('a matéria pedida vem escolhida, e trocar ajusta os tamanhos', async () => {
    const subjects = [
      { id: 3, title: 'Banco de dados', available_cards: 30, has_deck: true },
      { id: 9, title: 'Redes', available_cards: 6, has_deck: true },
    ]
    await renderPanel({
      routes: options({ ...FREE, subjects }),
      props: { initialSubjectId: 9 },
    })
    const subject = screen.getByRole('combobox', { name: 'Matéria' })
    expect(subject).toHaveDisplayValue('Redes')
    expect(sizes()).toEqual(['Todos os 6'])
    fireEvent.change(subject, { target: { value: '3' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Todos os 30' }))
    fireEvent.change(subject, { target: { value: '9' } })
    expect(screen.getByRole('radio', { name: 'Todos os 6' })).toBeChecked()
  })

  it('matéria pedida que não existe mais: escolhe a primeira com cartões', async () => {
    const subjects = [...FREE.subjects].reverse()
    await renderPanel({
      routes: options({ ...FREE, subjects }),
      props: { initialSubjectId: 99 },
    })
    expect(screen.getByRole('combobox')).toHaveDisplayValue('Banco de dados')
  })

  it('"Último" abre as respostas', async () => {
    await renderPanel({
      routes: { ...options(FREE), 'GET /api/quizzes/7': () => Response.json(COMPLETED) },
    })
    expect(screen.getByText('Último simulado: Banco de dados.')).toBeVisible()
    click('Ver respostas do último')
    await settle()
    expect(screen.getByRole('heading', { name: 'Simulado concluído' })).toHaveFocus()
  })
})

describe('simulado aberto', () => {
  it('mostra o que está aberto, com a hora de Brasília, no lugar de começar outro', async () => {
    await renderPanel()
    expect(screen.getByText('Banco de dados, 10 perguntas.')).toBeVisible()
    expect(screen.getByText(/12\/12\/2026.*11:20/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Começar simulado' })).toBeNull()
  })

  it('na correção e sem tempo, diz que falta corrigir', async () => {
    const open = { ...OPTIONS.open!, state: 'grading' as const, deadline_at: null }
    await renderPanel({ routes: options({ ...OPTIONS, open }) })
    expect(screen.getByText('Falta corrigir.')).toBeVisible()
    expect(screen.queryByText(/O tempo acaba/)).toBeNull()
  })

  it('descartar pede confirmação e leva o foco ao título', async () => {
    const { fetchMock } = await renderPanel({
      routes: {
        [LIST]: (_i, call) => Response.json(call === 1 ? OPTIONS : FREE),
        'POST /api/quizzes/8/discard': () => Response.json({ id: 8, state: 'abandoned' }),
      },
    })
    click('Descartar simulado')
    click('Cancelar')
    expect(requestsTo(fetchMock, 'POST /api/quizzes/8/discard')).toEqual([])
    click('Descartar simulado')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Descartar' }))
    await settle()
    expect(button('Começar simulado')).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Simulado' })).toHaveFocus()
  })
})

describe('sem poder agir', () => {
  it.each([
    [{ isOffline: true }, 'O simulado precisa de internet.'],
    [{ readOnly: true }, 'Esta sessão está só para leitura agora.'],
  ])('%j: o botão fica alcançável e diz o motivo', async (blocked, reason) => {
    const { update, fetchMock } = await renderPanel({ routes: options(FREE) })
    update(blocked)
    const start = button('Começar simulado')
    expect(start).toHaveAttribute('aria-disabled', 'true')
    expect(start).toBeEnabled()
    expect(start).toHaveAccessibleDescription(reason)
    fireEvent.click(start)
    await settle()
    expect(requestsTo(fetchMock, 'POST /api/quizzes')).toEqual([])
  })

  it('aberto já sem internet, explica e mantém o botão alcançável', async () => {
    await renderPanel({ props: { isOffline: true } })
    expect(button('Começar simulado')).toHaveAccessibleDescription(
      'O simulado precisa de internet.',
    )
    fireEvent.click(button('Começar simulado'))
  })
})

describe('avisos e sons', () => {
  const CLOSE = 'POST /api/quizzes/7/close'
  const COMPLETE = 'POST /api/quizzes/7/complete'
  const ALL_MARKED = {
    ...GRADING,
    items: GRADING.items.map((item) => ({ ...item, mark: 'correct' as const })),
  }

  it('fim do tempo: avisa, toca o sino e abre a correção com o foco no título', async () => {
    const { played } = await renderQuiz(ANSWERING, {
      sfx: true,
      routes: { [CLOSE]: () => Response.json(GRADING) },
    })
    await settle(150_000)
    expect(screen.getByText('O tempo acabou. Suas respostas foram salvas.')).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Corrigir: 2 de 5 marcadas' })).toHaveFocus()
    expect(played).toEqual(['focus_chime'])
  })

  it('enquanto a entrega não chega, diz que está enviando', async () => {
    await renderQuiz(ANSWERING, { routes: { [CLOSE]: () => new Promise(() => undefined) } })
    await settle(150_000)
    expect(screen.getByText('O tempo acabou. Enviando suas respostas…')).toBeVisible()
    expect(screen.getByRole('textbox')).toHaveAttribute('readonly')
  })

  it('último trecho perdido: diz isso', async () => {
    await renderQuiz(ANSWERING, {
      routes: {
        'PUT /api/quizzes/7/responses/3': () => quizError(409, 'quiz_not_answering'),
        [CLOSE]: () => Response.json(GRADING),
      },
    })
    await settle(149_000)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'quase' } })
    await settle(1000)
    expect(
      screen.getByText('O tempo acabou. O último trecho que você digitou não chegou a tempo.'),
    ).toBeVisible()
  })

  it('outra aba avançou: explica', async () => {
    await renderQuiz(ANSWERING, {
      routes: {
        'GET /api/quizzes/7': (_i, call) =>
          Response.json(
            call === 1 ? { ...ANSWERING, deadline_at: null } : { ...GRADING, deadline_at: null },
          ),
        [CLOSE]: () => quizError(409, 'quiz_already_completed'),
      },
    })
    click('Terminar e corrigir')
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Terminar e corrigir' }),
    )
    await settle()
    expect(screen.getByText(/avançou em outra aba/)).toBeVisible()
  })

  it('outra aba concluiu durante a correção: vai para o resultado sem erro solto', async () => {
    const ALL = {
      ...GRADING,
      items: GRADING.items.map((item) => ({ ...item, mark: 'correct' as const })),
    }
    await renderQuiz(ALL, {
      routes: {
        'GET /api/quizzes/7': (_i, call) => Response.json(call === 1 ? ALL : COMPLETED),
        [COMPLETE]: () => quizError(409, 'quiz_not_grading'),
      },
    })
    click('Concluir simulado')
    await settle()
    expect(screen.getByRole('heading', { name: 'Simulado concluído' })).toHaveFocus()
    expect(
      screen.getByText('Este simulado avançou em outra aba. Esta é a etapa atual.'),
    ).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('acordar depois do tempo vencido entrega e avisa se o último trecho não chegou', async () => {
    await renderQuiz(ANSWERING, {
      routes: {
        'PUT /api/quizzes/7/responses/3': () => quizError(409, 'quiz_not_answering'),
        [CLOSE]: () => Response.json(GRADING),
      },
    })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'último trecho' } })
    vi.setSystemTime(Date.now() + 300_000)
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await settle()
    expect(screen.getByRole('heading', { name: 'Corrigir: 2 de 5 marcadas' })).toHaveFocus()
    expect(
      screen.getByText('O tempo acabou. O último trecho que você digitou não chegou a tempo.'),
    ).toBeVisible()
  })

  it.each([
    ['xp_tick', COMPLETION.reward!],
    ['level_up', { ...COMPLETION.reward!, level_after: 4 }],
  ])('XP toca %s', async (sound, reward) => {
    const { played, props } = await renderQuiz(ALL_MARKED, {
      sfx: true,
      routes: { [COMPLETE]: () => Response.json({ ...COMPLETION, reward }) },
    })
    click('Concluir simulado')
    await settle()
    expect(played).toEqual([sound])
    expect(props.onReward).toHaveBeenCalledOnce()
  })

  it('com o som desligado, nada toca', async () => {
    const { played } = await renderQuiz(ANSWERING, {
      routes: {
        [CLOSE]: () => Response.json(ALL_MARKED),
        [COMPLETE]: () => Response.json(COMPLETION),
      },
    })
    await settle(150_000)
    click('Concluir simulado')
    await settle()
    expect(screen.getByRole('heading', { name: 'Simulado concluído' })).toBeVisible()
    expect(played).toEqual([])
  })

  it('falha de uma ação aparece como alerta', async () => {
    await renderQuiz(ALL_MARKED, { routes: { [COMPLETE]: () => quizError(503) } })
    click('Concluir simulado')
    await settle()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'O servidor não conseguiu atender o pedido. Tente de novo em instantes.',
    )
  })
})

it('a página pode esperar o texto ser salvo', async () => {
  const { ref, fetchMock } = await renderQuiz(
    { ...ANSWERING, deadline_at: null },
    {
      routes: {
        'PUT /api/quizzes/7/responses/3': () =>
          Response.json({ position: 3, saved_at: '2026-12-12T14:03:00Z' }),
      },
    },
  )
  expect(ref.current?.hasPendingWrites()).toBe(false)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'texto' } })
  expect(ref.current?.hasPendingWrites()).toBe(true)
  await act(async () => ref.current?.flush())
  expect(requestsTo(fetchMock, 'PUT /api/quizzes/7/responses/3')).toHaveLength(1)
  expect(ref.current?.hasPendingWrites()).toBe(false)
})

describe('momentos da Kairya', () => {
  const CLOSE = 'POST /api/quizzes/7/close'
  const COMPLETE = 'POST /api/quizzes/7/complete'
  const REQUEUE_ROUTE = 'POST /api/quizzes/7/requeue'
  const UNTIMED_ANSWERING = { ...ANSWERING, deadline_at: null }
  const UNTIMED_GRADING = { ...GRADING, deadline_at: null }
  const ALL_MARKED = {
    ...UNTIMED_GRADING,
    items: UNTIMED_GRADING.items.map((item) => ({ ...item, mark: 'correct' as const })),
  }

  it('quizStart toca 1x ao iniciar e não repete ao trocar pergunta ou digitar', async () => {
    const onMoment = vi.fn<(moment: QuizMoment) => void>()
    await renderPanel({
      props: { onMoment },
      routes: {
        ...options(FREE),
        'POST /api/quizzes': () => Response.json(UNTIMED_ANSWERING),
        'PUT /api/quizzes/7/responses/3': () =>
          Response.json({ position: 3, saved_at: '2026-12-12T14:03:00Z' }),
      },
    })
    expect(onMoment).not.toHaveBeenCalled()

    click('Começar simulado')
    await settle()
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart'])

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Resposta' } })
    click('Próxima')
    await settle()
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart'])
  })

  it('digitar na resposta interrompe a voz de quizStart uma única vez', async () => {
    setSessionContext({ scope: QUIZ_SCOPE, csrfToken: 'csrf' })
    routeFetch({
      [LIST]: () => Response.json({ ...OPTIONS, open: { ...OPTIONS.open, id: 7 } }),
      'GET /api/quizzes/7': () => Response.json(UNTIMED_ANSWERING),
      'PUT /api/quizzes/7/responses/3': () =>
        Response.json({ position: 3, saved_at: '2026-12-12T14:03:00Z' }),
    })

    const voicePlayer = fakeAudio()
    const moments: QuizMoment[] = []

    function Harness() {
      const { playVoice } = useAudio()
      return (
        <QuizPanel
          isOffline={false}
          readOnly={false}
          initialSubjectId={null}
          onBeforeRequeue={() => Promise.resolve(true)}
          onRequeued={() => Promise.resolve()}
          onReward={() => undefined}
          onCreateCards={() => undefined}
          onOpenSubjects={() => undefined}
          onMoment={(moment) => {
            moments.push(moment)
            if (moment === 'quizStart') playVoice(audioSrc('/audio/pt-BR/quiz_start_1.mp3'))
          }}
        />
      )
    }

    renderWithI18n(<Harness />, {
      audio: {
        storage: memoryStorage({
          'kairyaquest.soundInvite': '1',
          'kairyaquest.sound': JSON.stringify({ voice: true, sfx: false }),
        }),
        createElement: () => voicePlayer,
      },
    })
    await settle()

    click('Continuar')
    await settle()
    expect(moments).toEqual(['quizStart'])
    expect(voicePlayer.play).toHaveBeenCalledOnce()

    voicePlayer.pause.mockClear()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a' } })
    expect(voicePlayer.pause).toHaveBeenCalledOnce()

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ab' } })
    expect(voicePlayer.pause).toHaveBeenCalledOnce()
  })

  it('terminar manualmente dispara quizGrading 1x e não repete ao marcar questões', async () => {
    const onMoment = vi.fn<(moment: QuizMoment) => void>()
    await renderQuiz(UNTIMED_ANSWERING, {
      props: { onMoment },
      routes: {
        [CLOSE]: () => Response.json(UNTIMED_GRADING),
        'PUT /api/quizzes/7/marks': () => Response.json(ALL_MARKED),
      },
    })
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart'])

    click('Terminar e corrigir')
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Terminar e corrigir' }),
    )
    await settle()
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizGrading'])

    click('Marcar as que faltam como erradas')
    await settle()
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizGrading'])
  })

  it('fim do tempo por relógio dispara somente quizTimeUp e nunca quizGrading', async () => {
    const onMoment = vi.fn<(moment: QuizMoment) => void>()
    await renderQuiz(ANSWERING, {
      props: { onMoment },
      routes: {
        [CLOSE]: () => Response.json(GRADING),
        'PUT /api/quizzes/7/marks': () => Response.json(ALL_MARKED),
      },
    })
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart'])

    await settle(150_000)
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizTimeUp'])

    click('Marcar as que faltam como erradas')
    await settle()
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizTimeUp'])
  })

  it('fim do tempo via reread (deadlinePassed) dispara somente quizTimeUp e nunca quizGrading', async () => {
    const onMoment = vi.fn<(moment: QuizMoment) => void>()
    await renderQuiz(ANSWERING, {
      props: { onMoment },
      routes: {
        'GET /api/quizzes/7': (_i, call) => Response.json(call === 1 ? ANSWERING : GRADING),
        'PUT /api/quizzes/7/responses/3': () => quizError(409, 'quiz_not_answering'),
      },
    })
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart'])

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tarde demais' } })
    await settle(2000)
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizTimeUp'])
  })

  it('concluir (grading → completed) dispara quizDone 1x; abrir resultado antigo do setup não dispara', async () => {
    const onMoment = vi.fn<(moment: QuizMoment) => void>()
    await renderQuiz(ALL_MARKED, {
      props: { onMoment },
      routes: { [COMPLETE]: () => Response.json(COMPLETION) },
    })
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizGrading'])

    click('Concluir simulado')
    await settle()
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizGrading', 'quizDone'])

    const setupMoment = vi.fn<(moment: QuizMoment) => void>()
    await renderPanel({
      props: { onMoment: setupMoment },
      routes: {
        ...options(FREE),
        'GET /api/quizzes/7': () => Response.json(COMPLETED),
      },
    })
    click('Ver respostas do último')
    await settle()
    expect(setupMoment).not.toHaveBeenCalled()
  })

  it('trazer errados com requeued > 0 dispara quizRequeued 1x e não repete no retry local; requeued === 0 não dispara', async () => {
    const onMoment = vi.fn<(moment: QuizMoment) => void>()
    const onRequeued = vi
      .fn()
      .mockRejectedValueOnce(new Error('falha local'))
      .mockResolvedValueOnce(undefined)

    const { update } = await renderPanel({
      props: { onMoment, onRequeued },
      routes: {
        ...options(FREE),
        'GET /api/quizzes/7': () => Response.json(COMPLETED),
        [REQUEUE_ROUTE]: () => Response.json(REQUEUE),
      },
    })
    click('Ver respostas do último')
    await settle()
    expect(onMoment).not.toHaveBeenCalled()

    click('Trazer 2 errados para hoje')
    await settle()
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizRequeued'])

    click('Atualizar este aparelho')
    await settle()
    expect(onRequeued).toHaveBeenCalledTimes(2)
    update({ onMoment: (moment) => onMoment(moment) })
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizRequeued'])

    const zeroMoment = vi.fn<(moment: QuizMoment) => void>()
    await renderPanel({
      props: { onMoment: zeroMoment },
      routes: {
        ...options(FREE),
        'GET /api/quizzes/7': () => Response.json(COMPLETED),
        [REQUEUE_ROUTE]: () => Response.json({ ...REQUEUE, requeued: 0, skipped: 2, cards: [] }),
      },
    })
    click('Ver respostas do último')
    await settle()
    click('Trazer 2 errados para hoje')
    await settle()
    expect(zeroMoment).not.toHaveBeenCalled()
  })

  it('novo simulado (novo id) reinicia o controle e permite novo ciclo de momentos', async () => {
    const onMoment = vi.fn<(moment: QuizMoment) => void>()
    const SECOND_ANSWERING = { ...UNTIMED_ANSWERING, id: 8 }
    const SECOND_GRADING = { ...UNTIMED_GRADING, id: 8 }
    let listCalls = 0

    await renderPanel({
      props: { onMoment },
      routes: {
        [LIST]: () => {
          listCalls += 1
          return Response.json(FREE)
        },
        'POST /api/quizzes': (_i, call) =>
          Response.json(call === 1 ? UNTIMED_ANSWERING : SECOND_ANSWERING),
        'POST /api/quizzes/7/discard': () => Response.json({ id: 7, state: 'abandoned' }),
        'POST /api/quizzes/8/close': () => Response.json(SECOND_GRADING),
      },
    })

    click('Começar simulado')
    await settle()
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart'])

    click('Descartar simulado')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Descartar' }))
    await settle()
    expect(listCalls).toBe(2)

    click('Começar simulado')
    await settle()
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizStart'])

    click('Terminar e corrigir')
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Terminar e corrigir' }),
    )
    await settle()
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizStart', 'quizGrading'])
  })

  it('corrida expire() após finish(): não emite quizTimeUp depois de quizGrading já ter saído', async () => {
    const onMoment = vi.fn<(moment: QuizMoment) => void>()
    const pendingCloses: ((res: Response) => void)[] = []

    await renderQuiz(ANSWERING, {
      props: { onMoment },
      routes: {
        [CLOSE]: () => new Promise((resolve) => pendingCloses.push(resolve)),
      },
    })
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart'])

    await settle(149_000)
    click('Terminar e corrigir')
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Terminar e corrigir' }),
    )
    await settle()
    expect(pendingCloses).toHaveLength(1)

    // O relógio expira enquanto finish() ainda está em voo.
    await settle(1000)
    expect(pendingCloses).toHaveLength(2)

    // finish() resolve primeiro em grading → emite quizGrading.
    await act(async () => pendingCloses[0]!(Response.json(GRADING)))
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizGrading'])

    // expire() resolve depois e marca timeUp → não pode emitir quizTimeUp.
    await act(async () => pendingCloses[1]!(Response.json(GRADING)))
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizGrading'])
  })

  it('reread de answering direto para completed com deadlinePassed emite quizDone e depois quizRequeued', async () => {
    const onMoment = vi.fn<(moment: QuizMoment) => void>()
    await renderQuiz(ANSWERING, {
      props: { onMoment },
      routes: {
        'GET /api/quizzes/7': (_i, call) => Response.json(call === 1 ? ANSWERING : COMPLETED),
        'PUT /api/quizzes/7/responses/3': () => quizError(409, 'quiz_not_answering'),
        [REQUEUE_ROUTE]: () => Response.json(REQUEUE),
      },
    })
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart'])

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'outra aba concluiu' } })
    await settle(2000)
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizDone'])

    click('Trazer 2 errados para hoje')
    await settle()
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizDone', 'quizRequeued'])
  })

  it('concluir após timeUp emite quizTimeUp e depois quizDone, sem jamais emitir quizGrading', async () => {
    const onMoment = vi.fn<(moment: QuizMoment) => void>()
    await renderQuiz(ANSWERING, {
      props: { onMoment },
      routes: {
        [CLOSE]: () => Response.json(GRADING),
        'PUT /api/quizzes/7/marks': () => Response.json(ALL_MARKED),
        [COMPLETE]: () => Response.json(COMPLETION),
      },
    })
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart'])

    await settle(150_000)
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizTimeUp'])

    click('Marcar as que faltam como erradas')
    await settle()
    click('Concluir simulado')
    await settle()
    expect(onMoment.mock.calls.map(([m]) => m)).toEqual(['quizStart', 'quizTimeUp', 'quizDone'])
  })
})
