/**
 * Espera a promessa terminar, bem ou mal, por no máximo `ms`. Nunca rejeita:
 * `false` diz que o prazo acabou antes. A operação segue rodando.
 */
export function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms)
    const settled = () => {
      clearTimeout(timer)
      resolve(true)
    }
    promise.then(settled, settled)
  })
}
