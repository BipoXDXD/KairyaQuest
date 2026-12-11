import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('downloadFile', () => {
  it('cria o Blob com o tipo, clica no link com o nome do arquivo e o remove na hora', async () => {
    const { createObjectURL } = stubObjectUrl()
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
    expect(document.querySelector('a[download]')).toBeNull()
  })

  it('só revoga a URL 60 s depois, para o navegador que lê o Blob mais tarde', () => {
    const { revokeObjectURL } = stubObjectUrl()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)

    downloadFile(file)

    vi.advanceTimersByTime(59_999)
    expect(revokeObjectURL).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:test-url')
  })

  it('quando o clique lança, revoga a URL e remove o link na hora, uma vez só', () => {
    const { revokeObjectURL } = stubObjectUrl()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('clique bloqueado')
    })

    expect(() => downloadFile(file)).toThrow('clique bloqueado')

    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:test-url')
    expect(document.querySelector('a[download]')).toBeNull()
    vi.runAllTimers()
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
  })
})
