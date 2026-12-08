import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { SessionStore } from '../features/auth'
import { KairyaBubble } from '../features/kairya'
import type { MessageRead } from '../features/tutoring'
import type { Mission } from '../shared/types/mission'
import type { MissionCompletion } from '../shared/types/reward'
import { fakeAudio, memoryStorage, type FakeAudio } from '../test/audioDoubles'
import { routeFetch } from '../test/fetchRoutes'
import { flushPendingEffects } from '../test/flushEffects'
import { renderWithI18n } from '../test/i18n'
import { sseFrame, streamResponse } from '../test/sse'
import { stubViewport } from '../test/viewport'
import { Headquarters } from './Headquarters'

const avulsa: Mission = {
  id: 21,
  instructions: 'Resolver 5 exercicios de recursao',
  completion_criterion: 'Cinco exercicios corrigidos',
  difficulty: 2,
  estimated_minutes: 45,
  mission_type: 'avulsa',
  day: null,
  deadline: '2026-09-24T00:00:00-03:00',
  state: 'pendente',
  availability: 'disponivel',
  started_at: null,
  completed_at: null,
  xp: 80,
  actual_duration_minutes: null,
  verification: null,
  evidence: null,
  evaluation: null,
  reschedules: [],
}

const completion: MissionCompletion = {
  ...avulsa,
  state: 'concluida',
  availability: 'concluida',
  completed_at: '2026-09-24T10:00:00Z',
  verification: 'autodeclarada',
  reward: {
    xp_awarded: 80,
    xp_total: 100,
    level_before: 1,
    level_after: 2,
    achievements_unlocked: [],
  },
}

const pergunta: MessageRead = {
  id: 10,
  role: 'user',
  content: 'Oi',
  status: 'completa',
  client_message_id: 'c1',
  reply_to_id: null,
  error_code: null,
  fallback_model: null,
  created_at: '2026-09-22T12:00:00Z',
  actions: [],
}
const resposta: MessageRead = {
  ...pergunta,
  id: 11,
  role: 'tutor',
  content: 'Oi!',
  client_message_id: null,
  reply_to_id: 10,
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Headquarters -- a jornada com o som desligado', () => {
  it('concluir a missao e mandar uma pergunta nao cria nenhum elemento de audio', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    window.history.replaceState(null, '', '/headquarters')
    stubViewport('desktop')
    routeFetch({
      'GET /api/me': () =>
        Response.json({
          display_name: 'Estudante',
          locale: 'pt-BR',
          account_id: '11111111-1111-4111-8111-111111111111',
          session_id: '22222222-2222-4222-8222-222222222222',
          email: 'estudante@example.com',
          email_verified: true,
          offline_until: '2035-01-01T00:00:00Z',
        }),
      'GET /api/auth/csrf': () => Response.json({ csrf_token: 'csrf-hq-audio' }),
      'GET /api/cycle': () =>
        Response.json({
          today: '2026-09-23',
          mission: null,
          streak: 0,
          days_to_milestone: 7,
          special: null,
          late_daily: null,
        }),
      'GET /api/missions': () => Response.json([avulsa]),
      'GET /api/tutoring/status': () => Response.json({ available: true }),
      'GET /api/tutoring/messages': () => Response.json([]),
      'GET /api/progress': () =>
        Response.json({
          xp_total: 20,
          level: 1,
          level_floor_xp: 0,
          next_level_xp: 100,
          achievements: [],
        }),
      'GET /api/progress/summary': () =>
        Response.json({
          focus_seconds_7d: 0,
          focus_seconds_30d: 0,
          missions_completed_7d: 0,
          missions_completed_30d: 0,
          streak: 0,
          flashcards_due: 0,
          flashcards_reviewed_7d: 0,
          flashcards_retention_rate: null,
        }),
      'GET /api/progress/cosmetics': () =>
        Response.json({
          equipped_title_code: null,
          equipped_emblem_code: null,
          titles: [],
          emblems: [],
          updated_at: null,
        }),
      'GET /api/tutoring/check-in': () =>
        Response.json({
          status: 'clear',
          intensity: 'balanced',
          civil_date: '2026-09-23',
          reason_codes: [],
          pending_daily: false,
          overdue_missions_count: 0,
          upcoming_missions_count: 0,
          due_flashcards_count: 0,
          next_mission_id: null,
          suggested_action: null,
        }),
      'POST /api/missions/21/complete': () => Response.json(completion),
      'POST /api/tutoring/messages': (init) => {
        const body =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as { client_message_id?: string | null })
            : {}
        const userMessage: MessageRead = {
          ...pergunta,
          client_message_id: body.client_message_id ?? pergunta.client_message_id,
        }
        return streamResponse([sseFrame('user_message', userMessage), sseFrame('done', resposta)])
      },
    })
    const elements: FakeAudio[] = []
    renderWithI18n(<App store={new SessionStore()} />, {
      audio: {
        storage: memoryStorage({ 'kairyaquest.soundInvite': '1' }),
        createElement: () => {
          const element = fakeAudio()
          elements.push(element)
          return element
        },
      },
    })
    const list = await screen.findByTestId('missions-list', {}, { timeout: 4000 })
    await screen.findByTestId('progress-level')
    await waitFor(() => expect(screen.queryByTestId('missions-draft-loading')).toBeNull())

    // Escopado na lista, que so tem esta avulsa: o nome acessivel do botao e
    // provado em MissionList.test.tsx, e calcula-lo na pagina inteira a cada
    // poll e o que estourava o prazo sob carga.
    fireEvent.click(await within(list).findByTestId('mission-complete'))
    await within(list).findByText('Missão concluída.', {}, { timeout: 4000 })

    const field = screen.getByLabelText('Sua mensagem para a Kairya')
    await waitFor(() => {
      expect(field).toBeEnabled()
    })
    fireEvent.change(field, { target: { value: 'Oi' } })
    fireEvent.click(screen.getByTestId('tutor-send'))
    await screen.findByText('Oi!', undefined, { timeout: 4000 })
    // Ausência não se espera: o efeito da última resposta pode estar pendente,
    // e "nenhum elemento" passaria vazio. Descarregue-os antes de afirmar.
    flushPendingEffects()

    expect(elements).toHaveLength(0)
  })
})

