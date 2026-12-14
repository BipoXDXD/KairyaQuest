/**
 * O catalogo de referencia: define as chaves (`MessageKey`). Os textos PT sao
 * os da interface atual, sem reescrita.
 *
 * Convencoes (valem para todas as areas):
 * - chaves planas, com ponto: `<area>.<componente>.<papel>`;
 * - plural em chaves irmas `….one` e `….other` (e `….zero` quando o texto
 *   do zero difere), escolhidas por `plural`;
 * - interpolacao `{nome}`; numero e data chegam ja formatados por `Intl.*`.
 */
import { phase10EvolutionPtBR } from './phase10Evolution.pt-BR'
import { phase11LimitsPtBR } from './phase11Limits.pt-BR'
import { phase11RobustnessPtBR } from './phase11Robustness.pt-BR'
import { phase12IntegrationPtBR } from './phase12Integration.pt-BR'
import { phase12QuizPtBR } from './phase12Quiz.pt-BR'
import { phase3AnalyticsFlashcardsPtBR } from './phase3AnalyticsFlashcards.pt-BR'
import { phase3PrefsShellPtBR } from './phase3PrefsShell.pt-BR'
import { phase4CheckinPtBR } from './phase4Checkin.pt-BR'
import { phase4CosmeticsPtBR } from './phase4Cosmetics.pt-BR'
import { phase4JournalPtBR } from './phase4Journal.pt-BR'
import { phase4ShellPtBR } from './phase4Shell.pt-BR'
import { phase4SubjectsPtBR } from './phase4Subjects.pt-BR'
import { phase5PwaMobilePtBR } from './phase5PwaMobile.pt-BR'
import { phase5TutorToolsPtBR } from './phase5TutorTools.pt-BR'
import { phase6AuthDesktopPtBR } from './phase6AuthDesktop.pt-BR'
import { phase7AccountCampaignsPtBR } from './phase7AccountCampaigns.pt-BR'
import { phase7AreasPtBR } from './phase7Areas.pt-BR'
import { phase7LegalPtBR } from './phase7Legal.pt-BR'
import { phase7ShellHqPtBR } from './phase7ShellHq.pt-BR'
import { phase8PrivacyPtBR } from './phase8Privacy.pt-BR'
import { phase9RemindersPtBR } from './phase9Reminders.pt-BR'

