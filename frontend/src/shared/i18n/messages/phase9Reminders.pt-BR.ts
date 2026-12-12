/** Textos da Fase 9: lembretes por Web Push em Conta → Preferências. */
export const phase9RemindersPtBR = {
  'reminders.title': 'Lembretes',
  'reminders.intro': 'A Kairya avisa uma vez por dia, só se houver algo pendente.',
  'reminders.loading': 'Carregando seus lembretes…',
  'reminders.load.offline': 'Sem conexão. Confira sua internet para ver seus lembretes.',
  'reminders.load.failed': 'Não foi possível carregar seus lembretes agora.',
  'reminders.load.retry': 'Tentar novamente',

  'reminders.enable': 'Ativar neste aparelho',
  'reminders.enabling': 'Ativando…',
  'reminders.enable.hour': 'Chega às {hour}; você pode mudar depois.',
  'reminders.enable.startsTomorrow': 'Começa amanhã, às {hour}.',
  'reminders.active': 'Ativo neste aparelho.',
  'reminders.activePaused': 'Ativo neste aparelho, em pausa.',
  'reminders.activeQuietHours': 'Ativo neste aparelho, em silêncio às {hour}.',
  'reminders.enable.offline': 'Sem conexão. Confira sua internet e toque em ativar de novo.',
  'reminders.enable.dismissed':
    'O navegador ainda precisa da sua permissão. Toque em ativar de novo e escolha Permitir.',
  'reminders.enable.rateLimited': 'Muitas tentativas seguidas. Espere um pouco e tente de novo.',
  'reminders.enable.unavailable':
    'O servidor não pode enviar lembretes agora. Tente de novo mais tarde.',
  'reminders.enable.browserTimeout':
    'O navegador não respondeu. Feche o app, abra de novo e toque em ativar.',
  'reminders.enable.failed': 'Não foi possível ativar agora. Tente de novo em instantes.',

  'reminders.ios.intro': 'No iPhone e no iPad, os lembretes chegam pelo app na Tela de Início:',
  'reminders.ios.share': 'Toque em Compartilhar no navegador.',
  'reminders.ios.add': 'Escolha Adicionar à Tela de Início.',
  'reminders.ios.open': 'Abra o KairyaQuest por lá e volte a esta tela.',
  'reminders.ios.version': 'É preciso ter o iOS 16.4 ou mais novo.',
  'reminders.denied':
    'Os avisos estão bloqueados para este site. Libere as notificações nas configurações do navegador e volte aqui.',
  'reminders.deniedIos':
    'Os avisos estão bloqueados. Abra Ajustes > Notificações > KairyaQuest, permita as notificações e volte aqui.',
  'reminders.unsupported':
    'Este navegador não recebe avisos. Abra o KairyaQuest em outro navegador ou aparelho para ativar.',

  'reminders.hour.label': 'Hora do aviso (horário de Brasília)',
  'reminders.hour.help':
    'Na tela bloqueada aparece só o tipo de pendência e a quantidade, sem nomes.',
  'reminders.hour.saved': 'Horário salvo: {hour}.',
  'reminders.hour.savedTomorrow': 'Horário salvo: {hour}. Começa amanhã.',
  'reminders.hour.savedPaused':
    'Horário salvo: {hour}. Nada será enviado: os lembretes estão em pausa.',
  'reminders.hour.savedQuietHours':
    'Horário salvo: {hour}. Nada será enviado: ele cai na sua janela silenciosa.',
  'reminders.hour.failed': 'Não foi possível salvar. O horário continua {hour}.',
  'reminders.hour.unconfirmed':
    'Não deu para confirmar se o novo horário foi salvo. Toque em Tentar novamente para ver o que está valendo.',

  'reminders.blocked.announcePaused': 'Nada será enviado: os lembretes estão em pausa.',
  'reminders.blocked.announceQuietHours': 'Nada será enviado: {hour} cai na sua janela silenciosa.',
  'reminders.blocked.paused':
    'Lembretes em pausa: nada será enviado. Para voltar a receber, desmarque a pausa no formulário abaixo e salve.',
  'reminders.blocked.quietHours':
    'Nada será enviado: {hour} cai na sua janela silenciosa. Escolha outro horário ou mude a janela no formulário abaixo.',

  'reminders.devices.title': 'Aparelhos',
  'reminders.device.item': '{platform}, {opened}',
  'reminders.device.itemThis': '{platform}, {opened} (este)',
  'reminders.device.openedToday': 'aberto hoje',
  'reminders.device.openedYesterday': 'aberto ontem',
  'reminders.device.openedDaysAgo': 'aberto há {days} dias',
  'reminders.platform.ios': 'iPhone ou iPad',
  'reminders.platform.android': 'Android',
  'reminders.platform.macos': 'Mac',
  'reminders.platform.windows': 'Windows',
  'reminders.platform.linux': 'Linux',
  'reminders.platform.other': 'Outro aparelho',

  'reminders.turnOff': 'Desligar',
  'reminders.turnOff.name': 'Desligar {device}',
  'reminders.turnOff.doneThis': 'Lembretes desligados neste aparelho.',
  'reminders.turnOff.doneOther':
    'Lembretes desligados em {platform}. Só dá para religar pelo próprio aparelho.',
  'reminders.turnOff.browserTimeout':
    'O navegador não respondeu. Confira abaixo se este aparelho ainda aparece ligado.',
  'reminders.turnOff.offlineThis':
    'Sem conexão. Não deu para desligar: os lembretes continuam ativos neste aparelho.',
  'reminders.turnOff.offlineOther':
    'Sem conexão. Não deu para desligar: os lembretes continuam ativos em {platform}.',
  'reminders.turnOff.failedThis':
    'Não foi possível desligar agora: os lembretes continuam ativos neste aparelho. Tente de novo.',
  'reminders.turnOff.failedOther':
    'Não foi possível desligar agora: os lembretes continuam ativos em {platform}. Tente de novo.',

  'reminders.test': 'Enviar um teste',
  'reminders.test.sending': 'Enviando…',
  'reminders.test.sent': 'Teste enviado. Ele chega em instantes.',
  'reminders.test.expired':
    'Este aparelho não está mais inscrito. Ative de novo para voltar a receber.',
  'reminders.test.rateLimited': 'Muitos testes em pouco tempo. Espere um pouco e tente de novo.',
  'reminders.test.pushFailed':
    'O serviço de avisos do navegador não aceitou o teste. Tente de novo em alguns minutos.',
  'reminders.test.offline': 'Sem conexão. Não deu para confirmar o envio do teste.',
  'reminders.test.failed': 'Não foi possível enviar o teste agora. Tente de novo em instantes.',

  'reminders.updating': 'Há uma atualização do app em andamento. Tente de novo em instantes.',

  'reminders.offer.question': 'Quer que eu avise com o app fechado?',
  'reminders.offer.configure': 'Configurar',
  'reminders.offer.notNow': 'Agora não',
  'reminders.offer.dismissed':
    'Tudo bem. Se mudar de ideia, ative em Conta, Preferências da Kairya, Lembretes.',

  'legal.privacy.section.services.reminders':
    'Lembretes no aparelho: o lembrete diário é opcional e só funciona se você ativar. O aviso passa pelo serviço de notificações do seu navegador (Google, Apple, Mozilla ou Microsoft) com o conteúdo criptografado, e mostra só o tipo de pendência e quantidades, sem nomes de missões nem de baralhos. Para entregar o aviso, guardamos o endereço e as chaves de criptografia que o navegador criou para o aparelho, a plataforma e as datas de ativação e do último uso, até você desligar ou passar 30 dias sem abrir o app nele. O horário escolhido fica na sua conta. Para desligar, abra Conta, Preferências da Kairya, Lembretes e toque em Desligar.',
} as const
