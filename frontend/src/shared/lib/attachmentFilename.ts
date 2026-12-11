/** O nome do anexo no `Content-Disposition`, ou `null` se a resposta não o traz. */
export function attachmentFilename(headers: Headers): string | null {
  return /filename="([^"]+)"/.exec(headers.get('Content-Disposition') ?? '')?.[1] ?? null
}
