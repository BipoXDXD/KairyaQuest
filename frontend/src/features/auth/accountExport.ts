import { useSyncExternalStore } from 'react'
import { ApiError } from '../../shared/api/client'
import type { MessageKey } from '../../shared/i18n/catalog'
import { downloadFile } from '../../shared/lib/downloadFile'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import { fetchAccountExport } from './privacyApi'

/**
 * O download dos dados da conta, fora da árvore do React.
 *
 * A aba "Seus dados" desmonta quando o aluno troca de aba ou de área, e o
 * pedido continua. Se a guarda morasse nela, a volta mostraria o botão livre,
 * e outro clique gastaria mais uma das poucas tentativas por hora.
 */
export type AccountExportState =
  | { status: 'idle' }
  | { status: 'downloading' }
  | { status: 'saved'; filename: string }
  | { status: 'failed'; errorKey: MessageKey }

const IDLE: AccountExportState = { status: 'idle' }

// Só a sessão atual importa: o download de outra nunca aparece para esta.
let current: { sessionId: string; state: AccountExportState } | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function stateOf(sessionId: string): AccountExportState {
  return current?.sessionId === sessionId ? current.state : IDLE
}

function publish(sessionId: string, state: AccountExportState): void {
  current = { sessionId, state }
  for (const listener of listeners) listener()
}

function exportErrorKey(error: unknown): MessageKey {
  if (error instanceof ApiError) {
    if (error.status === 429) return 'auth.data.export.error.rateLimited'
    if (error.kind === 'timeout') return 'auth.data.export.error.timeout'
    if (error.kind === 'network' || error.kind === 'interrupted') {
      return 'auth.data.export.error.network'
    }
  }
  return 'auth.data.export.error.generic'
}

async function runExport(scope: SessionScope): Promise<AccountExportState> {
  try {
    const { content, filename } = await fetchAccountExport(scope)
    downloadFile({ content, filename, mediaType: 'application/json' })
    return { status: 'saved', filename }
  } catch (error) {
    return { status: 'failed', errorKey: exportErrorKey(error) }
  }
}

/**
 * Baixa o arquivo, um por vez em cada sessão. Segura a atualização do app até
 * terminar; se ela já começou, não faz nada, e a tela explica a pausa.
 */
export async function startAccountExport(
  scope: SessionScope,
  activity: ActivityPort,
): Promise<void> {
  const { sessionId } = scope
  if (stateOf(sessionId).status === 'downloading') return
  const release = activity.tryStart()
  if (release === null) return
  publish(sessionId, { status: 'downloading' })
  const outcome = await runExport(scope)
  release()
  // Outra sessão pode ter começado o próprio download nesse meio-tempo.
  if (current?.sessionId === sessionId) publish(sessionId, outcome)
}

export function useAccountExport(sessionId: string): AccountExportState {
  return useSyncExternalStore(subscribe, () => stateOf(sessionId))
}
