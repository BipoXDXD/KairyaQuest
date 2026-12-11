export interface DownloadableFile {
  content: string
  filename: string
  mediaType: string
}

/** Entrega um texto já em memória como arquivo, pelo download do navegador. */
export function downloadFile({ content, filename, mediaType }: DownloadableFile): void {
  const url = URL.createObjectURL(new Blob([content], { type: mediaType }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    URL.revokeObjectURL(url)
  }
}
