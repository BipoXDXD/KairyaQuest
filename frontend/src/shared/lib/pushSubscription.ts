/**
 * Cancela a inscrição de push deste navegador. Nunca rejeita: quem chama está
 * saindo da conta ou desligando o lembrete, e isso não pode parar por aqui.
 */
export async function dropPushSubscription(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    const subscription = await registration?.pushManager.getSubscription()
    await subscription?.unsubscribe()
  } catch {
    // Sem suporte, ou o navegador recusou: não há mais o que fazer deste lado.
  }
}
