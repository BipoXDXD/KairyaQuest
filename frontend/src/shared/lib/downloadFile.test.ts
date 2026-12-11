import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadFile } from './downloadFile'

const file = {
  content: '{"schema_version":1}',
  filename: 'kairyaquest-export-2026-12-11.json',
  mediaType: 'application/json; charset=utf-8',
}

function stubObjectUrl() {
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:test-url')
  const revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })
  return { createObjectURL, revokeObjectURL }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('downloadFile', () => {
  it('cria o Blob com o tipo, clica no link com o nome do arquivo e limpa tudo', async () => {
    const { createObjectURL, revokeObjectURL } = stubObjectUrl()
    const clicked: { href: string; download: string; attached: boolean }[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({ href: this.href, download: this.download, attached: this.isConnected })
    })

    downloadFile(file)

    const blob = createObjectURL.mock.calls[0][0]
    expect(blob.type).toBe(file.mediaType)
    expect(await blob.text()).toBe(file.content)
    expect(clicked).toEqual([{ href: 'blob:test-url', download: file.filename, attached: true }])
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:test-url')
    expect(document.querySelector('a[download]')).toBeNull()
  })

  it('revoga a URL e remove o link mesmo quando o clique lança', () => {
    const { revokeObjectURL } = stubObjectUrl()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('clique bloqueado')
    })

    expect(() => downloadFile(file)).toThrow('clique bloqueado')

    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:test-url')
    expect(document.querySelector('a[download]')).toBeNull()
  })
})
