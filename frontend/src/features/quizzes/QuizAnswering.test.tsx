import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import { requestsTo } from '../../test/fetchRoutes'
import { ANSWERING, GRADING, OPTIONS, quizError } from '../../test/quizServer'
import { renderQuiz, settle } from '../../test/renderQuiz'
import type { QuizAnswering } from './types'

const UNTIMED: QuizAnswering = { ...ANSWERING, deadline_at: null }
const ANSWERED: QuizAnswering = {
  ...UNTIMED,
  items: UNTIMED.items.map((item) => ({ ...item, response: 'ok' })),
}
/** Faltam `seconds` para o fim. */
const timed = (seconds: number): QuizAnswering => ({
  ...ANSWERING,
  deadline_at: new Date(Date.parse(ANSWERING.server_now) + seconds * 1000).toISOString(),
})
const CLOSE = 'POST /api/quizzes/7/close'
const saved = () => Response.json({ position: 1, saved_at: '2026-12-12T14:03:00Z' })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))
const title = (position: number) =>
  screen.getByRole('heading', { name: `Pergunta ${String(position)} de 5` })
const write = (value: string) =>
  fireEvent.change(screen.getByRole('textbox'), { target: { value } })

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setSessionContext({ scope: null, csrfToken: null })
})

it('ao trocar de pergunta, o foco vai ao título e a resposta é a dela', async () => {
  await renderQuiz(UNTIMED)
  expect(title(3)).toHaveFocus()
  click('Anterior')
  expect(title(2)).toHaveFocus()
  expect(screen.getByRole('textbox', { name: 'Sua resposta (opcional)' })).toHaveValue(
    'Liga duas tabelas',
  )
  expect(screen.getByRole('textbox')).toHaveAccessibleDescription(
    'Para que serve uma chave estrangeira?',
  )
  click('Próxima')
  expect(title(3)).toHaveFocus()
})

it('"Anterior" some na primeira e "Próxima" some na última', async () => {
  await renderQuiz(UNTIMED)
  click('Pergunta 1, respondida')
  expect(screen.queryByRole('button', { name: 'Anterior' })).toBeNull()
  click('Pergunta 5, respondida')
  expect(screen.queryByRole('button', { name: 'Próxima' })).toBeNull()
})

it('há uma ação principal por vez: avançar e, na última, terminar', async () => {
  const { container } = await renderQuiz(UNTIMED)
  const primary = () =>
    [...container.querySelectorAll('[data-variant=primary]')].map((b) => b.textContent)
  expect(primary()).toEqual(['Próxima'])
  click('Pergunta 5, respondida')
  expect(primary()).toEqual(['Terminar e corrigir'])
})

it('os números dizem a atual e o que falta, e no celular começam fechados', async () => {
  await renderQuiz(UNTIMED)
  const toggle = button('Ver perguntas')
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  const list = document.getElementById(toggle.getAttribute('aria-controls')!)
  expect(list).toHaveClass('hidden', 'lg:block')
  fireEvent.click(toggle)
  expect(list).not.toHaveClass('hidden')
  click('Ocultar perguntas')
  expect(list).toHaveClass('hidden')
  expect(button('Pergunta 3, sem resposta')).toHaveAttribute('aria-current', 'step')
  expect(button('Pergunta 2, respondida')).not.toHaveAttribute('aria-current')
})

it('mostra o progresso e se salvou', async () => {
  await renderQuiz(UNTIMED, { routes: { 'PUT /api/quizzes/7/responses/3': saved } })
  const progress = screen.getByRole('progressbar', { name: 'Perguntas respondidas' })
  expect(progress).toHaveAttribute('aria-valuetext', '4 de 5 respondidas')
  write('Junta')
  expect(progress).toHaveAttribute('aria-valuetext', '5 de 5 respondidas')
  expect(screen.getByText('Salvando…')).toBeVisible()
  await settle(2000)
  expect(screen.getByText('Salvo')).toBeVisible()
  expect(screen.getByRole('textbox')).toHaveAttribute('maxlength', '2000')
})

it('se não salva, avisa que o texto continua ali', async () => {
  await renderQuiz(UNTIMED, { routes: { 'PUT /api/quizzes/7/responses/3': () => quizError(503) } })
  write('Junta')
  await settle(2000)
  const notice = screen.getByText(/Tentando de novo; seu texto continua aqui/)
  expect(notice.closest('[role=status]')).not.toBeNull()
})

