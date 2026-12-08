import { act, fireEvent, screen } from '@testing-library/react'
import axe from 'axe-core'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionContext } from '../../shared/api/sessionContext'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort, ActivitySnapshot } from '../../shared/types/activity'
import { fakeAudio, memoryStorage, type FakeAudio } from '../../test/audioDoubles'
import { jsonBody, requestsTo, routeFetch } from '../../test/fetchRoutes'
import { renderWithI18n } from '../../test/i18n'
import { KairyaBubble } from '../kairya'
import { EMBLEM_CODES, TITLE_CODES, type CosmeticsRead } from './cosmeticsApi'
import {
  DojoCosmeticsPanel,
  EquippedCosmeticBadge,
  type DojoCosmeticsPanelHandle,
  type EquippedCosmeticBadgeHandle,
} from './DojoCosmeticsPanel'

const scope: SessionScope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  epoch: 1,
  offlineUntil: '2035-01-01T00:00:00Z',
}

function makeCosmetics({
  equippedTitle = null,
  equippedEmblem = null,
  unlockedTitles = ['title_initiate'],
  unlockedEmblems = ['emblem_lantern_seed'],
}: {
  equippedTitle?: string | null
  equippedEmblem?: string | null
  unlockedTitles?: string[]
  unlockedEmblems?: string[]
} = {}): CosmeticsRead {
  const titleReqs = [
    'level_1',
    'achievement_first_steps',
    'achievement_streak_7',
    'achievement_veteran_10',
    'achievement_kairya_partnership',
    'level_10',
  ]
  const emblemReqs = [
    'level_1',
    'achievement_first_steps',
    'achievement_streak_7',
    'achievement_veteran_10',
    'achievement_kairya_partnership',
    'level_20',
  ]
  return {
    equipped_title_code: equippedTitle,
    equipped_emblem_code: equippedEmblem,
    titles: TITLE_CODES.map((code, index) => ({
      code,
      kind: 'title',
      requirement_key: titleReqs[index] ?? 'level_1',
      unlocked: unlockedTitles.includes(code),
      equipped: equippedTitle === code,
    })),
    emblems: EMBLEM_CODES.map((code, index) => ({
      code,
      kind: 'emblem',
      requirement_key: emblemReqs[index] ?? 'level_1',
      unlocked: unlockedEmblems.includes(code),
      equipped: equippedEmblem === code,
    })),
    updated_at: equippedTitle || equippedEmblem ? '2026-12-07T15:00:00Z' : null,
  }
}

beforeEach(() => {
  setSessionContext({ scope, csrfToken: 'csrf-cosmetics' })
})

