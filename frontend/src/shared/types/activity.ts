/** P2 injeta esta porta nos produtores antes de qualquer efeito; implementação fica em pwa. */
export type ActivitySnapshot = Readonly<{
  revision: number
  busy: boolean
  frozen: boolean
}>
export interface ActivityPort {
  getSnapshot(): ActivitySnapshot
  subscribe(listener: () => void): () => void
  tryStart(): (() => void) | null
  tryFreeze(expectedRevision: number): (() => void) | null
}
