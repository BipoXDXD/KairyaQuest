import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import axe from 'axe-core'
import { IDBFactory, IDBKeyRange, IDBDatabase, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithI18n } from '../../test/i18n'
import { openLocalDatabase, type LocalDatabase } from '../../shared/storage/localDatabase'
import { readDraft, saveDraft, type DraftKind } from '../../shared/storage/draftRepository'
import { listOperations, prepareOperation } from '../../shared/storage/pendingOperations'
import { requestResult } from '../../shared/storage/codecs'
import * as draftStorage from '../../shared/storage/draftRepository'
import * as operationStorage from '../../shared/storage/pendingOperations'
import * as sessionBridge from '../../shared/storage/localSessionBridge'
import { LocalStorageError, type LocalStorageErrorCode } from '../../shared/storage/types'
import { DraftsHub } from './DraftsHub'

const scope = { accountId: 'a', sessionId: 'sa', epoch: 1, offlineUntil: '2035-01-01T00:00:00Z' }
const otherScope = { ...scope, accountId: 'b', sessionId: 'sb', epoch: 2 }
const codec = {
  decode(value: unknown) {
    if (
      typeof value !== 'object' ||
      value === null ||
      !('text' in value) ||
      typeof value.text !== 'string'
    )
      throw new Error('invalid')
    return { text: value.text }
  },
  encode: (value: { text: string }) => value,
}
const updatedAt = '2026-12-05T12:00:00.000Z'
function input(kind: DraftKind = 'tutor-message', resourceKey = 'opaque-chat') {
  return {
    kind,
    resourceKey,
    payload: { text: 'texto privado' },
    updatedAt,
    expiresAt: '2027-01-04T12:00:00.000Z',
  }
}
async function pending(operationId: string, state: 'prepared' | 'unknown' = 'unknown') {
  await prepareOperation(scope, {
    ownerId: 'a',
    kind: 'tutor-message',
    resourceKey: 'opaque-chat',
    operationId,
    requestBody: { text: 'pedido privado' },
    fingerprint: operationId,
    state,
    createdAt: updatedAt,
  })
}
let db: LocalDatabase
beforeEach(async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(updatedAt))
  db = await openLocalDatabase()
  await db.activateSession(scope)
})
afterEach(() => {
  db.close()
  vi.unstubAllGlobals()
})