afterEach(() => {
  setSessionContext({ scope: null, csrfToken: null })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('DojoCosmeticsPanel', () => {
  it('exibe loading, falha com retry e passa axe no erro', async () => {
    let failInitial = true
    const current = makeCosmetics()
    routeFetch({
      'GET /api/progress/cosmetics': () => {
        if (failInitial) return new Response(null, { status: 503 })
        return Response.json(current)
      },
    })

    const view = renderWithI18n(<DojoCosmeticsPanel scope={scope} />)

    expect(screen.getByTestId('cosmetics-loading')).toBeInTheDocument()
    expect(await screen.findByTestId('cosmetics-error')).toBeVisible()
    expect((await axe.run(view.container)).violations).toEqual([])

    failInitial = false
    fireEvent.click(screen.getByTestId('cosmetics-retry'))
    expect(await screen.findByTestId('cosmetics-current-loadout')).toBeVisible()
  })

  it('exibe catalogo completo com requisito textual, min-h-11 e passa axe', async () => {
    routeFetch({
      'GET /api/progress/cosmetics': () => Response.json(makeCosmetics()),
    })

    const view = renderWithI18n(<DojoCosmeticsPanel scope={scope} />)

    expect(await screen.findByTestId('cosmetics-current-loadout')).toBeVisible()
    expect(screen.getByTestId('cosmetics-equipped-title')).toHaveTextContent('Nenhum equipado')
    expect(screen.getByTestId('cosmetics-equipped-emblem')).toHaveTextContent('Nenhum equipado')

    const lockedTitle = screen.getByTestId('cosmetic-item-title_scholar')
    expect(lockedTitle).toHaveAttribute('data-unlocked', 'false')
    expect(lockedTitle).toHaveTextContent('Bloqueado')
    expect(lockedTitle).toHaveTextContent('Requisito: Alcançar o nível 10')
    expect(screen.getByTestId('cosmetic-action-title_scholar')).toBeDisabled()
    expect(screen.getByTestId('cosmetic-action-title_initiate')).toHaveClass('min-h-11')
    expect((await axe.run(view.container)).violations).toEqual([])
  })

  it('equipa, desequipa e lida com refresh stale', async () => {
    let failRefresh = false
    let current = makeCosmetics()
    const fetchMock = routeFetch({
      'GET /api/progress/cosmetics': () => {
        if (failRefresh) return new Response(null, { status: 503 })
        return Response.json(current)
      },
      'PATCH /api/progress/cosmetics': (init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          equipped_title_code?: string | null
          equipped_emblem_code?: string | null
        }
        const nextTitle =
          'equipped_title_code' in body
            ? (body.equipped_title_code ?? null)
            : current.equipped_title_code
        const nextEmblem =
          'equipped_emblem_code' in body
            ? (body.equipped_emblem_code ?? null)
            : current.equipped_emblem_code
        current = makeCosmetics({
          equippedTitle: nextTitle,
          equippedEmblem: nextEmblem,
        })
        return Response.json(current)
      },
    })

    const ref = createRef<DojoCosmeticsPanelHandle>()
    renderWithI18n(<DojoCosmeticsPanel ref={ref} scope={scope} />)
    expect(await screen.findByTestId('cosmetics-current-loadout')).toBeVisible()

    // Equipa titulo inicial
    await act(async () => {
      fireEvent.click(screen.getByTestId('cosmetic-action-title_initiate'))
    })
    expect(jsonBody(requestsTo(fetchMock, 'PATCH /api/progress/cosmetics')[0])).toEqual({
      equipped_title_code: 'title_initiate',
    })
    expect(screen.getByTestId('cosmetics-equipped-title')).toHaveTextContent('Iniciado da Lanterna')
    expect(screen.getByTestId('cosmetics-save-status')).toHaveTextContent(
      'Loadout do dojo atualizado.',
    )

    // Equipa emblema inicial
    await act(async () => {
      fireEvent.click(screen.getByTestId('cosmetic-action-emblem_lantern_seed'))
    })
    expect(screen.getByTestId('cosmetics-equipped-emblem')).toHaveTextContent('Semente de Lanterna')
    expect(screen.getByTestId('cosmetic-status-emblem_lantern_seed')).toHaveTextContent('Equipado')

    // Desequipa titulo e emblema
    await act(async () => {
      fireEvent.click(screen.getByTestId('cosmetic-action-title_initiate'))
    })
    expect(screen.getByTestId('cosmetics-equipped-title')).toHaveTextContent('Nenhum equipado')
    await act(async () => {
      fireEvent.click(screen.getByTestId('cosmetic-action-emblem_lantern_seed'))
    })
    expect(screen.getByTestId('cosmetics-equipped-emblem')).toHaveTextContent('Nenhum equipado')

    // Refresh via ref que falha mostra banner stale
    failRefresh = true
    await act(async () => {
      ref.current?.refresh()
    })
    expect(await screen.findByTestId('cosmetics-stale')).toBeVisible()
    failRefresh = false
    fireEvent.click(screen.getByTestId('cosmetics-refresh'))
    await screen.findByTestId('cosmetics-current-loadout')
  })

  it('mostra erro ao salvar quando servidor recusa com 409 cosmetico_bloqueado', async () => {
    routeFetch({
      'GET /api/progress/cosmetics': () => Response.json(makeCosmetics()),
      'PATCH /api/progress/cosmetics': () =>
        Response.json({ code: 'cosmetico_bloqueado', detail: 'locked' }, { status: 409 }),
    })

    renderWithI18n(<DojoCosmeticsPanel scope={scope} />)
    await screen.findByTestId('cosmetics-current-loadout')

    await act(async () => {
      fireEvent.click(screen.getByTestId('cosmetic-action-title_initiate'))
    })
    expect(screen.getByTestId('cosmetics-save-error')).toHaveTextContent(
      'Este cosmético ainda está bloqueado pelo seu progresso atual.',
    )
  })

  it('respeita readOnly, offline e activity frozen/tryStart null', async () => {
    routeFetch({
      'GET /api/progress/cosmetics': () => Response.json(makeCosmetics()),
    })

    const { rerender } = renderWithI18n(<DojoCosmeticsPanel readOnly scope={scope} />)
    await screen.findByTestId('cosmetics-current-loadout')
    expect(screen.getByTestId('cosmetics-readonly-notice')).toBeVisible()
    expect(screen.getByTestId('cosmetic-action-title_initiate')).toBeDisabled()

    // Modo ativo mas offline
    rerender(<DojoCosmeticsPanel scope={scope} />)
    act(() => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      window.dispatchEvent(new Event('offline'))
    })
    expect(screen.getByTestId('cosmetic-action-title_initiate')).toBeDisabled()
    act(() => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
      window.dispatchEvent(new Event('online'))
    })
    expect(screen.getByTestId('cosmetic-action-title_initiate')).toBeEnabled()

    // Activity bloqueando tryStart() retorna null sem disparar PATCH
    let snapshot: ActivitySnapshot = { revision: 0, busy: true, frozen: false }
    const activity: ActivityPort = {
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
      tryStart: () => null,
      tryFreeze: () => null,
    }
    const fetchMock = routeFetch({
      'GET /api/progress/cosmetics': () => Response.json(makeCosmetics()),
    })
    rerender(<DojoCosmeticsPanel scope={scope} activity={activity} />)
    fireEvent.click(screen.getByTestId('cosmetic-action-title_initiate'))
    expect(requestsTo(fetchMock, 'PATCH /api/progress/cosmetics')).toHaveLength(0)

    snapshot = { revision: 1, busy: false, frozen: true }
    rerender(<DojoCosmeticsPanel scope={scope} activity={activity} />)
    expect(screen.getByTestId('cosmetic-action-title_initiate')).toBeDisabled()
  })

  it('renderiza codigos e requirement_keys futuros com fallback tolerante em en', async () => {
    const futureCosmetics: CosmeticsRead = {
      equipped_title_code: 'title_future',
      equipped_emblem_code: 'emblem_future',
      titles: [
        {
          code: 'title_future',
          kind: 'title',
          requirement_key: 'future_req',
          unlocked: true,
          equipped: true,
        },
      ],
      emblems: [
        {
          code: 'emblem_future',
          kind: 'emblem',
          requirement_key: 'future_req',
          unlocked: true,
          equipped: true,
        },
      ],
      updated_at: '2026-12-07T15:00:00Z',
    }
    routeFetch({
      'GET /api/progress/cosmetics': () => Response.json(futureCosmetics),
    })

    renderWithI18n(<DojoCosmeticsPanel scope={scope} />, { locale: 'en' })
    expect(await screen.findByTestId('cosmetic-item-title_future')).toHaveTextContent(
      'title_future',
    )
    expect(screen.getByTestId('cosmetic-item-title_future')).toHaveTextContent(
      'Requirement: future_req',
    )
    expect(screen.getByTestId('cosmetic-item-emblem_future')).toHaveTextContent('emblem_future')
  })

  it('exibe estado saving enquanto PATCH esta pendente', async () => {
    let resolvePatch: (res: Response) => void = () => undefined
    routeFetch({
      'GET /api/progress/cosmetics': () => Response.json(makeCosmetics()),
      'PATCH /api/progress/cosmetics': () =>
        new Promise<Response>((resolve) => {
          resolvePatch = resolve
        }),
    })

    renderWithI18n(<DojoCosmeticsPanel scope={scope} />)
    await screen.findByTestId('cosmetics-current-loadout')

    fireEvent.click(screen.getByTestId('cosmetic-action-title_initiate'))
    expect(screen.getByTestId('cosmetics-save-status')).toHaveTextContent('Salvando seleção…')
    expect(screen.getByTestId('cosmetic-action-emblem_lantern_seed')).toBeDisabled()

    await act(async () => {
      resolvePatch(Response.json(makeCosmetics({ equippedTitle: 'title_initiate' })))
    })
    expect(screen.getByTestId('cosmetics-save-status')).toHaveTextContent(
      'Loadout do dojo atualizado.',
    )
  })

  it('toca cosmetic_equip e emite fala cosmeticEquipped somente ao equipar com sucesso', async () => {
    const elements: FakeAudio[] = []
    let failEquip = false
    let current = makeCosmetics()
    routeFetch({
      'GET /api/progress/cosmetics': () => Response.json(current),
      'PATCH /api/progress/cosmetics': (init) => {
        if (failEquip) {
          return Response.json({ code: 'cosmetico_bloqueado', detail: 'locked' }, { status: 409 })
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          equipped_title_code?: string | null
          equipped_emblem_code?: string | null
        }
        current = makeCosmetics({
          equippedTitle:
            'equipped_title_code' in body
              ? (body.equipped_title_code ?? null)
              : current.equipped_title_code,
          equippedEmblem:
            'equipped_emblem_code' in body
              ? (body.equipped_emblem_code ?? null)
              : current.equipped_emblem_code,
        })
        return Response.json(current)
      },
    })

    renderWithI18n(
      <>
        <KairyaBubble />
        <DojoCosmeticsPanel scope={scope} />
      </>,
      {
        audio: {
          storage: memoryStorage({
            'kairyaquest.sound': '{"voice":true,"sfx":true}',
            'kairyaquest.soundInvite': '1',
          }),
          createElement: () => {
            const el = fakeAudio()
            elements.push(el)
            return el
          },
        },
      },
    )

    await screen.findByTestId('cosmetics-current-loadout')

    // Falha ao equipar: nao toca SFX nem fala
    failEquip = true
    await act(async () => {
      fireEvent.click(screen.getByTestId('cosmetic-action-emblem_lantern_seed'))
    })
    expect(elements).toHaveLength(0)

    // Equipar emblema com sucesso: toca cosmetic_equip e fala cosmeticEquipped
    failEquip = false
    await act(async () => {
      fireEvent.click(screen.getByTestId('cosmetic-action-emblem_lantern_seed'))
    })
    expect(screen.getByText('Novo emblema equipado no dojo. Bela escolha.')).toBeVisible()
    const srcsAfterEquip = elements.map((el) => el.src)
    expect(srcsAfterEquip.some((s) => s.endsWith('/audio/sfx/cosmetic_equip.mp3'))).toBe(true)
    expect(srcsAfterEquip.some((s) => s.endsWith('/audio/pt-BR/cosmetic_equipped_1.mp3'))).toBe(
      true,
    )

    // Desequipar: nao toca novo cosmetic_equip
    const countBeforeUnequip = elements.length
    await act(async () => {
      fireEvent.click(screen.getByTestId('cosmetic-action-emblem_lantern_seed'))
    })
    expect(elements).toHaveLength(countBeforeUnequip)
  })
})