export const ptBR = {
  'shell.locale.label': 'Idioma',
  'shell.locale.ptBR': 'PT, Português (Brasil)',
  'shell.locale.en': 'EN, English',
  'shell.locale.ptBR.endonym': 'Português (Brasil)',
  'shell.locale.en.endonym': 'English',
  'shell.locale.saveFailed':
    'Não foi possível salvar o idioma {language}. O servidor não confirmou a troca. Tente de novo.',
  // Falas gravadas da Kairya (F6): fonte da legenda e do roteiro da F8.
  // Sem número, nome nem placeholder: o específico vai só na legenda.
  'kairya.lines.greet_morning_1': 'Bom dia. Qual é o primeiro passo de hoje?',
  'kairya.lines.greet_morning_2': 'Bom dia. Começa pelo mais fácil e aquece.',
  'kairya.lines.greet_afternoon_1': 'Boa tarde. Bom te ver. O que cabe agora?',
  'kairya.lines.greet_afternoon_2': 'Boa tarde. Um bloco curto já conta como treino.',
  'kairya.lines.greet_evening_1': 'Boa noite. Bom te ver. Qual é o passo de hoje?',
  'kairya.lines.greet_evening_2': 'Boa noite. Pouco tempo? Escolhe uma coisa só.',
  'kairya.lines.mission_done_1': 'Feito. Isso é treino de verdade.',
  'kairya.lines.mission_done_2': 'Mais um passo dado. Treino bem feito.',
  'kairya.lines.mission_done_3': 'Concluído. Respira e escolhe o próximo.',
  'kairya.lines.mission_done_4': 'Isso. Constância se constrói assim.',
  'kairya.lines.weekly_trial_done_1': 'Prova da semana vencida. Você treinou para isso.',
  'kairya.lines.weekly_trial_done_2': 'Desafio maior concluído. Foi a semana inteira de treino.',
  'kairya.lines.level_up_1': 'Você construiu isso, dia após dia.',
  'kairya.lines.level_up_2': 'Subiu de nível. A base ficou mais forte.',
  'kairya.lines.level_up_3': 'Nível novo. Foi treino, não sorte.',
  'kairya.lines.achievement_1': 'Mais uma marca no caminho. Ela é sua.',
  'kairya.lines.achievement_2': 'Conquista nova. Ela conta o que você fez.',
  'kairya.lines.achievement_3': 'Isso merece registro. Você fez acontecer.',
  'kairya.lines.eval_meets_1': 'Atende. Pode seguir para o próximo passo.',
  'kairya.lines.eval_meets_2': 'Atende. A evidência mostra o que você aprendeu.',
  'kairya.lines.eval_partial_1': 'Quase lá. Veja o que falta e ajuste.',
  'kairya.lines.eval_partial_2': 'Tem base boa aqui. Falta um pedaço; vamos completar?',
  'kairya.lines.eval_not_meets_1': 'Ainda não atende. Vamos olhar juntos o que falta?',
  'kairya.lines.eval_not_meets_2': 'Ainda não. Começa pelo ponto que a avaliação apontou.',
  'kairya.lines.streak_kept_1': 'Mais um dia de treino. É assim que se constrói.',
  'kairya.lines.streak_kept_2': 'Treino do dia feito. O ritmo está aparecendo.',
  'kairya.lines.comeback_1': 'A sequência zerou. O que você aprendeu, não. Vamos de novo hoje?',
  'kairya.lines.comeback_2': 'Bom te ver de volta. Um passo pequeno hoje recomeça.',
  'kairya.lines.week_plan_created_1': 'Plano feito. Agora é um dia de cada vez.',
  'kairya.lines.week_plan_created_2': 'Semana montada. Começa pelo treino de hoje.',
  'kairya.lines.proposal_accepted_1': 'Combinado. Está na sua lista.',
  'kairya.lines.proposal_accepted_2': 'Acordo feito. Começa por ela quando quiser.',
  'kairya.lines.tutor_offline_1': 'Perdi a conexão. Vamos tentar de novo daqui a pouco?',
  'kairya.lines.tutor_offline_2': 'Não consegui responder agora. Tenta de novo em instantes.',
  'kairya.lines.farewell_1': 'Bom treino hoje. Descansar também é parte dele.',
  'kairya.lines.farewell_2': 'Por hoje está bom. Amanhã a gente continua.',
  'kairya.lines.focus_paused_1': 'Pausa feita. O bloco fica guardado até você voltar.',
  'kairya.lines.focus_resumed_1': 'De volta ao foco. Segue do ponto onde parou.',
  'kairya.lines.flashcards_done_1': 'Revisão concluída. O que ficou firme hoje dura mais.',
  'kairya.lines.flashcards_done_2': 'Cartas em dia. Amanhã você colhe o que revisou.',
  'kairya.lines.deck_imported_1':
    'Baralho pronto na mesa. Quando quiser, começamos a primeira rodada de revisão.',
  'kairya.lines.prefs_saved_1':
    'Preferências guardadas. Vou respeitar seu ritmo e seu horário de descanso.',
  'kairya.lines.subject_unlocked_1': 'Nova matéria destravada no mapa. O caminho acabou de abrir.',
  'kairya.lines.subject_mastered_1': 'Matéria dominada. Você fechou esse ciclo com firmeza.',
  'kairya.lines.cosmetic_equipped_1': 'Novo emblema equipado no dojo. Bela escolha.',
  'kairya.lines.checkin_prompt_1': 'Que tal um passo curto agora para retomar o ritmo?',
  'kairya.lines.journal_milestone_1': 'Mais um marco registrado no diário. Dá para ver a evolução.',
  'kairya.lines.quiz_start_1': 'Simulado aberto. Responde com calma, uma pergunta de cada vez.',
  'kairya.lines.quiz_time_up_1': 'O tempo acabou. Vamos ver o que você já construiu.',
  'kairya.lines.quiz_grading_1': 'Agora compara com o gabarito. Marca com honestidade, sem dureza.',
  'kairya.lines.quiz_done_1': 'Simulado concluído. Agora você sabe o que já está firme.',
  'kairya.lines.quiz_done_2': 'Feito. Cada resposta de hoje mostra por onde seguir.',
  'kairya.lines.quiz_requeued_1': 'Esses cartões voltam hoje. Um de cada vez, eles firmam.',
  'kairya.face.neutral': 'Kairya, serena, com as mãos juntas à frente',
  'kairya.face.listening': 'Kairya ouve com a cabeça inclinada e a mão no queixo',
  'kairya.face.thinking': 'Kairya pensa, com os olhos para o alto e a mão sob o queixo',
  'kairya.face.celebrating': 'Kairya comemora, de punho erguido e sorriso aberto',
  'kairya.face.concerned': 'Kairya, atenta e preocupada, com a mão aberta oferecendo ajuda',
  'kairya.turntable.alt': 'A Kairya gira e comemora o seu novo nível',
  'kairya.turntable.placeholderAlt': 'A Kairya comemora o seu novo nível',
  'kairya.turntable.pause': 'Pausar a animação',
  'kairya.turntable.resume': 'Retomar a animação',
  'kairya.speaker': 'Kairya',
  'kairya.bubble.close': 'Fechar a fala da Kairya',

  'shell.nav.label': 'Áreas',
  'shell.brand.name': 'KairyaQuest',
  'shell.brand.tagline': 'Sua jornada de estudos',
  'shell.area.headquarters': 'Quartel-General',
  'shell.area.campaigns': 'Campanhas',
  'shell.area.flashcards': 'Flashcards',
  'shell.area.drafts': 'Rascunhos',
  'shell.area.sessions': 'Conta e sessões',
  'shell.nav.dueBadge': '{count} para revisar',
  'shell.offlineNotice':
    'Modo offline ativo. Algumas ações remotas ficam indisponíveis até reconectar.',
  'shell.frozenNotice':
    'Atualização em andamento. Edição temporariamente bloqueada para preservar seu trabalho.',
  'shell.notFound.title': 'Página não encontrada',
  'shell.notFound.body': 'Este endereço não corresponde a uma área do KairyaQuest.',
  'shell.notFound.action': 'Ir ao Quartel-General',

  'headquarters.header.title': 'Quartel-General — seu painel de estudos',
  'headquarters.header.subtitle': 'O que está em aberto, com prazo e recompensa.',
  'headquarters.dojo.title': 'Foco no dojo ao anoitecer',
  'headquarters.dojo.subtitle':
    'Um bloco por vez: acompanhe seu progresso, o treino de hoje e as missões em aberto.',

  'ui.dialog.cancel': 'Cancelar',
  'ui.language.short.ptBR': 'PT',
  'ui.language.short.en': 'EN',
  'ui.loading': 'Carregando…',
  'ui.sound.voice': 'Voz da Kairya',
  'ui.sound.sfx': 'Efeitos sonoros',

  'audio.controls.label': 'Som',
  'audio.invite.title': 'Quer ouvir a Kairya?',
  'audio.invite.body':
    'Voz e efeitos são opcionais e as legendas aparecem sempre. Dá para mudar no menu quando quiser.',
  'audio.invite.accept': 'Ligar voz e efeitos',
  'audio.invite.decline': 'Agora não',

  'shared.apiError.network.message': 'Não foi possível falar com o servidor.',
  'shared.apiError.network.recovery': 'Confira a conexão e tente de novo.',
  'shared.apiError.timeout.message': 'O servidor demorou demais para responder.',
  'shared.apiError.timeout.recovery': 'Tente de novo em instantes.',
  'shared.apiError.http.message': 'O servidor não conseguiu atender o pedido.',
  'shared.apiError.http.recovery': 'Tente de novo em instantes.',
  'shared.apiError.format.message': 'A resposta chegou num formato inesperado.',
  'shared.apiError.format.recovery': 'Tente de novo.',
  'shared.apiError.interrupted.message': 'A resposta foi interrompida no caminho.',
  'shared.apiError.interrupted.recovery': 'Tente de novo.',
  'shared.apiError.serverBusy.message': 'O servidor está ocupado agora.',
  'shared.apiError.serverBusy.recovery': 'Tente de novo em alguns segundos.',

  'missions.state.pending': 'Pendente',
  'missions.state.inProgress': 'Em andamento',
  'missions.state.completed': 'Concluída',
  'missions.rescheduleReason.difficulty': 'Dificuldade',
  'missions.rescheduleReason.lackOfTime': 'Falta de tempo',
  'missions.rescheduleReason.priorityChange': 'Mudança de prioridade',

  'missions.failure.refresh': 'Atualize para ver o estado atual.',
  'missions.failure.tryAgain': 'Tente de novo.',
  'missions.failure.notAvailable': 'Esta missão não está mais disponível.',
  'missions.failure.reusedOperation': 'Não foi possível registrar esta tentativa.',

  'missions.completionFailure.notFound.message':
    'Esta missão não está mais no quadro. Ela pode ter sido removida.',
  'missions.completionFailure.notFound.recovery': 'Atualize o quadro para ver as missões atuais.',
  'missions.completionFailure.alreadyCompleted.message': 'Esta missão já estava concluída.',
  'missions.completionFailure.alreadyCompleted.recovery':
    'Atualize o quadro para ver o estado atual.',
  'missions.completionFailure.expired.message':
    'O prazo desta missão já terminou e ela não pode mais ser concluída.',
  'missions.completionFailure.unconfirmed.message': 'Não foi possível confirmar a conclusão.',
  'missions.completionFailure.unconfirmed.recovery':
    'Tentar de novo é seguro: nada será duplicado.',
  'missions.completionFailure.unconfirmed.timeout':
    'Não foi possível concluir a missão: o servidor demorou demais.',
  'missions.completionFailure.unconfirmed.network':
    'Não foi possível concluir a missão: sem conexão.',
  'missions.completionFailure.evidenceRejected.message': 'A evidência não foi aceita.',
  'missions.completionFailure.evidenceRejected.recovery': 'Revise o texto e o link.',

  'missions.startFailure.alreadyStarted.message': 'Esta missão já foi iniciada ou concluída.',
  'missions.startFailure.expired.message':
    'O prazo desta missão já terminou e ela não pode mais ser iniciada.',
  'missions.startFailure.unconfirmed.message': 'Não foi possível confirmar o início.',
  'missions.startFailure.unconfirmed.recovery': 'Tentar de novo é seguro: nada será duplicado.',
  'missions.startFailure.unconfirmed.timeout':
    'Não foi possível iniciar a missão: o servidor demorou demais.',
  'missions.startFailure.unconfirmed.network': 'Não foi possível iniciar a missão: sem conexão.',

  'missions.rescheduleFailure.deadlinePassed.message': 'O novo prazo precisa estar no futuro.',
  'missions.rescheduleFailure.deadlinePassed.recovery': 'Escolha uma data e um horário futuros.',
  'missions.rescheduleFailure.tooFar.message':
    'O novo prazo pode ser no máximo {days} dias a partir de agora.',
  'missions.rescheduleFailure.tooFar.recovery': 'Escolha uma data mais próxima.',
  'missions.rescheduleFailure.unchanged.message': 'O novo prazo é igual ao atual.',
  'missions.rescheduleFailure.unchanged.recovery': 'Escolha outro horário.',
  'missions.rescheduleFailure.alreadyCompleted.message':
    'Esta missão já foi concluída e não pode ser reagendada.',
  'missions.rescheduleFailure.derivedDeadline.message':
    'O prazo desta missão vem do plano da semana e não pode ser reagendado.',
  'missions.rescheduleFailure.unconfirmed.message': 'Não foi possível confirmar o reagendamento.',
  'missions.rescheduleFailure.unconfirmed.recovery':
    'Tentar de novo é seguro: nada será duplicado.',
  'missions.rescheduleFailure.unconfirmed.timeout':
    'Não foi possível reagendar a missão: o servidor demorou demais.',
  'missions.rescheduleFailure.unconfirmed.network':
    'Não foi possível reagendar a missão: sem conexão.',
  'missions.rescheduleFailure.notAccepted.message': 'O novo prazo não foi aceito.',
  'missions.rescheduleFailure.notAccepted.recovery': 'Revise a data e o motivo.',

  'missions.evaluationFailure.noEvidence.message':
    'Esta missão não tem evidência para a Kairya avaliar.',
  'missions.evaluationFailure.inProgress.message': 'A Kairya já está avaliando esta entrega.',
  'missions.evaluationFailure.inProgress.recovery': 'Tente de novo em instantes.',
  'missions.evaluationFailure.providerNotConfigured.message':
    'A Kairya está fora do ar: falta configurar o provedor.',
  'missions.evaluationFailure.providerNotConfigured.recovery':
    'Configure o provedor e tente de novo.',
  'missions.evaluationFailure.providerUnavailable.message': 'A Kairya não conseguiu avaliar agora.',
  'missions.evaluationFailure.timeout.message': 'A avaliação demorou demais.',
  'missions.evaluationFailure.invalidEvaluation.message': 'A Kairya respondeu fora da rubrica.',
  'missions.evaluationFailure.generic.message': 'Não foi possível pedir a avaliação.',
  'missions.evaluationFailure.generic.recovery': 'Tentar de novo é seguro: nada será duplicado.',
  'missions.evaluationFailure.generic.timeout':
    'Não foi possível pedir a avaliação: o servidor demorou demais.',
  'missions.evaluationFailure.generic.network': 'Não foi possível pedir a avaliação: sem conexão.',

  'tutoring.name': 'Kairya',
  'tutoring.panel.subtitle': 'sua tutora',
  'tutoring.panel.collapse': 'Recolher o painel da Kairya',
  'tutoring.panel.expand': 'Abrir o painel da Kairya',
  'tutoring.panel.openSheet': 'Falar com a Kairya',
  'tutoring.panel.closeSheet': 'Fechar a conversa',

  'tutoring.conversation.region': 'Conversa com a Kairya',
  'tutoring.conversation.greeting':
    'Aqui você conversa com a Kairya, sua tutora. Peça uma missão de estudo ou tire uma dúvida.',
  'tutoring.history.loading': 'Carregando a conversa…',
  'tutoring.history.loadFailed': 'Não foi possível carregar a conversa.',
  'tutoring.status.loadFailed': 'Não foi possível verificar se a Kairya está disponível.',
  'tutoring.retryLoad': 'Tentar novamente',
  'tutoring.retry': 'Tentar de novo',
  'tutoring.writing': 'Kairya está escrevendo…',
  'tutoring.message.author.user': 'Você',
  'tutoring.message.mark.generating': 'Resposta em andamento',
  'tutoring.message.mark.interrupted': 'Resposta interrompida',
  'tutoring.message.mark.failed': 'Resposta com falha',
  'tutoring.message.fallback':
    'Respondida por um modelo substituto ({model}), porque o modelo principal não pôde responder a esta pergunta.',
  'tutoring.input.label': 'Sua mensagem para a Kairya',
  'tutoring.shortcuts.label': 'Atalhos de pedido',
  'tutoring.shortcut.notUnderstood': 'Não entendi',
  'tutoring.shortcut.wantHint': 'Quero uma pista',
  'tutoring.shortcut.splitMission': 'Divida esta missão',
  'tutoring.shortcut.shortOnTime': 'Estou sem tempo',
  'tutoring.shortcut.replanWeek': 'Replaneje minha semana',
  'tutoring.send.idle': 'Enviar',
  'tutoring.send.busy': 'Enviando…',
  'tutoring.counter.remaining.zero': 'Restam 0 caracteres.',
  'tutoring.counter.remaining.one': 'Resta 1 caractere.',
  'tutoring.counter.remaining.other': 'Restam {count} caracteres.',
  'tutoring.counter.over.one': 'Passou 1 caractere do limite de {max}.',
  'tutoring.counter.over.other': 'Passou {count} caracteres do limite de {max}.',

  'tutoring.answer.announce.complete': 'Kairya terminou de responder.',
  'tutoring.answer.announce.cut':
    'A resposta da Kairya ficou longa demais e foi cortada. Tente pedir por partes.',
  'tutoring.answer.announce.incomplete': 'A resposta da Kairya chegou incompleta.',
  'tutoring.answer.note.long':
    'A última resposta ficou longa demais e foi cortada. Tente pedir por partes, um tópico de cada vez. Tentar de novo refaz a mesma pergunta e pode cortar outra vez.',
  'tutoring.answer.note.refused':
    'A Kairya não pôde responder à última pergunta. Tentar de novo tende a dar o mesmo resultado: pergunte de outro jeito.',
  'tutoring.answer.note.general':
    'A última pergunta ficou sem resposta completa. Tentar de novo é seguro: a pergunta não será duplicada.',

  'tutoring.decision.confirm': 'Confirmar',
  'tutoring.decision.confirming': 'Confirmando…',
  'tutoring.decision.reject': 'Recusar',
  'tutoring.decision.rejecting': 'Recusando…',
  'tutoring.decision.refresh': 'Atualizar a conversa',

  'tutoring.proposal.title': 'Proposta de missão',
  'tutoring.proposal.target': 'a proposta: {instructions}',
  'tutoring.proposal.criterion': 'Critério de conclusão:',
  'tutoring.proposal.difficulty': 'Dificuldade',
  'tutoring.proposal.difficultyValue': '{value} de {max}',
  'tutoring.proposal.estimate': 'Estimativa',
  'tutoring.proposal.minutes': '{minutes} min',
  'tutoring.proposal.deadline': 'Prazo',
  'tutoring.proposal.created': 'Missão criada',
  'tutoring.proposal.createdAnnouncement': 'Missão criada: {instructions}',
  'tutoring.proposal.rejected': 'Proposta recusada',
  'tutoring.proposal.rejectedAnnouncement': 'Proposta recusada: {instructions}',
  'tutoring.proposal.boardLink': 'Ver no Quartel-General',
  'tutoring.proposal.unknown': 'Proposta que esta versão não sabe mostrar.',
  'tutoring.proposal.line.create': 'Deixei uma proposta de missão para você revisar.',
  'tutoring.proposal.line.reschedule': 'Deixei uma proposta de novo prazo para você revisar.',
  'tutoring.proposal.line.plan': 'Deixei uma proposta de plano semanal para você revisar.',

  'tutoring.plan.title': 'Proposta de plano semanal',
  'tutoring.plan.target': 'o plano semanal de {week}',
  'tutoring.plan.week': 'Semana de {date}',
  'tutoring.plan.mode.create': 'Novo plano',
  'tutoring.plan.mode.replan': 'Replanejamento parcial',
  'tutoring.plan.special.title': 'Prova da semana',
  'tutoring.plan.special.preserved': 'Preservada',
  'tutoring.plan.days.title': 'Treinos da semana',
  'tutoring.plan.day.number': 'Dia {n}',
  'tutoring.plan.day.preserved': 'Preservado',
  'tutoring.plan.confirmed': 'Plano criado',
  'tutoring.plan.confirmedAnnouncement': 'Plano semanal confirmado: {week}',
  'tutoring.plan.rejectedAnnouncement': 'Proposta de plano recusada: {week}',
  'tutoring.plan.campaignsLink': 'Ver em Campanhas',

  'tutoring.reschedule.title': 'Proposta de reagendamento',
  'tutoring.reschedule.target': 'o reagendamento: {instructions}',
  'tutoring.reschedule.previousDeadline': 'Prazo atual',
  'tutoring.reschedule.newDeadline': 'Prazo proposto',
  'tutoring.reschedule.reason': 'Motivo:',
  'tutoring.reschedule.done': 'Prazo reagendado',
  'tutoring.reschedule.doneAnnouncement': 'Prazo reagendado: {instructions}',
  'missions.action.retry': 'Tentar de novo',
  'missions.action.retryLoad': 'Tentar novamente',
  'missions.reload.board': 'Atualizar o quadro',
  'missions.reload.today': 'Atualizar a missão de hoje',
  'missions.reload.lateDaily': 'Atualizar a diária de ontem',
  'missions.reload.special': 'Atualizar a missão especial',
  'missions.reload.waiting': 'Aguardando o pedido em andamento…',

  'missions.card.whichMission': 'a missão: {instructions}',
  'missions.card.completionCriterion': 'Critério de conclusão:',
  'missions.card.deadline': 'Prazo',
  'missions.card.difficulty': 'Dificuldade',
  'missions.card.difficultyValue': '{difficulty} de {max}',
  'missions.card.estimate': 'Estimativa',
  'missions.card.minutes': '{minutes} min',
  'missions.card.reward': 'Recompensa',
  'missions.card.xp': '{xp} XP',
  'missions.card.actualDuration': 'Duração real',
  'missions.card.startedAt': 'Iniciada em',
  'missions.card.complete': 'Concluir',
  'missions.card.completing': 'Concluindo…',
  'missions.card.completingStatus': 'Concluindo a missão…',
  'missions.card.completedStatus': 'Missão concluída.',
  'missions.card.blocked.fixLink': 'Corrija o link da evidência para concluir. {reason}',
  'missions.card.blocked.textMissing': 'Conte o que você fez para concluir com o link.',
  'missions.card.blocked.textTooLong':
    'Encurte o texto da evidência para concluir: o limite é de {max} caracteres.',
  'missions.card.start': 'Iniciar',
  'missions.card.starting': 'Iniciando…',
  'missions.card.startingStatus': 'Iniciando a missão…',
  'missions.card.startedStatus': 'Missão iniciada.',
  'missions.card.reschedulingStatus': 'Salvando o novo prazo…',
  'missions.card.rescheduledStatus': 'Prazo reagendado.',

  'missions.evidence.toggle': 'Entregar com evidência (opcional)',
  'missions.evidence.retryNotice':
    'A entrega anterior pode ter chegado. Tente de novo antes de editar a evidência.',
  'missions.evidence.textLabel': 'O que você fez',
  'missions.evidence.textMissing': 'Para entregar o link, conte também o que você fez.',
  'missions.evidence.linkLabel': 'Link (opcional)',
  'missions.evidence.linkError.format':
    'O link precisa começar com http:// ou https:// e não ter espaços.',
  'missions.evidence.linkError.tooLong': 'O link passa de {max} caracteres.',
  'missions.evidence.counter.remaining.zero': 'Restam 0 caracteres.',
  'missions.evidence.counter.remaining.one': 'Resta 1 caractere.',
  'missions.evidence.counter.remaining.other': 'Restam {count} caracteres.',
  'missions.evidence.counter.over.one': 'Passou 1 caractere do limite de {max}.',
  'missions.evidence.counter.over.other': 'Passou {count} caracteres do limite de {max}.',

  'missions.reward.xp': '+{xp} XP',
  'missions.reward.bonusXp': '+{xp} XP de bônus',
  'missions.reward.levelUp': 'Subiu para o nível {level}!',
  'missions.reward.achievement': 'Conquista: {title}',

  'missions.history.count.one': 'Reagendada 1 vez',
  'missions.history.count.other': 'Reagendada {count} vezes',
  'missions.history.title': 'Histórico de prazos',
  'missions.history.origin.user': 'por você',
  'missions.history.origin.kairya': 'proposto pela Kairya',

  'missions.reschedule.toggle': 'Reagendar prazo',
  'missions.reschedule.deadlineLabel': 'Novo prazo (horário de Brasília)',
  'missions.reschedule.reasonLegend': 'Por que reagendar?',
  'missions.reschedule.originalPending':
    'O envio anterior ainda precisa ser confirmado. O texto novo foi preservado.',
  'missions.reschedule.retryOriginal': 'Reenviar prazo anterior',
  'missions.reschedule.discardDraft': 'Descartar rascunho do prazo',
  'missions.reschedule.submit': 'Salvar novo prazo',
  'missions.reschedule.retryNotice':
    'O pedido anterior pode ter chegado. Sem mudar nada, “Tentar de novo” o reenvia com segurança.',
  'missions.reschedule.blocked.missingDeadline': 'Informe a data e a hora do novo prazo.',
  'missions.reschedule.blocked.nonexistentTime':
    'Esse horário não existe no horário de Brasília. Escolha outro.',
  'missions.reschedule.blocked.tooFar':
    'O novo prazo pode ser no máximo {days} dias a partir de agora.',
  'missions.reschedule.blocked.missingReason': 'Escolha o motivo para salvar o novo prazo.',

  'missions.evaluation.modelLabel':
    'Avaliação da Kairya — interpretação do modelo, não verificação automática',
  'missions.evaluation.verification.selfDeclared': 'Autodeclarada',
  'missions.evaluation.verification.withEvidence': 'Com evidência',
  'missions.evaluation.verdict.meets': 'Critério atendido',
  'missions.evaluation.verdict.partial': 'Atendido em parte',
  'missions.evaluation.verdict.notMet': 'Critério não atendido',
  'missions.evaluation.requesting': 'A Kairya está avaliando…',
  'missions.evaluation.concluded': 'Avaliação concluída: {verdict}.',
  'missions.evaluation.link': 'Link:',
  'missions.evaluation.opensInNewTab': '(abre em nova aba)',
  'missions.evaluation.bonusCredited': 'Bônus de XP creditado ao seu saldo.',
  'missions.evaluation.inProgress': 'Avaliação em andamento',
  'missions.evaluation.request': 'Pedir avaliação da Kairya',

  'missions.list.title': 'Outras missões — tarefas com prazo',
  'missions.list.loading': 'Convocando as missões…',
  'missions.list.empty': 'Nenhuma missão no quadro. Peça uma nova campanha à Kairya para começar.',
  'missions.list.loadFailed': 'Falha ao carregar as missões.',
  'missions.list.unexpectedFailure': 'Falha inesperada ao carregar as missões.',
  'missions.list.reloadWaiting': 'Aguardando o pedido em andamento para atualizar o quadro.',
  'missions.list.loadMore': 'Carregar mais missões',
  'missions.list.loadingMore': 'Carregando mais missões…',
  'missions.list.loadMoreFailed':
    'Falha ao carregar mais missões. As que já estão no quadro continuam aqui.',

  'missions.cycle.title': 'Missão de hoje — sua diária',
  'missions.cycle.loading': 'Consultando o ciclo…',
  'missions.cycle.loadFailed': 'Falha ao carregar o ciclo.',
  'missions.cycle.unexpectedFailure': 'Falha inesperada ao carregar o ciclo.',
  'missions.cycle.today': 'Hoje é {date}.',
  'missions.cycle.noPlan':
    'Sem plano nesta semana: não há diária para hoje. Um dia sem plano não quebra a sua sequência.',
  'missions.cycle.lateDaily.title': 'Diária de ontem — iniciada a tempo',
  'missions.cycle.lateDaily.pending':
    'Você começou esta diária no dia dela: ela ainda pode ser concluída até o fim de hoje, e conta para a sequência.',
  'missions.cycle.lateDaily.completed':
    'Concluída com atraso — você começou no dia dela, e ela contou para a sequência.',
  'missions.cycle.lateSpecial.pending':
    'Você começou esta missão dentro da janela: ela ainda pode ser concluída até o fim de hoje.',
  'missions.cycle.lateSpecial.completed':
    'Concluída depois do fim da janela — você começou a tempo.',
  'missions.cycle.streak': 'Sequência: {days}',
  'missions.cycle.streakDays.one': '1 dia seguido',
  'missions.cycle.streakDays.other': '{count} dias seguidos',
  'missions.cycle.progress': 'Missão especial: {progress} de {total} — {remaining}.',
  'missions.cycle.remainingDays.one': 'falta 1 dia',
  'missions.cycle.remainingDays.other': 'faltam {count} dias',
  'missions.cycle.special.title': 'Missão especial — bônus da sequência',
  'missions.cycle.refreshFailed': 'Não foi possível atualizar a sequência.',
  'missions.cycle.refresh': 'Atualizar',

  'tutoring.messageFailure.safeRetry': 'Tentar de novo é seguro: a pergunta não será duplicada.',
  'tutoring.messageFailure.tryAgain': 'Tente de novo.',
  'tutoring.messageFailure.unknownResult.message':
    'Não deu para saber se a resposta chegou inteira. Ela foi interrompida no caminho.',
  'tutoring.messageFailure.providerNotConfigured.message':
    'A Kairya está fora do ar: falta configurar o provedor.',
  'tutoring.messageFailure.providerNotConfigured.recovery': 'Configure o provedor e tente de novo.',
  'tutoring.messageFailure.inProgress.message':
    'A Kairya ainda está respondendo a pergunta anterior.',
  'tutoring.messageFailure.inProgress.recovery': 'Espere um instante e tente de novo.',
  'tutoring.messageFailure.reusedOperation.message': 'Não foi possível registrar esta pergunta.',
  'tutoring.messageFailure.dailyLimit.message': 'Você chegou ao limite de conversas de hoje.',
  'tutoring.messageFailure.dailyLimit.backAtMidnight': 'A Kairya volta à meia-noite.',
  'tutoring.messageFailure.dailyLimit.backTomorrow': 'Tente de novo amanhã.',
  'tutoring.messageFailure.providerUnavailable.message': 'A Kairya não conseguiu responder agora.',
  'tutoring.messageFailure.timeout.message': 'A resposta da Kairya demorou demais.',
  'tutoring.messageFailure.invalidProposal.message':
    'A Kairya tentou propor uma missão que não passou na validação.',
  'tutoring.messageFailure.invalidProposal.recovery': 'Tente de novo ou peça de outro jeito.',
  'tutoring.messageFailure.refused.message':
    'A Kairya não pôde responder a esta pergunta. O conteúdo foi recusado.',
  'tutoring.messageFailure.refused.recovery': 'Pergunte de outro jeito.',
  'tutoring.messageFailure.unrecognizedFailure.message':
    'A Kairya não conseguiu responder a esta pergunta.',
  'tutoring.messageFailure.rejectedBody.message': 'A pergunta não foi aceita.',
  'tutoring.messageFailure.rejectedBody.recovery': 'Confira o texto e envie de novo.',

  'tutoring.actionFailure.askNewProposal': 'Peça à Kairya uma nova proposta.',
  'tutoring.actionFailure.refreshConversation': 'Atualize a conversa para ver o estado atual.',
  'tutoring.actionFailure.reusedOperation.message': 'Não foi possível registrar esta tentativa.',
  'tutoring.actionFailure.reusedOperation.recovery': 'Tente de novo.',
  'tutoring.actionFailure.alreadyDecided.message': 'Esta proposta já foi decidida.',
  'tutoring.actionFailure.notFound.message': 'Esta proposta não existe mais.',
  'tutoring.actionFailure.expired.message': 'O prazo desta proposta já passou.',
  'tutoring.actionFailure.rescheduleInvalid.message':
    'A missão mudou desde a proposta e não pôde ser reagendada.',
  'tutoring.actionFailure.estimateOutOfBounds.message':
    'A estimativa desta proposta precisa ficar entre {min} e {max} minutos.',
  'tutoring.actionFailure.deadlineOutOfBounds.message':
    'O prazo desta proposta passa de {days} dias a partir de agora.',
  'tutoring.actionFailure.weekEnded.message':
    'Esta semana já terminou e não pode mais ser planejada.',
  'tutoring.actionFailure.weekTooFar.message': 'Só é possível planejar esta semana ou a próxima.',
  'tutoring.actionFailure.planNotReplannable.message':
    'Não restam treinos pendentes para alterar neste plano semanal.',
  'tutoring.actionFailure.unconfirmedCreate.message': 'Não foi possível confirmar a missão.',
  'tutoring.actionFailure.unconfirmedCreate.recovery':
    'Tentar de novo é seguro: nada será duplicado.',
  'tutoring.actionFailure.unconfirmedCreate.timeout':
    'Não foi possível confirmar a missão: o servidor demorou demais.',
  'tutoring.actionFailure.unconfirmedCreate.network':
    'Não foi possível confirmar a missão: sem conexão.',
  'tutoring.actionFailure.unconfirmedReschedule.message':
    'Não foi possível confirmar o reagendamento.',
  'tutoring.actionFailure.unconfirmedReschedule.recovery':
    'Tentar de novo é seguro: nada será duplicado.',
  'tutoring.actionFailure.unconfirmedReschedule.timeout':
    'Não foi possível confirmar o reagendamento: o servidor demorou demais.',
  'tutoring.actionFailure.unconfirmedReschedule.network':
    'Não foi possível confirmar o reagendamento: sem conexão.',
  'tutoring.actionFailure.unconfirmedPlan.message': 'Não foi possível confirmar o plano.',
  'tutoring.actionFailure.unconfirmedPlan.recovery':
    'Tentar de novo é seguro: nada será duplicado.',
  'tutoring.actionFailure.unconfirmedPlan.timeout':
    'Não foi possível confirmar o plano: o servidor demorou demais.',
  'tutoring.actionFailure.unconfirmedPlan.network':
    'Não foi possível confirmar o plano: sem conexão.',
  'tutoring.actionFailure.unconfirmedReject.message': 'Não foi possível recusar a proposta.',
  'tutoring.actionFailure.unconfirmedReject.recovery': 'Tentar de novo é seguro.',
  'tutoring.actionFailure.unconfirmedReject.timeout':
    'Não foi possível recusar a proposta: o servidor demorou demais.',
  'tutoring.actionFailure.unconfirmedReject.network':
    'Não foi possível recusar a proposta: sem conexão.',
  'tutoring.actionFailure.failed.message': 'Esta proposta não pôde ser executada.',

  'progression.panel.title': 'Seu progresso — nível e conquistas',
  'progression.panel.loading': 'Consultando o seu progresso…',
  'progression.panel.unexpectedFailure': 'Falha inesperada ao carregar o progresso.',
  'progression.panel.retry': 'Tentar novamente',
  'progression.panel.refreshFailed': 'Não foi possível atualizar o progresso.',
  'progression.panel.refresh': 'Atualizar',
  'progression.level': 'Nível {level}',
  'progression.xpTotal': '{xp} XP no total',
  'progression.rank.label': 'Faixa: {name}',
  'progression.rank.rank_seed': 'Semente',
  'progression.rank.rank_sprout': 'Broto',
  'progression.rank.rank_blade': 'Lâmina',
  'progression.rank.rank_flame': 'Chama',
  'progression.rank.rank_star': 'Estrela',
  'progression.bar.label': 'Progresso até o nível {level}',
  'progression.bar.valueText': '{into} de {span} XP',
  'progression.bar.text': '{into} de {span} XP até o nível {level}',
  'progression.achievements.title': 'Conquistas',
  'progression.achievement.unlockedOn': 'Conquistada em {date}',
  'progression.achievement.locked': 'Bloqueada: {description}',
  'progression.achievement.first_steps.title': 'Primeiros passos',
  'progression.achievement.first_steps.description': 'Conclua a sua primeira missão.',
  'progression.achievement.streak_7.title': 'Uma semana inteira',
  'progression.achievement.streak_7.description': 'Complete a diária 7 dias seguidos.',
  'progression.achievement.streak_30.title': 'Um mês de hábito',
  'progression.achievement.streak_30.description': 'Complete a diária 30 dias seguidos.',
  'progression.achievement.veteran_10.title': 'Veterano I',
  'progression.achievement.veteran_10.description': 'Conclua 10 missões.',
  'progression.achievement.veteran_50.title': 'Veterano II',
  'progression.achievement.veteran_50.description': 'Conclua 50 missões.',
  'progression.achievement.veteran_100.title': 'Veterano III',
  'progression.achievement.veteran_100.description': 'Conclua 100 missões.',
  'progression.achievement.kairya_partnership.title': 'Parceria com a Kairya',
  'progression.achievement.kairya_partnership.description':
    'Conclua uma missão proposta pela Kairya.',
  'progression.achievement.first_pass.title': 'Primeira aprovação',
  'progression.achievement.first_pass.description':
    'Receba da Kairya uma avaliação “atende” numa entrega.',
  'progression.achievement.weekly_trial.title': 'Prova da semana vencida',
  'progression.achievement.weekly_trial.description': 'Conclua a sua primeira missão especial.',
  'progression.achievement.comeback.title': 'A volta',
  'progression.achievement.comeback.description':
    'Conclua uma diária depois de 3 dias ou mais sem nenhuma concluída.',

  'campaigns.page.title': 'Campanhas — planos de estudo',
  'campaigns.page.subtitle': 'A semana inteira, dia a dia, e a missão especial.',
  'campaigns.form.open': 'Criar o plano da semana',
  'campaigns.form.title': 'Plano da semana',
  'campaigns.form.intro': 'Monte sete treinos e uma prova. Dá para começar pequeno.',
  'campaigns.form.week.legend': 'Para qual semana?',
  'campaigns.form.week.current': 'Esta semana',
  'campaigns.form.week.next': 'Próxima semana',
  'campaigns.form.daily.legend': 'Treinos do dia',
  'campaigns.form.daily.ready': 'Pronto',
  'campaigns.form.daily.missing': 'Falta preencher',
  'campaigns.form.field.instructions': 'Instruções',
  'campaigns.form.field.instructions.help': 'O que você vai estudar e como.',
  'campaigns.form.field.criterion': 'Critério de conclusão',
  'campaigns.form.field.criterion.help': 'Como você sabe que terminou.',
  'campaigns.form.field.difficulty': 'Dificuldade',
  'campaigns.form.field.difficulty.option': '{n} de 5',
  'campaigns.form.field.minutes': 'Minutos',
  'campaigns.form.counter': '{used} de {max} caracteres.',
  'campaigns.form.copyMonday': 'Copiar segunda para os outros dias',
  'campaigns.form.copyMonday.done': 'Segunda copiada para os dias vazios.',
  'campaigns.form.trial.legend': 'Prova da semana',
  'campaigns.form.submit': 'Criar plano',
  'campaigns.form.submitting': 'Criando o plano…',
  'campaigns.form.cancel': 'Cancelar',
  'campaigns.form.error.required': 'Preencha este campo.',
  'campaigns.form.error.tooLong': 'Use até {max} caracteres.',
  'campaigns.form.error.minutesRange': 'Use de {minMinutes} a {maxMinutes} minutos.',
  'campaigns.form.error.invalidChars':
    'Este campo tem um caractere que não pode ser salvo. Remova-o.',
  'campaigns.form.error.summary.one': 'Falta 1 campo. Ele está destacado.',
  'campaigns.form.error.summary.other': 'Faltam {n} campos. O primeiro está destacado.',
  'campaigns.form.failure.plano_existente':
    'O plano não foi criado. Esta semana já tem um plano. Veja o plano abaixo.',
  'campaigns.form.failure.plano_existente_next':
    'O plano não foi criado. A próxima semana já tem um plano.',
  'campaigns.form.failure.semana_encerrada':
    'O plano não foi criado. Esta semana já acabou. Escolha a próxima semana.',
  'campaigns.form.failure.semana_distante':
    'O plano não foi criado. Só dá para planejar esta semana ou a próxima.',
  'campaigns.form.failure.invalid':
    'O plano não foi criado. Algum dado ficou fora do esperado. Revise os campos e tente de novo.',
  'campaigns.form.failure.transport.fallback':
    'O plano não foi criado: o servidor não conseguiu atender o pedido.',
  'campaigns.form.failure.transport.timeout':
    'O plano não foi criado: o servidor demorou demais para responder.',
  'campaigns.form.failure.transport.network': 'O plano não foi criado: sem conexão.',
  'campaigns.form.failure.transport.recovery': 'Seus dados continuam aqui. Tente de novo.',
  'campaigns.form.success': 'Plano criado. Bom treino.',
  'campaigns.form.createdNext': 'Plano da próxima semana criado. Ele começa {date}.',
  'campaigns.form.loading': 'Carregando rascunho…',
  'campaigns.form.draft.saving': 'Salvando rascunho…',
  'campaigns.form.draft.saved': 'Salvo neste dispositivo',
  'campaigns.form.draft.discard': 'Descartar rascunho',
  'campaigns.form.draft.error.quota': 'O espaço local está cheio. Seu texto continua na tela.',
  'campaigns.form.draft.error.conflict':
    'Outra aba alterou este rascunho. Seu texto foi preservado.',
  'campaigns.form.draft.error.scope': 'Esta sessão mudou. Entre novamente na conta correta.',
  'campaigns.form.draft.error.schema':
    'O rascunho salvo não é compatível. Seu texto em memória foi preservado.',
  'campaigns.form.draft.error.generic':
    'Não foi possível salvar no dispositivo. Seu texto continua na tela.',
  'campaigns.form.ended.notice':
    'Este rascunho pertence à semana encerrada de {date}. Escolha uma nova semana para copiar antes de enviar.',
  'campaigns.form.ended.copyLegend': 'Copiar para qual semana?',
  'campaigns.form.ended.copyWeekOption': '{label} ({date})',
  'campaigns.form.ended.copyAction': 'Copiar para a semana escolhida',
  'campaigns.form.ended.copied': 'Rascunho copiado para {date}. Revise e envie quando quiser.',
  'campaigns.form.pending.title': 'Envio pendente para a semana de {date}',
  'campaigns.form.pending.unknown':
    'Ainda não foi possível confirmar se este plano foi criado no servidor.',
  'campaigns.form.pending.notFound':
    'Nenhum plano confirmado encontrado para a semana de {date}. O pedido pode não ter chegado ou ainda estar em trânsito.',
  'campaigns.form.pending.missingFingerprint':
    'Existe um plano na semana de {date} sem recibo de criação. Não foi possível confirmar que corresponde ao seu envio.',
  'campaigns.form.pending.mismatch':
    'O plano salvo no servidor para {date} é diferente do pedido pendente neste dispositivo.',
  'campaigns.form.pending.checkError':
    'Não foi possível consultar o recibo agora. O pedido pendente foi mantido.',
  'campaigns.form.pending.checking': 'Consultando recibo…',
  'campaigns.form.pending.checkReceipt': 'Verificar recibo',
  'campaigns.form.pending.retryOriginal': 'Reenviar pedido anterior',
  'campaigns.form.pending.discard': 'Descartar pendência',
  'campaigns.form.receipt.confirmed':
    'Criação confirmada pelo recibo do servidor para a semana de {date}.',
  'campaigns.trail.loading': 'Consultando a trilha…',
  'campaigns.trail.loadFailed': 'Falha ao carregar a trilha.',
  'campaigns.trail.unexpectedFailure': 'Falha inesperada ao carregar a trilha.',
  'campaigns.trail.retry': 'Tentar novamente',
  'campaigns.trail.noPlan':
    'Sem plano nesta semana. Um dia sem plano não quebra a sequência, e a trilha volta a mostrar os dias assim que houver um plano para a semana atual.',
  'campaigns.trail.week': 'Semana de {date}.',
  'campaigns.trail.streak': 'Sequência: {days}',
  'campaigns.trail.streakDays.zero': '0 dias seguidos',
  'campaigns.trail.streakDays.one': '1 dia seguido',
  'campaigns.trail.streakDays.other': '{count} dias seguidos',
  'campaigns.trail.milestone': 'Próximo marco: {remaining}',
  'campaigns.trail.milestoneDays.zero': 'marco alcançado',
  'campaigns.trail.milestoneDays.one': 'falta 1 dia',
  'campaigns.trail.milestoneDays.other': 'faltam {count} dias',
  'campaigns.trail.today': 'Hoje',
  'campaigns.trail.refreshFailed': 'Não foi possível atualizar a trilha.',
  'campaigns.trail.refresh': 'Atualizar',
  'campaigns.trail.special.title': 'Missão especial — bônus da sequência',
  'campaigns.trail.special.progress': 'Progresso até a especial: {progress} de {total}',
  'campaigns.lantern.title': 'Trilha de lanternas da semana',
  'campaigns.lantern.list': 'Lanternas da semana',
  'campaigns.lantern.summary': '{lit} de {total} lanternas acesas nesta semana',
  'campaigns.lantern.day.concluida': 'Acesa: diária concluída',
  'campaigns.lantern.day.perdida': 'Apagada: sem diária neste dia',
  'campaigns.lantern.day.expirada': 'Apagada: sem diária neste dia',
  'campaigns.lantern.day.disponivel': 'Pronta: dá tempo hoje',
  'campaigns.lantern.day.bloqueada': 'Ainda por vir',
  'campaigns.lantern.day.fora_do_plano': 'Sem plano neste dia',
  'campaigns.lantern.special.concluida': 'Lanterna grande acesa: especial concluída',
  'campaigns.lantern.special.disponivel': 'Lanterna grande pronta: a especial está aberta',
  'campaigns.lantern.special.bloqueada': 'Lanterna grande: acende com 7 dias seguidos',
  'campaigns.lantern.special.expirada': 'Lanterna grande apagada: a especial desta semana passou',
  'campaigns.lantern.special.perdida': 'Lanterna grande apagada: a especial desta semana passou',
  'campaigns.lantern.special.fora_do_plano': 'Lanterna grande: acende com 7 dias seguidos',
  'campaigns.headquarters.hint': 'Conclua esta missão no Quartel-General.',
  'campaigns.headquarters.go': 'Ir ao Quartel-General',
  // Programa original de sete dias; conteúdo autoral, sem geração remota.
  'flashcards.template.day1.subject': 'Variáveis, tipos e operadores',
  'flashcards.template.day1.objective':
    'Diferencie int, float, str e bool. Rastreie atribuição, precedência, divisão inteira, resto e concatenação com uma tabela de valores e tipos.',
  'flashcards.template.day2.subject': 'Condicionais',
  'flashcards.template.day2.objective':
    'Combine and, or e not, entre em decisões aninhadas e teste os limites 24/25 e 44/45, separando a cadeia if/elif do if independente.',
  'flashcards.template.day3.subject': 'Laços',
  'flashcards.template.day3.objective':
    'Liste as iterações, teste a condição e atualize o acumulador sem incluir o limite final.',
  'flashcards.template.day4.subject': 'Vetores',
  'flashcards.template.day4.objective':
    'Atualize uma posição e percorra índices a partir de zero para buscar a primeira ocorrência. Distinga índice 0 de ausência e explique a parada no primeiro acerto.',
  'flashcards.template.day5.subject': 'Funções',
  'flashcards.template.day5.objective':
    'Decomponha um cálculo em funções de uma responsabilidade. Rastreie parâmetros, variáveis locais, chamadas e retornos, incluindo a entrada zero.',
  'flashcards.template.day6.subject': 'Interpretação integrada',
  'flashcards.template.day6.objective':
    'Combine vetor, laço, condição e função em um rastreio único, na ordem de execução.',
  'flashcards.template.day7.subject': 'Simulado e caderno de erros',
  'flashcards.template.day7.objective':
    'Resolva três questões sem consultar, corrija o raciocínio e registre erro, causa e novo exemplo.',
  'flashcards.template.block.review.instruction':
    'Sem consultar, escreva o que já sabe do tema. Retome também os erros dos dias anteriores.',
  'flashcards.template.block.theory.instruction':
    'Estude o objetivo do dia, anote a regra com suas palavras e crie um exemplo mínimo.',
  'flashcards.template.block.practice.instruction':
    'Preveja a saída do exercício e justifique cada passo. Depois altere uma entrada e refaça o rastreio.',
  'flashcards.template.block.cards.instruction':
    'Revise os dois candidatos, reescreva o que precisar e selecione apenas os cartões que deseja salvar.',
  'flashcards.template.block.mock_exam.instruction':
    'Use 15 minutos por questão, sem consultar as respostas. Registre a saída e o raciocínio de cada uma.',
  'flashcards.template.block.correction.instruction':
    'Compare cada resposta com o rastreio. Para cada erro, registre a causa e resolva uma variação.',
  'flashcards.template.ex1.prompt':
    'Classifique os tipos de pontos, bonus, razao, nome e revisado e preveja a saída. Varie razao para 2, mantendo revisado verdadeiro, e nome para Sol; explique o que muda no valor e no tipo.',
  'flashcards.template.ex1.explanation':
    'pontos e bonus são int; razao é float; nome é str; revisado é bool. A multiplicação precede a soma: pontos vira 11. // e % produzem quociente e resto inteiros; float × int continua float, + concatena strings e o booleano permanece verdadeiro.',
  'flashcards.template.ex1.trace':
    'pontos = 4 × 2 + 3 = 11; 11 // 3 = 3 e 11 % 3 = 2. razao × 2 = 5.0 (float); nome + ! = Lia! (str); revisado = True (bool). Variação com razao = 2 e nome = Sol: a saída vira 3 2 4 Sol! True. Agora razao e o produto 4 são int; o texto e o booleano mantêm seus tipos.',
  'flashcards.template.ex2.prompt':
    'Preveja a saída e monte uma tabela com o teste externo, o ramo interno e o if final. Reinicie o código para minutos 24, 25, 44 e 45. Com 25 minutos, teste separadamente tem_material falso e bloqueado verdadeiro; justifique cada saída.',
  'flashcards.template.ex2.explanation':
    'and exige as duas condições verdadeiras, not inverte o booleano e or aceita ao menos uma condição verdadeira. O if/elif interno só é avaliado se tem_material and not bloqueado permitir a entrada. O if final é independente, mas sua própria condição impede acrescentar ! durante pausa. Os parênteses agrupam as duas fronteiras aceitas pelo or.',
  'flashcards.template.ex2.trace':
    'No caso inicial, True and not False = True: o bloco interno é alcançado. 25 >= 45 é falso e 25 >= 25 é verdadeiro, então faixa = regular. No if final, regular difere de pausa e (25 == 25 or 25 == 45) é verdadeiro: saída regular!. Reiniciando com material e sem bloqueio: 24 → curto; 25 → regular!; 44 → regular; 45 → longo!. Com 25 minutos, tem_material = False ou bloqueado = True → pausa; o bloco interno não executa e o if final não acrescenta !.',
  'flashcards.template.ex3.prompt':
    'Qual é o total final? Monte uma linha por iteração, incluindo aquelas que não somam.',
  'flashcards.template.ex3.explanation':
    'O acumulador só muda quando o número é par. A sequência de totais é 0, 2, 2, 6.',
  'flashcards.template.ex3.trace':
    'range(1, 5) percorre 1, 2, 3 e 4; o limite 5 fica de fora. Somam-se apenas 2 + 4 = 6.',
  'flashcards.template.ex4.prompt':
    'Mostre o vetor após a atribuição e rastreie cada índice visitado na busca por 5. Por que o segundo 5 não é visitado? Reinicie o código buscando 2, 7 e 9; informe o índice ou a ausência e a condição de parada.',
  'flashcards.template.ex4.explanation':
    'O lado direito da atribuição é calculado antes da escrita. A busca linear compara um elemento por vez, na ordem dos índices. encontrado começa em -1 e só muda quando há acerto; break encerra no primeiro, sem alterar o vetor. A ausência de acerto percorre as quatro posições e conserva -1; encontrar no índice 0 é sucesso.',
  'flashcards.template.ex4.trace':
    'O índice 1 recebe 4 + 2 + 1 = 7; o vetor fica [2, 7, 5, 5]. Busca por 5: 0: 2 ≠ 5; 1: 7 ≠ 5; 2: 5 = 5, então encontrado = 2 e break encerra a busca. O índice 3 não é visitado. Reiniciando: alvo 2 → índice 0; alvo 7 → índice 1; alvo 9 → -1, após comparar os índices 0, 1, 2 e 3. O índice 1 já não guarda o antigo valor 4.',
  'flashcards.template.ex5.prompt':
    'Separe o cálculo em dobrar, somar_bonus e preparar. Explique a responsabilidade de cada função e desenhe a ordem de chamadas e retornos para preparar(3) e preparar(0). Preveja a saída; depois reinicie com pontos = 5 e compare o estado de quem chamou.',
  'flashcards.template.ex5.explanation':
    'A decomposição separa responsabilidades: dobrar só multiplica; somar_bonus só soma; preparar coordena as duas etapas. Cada chamada recebe seus próprios parâmetros e devolve um retorno. Reatribuir valor dentro de preparar não reatribui pontos de quem chamou; o resultado é recebido explicitamente em resultado. As funções menores podem ser verificadas separadamente: dobrar(3) = 6 e somar_bonus(6, 1) = 7.',
  'flashcards.template.ex5.trace':
    'preparar(3) chama dobrar(3), que devolve 6, e somar_bonus(6, 1), que devolve 7. resultado recebe 7 e pontos continua 3. preparar(0): dobrar devolve 0 e somar_bonus devolve 1. A saída é 7 3 1. Variação com pontos = 5 → saída 11 5 1: dobrar(5) devolve 10, somar_bonus(10, 1) devolve 11 e a segunda chamada com zero continua devolvendo 1.',
  'flashcards.template.ex6.prompt':
    'Qual vetor é impresso? Anote, para cada valor, se a função é chamada e o que é adicionado.',
  'flashcards.template.ex6.explanation':
    'O filtro acontece antes da chamada. append mantém a ordem das entradas que passaram na condição.',
  'flashcards.template.ex6.trace':
    '1 não passa; 3 passa; 2 não passa; 4 passa. Só 3 e 4 passam pelo teste; dobro devolve 6 e 8.',
  'flashcards.template.ex7.prompt':
    'Simulado 1: qual é o total? Justifique o valor inicial, o limite e o teste de paridade.',
  'flashcards.template.ex7.explanation':
    'O total começa em 5, não em zero. A condição aceita ímpares, não pares.',
  'flashcards.template.ex7.trace':
    'O laço usa 2, 3 e 4; apenas 3 é ímpar e acrescenta 3 ao total 5. O resultado é 8.',
  'flashcards.template.ex8.prompt':
    'Simulado 2: qual valor é impresso? Mostre o vetor final e o índice lido.',
  'flashcards.template.ex8.explanation':
    'A escrita ocorre no índice 1; a impressão lê o índice 0, que já valia 4.',
  'flashcards.template.ex8.trace':
    'O vetor muda para [4, 4]; alterar um elemento não muda o outro. valores[0] continua 4.',
  'flashcards.template.ex9.prompt':
    'Simulado 3: qual é o retorno? Considere que > não inclui a igualdade.',
  'flashcards.template.ex9.explanation':
    '4 > 4 é falso. O primeiro return não é executado; vale o retorno depois do if.',
  'flashcards.template.ex9.trace': 'A primeira condição é falsa, então a função devolve 4 + 1 = 5.',
  'flashcards.template.day1.card1.question':
    'Qual é a diferença entre // e % em inteiros positivos?',
  'flashcards.template.day1.card1.answer':
    '// é o quociente inteiro; % é o resto. Exemplo: 11 // 3 = 3 e 11 % 3 = 2.',
  'flashcards.template.day1.card2.question': 'Em x = x * 2 + 3, com x valendo 4, qual é o novo x?',
  'flashcards.template.day1.card2.answer':
    '11, do tipo int. A multiplicação vem antes da soma: 4 * 2 = 8 e 8 + 3 = 11. O lado direito usa o x antigo; só depois a atribuição substitui seu valor.',
  'flashcards.template.day2.card1.question': 'Quando um elif é testado?',
  'flashcards.template.day2.card1.answer':
    'Quando os ramos anteriores da mesma cadeia foram falsos. Se a cadeia estiver dentro de outro if, sua condição externa precisa permitir a entrada primeiro. Depois do primeiro ramo verdadeiro, os demais não executam.',
  'flashcards.template.day2.card2.question':
    'Como and, or e not decidem se um bloco aninhado pode executar?',
  'flashcards.template.day2.card2.answer':
    'and exige as duas condições verdadeiras; or aceita ao menos uma; not inverte verdadeiro/falso. Com tem_material True e bloqueado False, tem_material and not bloqueado é True, permitindo testar a decisão interna. Um if posterior é independente.',
  'flashcards.template.day3.card1.question': 'Quais valores range(1, 5) produz?',
  'flashcards.template.day3.card1.answer':
    '1, 2, 3 e 4. O início entra e o limite final 5 fica de fora.',
  'flashcards.template.day3.card2.question': 'O que significa acumular apenas números pares?',
  'flashcards.template.day3.card2.answer':
    'Inicializar um total e, em cada iteração, somar só se numero % 2 == 0. Em [1, 2, 3, 4], somam-se 2 e 4.',
  'flashcards.template.day4.card1.question':
    'Qual é o índice do primeiro elemento de um vetor em Python?',
  'flashcards.template.day4.card1.answer': '0. Em [2, 4, 5], os índices 0, 1 e 2 guardam 2, 4 e 5.',
  'flashcards.template.day4.card2.question':
    'Como uma busca linear distingue a primeira ocorrência de um valor ausente?',
  'flashcards.template.day4.card2.answer':
    'Percorra os índices em ordem, compare o elemento com o alvo e pare no primeiro acerto. Usando encontrado = -1, -1 significa ausência; 0 é um índice válido. Em [2, 7, 5, 5], buscar 5 retorna 2 e buscar 9 mantém -1.',
  'flashcards.template.day5.card1.question': 'Qual é a diferença entre argumento e retorno?',
  'flashcards.template.day5.card1.answer':
    'O argumento é o valor entregue à função; o retorno é o valor devolvido por return para quem chamou.',
  'flashcards.template.day5.card2.question':
    'Como decompor e conferir uma função que dobra um número e soma um bônus?',
  'flashcards.template.day5.card2.answer':
    'Defina a responsabilidade de cada função: dobrar multiplica, somar_bonus adiciona e preparar encadeia os retornos. Confira cada etapa e a composição: preparar(3) usa 6 e devolve 7 com bônus 1. O parâmetro local não reatribui a variável original.',
  'flashcards.template.day6.card1.question':
    'Em um laço com if e chamada de função, qual é a ordem do rastreio?',
  'flashcards.template.day6.card1.answer':
    'Ler o elemento, testar a condição e, se verdadeira, executar a função e usar o retorno. Repetir com o próximo elemento.',
  'flashcards.template.day6.card2.question':
    'Filtrar [1, 3, 2, 4] por valor >= 3 e dobrar produz o quê?',
  'flashcards.template.day6.card2.answer':
    '[6, 8]. Passam 3 e 4, nesta ordem; a função devolve o dobro de cada um.',
  'flashcards.template.day7.card1.question': 'Como corrigir um erro de limite em um laço?',
  'flashcards.template.day7.card1.answer':
    'Liste a primeira e a última iteração reais, compare com o intervalo esperado e teste uma entrada na fronteira.',
  'flashcards.template.day7.card2.question': 'O que registrar em um caderno de erros útil?',
  'flashcards.template.day7.card2.answer':
    'A resposta dada, a regra usada incorretamente, o rastreio correto e uma nova questão que teste a mesma dificuldade.',
  'flashcards.template.block.review': 'Revisão',
  'flashcards.template.block.theory': 'Teoria',
  'flashcards.template.block.practice': 'Prática',
  'flashcards.template.block.cards': 'Cartões',
  'flashcards.template.block.mock_exam': 'Simulado',
  'flashcards.template.block.correction': 'Correção',
  'flashcards.template.preview.title': 'Programa de sete dias',
  'flashcards.template.preview.summary': '7 dias · {minutes} minutos · 14 candidatos a cartão',
  'flashcards.template.preview.notice':
    'Revise o roteiro e os cartões. Abrir esta prévia não cria planos ou cartões e não concede XP.',
  'flashcards.template.preview.day': 'Dia {number} — {date}',
  'flashcards.template.preview.minutes': '{minutes} min',
  'flashcards.template.preview.exercise': 'Exercício {number}',
  'flashcards.template.preview.solution': 'Ver resposta explicada',
  'flashcards.template.preview.answer': 'Saída esperada: {answer}',
  'flashcards.template.preview.candidates': 'Candidatos editáveis',
  'flashcards.template.preview.card': 'Cartão {number}',
  'flashcards.template.preview.select': 'Selecionar cartão {number} do dia {day}',
  'flashcards.template.preview.question': 'Pergunta',
  'flashcards.template.preview.cardAnswer': 'Resposta',
  'flashcards.template.preview.subject': 'Assunto',
  'flashcards.template.preview.useCards': 'Revisar cartões selecionados',
  'flashcards.template.preview.selectionError':
    'Selecione pelo menos um cartão e preencha pergunta, resposta e assunto. Remova caracteres inválidos e revise os campos indicados.',
  'flashcards.template.preview.week': 'Semana de {date}',
  'flashcards.template.preview.propose': 'Preparar proposta da semana de {date}',
  'flashcards.template.preview.weekNotice':
    'Cada semana precisa de uma proposta completa e da sua confirmação. Os dias preservados continuam como estão.',
  'flashcards.template.preview.outside':
    'Esta semana continua apenas na prévia. A janela de planejamento permite a semana atual e a próxima.',
  'flashcards.template.preview.preserved':
    'Nenhum dia deste roteiro pode ser alterado nesta semana.',
  'flashcards.template.preview.protected': '{count} dia(s) preservado(s).',
  'pwa.update.title': 'Atualização disponível',
  'pwa.update.available':
    'Uma nova versão está pronta. Ao atualizar, vamos salvar seu trabalho e reabrir o app.',
  'pwa.update.action': 'Atualizar agora',
  'pwa.update.checking': 'Preparando a atualização…',
  'pwa.update.saving': 'Salvando seu trabalho antes de atualizar…',
  'pwa.update.activating': 'Atualizando o app. Aguarde…',
  'pwa.update.busy': 'Conclua a atividade em andamento e tente atualizar novamente.',
  'pwa.update.otherWindows':
    'Feche as outras abas ou janelas do KairyaQuest e tente atualizar novamente.',
  'pwa.update.saveFailed':
    'Não foi possível salvar seu trabalho. Continue nesta página e tente atualizar novamente.',
  'pwa.update.error':
    'Não foi possível atualizar o app. Seu trabalho continua nesta página. Tente novamente.',
  'pwa.update.unavailableTitle': 'Atualização do app indisponível',
  'pwa.update.registrationFailed':
    'Você pode continuar usando o KairyaQuest neste navegador. Não foi possível verificar novas versões.',
  'pwa.update.unsupported':
    'Você pode continuar usando o KairyaQuest neste navegador. A atualização do app não está disponível aqui.',
  'drafts.title': 'Rascunhos neste dispositivo',
  'drafts.intro': 'Retome o que ficou neste aparelho. Abrir um item não envia pedidos.',
  'drafts.expiry':
    'Rascunhos ficam disponíveis por 30 dias desde a edição. Pedidos pendentes e revisões não expiram automaticamente.',
  'drafts.offline':
    'Você está offline. O contexto do editor é a última informação recebida; confirme os dados ao se reconectar.',
  'drafts.readOnly': 'Aguarde o término da operação atual para abrir ou descartar itens.',
  'drafts.refresh': 'Atualizar lista local',
  'drafts.loading': 'Carregando dados deste dispositivo…',
  'drafts.available': 'Rascunhos disponíveis',
  'drafts.emptyTitle': 'Sem rascunhos salvos',
  'drafts.empty': 'Nenhum rascunho disponível nesta conta.',
  'drafts.filter.label': 'Filtrar rascunhos por tipo',
  'drafts.filter.all': 'Todos ({count})',
  'drafts.filter.empty': 'Nenhum rascunho deste tipo neste dispositivo.',
  'drafts.filter.clear': 'Mostrar todos',
  'drafts.updated': 'Editado em {date}',
  'drafts.expires': 'Disponível até {date}',
  'drafts.saved': 'Salvo neste dispositivo',
  'drafts.open': 'Abrir rascunho de {kind} {number}',
  'drafts.discard': 'Descartar rascunho de {kind} {number}',
  'drafts.kind.tutor': 'Conversa com a Kairya',
  'drafts.kind.evidence': 'Evidência de missão',
  'drafts.kind.reschedule': 'Reagendamento',
  'drafts.kind.weekly': 'Plano semanal',
  'drafts.kind.card': 'Cartão de estudo',
  'drafts.kind.suggestion': 'Sugestão de cartões',
  'drafts.kind.createMission': 'Nova missão manual',
  'drafts.operations': 'Pedidos para retomar',
  'drafts.operationsHelp':
    'Cada pedido conserva sua identidade e conteúdo. O editor retoma o mais recente primeiro; os anteriores continuam disponíveis após sua reconciliação. Nada será reenviado automaticamente.',
  'drafts.noOperations': 'Nenhum pedido pendente neste dispositivo.',
  'drafts.operation': 'Pedido {number} de {kind}',
  'drafts.unknown': 'Resultado desconhecido',
  'drafts.prepared': 'Preparado, sem confirmação de envio',
  'drafts.created': 'Preparado em {date}',
  'drafts.openOperation': 'Retomar pedidos de {kind} {number}',
  'drafts.downloads': 'Downloads e revisões',
  'drafts.downloadSummary':
    '{downloads} download(s) e {reviews} revisão(ões) local(is) nesta conta.',
  'drafts.removeDownloads': 'Remover todos os downloads',
  'drafts.confirmDownloadsTitle': 'Remover os downloads deste aparelho?',
  'drafts.confirmDownloadsBody':
    'Todos os baralhos baixados desta conta serão removidos deste aparelho. Cartões no servidor e rascunhos serão preservados. Se houver revisões locais, a remoção será bloqueada; sincronize explicitamente antes de tentar novamente.',
  'drafts.confirmDownloads': 'Remover downloads',
  'drafts.downloadsRemoved': 'Downloads removidos deste dispositivo.',
  'drafts.confirmTitle': 'Descartar este rascunho?',
  'drafts.confirmBody':
    'O texto salvo deste rascunho será removido deste aparelho. Pedidos preparados e com resultado desconhecido serão preservados, assim como revisões e dados do servidor. Esta ação não pode ser desfeita.',
  'drafts.confirm': 'Descartar rascunho',
  'drafts.discarded': 'Rascunho descartado deste dispositivo.',
  'drafts.error.busy': 'Aguarde a operação em andamento e tente novamente.',
  'drafts.error.quota':
    'O espaço local está cheio. Preserve seu texto e remova downloads somente após sincronizar as revisões.',
  'drafts.error.schema':
    'Os dados locais usam um formato incompatível. Nada foi removido. Atualize o aplicativo antes de tentar novamente.',
  'drafts.error.blocked':
    'Outra aba bloqueou a abertura dos dados locais. Feche as abas antigas e atualize esta lista.',
  'drafts.error.scope':
    'Esta sessão não pode acessar os dados locais. Entre novamente na conta correta.',
  'drafts.error.conflict':
    'Outra aba alterou os dados. O conteúdo mais recente foi preservado. Atualize a lista antes de tentar novamente.',
  'drafts.error.access':
    'O navegador não permitiu acessar os dados deste aparelho. Verifique a permissão de armazenamento e tente novamente.',
  'drafts.error.reviews':
    'Há revisões locais que precisam ser preservadas. Abra os cartões e sincronize explicitamente antes de remover downloads.',
  'drafts.error.generic':
    'Não foi possível concluir a operação local. Nada foi anunciado como salvo ou removido. Atualize a lista e tente novamente.',
  'drafts.openAction': 'Abrir rascunho',
  'drafts.resumeAction': 'Retomar pedidos',

  'flashcards.page.title': 'Flashcards — estudo e revisão',
  'flashcards.page.subtitle':
    'Crie cartões, estude offline e sincronize suas revisões quando quiser.',
  'flashcards.page.tabs.label': 'Seções de flashcards',
  'flashcards.page.tabs.library': 'Baralhos',
  'flashcards.page.tabs.study': 'Estudar',
  'flashcards.page.tabs.editor': 'Criar e editar',
  'flashcards.page.tabs.suggestions': 'Sugestões com IA',
  'flashcards.page.frozen':
    'Atualização em andamento: a edição e o envio estão bloqueados temporariamente.',
  'flashcards.page.loading': 'Carregando seus baralhos…',

  'flashcards.sync.title': 'Estado local e sincronização',
  'flashcards.sync.network.online': 'Online',
  'flashcards.sync.network.offline': 'Offline',
  'flashcards.sync.offlineHint':
    'Você está offline. Suas revisões continuam salvas neste aparelho até você sincronizar.',
  'flashcards.sync.pending.zero': 'Nenhuma revisão pendente',
  'flashcards.sync.pending.one': '1 revisão pendente',
  'flashcards.sync.pending.other': '{count} revisões pendentes',
  'flashcards.sync.conflicts.zero': 'Nenhum conflito',
  'flashcards.sync.conflicts.one': '1 conflito local',
  'flashcards.sync.conflicts.other': '{count} conflitos locais',
  'flashcards.sync.receipts.other': '{count} recibo(s) confirmado(s)',
  'flashcards.sync.action': 'Sincronizar revisões',
  'flashcards.sync.syncing': 'Sincronizando…',
  'flashcards.sync.result':
    'Sincronização concluída: {confirmed} confirmada(s), {conflicts} conflito(s), {pending} pendente(s).',
  'flashcards.sync.error.frozen':
    'A sincronização está bloqueada durante a atualização do aplicativo.',
  'flashcards.sync.error.failed':
    'Não foi possível sincronizar agora. Suas revisões continuam salvas neste aparelho.',
  'flashcards.sync.conflictsTitle': 'Conflitos locais para resolver',
  'flashcards.sync.conflictItem': 'Cartão #{cardId} ({reason})',
  'flashcards.sync.conflictReason.content_changed': 'conteúdo alterado no servidor',
  'flashcards.sync.conflictReason.review_changed': 'revisão mais recente no servidor',
  'flashcards.sync.conflictReason.card_missing': 'cartão não encontrado no snapshot',
  'flashcards.sync.discardConflict': 'Descartar conflito local',

  'flashcards.decks.title': 'Seus baralhos',
  'flashcards.decks.emptyTitle': 'Nenhum baralho encontrado',
  'flashcards.decks.emptyBody':
    'Crie seu primeiro baralho manual ou gere sugestões a partir de um resumo.',
  'flashcards.decks.emptyAction': 'Criar primeiro baralho',
  'flashcards.decks.create': 'Novo baralho',
  'flashcards.decks.refresh': 'Atualizar baralhos',
  'flashcards.decks.loadMore': 'Carregar mais baralhos',
  'flashcards.decks.counts': '{total} cartão(ões) · {due} para revisar',
  'flashcards.decks.status.offline': 'Disponível offline',
  'flashcards.decks.status.onlineOnly': 'Somente online',
  'flashcards.decks.study': 'Estudar',
  'flashcards.decks.studyDeck': 'Estudar: {title}',
  'flashcards.decks.newCard': 'Adicionar cartão',
  'flashcards.decks.download': 'Baixar offline',
  'flashcards.decks.refreshOffline': 'Atualizar cópia offline',
  'flashcards.decks.downloading': 'Baixando…',
  'flashcards.decks.downloaded': 'Baralho salvo neste aparelho para estudo offline.',
  'flashcards.decks.removeOffline': 'Remover cópia offline',
  'flashcards.decks.editCards': 'Editar cartões ({count})',
  'flashcards.decks.editCardAction': 'Editar: {question}',
  'flashcards.decks.error.pendingReviews':
    'Há revisões locais pendentes neste baralho. Sincronize antes de remover a cópia offline.',
  'flashcards.decks.error.downloadFailed':
    'Não foi possível baixar o baralho agora. Tente de novo.',
  'flashcards.decks.error.loadFailed': 'Não foi possível atualizar a lista de baralhos.',

  'flashcards.study.title': 'Sessão de estudo',
  'flashcards.study.noDeckTitle': 'Nenhum baralho selecionado',
  'flashcards.study.noDeck': 'Escolha um baralho baixado para estudar offline.',
  'flashcards.study.needDownloadTitle': 'Baralho não baixado',
  'flashcards.study.needDownload': 'Baixe este baralho para estudar offline.',
  'flashcards.study.downloadNow': 'Baixar para estudar',
  'flashcards.study.remaining': '{count} restante(s) nesta sessão',
  'flashcards.study.progressLabel': 'Progresso da sessão de revisão',
  'flashcards.study.progressValue': '{done} de {total} cartões revisados',
  'flashcards.study.allDoneTitle': 'Tudo revisado por enquanto',
  'flashcards.study.allDoneBody':
    'Nenhuma revisão vence agora neste baralho. Volte quando o próximo intervalo vencer ou sincronize suas revisões.',
  'flashcards.study.sessionCompleted': '{count} cartão(ões) revisado(s) nesta sessão',
  'flashcards.study.question': 'Pergunta',
  'flashcards.study.answer': 'Resposta',
  'flashcards.study.step': 'Etapa {step} de 5',
  'flashcards.study.reveal': 'Revelar resposta',
  'flashcards.study.again': 'Errei',
  'flashcards.study.remembered': 'Lembrei',
  'flashcards.study.shortcutsHint':
    'Atalhos: Espaço para revelar · 1–2 para Errei · 3–4 para Lembrei',
  'flashcards.study.savedLocal': 'Revisão salva neste aparelho.',
  'flashcards.study.error.failed': 'Não foi possível registrar a revisão localmente.',

  'flashcards.editor.titleCreateDeck': 'Novo baralho',
  'flashcards.editor.titleCreateCard': 'Novo cartão',
  'flashcards.editor.titleEditCard': 'Editar cartão',
  'flashcards.editor.modeCreateDeck': 'Criar baralho',
  'flashcards.editor.modeCreateCard': 'Criar cartão',
  'flashcards.editor.deckSelect': 'Baralho',
  'flashcards.editor.deckTitle': 'Título do baralho',
  'flashcards.editor.deckTitleHelp': 'De 1 a 120 caracteres.',
  'flashcards.editor.question': 'Pergunta',
  'flashcards.editor.questionHelp': 'Texto simples de 1 a 500 caracteres.',
  'flashcards.editor.answer': 'Resposta',
  'flashcards.editor.answerHelp': 'Texto simples de 1 a 4000 caracteres.',
  'flashcards.editor.subject': 'Assunto',
  'flashcards.editor.subjectHelp': 'De 1 a 120 caracteres.',
  'flashcards.editor.submitCreateDeck': 'Salvar baralho',
  'flashcards.editor.submitCreateCard': 'Salvar cartão',
  'flashcards.editor.submitEditCard': 'Salvar alterações',
  'flashcards.editor.submitting': 'Salvando…',
  'flashcards.editor.draft.saving': 'Salvando rascunho…',
  'flashcards.editor.draft.saved': 'Rascunho salvo neste dispositivo',
  'flashcards.editor.draft.error':
    'Não foi possível gravar o rascunho no dispositivo. Seu texto continua na tela.',
  'flashcards.editor.success.deckCreated': 'Baralho criado.',
  'flashcards.editor.success.cardCreated': 'Cartão salvo no baralho.',
  'flashcards.editor.success.cardUpdated': 'Cartão atualizado.',
  'flashcards.editor.error.required': 'Preencha este campo.',
  'flashcards.editor.error.tooLong': 'Passou do limite de caracteres.',
  'flashcards.editor.error.invalidChars': 'Remova caracteres inválidos deste campo.',
  'flashcards.editor.error.noDeck': 'Escolha ou crie um baralho primeiro.',
  'flashcards.editor.error.contentConflict':
    'Este cartão foi alterado em outro lugar. Atualize a cópia do baralho antes de salvar; seu rascunho foi preservado.',
  'flashcards.editor.error.saveFailed':
    'Não foi possível salvar no servidor. Seu rascunho continua salvo neste aparelho.',

  'flashcards.suggestions.title': 'Sugerir cartões com IA',
  'flashcards.suggestions.notice':
    'Os candidatos gerados ficam apenas na prévia até você escolher e salvar manualmente.',
  'flashcards.suggestions.deck': 'Baralho de destino',
  'flashcards.suggestions.subject': 'Assunto',
  'flashcards.suggestions.sourceText': 'Texto-fonte para gerar cartões',
  'flashcards.suggestions.sourceHelp': 'Cole notas ou resumo (1 a 4000 caracteres).',
  'flashcards.suggestions.count': 'Quantidade de candidatos (1 a 10)',
  'flashcards.suggestions.generate': 'Gerar candidatos',
  'flashcards.suggestions.generating': 'Gerando candidatos…',
  'flashcards.suggestions.candidatesTitle': 'Candidatos para revisar',
  'flashcards.suggestions.candidateLabel': 'Candidato {number}',
  'flashcards.suggestions.selectCandidate': 'Incluir candidato {number}',
  'flashcards.suggestions.removeCandidate': 'Excluir candidato {number}',
  'flashcards.suggestions.saveSelected': 'Salvar selecionados no baralho',
  'flashcards.suggestions.saving': 'Salvando selecionados…',
  'flashcards.suggestions.savedCount': '{count} cartão(ões) salvo(s) no baralho.',
  'flashcards.suggestions.error.generateFailed':
    'Não foi possível gerar sugestões agora. Seu texto-fonte foi preservado.',
  'flashcards.suggestions.error.dailyLimit':
    'Limite diário de IA atingido. Seu texto-fonte foi preservado.',
  'flashcards.suggestions.error.unavailable':
    'Serviço de sugestões indisponível no momento. Seu texto-fonte foi preservado.',
  'flashcards.suggestions.error.saveFailed':
    'Não foi possível salvar os cartões selecionados. Suas edições continuam preservadas.',
  'flashcards.suggestions.error.selection':
    'Escolha um baralho e selecione pelo menos um candidato válido.',
  'pwa.install.title': 'Adicionar à tela inicial',
  'pwa.install.description':
    'Adicione um atalho para abrir o KairyaQuest pela tela inicial. Você também pode continuar usando esta página.',
  'pwa.install.action': 'Instalar app',
  'pwa.install.helpTitle': 'Como adicionar à tela inicial',
  'pwa.install.android':
    'No Android: abra o menu do navegador e procure Instalar ou Adicionar à tela inicial, se disponível. Os nomes podem variar conforme o navegador.',
  'pwa.install.ios':
    'No iPhone com Safari: use Compartilhar e Adicionar à Tela de Início. Ative Abrir como App da Web, se essa opção aparecer.',
  'pwa.install.prompting': 'Confirme a instalação no navegador. Seu estudo continua aberto.',
  'pwa.install.accepted': 'Pedido de instalação aceito. Aguarde a confirmação do navegador.',
  'pwa.install.dismissed': 'Instalação cancelada. Você pode continuar usando esta página.',
  'pwa.install.completed': 'O navegador concluiu a ação de instalar ou abrir o app.',
  'pwa.install.error':
    'Não foi possível iniciar a instalação. Tente novamente ou use o menu do navegador.',
  'drafts.page.title': 'Rascunhos e pendências locais',
  'drafts.page.subtitle': 'Gerencie trabalhos salvos neste dispositivo e retome envios pendentes.',
  'missions.drafts.loading': 'Carregando rascunhos das missões…',
  'missions.drafts.error':
    'Não foi possível carregar rascunhos locais das missões. O texto digitado agora continua apenas nesta tela.',
  'auth.field.email': 'E-mail',
  'auth.field.password': 'Senha',
  'auth.field.newPassword': 'Nova senha',
  'auth.field.displayName': 'Nome de exibição',
  'auth.validation.emailRequired': 'Informe seu e-mail.',
  'auth.validation.passwordRequired': 'Informe sua senha.',
  'auth.validation.passwordTooShort': 'A senha deve ter pelo menos 8 caracteres.',
  'auth.validation.passwordTooLong': 'A senha deve ter no máximo 128 caracteres.',
  'auth.validation.displayNameRequired': 'Informe como deseja ser chamado.',
  'auth.error.invalidCredentials': 'E-mail ou senha inválidos.',
  'auth.error.rateLimited':
    'Muitas tentativas seguidas. Aguarde um momento antes de tentar novamente.',
  'auth.error.offline': 'Sem conexão com o servidor. Verifique sua internet e tente novamente.',
  'auth.error.emailNotVerified': 'Confirme seu e-mail antes de entrar.',
  'auth.error.invalidToken': 'Este link expirou ou já foi utilizado. Solicite um novo.',
  'auth.error.turnstileFailed':
    'Não foi possível confirmar a verificação de segurança. Tente novamente.',
  'auth.error.generic': 'Não foi possível concluir a solicitação agora. Tente novamente.',
  'auth.gate.checking': 'Verificando sua sessão…',
  'auth.gate.offlineExpired':
    'Sua sessão offline expirou. Conecte-se e entre novamente para continuar.',
  'auth.gate.bootstrapError':
    'Não foi possível verificar sua sessão agora. Tente novamente ou entre na sua conta.',
  'auth.gate.retry': 'Tentar novamente',
  'auth.gate.goToLogin': 'Ir para entrar',
  'auth.login.title': 'Entrar no KairyaQuest',
  'auth.login.subtitle': 'Acesse suas missões, planos e flashcards.',
  'auth.login.submit': 'Entrar',
  'auth.login.submitting': 'Entrando…',
  'auth.login.toRegister': 'Criar conta',
  'auth.login.toForgot': 'Esqueci minha senha',
  'auth.login.toVerify': 'Reenviar confirmação de e-mail',
  'auth.register.title': 'Criar conta',
  'auth.register.subtitle': 'Seu cadastro começa após confirmar o e-mail.',
  'auth.register.submit': 'Criar conta',
  'auth.register.submitting': 'Enviando cadastro…',
  'auth.register.accepted':
    'Se os dados estiverem disponíveis, enviaremos um link de confirmação para o e-mail informado.',
  'auth.register.turnstileLabel': 'Verificação de segurança',
  'auth.register.turnstileLoading': 'Carregando verificação de segurança…',
  'auth.register.turnstileRequired': 'Conclua a verificação de segurança antes de criar a conta.',
  'auth.register.turnstileExpired':
    'A verificação de segurança expirou. Conclua novamente para continuar.',
  'auth.register.turnstileLoadError': 'Não foi possível carregar a verificação de segurança.',
  'auth.register.turnstileRetry': 'Recarregar verificação',
  'auth.register.toLogin': 'Já tenho conta — entrar',
  'auth.verify.title': 'Confirmar e-mail',
  'auth.verify.confirmPrompt': 'Confirme seu endereço de e-mail para liberar o acesso.',
  'auth.verify.confirmAction': 'Confirmar e-mail',
  'auth.verify.confirming': 'Confirmando…',
  'auth.verify.confirmed': 'E-mail confirmado. Agora você pode entrar com sua conta.',
  'auth.verify.requestSubtitle': 'Informe seu e-mail para receber um novo link de confirmação.',
  'auth.verify.requestAction': 'Enviar link de confirmação',
  'auth.verify.requesting': 'Enviando…',
  'auth.verify.requested': 'Se a conta existir e precisar de confirmação, enviaremos um novo link.',
  'auth.verify.toLogin': 'Ir para entrar',
  'auth.reset.requestTitle': 'Recuperar senha',
  'auth.reset.requestSubtitle': 'Informe seu e-mail para receber instruções de redefinição.',
  'auth.reset.requestAction': 'Enviar instruções',
  'auth.reset.requesting': 'Enviando…',
  'auth.reset.requested':
    'Se o e-mail estiver cadastrado, enviaremos instruções para redefinir a senha.',
  'auth.reset.confirmTitle': 'Definir nova senha',
  'auth.reset.confirmSubtitle': 'Escolha uma nova senha para acessar sua conta.',
  'auth.reset.confirmAction': 'Salvar nova senha',
  'auth.reset.confirming': 'Salvando…',
  'auth.reset.confirmed': 'Senha redefinida. Entre novamente com a nova senha.',
  'auth.reset.missingToken': 'Abra o link completo enviado para o seu e-mail ou solicite um novo.',
  'auth.reset.toLogin': 'Voltar para entrar',
  'auth.reset.toRequest': 'Solicitar novo link',
  'auth.sessions.pageTitle': 'Conta e sessões',
  'auth.sessions.pageSubtitle': 'Gerencie seus dispositivos conectados e o encerramento seguro.',
  'auth.sessions.title': 'Sessões ativas',
  'auth.sessions.loading': 'Carregando sessões…',
  'auth.sessions.loadFailed': 'Não foi possível carregar as sessões agora.',
  'auth.sessions.offline':
    'Lista remota indisponível offline. Você ainda pode encerrar a sessão deste aparelho.',
  'auth.sessions.retry': 'Atualizar sessões',
  'auth.sessions.empty': 'Nenhuma sessão encontrada.',
  'auth.sessions.currentBadge': 'Sessão atual',
  'auth.sessions.createdAt': 'Criada em',
  'auth.sessions.lastSeenAt': 'Último uso',
  'auth.sessions.expiresAt': 'Expira em',
  'auth.sessions.revoke': 'Encerrar sessão',
  'auth.sessions.revoking': 'Encerrando…',
  'auth.sessions.revoked': 'Sessão encerrada.',
  'auth.sessions.revokeError': 'Não foi possível encerrar esta sessão.',
  'auth.sessions.logout': 'Sair deste aparelho',
  'auth.sessions.logoutAll': 'Sair de todos os aparelhos',
  'auth.sessions.confirmTitle': 'Descartar itens locais ao sair?',
  'auth.sessions.confirmBody':
    'Existem {drafts} rascunho(s), {pending} operação(ões) pendente(s), {downloads} baralho(s) baixado(s) e {reviews} revisão(ões) local(is) não confirmada(s) neste aparelho. Eles serão removidos ao sair.',
  'auth.sessions.confirmAction': 'Confirmar saída',
  'auth.sessions.logoutError': 'Não foi possível concluir a saída. Tente novamente.',
  'auth.sessions.offlineCapability': 'Acesso offline ativo neste aparelho até {date}.',
  'auth.sessions.noOfflineCapability':
    'Entre novamente online para preparar o modo offline neste aparelho.',

  'missions.create.open': 'Nova missão',
  'missions.create.close': 'Fechar formulário',
  'missions.create.title': 'Criar missão manual',
  'missions.create.subtitle': 'Defina tarefa, critério, tempo e prazo em horário de Brasília.',
  'missions.create.field.instructions': 'O que você vai estudar',
  'missions.create.field.instructionsHelp':
    'Descreva a tarefa com clareza, em até {max} caracteres.',
  'missions.create.field.criterion': 'Critério de conclusão',
  'missions.create.field.criterionHelp': 'Como você saberá que concluiu, em até {max} caracteres.',
  'missions.create.field.difficulty': 'Dificuldade',
  'missions.create.field.difficultyOption': '{n} de {max}',
  'missions.create.field.estimatedMinutes': 'Duração estimada (minutos)',
  'missions.create.field.estimatedMinutesHelp': 'De {min} a {max} minutos.',
  'missions.create.presets.label': 'Atalhos de duração',
  'missions.create.presets.minutes': '{minutes}m',
  'missions.create.field.deadline': 'Prazo (horário de Brasília)',
  'missions.create.field.deadlineHelp': 'No futuro, em até {days} dias.',
  'missions.create.error.required': 'Preencha este campo.',
  'missions.create.error.invalidChars': 'Remova caracteres inválidos deste campo.',
  'missions.create.error.tooLong': 'Use até {max} caracteres.',
  'missions.create.error.tooLong.one': 'Passou 1 caractere do limite de {max}.',
  'missions.create.error.tooLong.other': 'Passaram {count} caracteres do limite de {max}.',
  'missions.create.error.minutesRange': 'Informe um inteiro entre {min} e {max} minutos.',
  'missions.create.error.missingDeadline': 'Informe a data e a hora do prazo.',
  'missions.create.error.nonexistentTime':
    'Esse horário não existe no horário de Brasília. Escolha outro.',
  'missions.create.error.deadlinePast': 'O prazo precisa estar no futuro.',
  'missions.create.error.deadlineTooFar':
    'O prazo pode ser no máximo {days} dias a partir de agora.',
  'missions.create.draft.loading': 'Carregando rascunho…',
  'missions.create.draft.saved': 'Rascunho salvo neste dispositivo',
  'missions.create.draft.discard': 'Descartar rascunho',
  'missions.create.draft.error':
    'Não foi possível salvar o rascunho localmente. Seus dados continuam na tela.',
  'missions.create.submit': 'Criar missão',
  'missions.create.submitting': 'Criando missão…',
  'missions.create.retry': 'Tentar de novo',
  'missions.create.success': 'Missão criada e adicionada ao quadro.',
  'missions.create.failure.estimateOutOfBounds':
    'A duração precisa ficar entre {min} e {max} minutos.',
  'missions.create.failure.deadlineOutOfBounds':
    'O prazo precisa estar no futuro e em até {days} dias.',
  'missions.create.failure.reusedKey':
    'A chave desta tentativa já foi usada para outra missão. Tente novamente para gerar uma nova.',
  'missions.create.failure.offline': 'Sem conexão com o servidor. Seu rascunho foi preservado.',
  'missions.create.failure.unconfirmed':
    'Não foi possível confirmar se a missão foi criada. Tentar de novo é seguro.',
  'missions.create.failure.invalid':
    'Os dados da missão não foram aceitos. Revise os campos e tente de novo.',

  'missions.focus.label': 'Tempo de foco',
  'missions.focus.state.running': 'Em foco',
  'missions.focus.state.paused': 'Em pausa',
  'missions.focus.state.completed': 'Foco registrado',
  'missions.focus.pause': 'Pausar foco',
  'missions.focus.pausing': 'Pausando…',
  'missions.focus.resume': 'Retomar foco',
  'missions.focus.resuming': 'Retomando…',
  'missions.focus.pausedStatus': 'Cronômetro pausado.',
  'missions.focus.resumedStatus': 'Cronômetro retomado.',
  'missions.focus.retry': 'Tentar de novo',
  'missions.focus.failure.conflict':
    'O estado de foco mudou no servidor. Atualize para ver a versão atual.',
  'missions.focus.failure.unconfirmed':
    'Não foi possível confirmar a alteração do foco. Tentar de novo é seguro.',

  'progression.summary.title': 'Resumo de estudo',
  'progression.summary.windowLabel': 'Período do resumo',
  'progression.summary.window7d': '7 dias',
  'progression.summary.window30d': '30 dias',
  'progression.summary.loading': 'Carregando resumo de estudo…',
  'progression.summary.emptyTitle': 'Seu resumo começa no primeiro estudo',
  'progression.summary.emptyBody':
    'Inicie uma missão ou revise flashcards para acompanhar tempo focado, sequência e retenção.',
  'progression.summary.unexpectedFailure': 'Falha inesperada ao carregar o resumo de estudo.',
  'progression.summary.retry': 'Tentar novamente',
  'progression.summary.stale': 'Não foi possível atualizar o resumo de estudo agora.',
  'progression.summary.refresh': 'Atualizar',
  'progression.summary.focusTime': 'Tempo focado',
  'progression.summary.durationZero': '0 min',
  'progression.summary.durationMinutes': '{minutes} min',
  'progression.summary.durationHours': '{hours}h',
  'progression.summary.durationHoursMinutes': '{hours}h {minutes}min',
  'progression.summary.missionsCompleted': 'Missões concluídas',
  'progression.summary.streak': 'Sequência atual',
  'progression.summary.streakDays.zero': '0 dias seguidos',
  'progression.summary.streakDays.one': '1 dia seguido',
  'progression.summary.streakDays.other': '{count} dias seguidos',
  'progression.summary.flashcardsTitle': 'Flashcards',
  'progression.summary.flashcardsDue': '{count} para revisar',
  'progression.summary.flashcardsReviewed7d': '{count} revisado(s) em 7d',
  'progression.summary.flashcardsRetention': 'Retenção (30d): {value}',
  'progression.summary.retentionPercent': '{percent}%',
  'progression.summary.retentionEmpty': '—',

  'auth.field.currentPassword': 'Senha atual',
  'auth.validation.displayNameTooLong': 'O nome de exibição deve ter no máximo 80 caracteres.',
  'auth.validation.displayNameInvalidChars': 'Remova caracteres inválidos do nome de exibição.',
  'auth.validation.currentPasswordRequired': 'Informe sua senha atual.',
  'auth.validation.passwordSameAsCurrent': 'A nova senha deve ser diferente da senha atual.',
  'auth.profile.title': 'Perfil da conta',
  'auth.profile.subtitle': 'Atualize como seu nome aparece no estudo.',
  'auth.profile.emailLabel': 'E-mail da conta',
  'auth.profile.submit': 'Salvar perfil',
  'auth.profile.submitting': 'Salvando perfil…',
  'auth.profile.saved': 'Nome de exibição atualizado.',
  'auth.profile.error.invalid':
    'Não foi possível validar o nome informado. Revise e tente novamente.',
  'auth.security.title': 'Segurança da senha',
  'auth.security.revocationWarning':
    'Atenção: ao alterar sua senha, todas as outras sessões ativas em outros dispositivos serão encerradas imediatamente.',
  'auth.security.submit': 'Alterar senha',
  'auth.security.submitting': 'Alterando senha…',
  'auth.security.changed.zero': 'Senha alterada. Nenhuma outra sessão precisou ser encerrada.',
  'auth.security.changed.one': 'Senha alterada e 1 outra sessão encerrada.',
  'auth.security.changed.other': 'Senha alterada e {count} outras sessões encerradas.',
  'auth.security.error.wrongCurrentPassword': 'A senha atual está incorreta.',
  'auth.security.error.rejected':
    'A nova senha não foi aceita. Use 8 a 128 caracteres ASCII com maiúscula, número e símbolo, diferente da atual.',
  ...phase3AnalyticsFlashcardsPtBR,
  ...phase3PrefsShellPtBR,
  ...phase4ShellPtBR,
  ...phase4SubjectsPtBR,
  ...phase4JournalPtBR,
  ...phase4CheckinPtBR,
  ...phase4CosmeticsPtBR,
  ...phase5PwaMobilePtBR,
  ...phase5TutorToolsPtBR,
  ...phase6AuthDesktopPtBR,
  ...phase7LegalPtBR,
  ...phase7ShellHqPtBR,
  ...phase7AccountCampaignsPtBR,
  ...phase7AreasPtBR,
  ...phase8PrivacyPtBR,
  ...phase9RemindersPtBR,
  ...phase10EvolutionPtBR,
  ...phase11LimitsPtBR,
  ...phase11RobustnessPtBR,
  ...phase12QuizPtBR,
  ...phase12IntegrationPtBR,
} as const