describe('hub local de rascunhos', () => {
  it('abre quatro tipos por metadados sem expor payload, identidade ou alterar URL', async () => {
    const kinds = ['tutor-message', 'evidence', 'reschedule', 'weekly-plan'] as const
    for (const kind of kinds) await saveDraft(scope, input(kind, 'opaque-' + kind), null, codec)
    const opened: unknown[] = []
    const location = window.location.href
    renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={(target) => {
          opened.push(target)
        }}
      />,
    )
    const list = await screen.findByRole('list', { name: 'Rascunhos disponíveis' })
    for (const button of within(list).getAllByRole('button', { name: /Abrir/ })) {
      fireEvent.click(button)
      await waitFor(() =>
        expect(opened).toHaveLength(
          within(list).getAllByRole('button', { name: /Abrir/ }).indexOf(button) + 1,
        ),
      )
    }
    expect(opened).toEqual(
      expect.arrayContaining([
        { kind: 'tutor-message', resourceKey: 'opaque-tutor-message' },
        { kind: 'evidence', resourceKey: 'opaque-evidence' },
        { kind: 'reschedule', resourceKey: 'opaque-reschedule' },
        { kind: 'weekly-plan', resourceKey: 'opaque-weekly-plan' },
      ]),
    )
    expect(document.body).not.toHaveTextContent('texto privado')
    expect(document.body).not.toHaveTextContent('opaque-')
    expect(window.location.href).toBe(location)
  })
  it('cancelar descarte mantém draft e todos os pedidos desconhecidos', async () => {
    await saveDraft(scope, input(), null, codec)
    await pending('op-1')
    await pending('op-2')
    renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: /Descartar rascunho/ }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(
      'Pedidos preparados e com resultado desconhecido serão preservados',
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect((await readDraft(scope, 'opaque-chat', codec))?.payload.text).toBe('texto privado')
    expect(await listOperations(scope)).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: /Retomar pedidos/ })).toHaveLength(1)
    expect(screen.getAllByText('Resultado desconhecido')).toHaveLength(2)
  })
  it('confirma descarte por CAS e preserva pedido com identidade e corpo exatos', async () => {
    await saveDraft(scope, input(), null, codec)
    await pending('op-1')
    renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: /Descartar rascunho/ }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Descartar rascunho' }),
    )
    await screen.findByText('Rascunho descartado deste dispositivo.')
    expect(await readDraft(scope, 'opaque-chat', codec)).toBeNull()
    expect(await listOperations(scope)).toEqual([
      expect.objectContaining({ operationId: 'op-1', requestBody: { text: 'pedido privado' } }),
    ])
    expect(screen.getByRole('button', { name: /Retomar pedidos/ })).toBeInTheDocument()
  })
  it('recusa versão alterada por outra aba entre resumo e confirmação', async () => {
    await saveDraft(scope, input(), null, codec)
    renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: /Descartar rascunho/ }))
    await saveDraft(scope, { ...input(), payload: { text: 'mais recente' } }, 1, codec)
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Descartar rascunho' }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('Outra aba alterou os dados')
    expect((await readDraft(scope, 'opaque-chat', codec))?.payload.text).toBe('mais recente')
  })
  it('oculta draft aos 30 dias sem apagar pedidos ou revisão pendente', async () => {
    await saveDraft(scope, input(), null, codec)
    await pending('old-1')
    await pending('old-2', 'prepared')
    await db.withOwnerTransaction(scope, ['review_events'], 'readwrite', async (tx) => {
      await requestResult(
        tx.objectStore('review_events').put({ private: 'review' }, ['a', 'event']),
      )
    })
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-01-04T12:00:00.000Z'))
    renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    await screen.findByText('Nenhum rascunho disponível nesta conta.')
    expect(screen.getAllByRole('button', { name: /Retomar pedidos/ })).toHaveLength(1)
    expect(
      await db.withOwnerTransaction(scope, ['drafts', 'review_events'], 'readonly', async (tx) => [
        await requestResult(tx.objectStore('drafts').count()),
        await requestResult(tx.objectStore('review_events').count()),
      ]),
    ).toEqual([1, 1])
  })
  it('troca de scope remove conteúdo e respostas atrasadas da conta anterior', async () => {
    await saveDraft(scope, input(), null, codec)
    const { rerender } = renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    await screen.findByRole('button', { name: /Abrir rascunho/ })
    await db.activateSession(otherScope)
    rerender(<DraftsHub scope={otherScope} onOpen={() => undefined} />)
    expect(screen.queryByRole('button', { name: /Abrir rascunho/ })).not.toBeInTheDocument()
    await screen.findByText('Nenhum rascunho disponível nesta conta.')
  })
  it('admissão negada na confirmação preserva dados, sem adquirir handle durante decisão', async () => {
    await saveDraft(scope, input(), null, codec)
    let active = 0
    let allowed = true
    const tryStartAction = () => {
      if (!allowed) return null
      active++
      return () => {
        active--
      }
    }
    renderWithI18n(
      <DraftsHub scope={scope} onOpen={() => undefined} tryStartAction={tryStartAction} />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /Descartar rascunho/ }))
    await screen.findByRole('dialog')
    expect(active).toBe(0)
    allowed = false
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Descartar rascunho' }),
    )
    await screen.findByText('Aguarde a operação em andamento e tente novamente.')
    expect((await readDraft(scope, 'opaque-chat', codec))?.revision).toBe(1)
    expect(active).toBe(0)
  })
  it('só anuncia rascunho salvo depois do complete real da transação de leitura', async () => {
    await saveDraft(scope, input(), null, codec)
    let released = false
    let observed!: () => void
    const read = new Promise<void>((resolve) => {
      observed = resolve
    })
    const originalTransaction = IDBDatabase.prototype.transaction
    const originalGetAll = IDBObjectStore.prototype.getAll
    vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      const request = originalGetAll.apply(this, args)
      if (this.name === 'drafts') request.addEventListener('success', observed, { once: true })
      return request
    })
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
      this: IDBDatabase,
      names,
      ...args
    ) {
      const tx = originalTransaction.call(this, names, ...args)
      if (args[0] === 'readonly' && Array.from(tx.objectStoreNames).includes('drafts')) {
        const keepAlive = () => {
          const request = tx.objectStore('drafts').get(['a', 'opaque-chat'])
          request.addEventListener('success', () => {
            if (!released) keepAlive()
          })
        }
        keepAlive()
      }
      return tx
    })
    try {
      renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
      await act(async () => {
        await read
      })
      expect(screen.queryByText('Salvo neste dispositivo')).not.toBeInTheDocument()
    } finally {
      released = true
    }
    expect(await screen.findByText('Salvo neste dispositivo')).toBeInTheDocument()
  })
  it('cancelar remoção de downloads preserva dados; confirmar remove só a conta atual', async () => {
    await db.withOwnerTransaction(scope, ['downloaded_decks'], 'readwrite', async (tx) => {
      await requestResult(
        tx.objectStore('downloaded_decks').put({ snapshot: 'keep-until-confirm' }, ['a', 'deck']),
      )
      await requestResult(
        tx.objectStore('downloaded_decks').put({ snapshot: 'other-owner' }, ['b', 'deck']),
      )
    })
    renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    const remove = await screen.findByRole('button', { name: 'Remover todos os downloads' })
    await waitFor(() => expect(remove).toBeEnabled())
    fireEvent.click(remove)
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancelar' }),
    )
    expect(
      await db.withOwnerTransaction(scope, ['downloaded_decks'], 'readonly', async (tx) =>
        requestResult(tx.objectStore('downloaded_decks').count()),
      ),
    ).toBe(2)
    fireEvent.click(remove)
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remover downloads' }),
    )
    await screen.findByText('Downloads removidos deste dispositivo.')
    expect(
      await db.withOwnerTransaction(scope, ['downloaded_decks'], 'readonly', async (tx) =>
        requestResult<unknown[]>(tx.objectStore('downloaded_decks').getAll()),
      ),
    ).toEqual([{ snapshot: 'other-owner' }])
    expect(screen.getByRole('button', { name: 'Atualizar lista local' })).toHaveFocus()
  })
  it('review inserido após confirmação aberta bloqueia remoção com orientação útil', async () => {
    await db.withOwnerTransaction(scope, ['downloaded_decks'], 'readwrite', async (tx) => {
      await requestResult(tx.objectStore('downloaded_decks').put({}, ['a', 'deck']))
    })
    renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remover todos os downloads' }))
    await screen.findByRole('dialog')
    await db.withOwnerTransaction(scope, ['review_events'], 'readwrite', async (tx) => {
      await requestResult(
        tx.objectStore('review_events').put({ unrecognized: true }, ['a', 'review']),
      )
    })
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Remover downloads' }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('sincronize explicitamente')
    expect(
      await db.withOwnerTransaction(
        scope,
        ['downloaded_decks', 'review_events'],
        'readonly',
        async (tx) => [
          await requestResult(tx.objectStore('downloaded_decks').count()),
          await requestResult(tx.objectStore('review_events').count()),
        ],
      ),
    ).toEqual([1, 1])
  })
  it('readonly recusa descarte confirmado antes de mudar props e não inicia transação', async () => {
    await saveDraft(scope, input(), null, codec)
    const { rerender } = renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: /Descartar rascunho/ }))
    await screen.findByRole('dialog')
    rerender(<DraftsHub scope={scope} onOpen={() => undefined} readOnly />)
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Descartar rascunho' }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('Aguarde a operação')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Rascunhos neste dispositivo' })).toHaveFocus(),
    )
    expect((await readDraft(scope, 'opaque-chat', codec))?.revision).toBe(1)
  })
  it('um gesto de retomar não envia nenhum dos múltiplos pedidos e libera admissão', async () => {
    await pending('op-1')
    await pending('op-2')
    let active = 0
    const opened: unknown[] = []
    renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={(target) => {
          opened.push(target)
        }}
        tryStartAction={() => {
          active++
          return () => {
            active--
          }
        }}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /Retomar pedidos/ }))
    await waitFor(() =>
      expect(opened).toEqual([{ kind: 'tutor-message', resourceKey: 'opaque-chat' }]),
    )
    expect(await listOperations(scope)).toHaveLength(2)
    expect(active).toBe(0)
  })
  it('troca local de conta recusa abrir o resumo antigo sem chamar editor', async () => {
    await saveDraft(scope, input(), null, codec)
    const opened: unknown[] = []
    renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={(target) => {
          opened.push(target)
        }}
      />,
    )
    const open = await screen.findByRole('button', { name: /Abrir rascunho/ })
    await db.activateSession(otherScope)
    fireEvent.click(open)
    expect(await screen.findByRole('alert')).toHaveTextContent('Entre novamente na conta correta')
    expect(opened).toEqual([])
  })
  it('falha do editor é útil e não imprime texto privado da exceção', async () => {
    await saveDraft(scope, input(), null, codec)
    let active = 0
    renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={() => {
          throw new Error('segredo de outra conta')
        }}
        tryStartAction={() => {
          active++
          return () => {
            active--
          }
        }}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /Abrir rascunho/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível concluir')
    expect(document.body).not.toHaveTextContent('segredo de outra conta')
    expect(active).toBe(0)
  })
  it('mostra aviso offline atualizado por eventos e catálogo inglês', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />, {
      locale: 'en',
      strict: true,
    })
    expect(screen.getByText(/You are offline/)).toBeInTheDocument()
    await screen.findByText('No drafts are available for this account.')
    expect(
      screen.getByAltText('Clean study tray with folded blank cards and a jade paperweight'),
    ).toHaveAttribute('src', '/art/empty/drafts.webp')
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    fireEvent(window, new Event('online'))
    expect(screen.queryByText(/You are offline/)).not.toBeInTheDocument()
  })
  it.each([
    ['quota_exceeded', 'espaço local está cheio'],
    ['future_schema', 'formato incompatível'],
    ['invalid_schema', 'formato incompatível'],
    ['upgrade_blocked', 'Outra aba bloqueou'],
    ['stale_session', 'Entre novamente'],
    ['session_expired', 'Entre novamente'],
    ['access_denied', 'não permitiu acessar'],
    ['unavailable', 'não permitiu acessar'],
    ['open_failed', 'Não foi possível concluir'],
  ] as const)(
    'explica erro %s sem anunciar salvamento',
    async (code: LocalStorageErrorCode, text) => {
      vi.spyOn(draftStorage, 'listDrafts').mockRejectedValue(
        new LocalStorageError(code, 'conteúdo privado que não pode aparecer'),
      )
      renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
      expect(await screen.findByRole('alert')).toHaveTextContent(text)
      expect(screen.queryByText('Carregando dados deste dispositivo…')).not.toBeInTheDocument()
      expect(screen.queryByText('Salvo neste dispositivo')).not.toBeInTheDocument()
      expect(document.body).not.toHaveTextContent('conteúdo privado')
    },
  )
  it('atualizar lista recarrega metadados confirmados e não envia conteúdo', async () => {
    renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    await screen.findByText('Nenhum rascunho disponível nesta conta.')
    await saveDraft(scope, input('card-editor'), null, codec)
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar lista local' }))
    expect(
      await screen.findByRole('button', { name: /Abrir rascunho: Cartão de estudo/ }),
    ).toBeInTheDocument()
  })
  it('pedido já reconciliado entre lista e gesto não abre um editor vazio', async () => {
    await pending('op-1')
    const opened: unknown[] = []
    renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={(target) => {
          opened.push(target)
        }}
      />,
    )
    const button = await screen.findByRole('button', { name: /Retomar pedidos/ })
    await operationStorage.settleOperation(scope, 'op-1')
    fireEvent.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent('Outra aba alterou')
    expect(opened).toEqual([])
  })

  it('dois cliques no mesmo turno abrem o editor uma única vez', async () => {
    await saveDraft(scope, input(), null, codec)
    const opened: unknown[] = []
    renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={(target) => {
          opened.push(target)
        }}
      />,
    )
    const open = await screen.findByRole('button', { name: /Abrir rascunho/ })
    act(() => {
      fireEvent.click(open)
      fireEvent.click(open)
    })
    await waitFor(() =>
      expect(opened).toEqual([{ kind: 'tutor-message', resourceKey: 'opaque-chat' }]),
    )
  })
  it('não abre draft alterado após a leitura e mantém a versão nova', async () => {
    await saveDraft(scope, input(), null, codec)
    const opened: unknown[] = []
    renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={(target) => {
          opened.push(target)
        }}
      />,
    )
    const open = await screen.findByRole('button', { name: /Abrir rascunho/ })
    await saveDraft(scope, { ...input(), payload: { text: 'mais novo' } }, 1, codec)
    fireEvent.click(open)
    expect(await screen.findByRole('alert')).toHaveTextContent('Outra aba alterou')
    expect(opened).toEqual([])
    expect((await readDraft(scope, 'opaque-chat', codec))?.revision).toBe(2)
  })
  it('desmontar durante abertura libera admissão sem entregar resultado tardio ao editor', async () => {
    await saveDraft(scope, input(), null, codec)
    let active = 0
    const opened: unknown[] = []
    const { unmount } = renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={(target) => {
          opened.push(target)
        }}
        tryStartAction={() => {
          active++
          return () => {
            active--
          }
        }}
      />,
    )
    const open = await screen.findByRole('button', { name: /Abrir rascunho/ })
    let release!: (value: Awaited<ReturnType<typeof draftStorage.listDrafts>>) => void
    const values = await draftStorage.listDrafts(scope)
    vi.spyOn(draftStorage, 'listDrafts').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    fireEvent.click(open)
    expect(active).toBe(1)
    unmount()
    await act(async () => {
      release(values)
    })
    expect(opened).toEqual([])
    expect(active).toBe(0)
  })
  it('desmontar durante leitura de pedidos não abre editor tardio', async () => {
    await pending('op-1')
    const opened: unknown[] = []
    const { unmount } = renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={(target) => {
          opened.push(target)
        }}
      />,
    )
    const open = await screen.findByRole('button', { name: /Retomar pedidos/ })
    const values = await listOperations(scope)
    let release!: (value: typeof values) => void
    vi.spyOn(operationStorage, 'listOperations').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    fireEvent.click(open)
    unmount()
    await act(async () => {
      release(values)
    })
    expect(opened).toEqual([])
  })
  it('carga inicial tardia não aparece em novo scope e libera a atividade original', async () => {
    await saveDraft(scope, input(), null, codec)
    const oldDrafts = await draftStorage.listDrafts(scope)
    let release!: (value: typeof oldDrafts) => void
    vi.spyOn(draftStorage, 'listDrafts').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    let active = 0
    const tryStartAction = () => {
      active++
      return () => {
        active--
      }
    }
    const { rerender } = renderWithI18n(
      <DraftsHub scope={scope} onOpen={() => undefined} tryStartAction={tryStartAction} />,
    )
    expect(active).toBe(1)
    await db.activateSession(otherScope)
    rerender(
      <DraftsHub scope={otherScope} onOpen={() => undefined} tryStartAction={tryStartAction} />,
    )
    await screen.findByText('Nenhum rascunho disponível nesta conta.')
    await act(async () => {
      release(oldDrafts)
    })
    expect(screen.queryByRole('button', { name: /Abrir rascunho/ })).not.toBeInTheDocument()
    expect(active).toBe(0)
  })
  it('falha tardia após desmontar não vaza alerta e libera o handle', async () => {
    let reject!: (value: Error) => void
    vi.spyOn(draftStorage, 'listDrafts').mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail
        }),
    )
    let active = 0
    const { unmount } = renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={() => undefined}
        tryStartAction={() => {
          active++
          return () => {
            active--
          }
        }}
      />,
    )
    unmount()
    await act(async () => {
      reject(new Error('texto privado'))
    })
    await waitFor(() => expect(active).toBe(0))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
  it('mount readonly avisa bloqueio sem tocar no conteúdo disponível', async () => {
    await saveDraft(scope, input(), null, codec)
    const { rerender } = renderWithI18n(
      <DraftsHub scope={scope} onOpen={() => undefined} readOnly />,
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('Aguarde a operação')
    expect(screen.getByRole('button', { name: 'Atualizar lista local' })).toBeDisabled()
    rerender(<DraftsHub scope={scope} onOpen={() => undefined} />)
    expect(await screen.findByRole('button', { name: /Abrir rascunho/ })).toBeInTheDocument()
    expect((await readDraft(scope, 'opaque-chat', codec))?.revision).toBe(1)
  })
  it('cancelar restaura o invocador mesmo quando o navegador o desfocou durante o resumo', async () => {
    await saveDraft(scope, input(), null, codec)
    renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    const trigger = await screen.findByRole('button', { name: /Descartar rascunho/ })
    trigger.focus()
    fireEvent.click(trigger)
    trigger.blur()
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toHaveFocus()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(trigger).toHaveFocus())
    expect((await readDraft(scope, 'opaque-chat', codec))?.revision).toBe(1)
  })
  it('cancelar durante readonly devolve foco ao título enquanto os botões estão bloqueados', async () => {
    await saveDraft(scope, input(), null, codec)
    const { rerender } = renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: /Descartar rascunho/ }))
    const dialog = await screen.findByRole('dialog')
    rerender(<DraftsHub scope={scope} onOpen={() => undefined} readOnly />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Rascunhos neste dispositivo' })).toHaveFocus(),
    )
    expect((await readDraft(scope, 'opaque-chat', codec))?.revision).toBe(1)
  })
  it('desmontar durante resumo não abre diálogo tardio e libera atividade sem alterar dados', async () => {
    await saveDraft(scope, input(), null, codec)
    let active = 0
    const { unmount } = renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={() => undefined}
        tryStartAction={() => {
          active++
          return () => {
            active--
          }
        }}
      />,
    )
    const trigger = await screen.findByRole('button', { name: /Descartar rascunho/ })
    const summary = await sessionBridge.getLocalLogoutSummary(scope)
    let release!: (value: typeof summary) => void
    vi.spyOn(sessionBridge, 'getLocalLogoutSummary').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    fireEvent.click(trigger)
    expect(active).toBe(1)
    unmount()
    await act(async () => {
      release(summary)
    })
    expect(active).toBe(0)
    expect((await readDraft(scope, 'opaque-chat', codec))?.revision).toBe(1)
  })
  it('desmontar após confirmar ainda espera commit, preserva pedidos e libera atividade', async () => {
    await saveDraft(scope, input(), null, codec)
    await pending('op-1')
    let active = 0
    const { unmount } = renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={() => undefined}
        tryStartAction={() => {
          active++
          return () => {
            active--
          }
        }}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /Descartar rascunho/ }))
    const dialog = await screen.findByRole('dialog')
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const original = draftStorage.discardDraft
    let completed!: () => void
    const committed = new Promise<void>((resolve) => {
      completed = resolve
    })
    vi.spyOn(draftStorage, 'discardDraft').mockImplementationOnce(async (...args) => {
      await gate
      await original(...args)
      completed()
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descartar rascunho' }))
    expect(active).toBe(1)
    unmount()
    await act(async () => {
      release()
      await committed
    })
    expect(active).toBe(0)
    expect(await readDraft(scope, 'opaque-chat', codec)).toBeNull()
    expect(await listOperations(scope)).toHaveLength(1)
  })
  it('desmontar durante atualização pós-descarte conserva o commit e não anuncia na nova tela', async () => {
    await saveDraft(scope, input(), null, codec)
    await pending('op-1')
    let active = 0
    const { unmount } = renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={() => undefined}
        tryStartAction={() => {
          active++
          return () => {
            active--
          }
        }}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /Descartar rascunho/ }))
    const dialog = await screen.findByRole('dialog')
    let release!: (value: Awaited<ReturnType<typeof draftStorage.listDrafts>>) => void
    let entered!: () => void
    const reading = new Promise<void>((resolve) => {
      entered = resolve
    })
    vi.spyOn(draftStorage, 'listDrafts').mockImplementationOnce(() => {
      entered()
      return new Promise((resolve) => {
        release = resolve
      })
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descartar rascunho' }))
    await act(async () => {
      await reading
    })
    expect(active).toBe(1)
    unmount()
    await act(async () => {
      release([])
    })
    await waitFor(() => expect(active).toBe(0))
    expect(await readDraft(scope, 'opaque-chat', codec)).toBeNull()
    expect(await listOperations(scope)).toHaveLength(1)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
  it.each([
    ['pt-BR', 'Abrir rascunho', 'Descartar rascunho', 'Retomar pedidos'],
    ['en', 'Open draft', 'Discard draft', 'Resume requests'],
  ] as const)(
    'rótulos curtos em %s preservam contexto e label-in-name',
    async (locale, open, discard, resume) => {
      await saveDraft(scope, input(), null, codec)
      await pending('op-1')
      renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />, { locale })
      const list = await screen.findByRole('list', {
        name: locale === 'en' ? 'Available drafts' : 'Rascunhos disponíveis',
      })
      const [openButton, discardButton] = within(list).getAllByRole('button')
      expect(openButton).toHaveTextContent(open)
      expect(discardButton).toHaveTextContent(discard)
      expect(openButton.getAttribute('aria-label')).toContain(open + ': ')
      expect(discardButton.getAttribute('aria-label')).toContain(discard + ': ')
      const resumeButton = screen.getByRole('button', { name: new RegExp(resume) })
      expect(resumeButton).toHaveTextContent(resume)
      expect(resumeButton.getAttribute('aria-label')).toContain(resume + ': ')
      expect(openButton.textContent).not.toMatch(/\d/)
      expect(discardButton.textContent).not.toMatch(/\d/)
      expect(resumeButton.textContent).not.toMatch(/\d/)
    },
  )
  it('confirmação aberta não apaga draft recriado pela outra aba na mesma chave', async () => {
    await saveDraft(scope, input(), null, codec)
    renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: /Descartar rascunho/ }))
    const dialog = await screen.findByRole('dialog')
    const peerDb = await openLocalDatabase()
    try {
      const peer = new draftStorage.DraftRepository(peerDb)
      await peer.discardDraft(scope, 'opaque-chat', 1)
      const recreated = await peer.saveDraft(
        scope,
        { ...input(), payload: { text: 'NOVO da outra aba' } },
        null,
        codec,
      )
      fireEvent.click(within(dialog).getByRole('button', { name: 'Descartar rascunho' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('Outra aba alterou os dados')
      expect(recreated.revision).toBe(2)
      expect((await readDraft(scope, 'opaque-chat', codec))?.payload.text).toBe('NOVO da outra aba')
    } finally {
      peerDb.close()
    }
  })

  it('aguarda todas as leituras assentarem antes de liberar handle quando uma falha', async () => {
    vi.spyOn(draftStorage, 'listDrafts').mockRejectedValueOnce(
      new LocalStorageError('unavailable', 'falhou'),
    )
    let releaseOps!: (value: Awaited<ReturnType<typeof operationStorage.listOperations>>) => void
    let opsStarted!: () => void
    const opsReady = new Promise<void>((resolve) => {
      opsStarted = resolve
    })
    vi.spyOn(operationStorage, 'listOperations').mockImplementationOnce(() => {
      opsStarted()
      return new Promise((resolve) => {
        releaseOps = resolve
      })
    })
    let active = 0
    renderWithI18n(
      <DraftsHub
        scope={scope}
        onOpen={() => undefined}
        tryStartAction={() => {
          active += 1
          return () => {
            active -= 1
          }
        }}
      />,
    )
    await opsReady
    await act(async () => {
      await Promise.resolve()
    })
    // listDrafts já rejeitou, mas listOperations continua pendente -> handle não foi liberado
    expect(active).toBe(1)
    await act(async () => {
      releaseOps([])
    })
    await waitFor(() => expect(active).toBe(0))
    expect(await screen.findByRole('alert')).toBeVisible()

    // Tambem propaga rejeicao da leitura do resumo de logout
    vi.spyOn(sessionBridge, 'getLocalLogoutSummary').mockRejectedValueOnce(
      new LocalStorageError('unavailable', 'resumo falhou'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar lista local' }))
    expect(await screen.findByRole('alert')).toBeVisible()
  })

  it('filtra rascunhos por tipo, limpa filtro e passa axe nos estados vazio e filtrado', async () => {
    const view = renderWithI18n(<DraftsHub scope={scope} onOpen={() => undefined} />)
    expect(await screen.findByText('Sem rascunhos salvos')).toBeVisible()
    const emptyArt = screen.getByAltText(
      'Bandeja de estudo limpa com papéis dobrados e peso de jade',
    )
    expect(emptyArt).toHaveAttribute('src', '/art/empty/drafts.webp')
    expect(emptyArt).toHaveClass('rounded-ui', 'border', 'border-border-subtle')
    expect(screen.queryByTestId('drafts-filter-bar')).toBeNull()
    expect((await axe.run(view.container)).violations).toEqual([])

    await saveDraft(scope, input('tutor-message', 'opaque-tutor'), null, codec)
    await saveDraft(scope, input('evidence', 'opaque-ev'), null, codec)
    await saveDraft(scope, input('create-mission', 'opaque-cm'), null, codec)
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar lista local' }))

    const filterBar = await screen.findByTestId('drafts-filter-bar')
    expect(within(filterBar).getByRole('button', { name: 'Todos (3)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(within(filterBar).getByRole('button', { name: /Nova missão manual/ })).toBeVisible()

    fireEvent.click(within(filterBar).getByRole('button', { name: /Evidência de missão/ }))
    const list = screen.getByRole('list', { name: 'Rascunhos disponíveis' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)

    fireEvent.click(within(filterBar).getByRole('button', { name: 'Todos (3)' }))
    expect(
      within(screen.getByRole('list', { name: 'Rascunhos disponíveis' })).getAllByRole('listitem'),
    ).toHaveLength(3)

    fireEvent.click(within(filterBar).getByRole('button', { name: /Evidência de missão/ }))
    const filteredList = screen.getByRole('list', { name: 'Rascunhos disponíveis' })
    expect(within(filteredList).getAllByRole('listitem')).toHaveLength(1)

    // Descartar o único item do filtro ativo mostra estado vazio filtrado com botão Mostrar todos
    fireEvent.click(within(filteredList).getByRole('button', { name: /Descartar rascunho/ }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Descartar rascunho' }),
    )
    expect(await screen.findByText('Nenhum rascunho deste tipo neste dispositivo.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar todos' }))
    expect(
      within(screen.getByRole('list', { name: 'Rascunhos disponíveis' })).getAllByRole('listitem'),
    ).toHaveLength(2)
    expect((await axe.run(view.container)).violations).toEqual([])
  })
})
