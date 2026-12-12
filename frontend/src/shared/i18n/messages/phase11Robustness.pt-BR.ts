/** Textos da Fase 11: cota, fila, opinião e falha geral. */
export const phase11RobustnessPtBR = {
  'ai.quota.remaining.one': 'Resta {count} de {limit} pedidos à Kairya hoje',
  'ai.quota.remaining.other': 'Restam {count} de {limit} pedidos à Kairya hoje',
  'ai.quota.help': 'Perguntas, avaliações e sugestões de cartões contam.',
  'ai.quota.exhausted': 'Seus {limit} pedidos de hoje acabaram. Voltam à meia-noite de Brasília.',
  'ai.quota.serviceExhausted':
    'A Kairya chegou ao limite de hoje para todos. Ela volta à meia-noite de Brasília.',

  'ai.queue.title': 'A Kairya está atendendo outra pessoa.',
  'ai.queue.next': 'Você é o próximo.',
  'ai.queue.ahead.one': '{count} pessoa na sua frente.',
  'ai.queue.ahead.other': '{count} pessoas na sua frente.',
  'ai.queue.wait': 'Espera até 1 min.',
  'ai.queue.cancel': 'Cancelar',
  'ai.queue.busy': 'A Kairya está muito ocupada agora.',
  'ai.queue.refused': 'Os pedidos à Kairya acabaram por hoje. Voltam à meia-noite de Brasília.',
  'ai.queue.lost': 'A conexão caiu na espera pela vez.',
  'ai.queue.left': 'Você saiu da fila.',
  'ai.queue.saved.question': 'Sua pergunta ficou guardada.',
  'ai.queue.saved.evidence': 'Sua entrega ficou guardada.',
  'ai.queue.saved.source': 'Seu texto ficou guardado.',
  'ai.queue.waitingQuestion': 'Pergunta guardada:',

  'ai.tooLarge.message': 'Este texto é longo demais para a Kairya.',
  'ai.tooLarge.recovery': 'Encurte e tente de novo.',
  'ai.tooLarge.evidence.message': 'Esta entrega é longa demais para a Kairya avaliar.',
  'ai.tooLarge.evidence.recovery': 'A missão continua concluída.',

  'flashcards.suggestions.error.tooLarge':
    'Este texto é longo demais para a Kairya. Encurte e tente de novo.',
  'flashcards.suggestions.error.rateLimited':
    'Muitos pedidos ao mesmo tempo. Espere um instante e tente de novo. Seu texto ficou guardado.',

  'feedback.open': 'Enviar opinião',
  'feedback.title': 'Enviar opinião',
  'feedback.label': 'O que você achou, ou o que faltou?',
  'feedback.notice':
    'Vão junto: a tela {screen} e o número da sua conta. A conversa com a Kairya não vai.',
  'feedback.counter': '{count}/{max}',
  'feedback.tooLong.one': 'Passou {count} caractere do limite de {max}. Encurte para enviar.',
  'feedback.tooLong.other': 'Passou {count} caracteres do limite de {max}. Encurte para enviar.',
  'feedback.send': 'Enviar',
  'feedback.sending': 'Enviando…',
  'feedback.close': 'Fechar',
  'feedback.sent': 'Opinião enviada. Obrigada por ajudar a melhorar o app.',
  'feedback.error.offline': 'Sem conexão. Seu texto continua aqui: envie quando a internet voltar.',
  'feedback.error.hourly':
    'Você já enviou várias opiniões nesta hora. Seu texto continua aqui: tente mais tarde.',
  'feedback.error.rate': 'Muitos pedidos ao mesmo tempo. Espere um instante e tente de novo.',
  'feedback.error.rejected':
    'Não deu para guardar este texto. Tire símbolos incomuns e envie de novo.',
  'feedback.error.generic':
    'Não deu para enviar agora. Tentar de novo é seguro: a opinião não vai repetida.',
} as const
