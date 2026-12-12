import { ApiError } from '../../shared/api/client'
import type { MessageKey } from '../../shared/i18n/catalog'
import { downloadFile } from '../../shared/lib/downloadFile'
import type { SessionScope } from '../../shared/types/account'
import { fetchAccountExport } from './privacyApi'
import { createSessionTask } from './sessionTask'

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

/** Baixa o arquivo e devolve o nome com que ele foi salvo. */
async function runExport(scope: SessionScope): Promise<string> {
  const { content, filename } = await fetchAccountExport(scope)
  downloadFile({ content, filename, mediaType: 'application/json' })
  return filename
}

/** O download dos dados da conta. */
export const { start: startAccountExport, useTask: useAccountExport } = createSessionTask(
  runExport,
  exportErrorKey,
)
