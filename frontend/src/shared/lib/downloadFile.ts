export interface DownloadableFile {
  content: string
  filename: string
  mediaType: string
}

/**
 * Quanto a URL do Blob vive depois do clique. O clique só pede o download:
 * alguns navegadores leem o Blob mais tarde, e revogar antes perderia o arquivo
 * sem erro nenhum.
 */
const REVOKE_DELAY_MS = 60_000

/** Entrega um texto já em memória como arquivo, pelo download do navegador. */
export function downloadFile({ content, filename, mediaType }: DownloadableFile): void {
  const url = URL.createObjectURL(new Blob([content], { type: mediaType }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  try {
    link.click()
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  } finally {
    link.remove()
  }
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS)
}
