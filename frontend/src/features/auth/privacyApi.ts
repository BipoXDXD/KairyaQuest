import { ApiError, requestText } from '../../shared/api/client'
import type { SessionScope } from '../../shared/types/account'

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
  const { text, headers } = await requestText('/me/export', { scope })
  const filename = /filename="([^"]+)"/.exec(headers.get('Content-Disposition') ?? '')?.[1]
  if (filename === undefined) {
    throw new ApiError('A exportação chegou sem nome de arquivo.', 200, null, { kind: 'format' })
  }
  return { content: text, filename }
}
