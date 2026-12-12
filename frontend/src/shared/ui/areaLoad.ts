/** O arquivo de uma área não carregou: sumiu num deploy, ou a rede caiu. */
export class AreaLoadError extends Error {
  override readonly name = 'AreaLoadError'
}

/**
 * Marca a falha de um `import()` na origem. Cada navegador escreve a mensagem do
 * seu jeito (Chromium, Firefox e Safari), então o texto não serve para reconhecer.
 */
export async function loadArea<T>(module: Promise<T>): Promise<T> {
  try {
    return await module
  } catch (cause) {
    throw new AreaLoadError('area file did not load', { cause })
  }
}