it('terminar com perguntas em branco pede confirmação com o número delas', async () => {
  const { fetchMock } = await renderQuiz(UNTIMED, {
    routes: {
      'PUT /api/quizzes/7/responses/2': saved,
      [CLOSE]: () => Response.json(GRADING),
    },
  })
  click('Anterior')
  write('   ')
  click('Terminar e corrigir')
  const dialog = screen.getByRole('dialog')
  expect(dialog).toHaveTextContent('2 perguntas estão em branco.')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
  expect(requestsTo(fetchMock, CLOSE)).toEqual([])
  write('ok')
  click('Terminar e corrigir')
  expect(screen.getByRole('dialog')).toHaveTextContent('1 pergunta está em branco.')
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Terminar e corrigir' }),
  )
  await settle()
  expect(screen.getByRole('heading', { name: /^Corrigir/ })).toHaveFocus()
})

it('com tudo respondido, termina direto', async () => {
  await renderQuiz(ANSWERED, { routes: { [CLOSE]: () => Response.json(GRADING) } })
  click('Terminar e corrigir')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(button('Terminar e corrigir')).toHaveAttribute('aria-busy', 'true')
  await settle()
  expect(screen.getByRole('heading', { name: /^Corrigir/ })).toBeVisible()
})

it('descartar pede confirmação', async () => {
  const { fetchMock } = await renderQuiz(UNTIMED, {
    routes: {
      'GET /api/quizzes/options': (_init, call) =>
        Response.json({ ...OPTIONS, open: call === 1 ? { ...OPTIONS.open, id: 7 } : null }),
      'POST /api/quizzes/7/discard': () => Response.json({ id: 7, state: 'abandoned' }),
    },
  })
  click('Descartar simulado')
  expect(requestsTo(fetchMock, 'POST /api/quizzes/7/discard')).toEqual([])
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Descartar' }))
  await settle()
  expect(screen.getByRole('heading', { name: 'Simulado' })).toHaveFocus()
})

it('sem internet, dá para escrever, e terminar diz o motivo', async () => {
  const { update } = await renderQuiz(ANSWERED)
  update({ isOffline: true })
  expect(button('Terminar e corrigir')).toHaveAccessibleDescription(
    'O simulado precisa de internet.',
  )
  click('Terminar e corrigir')
  write('continua')
  expect(screen.getByRole('textbox')).toHaveValue('continua')
})

it('só leitura não deixa escrever', async () => {
  const { update } = await renderQuiz(UNTIMED)
  update({ readOnly: true })
  expect(screen.getByRole('textbox')).toHaveAttribute('readonly')
})

it('sem tempo, não há relógio', async () => {
  await renderQuiz(UNTIMED)
  expect(screen.queryByRole('timer')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Ocultar tempo' })).toBeNull()
})

it('o relógio não fala a cada segundo; os marcos falam', async () => {
  await renderQuiz(timed(462))
  const timer = screen.getByRole('timer', { name: 'Tempo restante' })
  expect(timer).toHaveTextContent('07:42')
  expect(timer).toHaveAttribute('aria-live', 'off')
  await settle(162_000)
  expect(timer).toHaveTextContent('05:00')
  expect(screen.getByText('Faltam 5 minutos.')).toHaveAttribute('role', 'status')
  await settle(240_000)
  expect(screen.getByText('Falta 1 minuto.')).toHaveAttribute('role', 'status')
})

it('ocultar o tempo dura o simulado todo e mantém os anúncios', async () => {
  await renderQuiz(timed(302))
  click('Ocultar tempo')
  expect(screen.queryByRole('timer')).toBeNull()
  click('Anterior')
  expect(screen.queryByRole('timer')).toBeNull()
  await settle(2000)
  expect(screen.getByText('Faltam 5 minutos.')).toBeVisible()
  click('Mostrar tempo')
  expect(screen.getByRole('timer')).toHaveTextContent('05:00')
})

it('pergunta com HTML e palavra sem fim aparece como texto e quebra', async () => {
  const question = `<b>negrito</b>\n${'x'.repeat(400)}`
  const items = UNTIMED.items.map((item) => ({ ...item, question }))
  const { container } = await renderQuiz({ ...UNTIMED, items })
  expect(container.querySelector('b')).toBeNull()
  expect(screen.getByText(/<b>negrito<\/b>/)).toHaveClass('wrap-anywhere', 'whitespace-pre-wrap')
})