describe('Headquarters -- voz no check-in da Kairya', () => {
  function stubActiveCheckIn() {
    stubViewport('desktop')
    routeFetch({
      'GET /api/cycle': () =>
        Response.json({
          today: '2026-09-23',
          mission: null,
          streak: 0,
          days_to_milestone: 7,
          special: null,
          late_daily: null,
        }),
      'GET /api/missions': () => Response.json([]),
      'GET /api/progress': () =>
        Response.json({
          xp_total: 20,
          level: 1,
          level_floor_xp: 0,
          next_level_xp: 100,
          achievements: [],
        }),
      'GET /api/progress/summary': () =>
        Response.json({
          focus_seconds_7d: 0,
          focus_seconds_30d: 0,
          missions_completed_7d: 0,
          missions_completed_30d: 0,
          streak: 0,
          flashcards_due: 0,
          flashcards_reviewed_7d: 0,
          flashcards_retention_rate: null,
        }),
      'GET /api/progress/cosmetics': () =>
        Response.json({
          equipped_title_code: null,
          equipped_emblem_code: null,
          titles: [],
          emblems: [],
          updated_at: null,
        }),
      'GET /api/tutoring/check-in': () =>
        Response.json({
          status: 'active',
          intensity: 'balanced',
          civil_date: '2026-09-23',
          reason_codes: ['pending_daily'],
          pending_daily: true,
          overdue_missions_count: 0,
          upcoming_missions_count: 0,
          due_flashcards_count: 0,
          next_mission_id: null,
          suggested_action: 'talk_to_kairya',
        }),
    })
  }

  it('ao clicar em falar com a Kairya no check-in com voz ligada, dispara checkinPrompt e toca a fala', async () => {
    stubActiveCheckIn()
    const onTalkToKairya = vi.fn()
    const elements: FakeAudio[] = []
    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters onTalkToKairya={onTalkToKairya} />
      </>,
      {
        audio: {
          storage: memoryStorage({
            'kairyaquest.sound': '{"voice":true,"sfx":true}',
            'kairyaquest.soundInvite': '1',
          }),
          createElement: () => {
            const element = fakeAudio()
            elements.push(element)
            return element
          },
        },
      },
    )

    const talkBtn = await screen.findByTestId('kairya-checkin-talk')
    fireEvent.click(talkBtn)
    flushPendingEffects()

    expect(onTalkToKairya).toHaveBeenCalledTimes(1)
    const bubble = await screen.findByRole('figure', { name: 'Kairya' })
    expect(bubble).toHaveTextContent('Que tal um passo curto agora para retomar o ritmo?')
    expect(elements).toHaveLength(1)
    expect(elements[0]?.src).toMatch(/\/audio\/pt-BR\/checkin_prompt_1\.mp3$/)
    expect(elements[0]?.play).toHaveBeenCalledTimes(1)
  })

  it('ao clicar em falar com a Kairya no check-in com som desligado, mostra a legenda sem criar audio', async () => {
    stubActiveCheckIn()
    const onTalkToKairya = vi.fn()
    const elements: FakeAudio[] = []
    renderWithI18n(
      <>
        <KairyaBubble />
        <Headquarters onTalkToKairya={onTalkToKairya} />
      </>,
      {
        audio: {
          storage: memoryStorage({ 'kairyaquest.soundInvite': '1' }),
          createElement: () => {
            const element = fakeAudio()
            elements.push(element)
            return element
          },
        },
      },
    )

    const talkBtn = await screen.findByTestId('kairya-checkin-talk')
    fireEvent.click(talkBtn)
    flushPendingEffects()

    expect(onTalkToKairya).toHaveBeenCalledTimes(1)
    const bubble = await screen.findByRole('figure', { name: 'Kairya' })
    expect(bubble).toHaveTextContent('Que tal um passo curto agora para retomar o ritmo?')
    expect(elements).toHaveLength(0)
  })
})