describe('EquippedCosmeticBadge', () => {
  it('renderiza direto via prop sem fazer requisicao HTTP', () => {
    const fetchMock = routeFetch({})
    const { rerender } = renderWithI18n(
      <EquippedCosmeticBadge
        cosmetics={makeCosmetics({
          equippedTitle: 'title_initiate',
          equippedEmblem: 'emblem_lantern_seed',
        })}
      />,
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('equipped-cosmetic-badge')).toHaveTextContent('Iniciado da Lanterna')
    expect(screen.getByTestId('cosmetic-emblem')).toHaveAttribute(
      'data-emblem-code',
      'emblem_lantern_seed',
    )

    // Apenas emblema
    rerender(
      <EquippedCosmeticBadge
        cosmetics={makeCosmetics({ equippedEmblem: 'emblem_lantern_seed' })}
      />,
    )
    expect(screen.getByTestId('equipped-cosmetic-badge')).toHaveTextContent('Semente de Lanterna')

    // Vazio com showWhenEmpty=false (oculta) e true (mostra)
    rerender(<EquippedCosmeticBadge cosmetics={makeCosmetics()} />)
    expect(screen.queryByTestId('equipped-cosmetic-badge')).toBeNull()

    rerender(<EquippedCosmeticBadge cosmetics={makeCosmetics()} showWhenEmpty />)
    expect(screen.getByTestId('equipped-cosmetic-badge')).toHaveTextContent('Nenhum equipado')
  })

  it('busca cosmeticos sozinho quando prop cosmetics e omitida e suporta refresh via ref', async () => {
    let call = 0
    routeFetch({
      'GET /api/progress/cosmetics': () => {
        call += 1
        return Response.json(
          makeCosmetics({
            equippedTitle: call === 1 ? 'title_initiate' : 'title_keeper',
            unlockedTitles: ['title_initiate', 'title_keeper'],
          }),
        )
      },
    })

    const ref = createRef<EquippedCosmeticBadgeHandle>()
    renderWithI18n(<EquippedCosmeticBadge ref={ref} />)
    expect(screen.queryByTestId('equipped-cosmetic-badge')).toBeNull()

    expect(await screen.findByTestId('equipped-cosmetic-badge')).toHaveTextContent(
      'Iniciado da Lanterna',
    )

    await act(async () => {
      ref.current?.refresh()
    })
    expect(await screen.findByTestId('equipped-cosmetic-badge')).toHaveTextContent(
      'Guardião do Primeiro Passo',
    )
  })
})
