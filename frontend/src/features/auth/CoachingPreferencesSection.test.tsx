import { act, fireEvent, screen } from '@testing-library/react'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { KairyaBubble } from '../kairya'
import { CoachingPreferencesSection } from './CoachingPreferencesSection'
import type { CoachingPreferencesRead } from './preferencesApi'

const scopeA: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

beforeEach(() => {
  setSessionContext({ scope: scopeA, csrfToken: 'csrf-prefs' })
})

afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('CoachingPreferencesSection', () => {
  it('carrega preferencias, permite ajustar intensidade, pausa, janela silenciosa, emite fala prefsSaved e passa axe', async () => {
    let failInitialLoad = true
    const fetchMock = routeFetch({
      'GET /api/me/preferences': () => {
        if (failInitialLoad) {
          return new Response('unavailable', { status: 503 })
        }
        return Response.json({
          intensity: 'balanced',
          reminders_paused: false,
          quiet_start_hour: null,
          quiet_end_hour: null,
          is_quiet_now: false,
          updated_at: null,
        } satisfies CoachingPreferencesRead)
      },
      'PATCH /api/me/preferences': () =>
        Response.json({
          intensity: 'firm',
          reminders_paused: true,
          quiet_start_hour: 22,
          quiet_end_hour: 7,
          is_quiet_now: true,
          updated_at: '2026-12-06T22:30:00Z',
        } satisfies CoachingPreferencesRead),
    })

    const view = renderWithI18n(
      <>
        <KairyaBubble />
        <CoachingPreferencesSection scope={scopeA} />
      </>,
    )

    // Erro inicial com botao de tentar novamente
    expect(await screen.findByTestId('coaching-prefs-load-error')).toBeVisible()
    expect((await axe.run(view.container)).violations).toEqual([])

    failInitialLoad = false
    fireEvent.click(screen.getByTestId('coaching-prefs-retry'))
    expect(await screen.findByTestId('coaching-prefs-form')).toBeVisible()
    expect(screen.getByTestId('coaching-prefs-intensity-balanced')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByTestId('coaching-prefs-intensity-guide')).toHaveTextContent(/Suave:/)
    expect(screen.getByTestId('coaching-prefs-intensity-guide')).toHaveTextContent(/Equilibrada:/)
    expect(screen.getByTestId('coaching-prefs-intensity-guide')).toHaveTextContent(/Firme:/)
    expect(screen.getByTestId('coaching-prefs-pause-toggle')).toHaveClass(
      'focus-visible:outline-focus-ring',
    )
    expect(screen.getByTestId('coaching-prefs-quiet-toggle')).toHaveClass(
      'focus-visible:outline-focus-ring',
    )
    expect(screen.getByTestId('coaching-prefs-pause-reassurance')).toHaveTextContent(
      /nunca remove seu XP/i,
    )
    expect(screen.queryByTestId('coaching-prefs-quiet-start')).toBeNull()
    expect((await axe.run(view.container)).violations).toEqual([])

    // Seleciona intensidade firm e pausa lembretes
    fireEvent.click(screen.getByTestId('coaching-prefs-intensity-firm'))
    expect(screen.getByTestId('coaching-prefs-intensity-firm')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    fireEvent.click(screen.getByTestId('coaching-prefs-pause-toggle'))

    // Ativa janela silenciosa e valida horario igual no cliente antes de enviar
    fireEvent.click(screen.getByTestId('coaching-prefs-quiet-toggle'))
    const startSelect = screen.getByTestId('coaching-prefs-quiet-start')
    const endSelect = screen.getByTestId('coaching-prefs-quiet-end')
    fireEvent.change(startSelect, { target: { value: '22' } })
    fireEvent.change(endSelect, { target: { value: '22' } })
    fireEvent.submit(screen.getByTestId('coaching-prefs-form'))
    expect(
      screen.getByText('Escolha um horário de fim diferente do horário de início.'),
    ).toBeVisible()
    expect(requestsTo(fetchMock, 'PATCH /api/me/preferences')).toHaveLength(0)

    // Corrige horario de fim e salva
    fireEvent.change(endSelect, { target: { value: '7' } })
    await act(async () => {
      fireEvent.submit(screen.getByTestId('coaching-prefs-form'))
    })

    expect(jsonBody(requestsTo(fetchMock, 'PATCH /api/me/preferences')[0])).toEqual({
      intensity: 'firm',
      reminders_paused: true,
      quiet_start_hour: 22,
      quiet_end_hour: 7,
    })
    expect(screen.getByTestId('coaching-prefs-save-status')).toHaveTextContent(
      'Preferências da Kairya atualizadas.',
    )
    expect(screen.getByTestId('coaching-prefs-quiet-active')).toHaveTextContent(
      'Horário silencioso ativo',
    )
    expect(screen.getByText(/Preferências guardadas/)).toBeVisible()
    expect((await axe.run(view.container)).violations).toEqual([])

    // Desativar janela silenciosa envia null/null
    fireEvent.click(screen.getByTestId('coaching-prefs-quiet-toggle'))
    expect(screen.queryByTestId('coaching-prefs-quiet-start')).toBeNull()
    await act(async () => {
      fireEvent.submit(screen.getByTestId('coaching-prefs-form'))
    })
    expect(jsonBody(requestsTo(fetchMock, 'PATCH /api/me/preferences')[1])).toEqual({
      intensity: 'firm',
      reminders_paused: true,
      quiet_start_hour: null,
      quiet_end_hour: null,
    })
  })

  it('carrega janela configurada, trata erro de rede/HTTP no save, activity bloqueado, offline, readOnly e unmount em voo', async () => {
    let patchMode: 'network' | 'http' | 'pending' = 'network'
    let resolvePendingPatch!: (res: Response) => void
    let resolveInitialLoad!: (res: Response) => void
    let rejectInitialLoad!: (err: unknown) => void
    let getCount = 0

    routeFetch({
      'GET /api/me/preferences': () => {
        getCount += 1
        if (getCount === 1) {
          return Response.json({
            intensity: 'gentle',
            reminders_paused: false,
            quiet_start_hour: 21,
            quiet_end_hour: 6,
            is_quiet_now: true,
            updated_at: '2026-12-06T21:10:00Z',
          } satisfies CoachingPreferencesRead)
        }
        if (getCount === 2) {
          return new Promise<Response>((resolve) => {
            resolveInitialLoad = resolve
          })
        }
        if (getCount === 3) {
          return new Promise<Response>((_, reject) => {
            rejectInitialLoad = reject
          })
        }
        return Response.json({
          intensity: 'balanced',
          reminders_paused: false,
          quiet_start_hour: null,
          quiet_end_hour: null,
          is_quiet_now: false,
          updated_at: null,
        } satisfies CoachingPreferencesRead)
      },
      'PATCH /api/me/preferences': () => {
        if (patchMode === 'network') return Promise.reject(new TypeError('offline'))
        if (patchMode === 'http') return Response.json({ detail: 'bad' }, { status: 422 })
        return new Promise<Response>((resolve) => {
          resolvePendingPatch = resolve
        })
      },
    })

    const snap: ActivitySnapshot = { revision: 0, busy: false, frozen: false }
    let blockStart = false
    const activity: ActivityPort = {
      getSnapshot: () => snap,
      subscribe: () => () => undefined,
      tryStart: () => (blockStart ? null : () => undefined),
      tryFreeze: () => null,
    }

    const view = renderWithI18n(<CoachingPreferencesSection scope={scopeA} activity={activity} />)
    expect(await screen.findByTestId('coaching-prefs-quiet-active')).toBeVisible()
    expect(screen.getByTestId('coaching-prefs-quiet-start')).toHaveValue('21')
    expect(screen.getByTestId('coaching-prefs-quiet-end')).toHaveValue('6')

    // activity.tryStart() retorna null
    blockStart = true
    fireEvent.submit(screen.getByTestId('coaching-prefs-form'))
    expect(screen.getByTestId('coaching-prefs-save-error')).toHaveTextContent(
      /Não foi possível salvar suas preferências/,
    )

    // Erro de rede
    blockStart = false
    await act(async () => {
      fireEvent.submit(screen.getByTestId('coaching-prefs-form'))
    })
    expect(screen.getByTestId('coaching-prefs-save-error')).toHaveTextContent(
      /Sem conexão com o servidor/,
    )

    // Erro HTTP
    patchMode = 'http'
    await act(async () => {
      fireEvent.submit(screen.getByTestId('coaching-prefs-form'))
    })
    expect(screen.getByTestId('coaching-prefs-save-error')).toHaveTextContent(
      /Não foi possível salvar suas preferências/,
    )

    // Duplo submit em voo e unmount durante PATCH
    patchMode = 'pending'
    fireEvent.submit(screen.getByTestId('coaching-prefs-form'))
    fireEvent.submit(screen.getByTestId('coaching-prefs-form'))
    expect(screen.getByTestId('coaching-prefs-save')).toHaveAttribute('aria-busy', 'true')
    view.unmount()
    await act(async () => {
      resolvePendingPatch(
        Response.json({
          intensity: 'balanced',
          reminders_paused: false,
          quiet_start_hour: null,
          quiet_end_hour: null,
          is_quiet_now: false,
          updated_at: null,
        } satisfies CoachingPreferencesRead),
      )
    })

    // Unmount durante GET pendente (resolve e reject)
    const loadingResolveView = renderWithI18n(<CoachingPreferencesSection scope={scopeA} />)
    loadingResolveView.unmount()
    await act(async () => {
      resolveInitialLoad(
        Response.json({
          intensity: 'balanced',
          reminders_paused: false,
          quiet_start_hour: null,
          quiet_end_hour: null,
          is_quiet_now: false,
          updated_at: null,
        } satisfies CoachingPreferencesRead),
      )
    })

    const loadingRejectView = renderWithI18n(<CoachingPreferencesSection scope={scopeA} />)
    loadingRejectView.unmount()
    await act(async () => {
      rejectInitialLoad(new TypeError('aborted'))
    })

    // Unmount durante PATCH rejeitado
    patchMode = 'network'
    let rejectPendingPatch!: (err: unknown) => void
    routeFetch({
      'GET /api/me/preferences': () =>
        Response.json({
          intensity: 'balanced',
          reminders_paused: false,
          quiet_start_hour: null,
          quiet_end_hour: null,
          is_quiet_now: false,
          updated_at: null,
        } satisfies CoachingPreferencesRead),
      'PATCH /api/me/preferences': () =>
        new Promise<Response>((_, reject) => {
          rejectPendingPatch = reject
        }),
    })
    const unmountPatchErr = renderWithI18n(<CoachingPreferencesSection scope={scopeA} />)
    expect(await screen.findByTestId('coaching-prefs-form')).toBeVisible()
    fireEvent.submit(screen.getByTestId('coaching-prefs-form'))
    unmountPatchErr.unmount()
    await act(async () => {
      rejectPendingPatch(new TypeError('offline'))
    })

    // Offline e readOnly bloqueiam envio e disparam evento online/offline
    const roView = renderWithI18n(<CoachingPreferencesSection scope={scopeA} readOnly />)
    expect(await screen.findByTestId('coaching-prefs-form')).toBeVisible()
    expect(screen.getByTestId('coaching-prefs-save')).toBeDisabled()
    fireEvent.submit(screen.getByTestId('coaching-prefs-form'))

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(screen.getByTestId('coaching-prefs-save')).toBeDisabled()
    roView.unmount()
  })

  it('avisa quem a montou só depois de salvar', async () => {
    const preferences = {
      intensity: 'balanced',
      reminders_paused: false,
      quiet_start_hour: null,
      quiet_end_hour: null,
      is_quiet_now: false,
      updated_at: null,
    } satisfies CoachingPreferencesRead
    let refuse = true
    routeFetch({
      'GET /api/me/preferences': () => Response.json(preferences),
      'PATCH /api/me/preferences': () =>
        refuse ? new Response('fail', { status: 500 }) : Response.json(preferences),
    })
    const onSaved = vi.fn()
    renderWithI18n(<CoachingPreferencesSection scope={scopeA} onSaved={onSaved} />)
    const form = await screen.findByTestId('coaching-prefs-form')

    await act(async () => {
      fireEvent.submit(form)
    })
    expect(screen.getByTestId('coaching-prefs-save-error')).toBeVisible()
    expect(onSaved).not.toHaveBeenCalled()

    refuse = false
    await act(async () => {
      fireEvent.submit(form)
    })
    expect(onSaved).toHaveBeenCalledOnce()
  })
})
