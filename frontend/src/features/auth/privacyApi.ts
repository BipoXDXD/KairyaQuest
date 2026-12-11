import { ApiError, MUTATION_TIMEOUT_MS, postJson, requestText } from '../../shared/api/client'
import { attachmentFilename } from '../../shared/lib/attachmentFilename'
import type { SessionScope } from '../../shared/types/account'
import { invalid, object, publicOptions, uuid } from './api'

/**
 * O prazo do arquivo, maior que o de uma leitura comum: o servidor lê o
 * histórico inteiro da conta, e desistir cedo gastaria uma das tentativas por
 * hora. Fica abaixo dos 90 s do `proxy_read_timeout` do nginx.
 */
const EXPORT_TIMEOUT_MS = 60_000

export interface AccountExport {
  content: string
  filename: string
}

/**
 * Busca o arquivo com os dados da conta, como texto intacto.
 *
 * O nome vem do `Content-Disposition`. Sem ele, a resposta não é o arquivo
 * prometido (um proxy pode ter respondido no lugar da API), e salvar o corpo
 * daria à pessoa um arquivo errado com cara de certo.
 */
export async function fetchAccountExport(scope: SessionScope): Promise<AccountExport> {
  const { text, headers } = await requestText('/me/export', {
    scope,
    timeoutMs: EXPORT_TIMEOUT_MS,
  })
  const filename = attachmentFilename(headers)
  if (filename === null) {
    throw new ApiError('A exportação chegou sem nome de arquivo.', 200, null, { kind: 'format' })
  }
  return { content: text, filename }
}

/**
 * Confirma a exclusão com o token do link, com ou sem sessão aberta. Repetir um
 * token já aceito devolve a mesma resposta, então repetir após falha é seguro.
 */
export async function confirmAccountDeletion(
  token: string,
  csrfToken: string,
): Promise<{ accountId: string }> {
  const data = object(
    await postJson('/account-deletion/confirm', { token }, publicOptions(csrfToken)),
  )
  if (data.status !== 'deleted') return invalid()
  return { accountId: uuid(data.account_id) }
}

/**
 * Pede o link de exclusão para o e-mail da própria conta. Nada é apagado aqui.
 *
 * Um `2xx` sem o `accepted` não veio da API, e dizer "pedido recebido" seria
 * uma promessa sem base.
 */
export async function requestAccountDeletion(scope: SessionScope): Promise<void> {
  const answer = await postJson<{ status?: unknown } | null>(
    '/me/deletion-request',
    {},
    { scope, timeoutMs: MUTATION_TIMEOUT_MS },
  )
  if (answer?.status !== 'accepted') {
    throw new ApiError('O pedido de exclusão voltou num formato inesperado.', 200, null, {
      kind: 'format',
    })
  }
}
