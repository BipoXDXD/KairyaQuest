import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routeFetch } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { KairyaCheckInBanner } from './KairyaCheckInBanner'
import type { CheckInRead } from './checkInApi'

const BASE_ACTIVE: CheckInRead = {
  status: 'active',
  intensity: 'balanced',
  civil_date: '2026-12-06',
  reason_codes: ['overdue_missions', 'pending_daily', 'upcoming_missions', 'due_flashcards'],
  pending_daily: true,
  overdue_missions_count: 1,
  upcoming_missions_count: 2,
  due_flashcards_count: 1,
  next_mission_id: 77,
  suggested_action: 'resume_mission',
}

describe('KairyaCheckInBanner', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each(['clear', 'dismissed_today', 'suppressed_paused', 'suppressed_quiet_hours'] as const)(
    'fica silencioso quando status e %s',
    async (status) => {
      routeFetch({
        'GET /api/tutoring/check-in': () =>
          Response.json({
            ...BASE_ACTIVE,
            status,
            reason_codes: [],
            suggested_action: null,
          }),
      })

      renderWithI18n(<KairyaCheckInBanner />)
      await waitFor(() => {
        expect(screen.queryByTestId('kairya-checkin-banner')).not.toBeInTheDocument()
      })
    },
  )

  it('falha graciosamente em erro de rede sem quebrar o QG', async () => {
    routeFetch({
      'GET /api/tutoring/check-in': () => Response.json({}, { status: 500 }),
    })

    renderWithI18n(<KairyaCheckInBanner />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByTestId('kairya-checkin-banner')).not.toBeInTheDocument()
  })

  it('exibe motivos, adapta tom por intensidade, respeita prefers-reduced-motion e dispara callbacks', async () => {
    const onOpenMission = vi.fn()
    const onOpenFlashcards = vi.fn()
    const onTalkToKairya = vi.fn()

    routeFetch({
      'GET /api/tutoring/check-in': () => Response.json(BASE_ACTIVE),
    })

    const view = renderWithI18n(
      <KairyaCheckInBanner
        onOpenMission={onOpenMission}
        onOpenFlashcards={onOpenFlashcards}
        onTalkToKairya={onTalkToKairya}
      />,
    )

    const banner = await screen.findByTestId('kairya-checkin-banner')
    const audit = await axe.run(view.container)
    expect(audit.violations).toEqual([])
    const animated = banner.querySelector('[data-intensity="balanced"]')
    expect(animated?.className).toContain('flex-col')
    expect(banner.innerHTML).not.toMatch(/(?<!motion-safe:)animate-/)
    expect(screen.getByTestId('kairya-checkin-intensity')).toHaveTextContent('Tom equilibrado')
    expect(screen.getByTestId('kairya-checkin-intensity')).toHaveAttribute('data-tone', 'action')
    expect(screen.getByTestId('kairya-checkin-message')).toHaveTextContent(
      'Bom te ver no dojo. Vale aproveitar o embalo para cuidar dos próximos passos de estudo.',
    )

    const reasons = screen.getByTestId('kairya-checkin-reasons')
    expect(reasons).toHaveTextContent('1 missão com prazo vencido')
    expect(reasons).toHaveTextContent('A missão diária de hoje ainda está aberta')
    expect(reasons).toHaveTextContent('2 missões com prazo nas próximas 24 horas')
    expect(reasons).toHaveTextContent('1 flashcard pronto para revisão')

    const openMissionBtn = screen.getByTestId('kairya-checkin-open-mission')
    const openFlashcardsBtn = screen.getByTestId('kairya-checkin-open-flashcards')
    const talkBtn = screen.getByTestId('kairya-checkin-talk')
    const dismissBtn = screen.getByTestId('kairya-checkin-dismiss')

    expect(openMissionBtn).toHaveAttribute('data-variant', 'primary')
    expect(openFlashcardsBtn).toHaveAttribute('data-variant', 'secondary')
    expect(talkBtn).toHaveAttribute('data-variant', 'secondary')
    expect(dismissBtn).toHaveAttribute('data-variant', 'tertiary')
    expect(openMissionBtn.className).toContain('min-h-11')

    fireEvent.click(openMissionBtn)
    fireEvent.click(openFlashcardsBtn)
    fireEvent.click(talkBtn)
    expect(onOpenMission).toHaveBeenCalledWith(77)
    expect(onOpenFlashcards).toHaveBeenCalledTimes(1)
    expect(onTalkToKairya).toHaveBeenCalledTimes(1)
  })

  it('cobre intensidade gentle/firm, pluralidade e refresco via refreshSignal', async () => {
    routeFetch({
      'GET /api/tutoring/check-in': (_init, call) =>
        Response.json(
          call === 1
            ? {
                ...BASE_ACTIVE,
                intensity: 'gentle',
                overdue_missions_count: 3,
                upcoming_missions_count: 1,
                due_flashcards_count: 4,
                suggested_action: 'review_flashcards',
              }
            : {
                ...BASE_ACTIVE,
                intensity: 'firm',
                reason_codes: [],
                next_mission_id: null,
                due_flashcards_count: 0,
                suggested_action: 'start_daily',
              },
        ),
    })

    const { rerender } = renderWithI18n(
      <KairyaCheckInBanner
        onOpenMission={vi.fn()}
        onOpenFlashcards={vi.fn()}
        onTalkToKairya={vi.fn()}
        refreshSignal={0}
      />,
      { locale: 'en' },
    )

    await screen.findByTestId('kairya-checkin-banner')
    expect(screen.getByTestId('kairya-checkin-intensity')).toHaveTextContent('Gentle tone')
    expect(screen.getByTestId('kairya-checkin-intensity')).toHaveAttribute('data-tone', 'neutral')
    expect(screen.getByTestId('kairya-checkin-open-flashcards')).toHaveAttribute(
      'data-variant',
      'primary',
    )
    expect(screen.getByTestId('kairya-checkin-reasons')).toHaveTextContent(
      '3 missions past their deadline',
    )
    expect(screen.getByTestId('kairya-checkin-reasons')).toHaveTextContent(
      '1 mission due within 24 hours',
    )
    expect(screen.getByTestId('kairya-checkin-reasons')).toHaveTextContent(
      '4 flashcards ready for review',
    )

    rerender(
      <KairyaCheckInBanner
        onOpenMission={vi.fn()}
        onOpenFlashcards={vi.fn()}
        onTalkToKairya={vi.fn()}
        refreshSignal={1}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('kairya-checkin-intensity')).toHaveTextContent('Firm tone')
    })
    expect(screen.queryByTestId('kairya-checkin-reasons')).not.toBeInTheDocument()
    expect(screen.getByTestId('kairya-checkin-talk')).toHaveAttribute('data-variant', 'primary')
  })

  it('cobre fallbacks de botao primario quando callbacks opcionais sao omitidos', async () => {
    routeFetch({
      'GET /api/tutoring/check-in': () => Response.json(BASE_ACTIVE),
    })

    const first = renderWithI18n(<KairyaCheckInBanner onOpenMission={vi.fn()} />)
    expect(await screen.findByTestId('kairya-checkin-open-mission')).toHaveAttribute(
      'data-variant',
      'primary',
    )
    first.unmount()

    routeFetch({
      'GET /api/tutoring/check-in': () =>
        Response.json({ ...BASE_ACTIVE, suggested_action: 'start_daily' }),
    })
    const second = renderWithI18n(<KairyaCheckInBanner onOpenMission={vi.fn()} />)
    expect(await screen.findByTestId('kairya-checkin-open-mission')).toHaveAttribute(
      'data-variant',
      'primary',
    )
    second.unmount()

    routeFetch({
      'GET /api/tutoring/check-in': () =>
        Response.json({ ...BASE_ACTIVE, next_mission_id: null, suggested_action: 'start_daily' }),
    })
    const third = renderWithI18n(<KairyaCheckInBanner onOpenFlashcards={vi.fn()} />)
    expect(await screen.findByTestId('kairya-checkin-open-flashcards')).toHaveAttribute(
      'data-variant',
      'primary',
    )
    third.unmount()

    routeFetch({
      'GET /api/tutoring/check-in': () =>
        Response.json({ ...BASE_ACTIVE, next_mission_id: null, due_flashcards_count: 0 }),
    })
    renderWithI18n(<KairyaCheckInBanner />)
    await screen.findByTestId('kairya-checkin-banner')
    expect(screen.getByTestId('kairya-checkin-dismiss')).toBeInTheDocument()
  })

  it('mostra erro ao falhar dispensa e oculta banner apos dispensar com sucesso', async () => {
    let rejectDismiss: ((err: unknown) => void) | undefined
    let resolveDismiss: ((res: Response) => void) | undefined

    routeFetch({
      'GET /api/tutoring/check-in': () => Response.json(BASE_ACTIVE),
      'POST /api/tutoring/check-in/dismiss': (_init, call) =>
        new Promise<Response>((resolve, reject) => {
          if (call === 1) rejectDismiss = reject
          else resolveDismiss = resolve
        }),
    })

    renderWithI18n(<KairyaCheckInBanner />)
    const dismissBtn = await screen.findByTestId('kairya-checkin-dismiss')

    fireEvent.click(dismissBtn)
    await waitFor(() => {
      expect(screen.getByTestId('kairya-checkin-dismiss')).toHaveTextContent('Dispensando…')
      expect(screen.getByTestId('kairya-checkin-dismiss')).toHaveAttribute('aria-busy', 'true')
    })

    act(() => {
      rejectDismiss?.(new Error('fail'))
    })

    await waitFor(() => {
      expect(screen.getByTestId('kairya-checkin-status')).toHaveTextContent(
        'Não foi possível dispensar o check-in agora. Tente de novo em instantes.',
      )
    })

    fireEvent.click(screen.getByTestId('kairya-checkin-dismiss'))
    await waitFor(() => {
      expect(resolveDismiss).toBeDefined()
    })

    act(() => {
      resolveDismiss?.(
        Response.json({
          ...BASE_ACTIVE,
          status: 'dismissed_today',
          reason_codes: [],
          suggested_action: null,
        }),
      )
    })

    await waitFor(() => {
      expect(screen.queryByTestId('kairya-checkin-banner')).not.toBeInTheDocument()
    })
  })

  it('monta a oferta dentro do banner, e só quando ele aparece', async () => {
    const Offer = vi.fn(() => <p>oferta</p>)
    let status: CheckInRead['status'] = 'clear'
    const fetcher = routeFetch({
      'GET /api/tutoring/check-in': () => Response.json({ ...BASE_ACTIVE, status }),
    })
    const view = renderWithI18n(<KairyaCheckInBanner refreshSignal={0} offer={<Offer />} />)
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
    await act(async () => undefined)
    expect(Offer).not.toHaveBeenCalled()

    status = 'active'
    view.rerender(<KairyaCheckInBanner refreshSignal={1} offer={<Offer />} />)
    expect(await screen.findByTestId('kairya-checkin-banner')).toHaveTextContent('oferta')
  })
})
