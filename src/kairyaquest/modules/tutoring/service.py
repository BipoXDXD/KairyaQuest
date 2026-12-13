"""Casos de uso da tutoria: a conversa com a Kairya e as acoes dela.

O envio de uma pergunta tem DUAS fases, e a divisao e o que torna o stream
seguro:

1. `preparar_turno`, numa transacao curta que o chamador commita ANTES de
   abrir o stream: recolhe orfaos, trava o usuario, grava a pergunta e a
   resposta `gerando`. Nenhuma transacao fica aberta durante a geracao.
2. `transmitir`, um gerador que chama o provedor e grava o final em sessoes
   PROPRIAS. Ele nao pode usar a sessao da requisicao: na desconexao, a
   dependencia `get_session` fecha antes do `finally` do gerador (medido).

Nenhuma funcao daqui conhece HTTP, e nenhuma conhece o SDK.
"""

import hashlib
import json
import logging
import math
from collections.abc import Callable, Generator, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import NoReturn
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import ColumnElement, func, select, update
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.exc import TimeoutError as PoolEsgotadoError
from sqlalchemy.orm import Session, aliased, raiseload, selectinload

from kairyaquest.core.clock import Clock
from kairyaquest.core.database import (
    e_falha_transitoria_do_banco,
    motivo_da_falha_transitoria,
)
from kairyaquest.core.errors import (
    AcaoNaoEncontradaError,
    AvaliacaoEmAndamentoError,
    EstimativaForaDoLimite,
    LimiteDiarioDaTutoriaError,
    MensagemEmAndamentoError,
    MissaoExpiradaError,
    MissaoNaoEncontradaError,
    NaoPertenceAoUsuarioError,
    OperacaoReutilizadaError,
    PlanoExistenteError,
    PlanoNaoReplanejavelError,
    PrazoDerivadoError,
    PrazoExpiradoError,
    PrazoForaDoLimite,
    PrazoInalteradoError,
    ProvedorNaoConfiguradoError,
    SemanaDistanteError,
    SemanaEncerradaError,
)
from kairyaquest.core.idioma import Idioma
from kairyaquest.core.validation import rejeitar_nul
from kairyaquest.modules.ai_usage.domain import (
    AIObservedUsage,
    AIOutcome,
    AIPolicy,
    AIRequestKind,
)
from kairyaquest.modules.ai_usage.errors import AIReservationNotFoundError
from kairyaquest.modules.ai_usage.service import (
    finalize_ai_request,
    mark_ai_dispatched,
    reserve_ai_request,
)
from kairyaquest.modules.missions.cycle_domain import (
    DIAS_DA_SEMANA,
    NAO_CONCLUIVEIS,
    dia_de,
    fim_do_dia,
    inicio_do_dia,
    segunda_da_semana,
)
from kairyaquest.modules.missions.cycle_schemas import PlanCreate
from kairyaquest.modules.missions.cycle_service import (
    MissaoLida,
    NovaDiaria,
    NovaEspecial,
    PlanoLido,
    criar_plano,
    dia_da_diaria,
    leitura_da_avulsa,
    ler_ciclo,
    ler_missao,
    ler_plano_por_id,
    ler_planos_para_contexto,
    replanejar_plano,
)
from kairyaquest.modules.missions.domain import (
    EstadoDaAvaliacao,
    FalhaDaAvaliacao,
    MissionState,
    MissionType,
    OrigemDoReagendamento,
    TransicaoIlegalError,
)
from kairyaquest.modules.missions.models import (
    Mission,
    MissionEvaluation,
    MissionReschedule,
    WeeklyPlan,
)
from kairyaquest.modules.missions.schemas import MissionCreate
from kairyaquest.modules.missions.service import (
    ParteDaDivisao,
    buscar_para_escrever,
    criar_missao,
    dividir_missao,
    missao_reagendavel,
    reagendar_missao,
    registrar_evidencia,
    validar_limites_da_avulsa,
)
from kairyaquest.modules.progression.evolution import ler_evolucao
from kairyaquest.modules.progression.service import (
    Recompensa,
    ler_progresso,
    recompensa_do_bonus,
)
from kairyaquest.modules.subjects.domain import (
    MasteryState,
    MateriaNoGrafo,
    calcular_bloqueios,
    ordenar_topologicamente,
)
from kairyaquest.modules.subjects.models import Subject, SubjectPrerequisite
from kairyaquest.modules.tutoring.context import (
    MAX_MATERIAS_NO_CONTEXTO,
    MateriaContexto,
    montar_turno,
    tardias_do_ciclo,
)
from kairyaquest.modules.tutoring.domain import (
    AVALIACAO_JA_CONCLUIDA,
    DIVISAO_INVALIDA,
    ENVIO_INVALIDO,
    ESTIMATIVA_FORA_DO_LIMITE,
    MISSAO_EXPIRADA,
    PLANO_NAO_REPLANEJAVEL,
    PRAZO_EXPIRADO,
    PRAZO_FORA_DO_LIMITE,
    PROPOSTA_INVALIDA,
    REAGENDAMENTO_INVALIDO,
    RESPOSTA_LONGA,
    SEM_EVIDENCIA,
    SEMANA_DISTANTE,
    SEMANA_ENCERRADA,
    CodigoDoStream,
    EstadoDaAcao,
    Papel,
    StatusDaMensagem,
    TipoDeAcao,
    validar_transicao_da_acao,
)
from kairyaquest.modules.tutoring.leitura import ESPERA_REAL, Espera, ler_com_prazo
from kairyaquest.modules.tutoring.models import TutorAction, TutorMessage
from kairyaquest.modules.tutoring.persona import persona_do_idioma
from kairyaquest.modules.tutoring.provider import (
    Delta,
    Fim,
    Parada,
    Proposta,
    Provedor,
    ProvedorIndisponivelError,
    TempoEsgotadoError,
    Turno,
)
from kairyaquest.modules.tutoring.schemas import (
    CAMPOS_DO_RETRATO,
    CAMPOS_DO_RETRATO_DA_MISSAO,
    CAMPOS_DO_RETRATO_DO_PLANO,
    CAMPOS_INTERNOS_DA_DIVISAO,
    RequestEvaluationProposal,
    RescheduleProposal,
    RetratoDoReagendamento,
    SplitMissionProposal,
    SubmitActivityProposal,
)
from kairyaquest.modules.users.models import User
from kairyaquest.modules.users.preferences_service import ler_preferencias
from kairyaquest.modules.users.service import ler_idioma

_LOG = logging.getLogger(__name__)

# A folga sobre o limite da resposta antes de uma `gerando` virar orfa. O
# limite total vale mesmo sem evento chegando (`leitura.py`): o stream sai do ar
# em `limite` depois de comecar, e a folga cobre a gravacao final e o relogio de
# maquinas diferentes.
FOLGA_DO_ORFAO = timedelta(seconds=30)

# Quantas mensagens o GET devolve. Sem paginacao no 1b (spec, "Fora").
MENSAGENS_NA_TELA = 50

# As avulsas abertas de um turno. O teto de criacao e 50; a folga e de quem ja
# tinha mais quando ele chegou.
MAX_AVULSAS_NO_CONTEXTO = 60


@dataclass(frozen=True)
class Tutoria:
    """O provedor, os dois numeros que o servico usa e o nome do modelo, vindos
    do `Settings`. O `modelo` e o que a avaliacao grava como quem interpretou
    (spec, `mission_evaluations.model`): o adaptador o usa, mas o `Protocol`
    do provedor nao o expoe, e a gravacao nao pode depender de adaptador."""

    provedor: Provedor
    historico: int
    limite: timedelta
    modelo: str
    # Perguntas por dia de Sao Paulo (`Settings.tutor_daily_turn_limit`).
    turnos_por_dia: int
    politica_ia: AIPolicy
    max_tokens: int = 2048


def estimar_tokens_do_turno(turno: Turno) -> int:
    """Estimativa deterministica de tokens de entrada para reserva de cota IA."""
    caracteres = (
        len(turno.sistema)
        + len(turno.contexto)
        + sum(len(mensagem.texto) for mensagem in turno.mensagens)
    )
    return max(1, (caracteres + 3) // 4)


def impressao_do_turno(
    turno: Turno, *, kind: AIRequestKind, modelo: str, max_tokens: int
) -> str:
    """Impressao canonica SHA-256 para idempotencia escopada de reservas IA."""
    carga = {
        "kind": kind.value,
        "modelo": modelo,
        "max_tokens": max_tokens,
        "sistema": turno.sistema,
        "contexto": turno.contexto,
        "mensagens": [[mensagem.papel, mensagem.texto] for mensagem in turno.mensagens],
    }
    bruto = json.dumps(carga, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(bruto.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class JaRespondida:
    """Reenvio de uma pergunta que ja tem resposta completa: nao chama o modelo."""

    pergunta: TutorMessage
    resposta: TutorMessage


@dataclass(frozen=True)
class ParaGerar:
    pergunta: TutorMessage
    resposta_id: int
    turno: Turno
    user_id: int
    reservation_id: UUID
    idioma: Idioma


@dataclass(frozen=True)
class PerguntaGravada:
    mensagem: TutorMessage


@dataclass(frozen=True)
class Trecho:
    texto: str


@dataclass(frozen=True)
class RespostaConcluida:
    mensagem: TutorMessage


@dataclass(frozen=True)
class RespostaFalhou:
    codigo: CodigoDoStream


EventoDoTurno = PerguntaGravada | Trecho | RespostaConcluida | RespostaFalhou

# A entrada validada de uma proposta: o tipo diz qual ferramenta foi (F18).
DadosDaProposta = (
    MissionCreate
    | RescheduleProposal
    | PlanCreate
    | SplitMissionProposal
    | SubmitActivityProposal
    | RequestEvaluationProposal
)

# O esquema de cada ferramenta de proposta, pelo NOME que o modelo chamou
# (F18). Nome fora daqui e `proposta_invalida`: com duas ferramentas, a
# entrada sozinha nao diz o que o modelo pediu, e validar pelo formato faria
# uma `reschedule_mission` com corpo de criacao virar uma criacao.
_ESQUEMA_DA_FERRAMENTA: dict[str, type[DadosDaProposta]] = {
    TipoDeAcao.CRIAR_MISSAO: MissionCreate,
    TipoDeAcao.REAGENDAR_MISSAO: RescheduleProposal,
    TipoDeAcao.PROPOR_PLANO: PlanCreate,
    TipoDeAcao.DIVIDIR_MISSAO: SplitMissionProposal,
    TipoDeAcao.ENVIAR_ATIVIDADE: SubmitActivityProposal,
    TipoDeAcao.PEDIR_AVALIACAO: RequestEvaluationProposal,
}


_FRASES_DA_PROPOSTA: dict[TipoDeAcao, dict[Idioma, str]] = {
    TipoDeAcao.CRIAR_MISSAO: {
        Idioma.PT_BR: "Deixei uma proposta de missão para você revisar.",
        Idioma.EN: "I've left a mission proposal for you to review.",
    },
    TipoDeAcao.REAGENDAR_MISSAO: {
        Idioma.PT_BR: "Deixei uma proposta de novo prazo para você revisar.",
        Idioma.EN: "I've left a new deadline proposal for you to review.",
    },
    TipoDeAcao.PROPOR_PLANO: {
        Idioma.PT_BR: "Deixei uma proposta de plano semanal para você revisar.",
        Idioma.EN: "I've left a weekly plan proposal for you to review.",
    },
    TipoDeAcao.DIVIDIR_MISSAO: {
        Idioma.PT_BR: "Deixei uma proposta para dividir esta missão em partes menores.",
        Idioma.EN: "I've left a proposal to split this mission into smaller parts.",
    },
    TipoDeAcao.ENVIAR_ATIVIDADE: {
        Idioma.PT_BR: "Deixei uma proposta de envio de atividade para você revisar.",
        Idioma.EN: "I've left an activity submission proposal for you to review.",
    },
    TipoDeAcao.PEDIR_AVALIACAO: {
        Idioma.PT_BR: (
            "Deixei uma proposta para avaliar sua evidência e liberar o bônus."
        ),
        Idioma.EN: (
            "I've left a proposal to evaluate your evidence and unlock the bonus."
        ),
    },
}


def _frase_da_proposta(tipo: TipoDeAcao, idioma: Idioma) -> str:
    """Frase curta de apoio quando a Kairya chama uma ferramenta sem texto."""
    return _FRASES_DA_PROPOSTA[tipo][idioma]


@dataclass(frozen=True)
class _Recolhida:
    """`_completar` achou a resposta ja recolhida como orfa, ou apagada com a
    conta: nada gravado."""


@dataclass(frozen=True)
class _PreCondicaoRecusada:
    """`_completar` gravou a resposta `falhou`/`proposta_invalida`: a missao
    da proposta de reagendamento nao pode ser reagendada (F16)."""


def preparar_turno(
    session: Session,
    *,
    user_id: int,
    client_message_id: str,
    conteudo: str,
    tutoria: Tutoria,
    clock: Clock,
) -> JaRespondida | ParaGerar:
    """Decide o que o POST vai fazer e grava o necessario. Nao commita.

    A trava na linha do USUARIO vem primeiro e e o ponto de serializacao da
    conversa: duas perguntas simultaneas entram uma de cada vez, e a segunda
    ve a `gerando` da primeira. O indice parcial do banco e a garantia de
    ultimo recurso; a trava e o que faz a recusa sair como erro de dominio.
    A hora e lida depois da trava, pelo mesmo motivo da conclusao (C13).

    O idioma tambem: lido na mesma transacao, logo depois da trava, ele vale
    para o turno inteiro. Um turno ja em stream termina no idioma antigo, e o
    proximo sai no novo.
    """
    session.execute(select(User.id).where(User.id == user_id).with_for_update())
    idioma = ler_idioma(session, user_id)
    agora = clock()
    _recolher_orfaos(session, user_id, agora - tutoria.limite - FOLGA_DO_ORFAO)

    pergunta = session.scalar(
        select(TutorMessage).where(
            TutorMessage.user_id == user_id,
            TutorMessage.client_message_id == client_message_id,
        )
    )
    if pergunta is not None:
        if pergunta.content != conteudo:
            raise OperacaoReutilizadaError(
                f"o identificador de mensagem '{client_message_id}' ja pertence a "
                "outra mensagem; envie um identificador novo"
            )
        completa = session.scalar(
            select(TutorMessage).where(
                TutorMessage.reply_to_id == pergunta.id,
                TutorMessage.status == StatusDaMensagem.COMPLETA,
            )
        )
        if completa is not None:
            return JaRespondida(pergunta=pergunta, resposta=completa)

    em_andamento = session.scalar(
        select(TutorMessage.id).where(
            TutorMessage.user_id == user_id,
            TutorMessage.status == StatusDaMensagem.GERANDO,
        )
    )
    if em_andamento is not None:
        raise MensagemEmAndamentoError("ja existe uma resposta da Kairya sendo gerada")

    # O teto vale para TODA resposta nova, inclusive o reenvio de pergunta
    # interrompida ou falhada: cada `gerando` e uma chamada paga ao modelo.
    # So a `JaRespondida`, acima, sai sem chamar o modelo e sem contar.
    if turnos_de_hoje(session, agora, user_id=user_id) >= tutoria.turnos_por_dia:
        raise LimiteDiarioDaTutoriaError(segundos_ate_meia_noite(agora))

    with session.begin_nested():
        if pergunta is None:
            pergunta = TutorMessage(
                user_id=user_id,
                role=Papel.USUARIO,
                content=conteudo,
                status=StatusDaMensagem.COMPLETA,
                client_message_id=client_message_id,
                created_at=agora,
            )
            session.add(pergunta)
            session.flush()
        resposta = TutorMessage(
            user_id=user_id,
            role=Papel.TUTORA,
            content="",
            status=StatusDaMensagem.GERANDO,
            reply_to_id=pergunta.id,
            created_at=agora,
        )
        session.add(resposta)
        session.flush()

        ciclo = ler_ciclo(session, user_id, clock=lambda: agora)
        planos = ler_planos_para_contexto(session, user_id, clock=lambda: agora)
        preferencias = ler_preferencias(session, user_id)
        materias = ler_materias_para_contexto(session, user_id)
        pendentes = ler_avulsas_abertas(session, user_id)
        turno = montar_turno(
            persona=persona_do_idioma(idioma),
            agora=agora,
            pendentes=pendentes,
            pendentes_fora_da_lista=_avulsas_fora_da_lista(session, user_id, pendentes),
            progresso=ler_progresso(session, user_id),
            historico=_historico(session, pergunta, tutoria.historico),
            pergunta_id=pergunta.id,
            # O ciclo e os planos lidos no MESMO instante do turno (pendencia 117): a
            # conclusao tardia depende do relogio, e um segundo `clock()` poderia
            # cair do outro lado de uma meia-noite.
            tardias=tardias_do_ciclo(ciclo, agora),
            ciclo=ciclo,
            planos=planos,
            preferencias=preferencias,
            materias=materias,
            evolucao=ler_evolucao(session, user_id, clock=lambda: agora),
        )
        reserva = reserve_ai_request(
            session,
            user_id=user_id,
            kind=AIRequestKind.CHAT,
            operation_id=f"chat:{resposta.id}",
            fingerprint=impressao_do_turno(
                turno,
                kind=AIRequestKind.CHAT,
                modelo=tutoria.modelo,
                max_tokens=tutoria.max_tokens,
            ),
            estimated_input_tokens=estimar_tokens_do_turno(turno),
            max_output_tokens=tutoria.max_tokens,
            policy=tutoria.politica_ia,
            clock=lambda: agora,
        )
    return ParaGerar(
        pergunta=pergunta,
        resposta_id=resposta.id,
        turno=turno,
        user_id=user_id,
        reservation_id=reserva.id,
        idioma=idioma,
    )


def ler_avulsas_abertas(session: Session, user_id: int) -> list[Mission]:
    """As avulsas que o turno mostra: abertas, na ordem de `listar_missoes`.

    Duas consultas, com qualquer tamanho: o contexto le o historico de prazos.
    Outro relacionamento levanta, em vez de custar uma consulta por missao.
    """
    consulta = (
        select(Mission)
        .options(selectinload(Mission.reschedules), raiseload("*"))
        .where(*_avulsas_abertas(user_id))
        .order_by(Mission.deadline, Mission.id)
        .limit(MAX_AVULSAS_NO_CONTEXTO)
    )
    return list(session.scalars(consulta))


def _avulsas_abertas(user_id: int) -> tuple[ColumnElement[bool], ...]:
    return (
        Mission.user_id == user_id,
        Mission.mission_type == MissionType.AVULSA,
        Mission.state != MissionState.CONCLUIDA,
    )


def _avulsas_fora_da_lista(
    session: Session, user_id: int, lidas: Sequence[Mission]
) -> int:
    """Quantas abertas o teto da leitura deixou de fora. So conta com ele cheio."""
    if len(lidas) < MAX_AVULSAS_NO_CONTEXTO:
        return 0
    total = session.scalar(
        select(func.count()).select_from(Mission).where(*_avulsas_abertas(user_id))
    )
    assert total is not None
    return total - len(lidas)


def ler_materias_para_contexto(
    session: Session, user_id: int
) -> tuple[MateriaContexto, ...]:
    """Carrega ate 20 materias ativas com bloqueios de pre-requisitos para o turno."""
    materias = list(
        session.scalars(
            select(Subject)
            .where(Subject.user_id == user_id, Subject.archived_at.is_(None))
            .order_by(Subject.id)
        ).all()
    )
    if not materias:
        return ()
    ids_ativos = {m.id for m in materias}
    linhas = session.execute(
        select(SubjectPrerequisite.subject_id, SubjectPrerequisite.prerequisite_id)
        .where(SubjectPrerequisite.user_id == user_id)
        .order_by(SubjectPrerequisite.subject_id, SubjectPrerequisite.prerequisite_id)
    ).all()
    arestas = [
        (sid, pid) for sid, pid in linhas if sid in ids_ativos and pid in ids_ativos
    ]
    nos = [
        MateriaNoGrafo(
            id=m.id,
            title=m.title,
            mastery_state=MasteryState(m.mastery_state),
        )
        for m in materias
    ]
    bloqueios = calcular_bloqueios(nos, arestas)
    ordenados = ordenar_topologicamente(nos, arestas)
    return tuple(
        MateriaContexto(
            id=no.id,
            title=no.title,
            mastery_state=no.mastery_state.value,
            blocked_by_titles=tuple(b.title for b in bloqueios[no.id]),
        )
        for no, _profundidade in ordenados[:MAX_MATERIAS_NO_CONTEXTO]
    )


def turnos_de_hoje(session: Session, agora: datetime, *, user_id: int) -> int:
    """Quantas chamadas ao modelo o estudante fez no dia de `agora`, em Sao
    Paulo: as respostas da Kairya, uma por chamada, em qualquer status.

    "Turno" e chamada paga, e nao pergunta: o reenvio de uma pergunta
    interrompida abre outra resposta e outra chamada, e tambem custa. A janela
    e semiaberta, `[00:00, 24:00)`.
    """
    dia = dia_de(agora)
    total = session.scalar(
        select(func.count())
        .select_from(TutorMessage)
        .where(
            TutorMessage.user_id == user_id,
            TutorMessage.role == Papel.TUTORA,
            TutorMessage.created_at >= inicio_do_dia(dia),
            TutorMessage.created_at < fim_do_dia(dia),
        )
    )
    return total or 0


def segundos_ate_meia_noite(agora: datetime) -> int:
    """Os segundos ate a proxima meia-noite de Sao Paulo, arredondados para
    cima: o `Retry-After` nunca manda repetir antes de o dia virar."""
    # Em UTC: dois `datetime` com o MESMO `tzinfo` se subtraem pelo horario
    # de parede, e o dia de 25 h (fim do horario de verao) daria 1 h a menos.
    fim = fim_do_dia(dia_de(agora)).astimezone(UTC)
    return math.ceil((fim - agora.astimezone(UTC)).total_seconds())


def transmitir(
    fabrica: Callable[[], Session],
    preparo: JaRespondida | ParaGerar,
    tutoria: Tutoria,
    *,
    clock: Clock,
    espera: Espera = ESPERA_REAL,
) -> Generator[EventoDoTurno]:
    """Os eventos do turno, gravando o final ANTES de emiti-lo.

    O `RespostaConcluida` sai depois do commit, e o `RespostaFalhou` depois de
    a falha estar gravada: o cliente nunca age sobre algo que o banco nao tem.
    A excecao e o `banco_ocupado` (#177): a gravacao final falhou por uma
    falha transitoria do banco (teto da sessao, pool esgotado), e o
    `RespostaFalhou` sai mesmo que a segunda tentativa -- gravar `falhou` com
    o codigo -- tambem falhe. Ai a linha fica `gerando` ate o recolhimento de
    orfaos, e o "Tentar de novo" antes dele recebe 409; nada foi gravado como
    `completa`, entao o cliente continua sem agir sobre o que o banco nao tem.
    Erro de banco nao transitorio se propaga, como qualquer outro.
    A mensagem do `RespostaConcluida` e `completa` ou, quando um limite de
    tamanho cortou a resposta (`Parada.CORTADA`, pendencias 45 e 120),
    `interrompida` com `error_code` `resposta_longa`, o texto parcial e sem
    acao. A recusa (`Parada.RECUSADA`) e `falhou` com `resposta_recusada`,
    sem o texto parcial e sem acao. A recusa que o fallback do servidor
    resolveu (pendencia 174) nao e `RECUSADA`: o parcial e o comeco da
    resposta, que o substituto continuou, e o modelo dele vai para
    `fallback_model`.

    `close()` no meio -- o que a desconexao do cliente faz, pelo invoucro da
    rota -- grava `interrompida` com o texto parcial e SEM acao, e fecha o
    stream do provedor. Um erro inesperado tem o mesmo destino: resultado
    desconhecido, que o cliente resolve com "Tentar de novo". A guarda cobre
    desde o primeiro yield: fechar exatamente ali, antes de qualquer `Trecho`,
    tambem grava `interrompida` -- nao fica pendurada como `gerando` ate o
    recolhimento de orfaos.

    A conta excluida no meio do turno e um fim normal: a exclusao ja acertou a
    reserva, nada e gravado e o stream encerra com `RespostaFalhou`
    (`tempo_esgotado`, ou o motivo da falha do provedor, se houve uma).
    """
    if isinstance(preparo, JaRespondida):
        yield PerguntaGravada(preparo.pergunta)
        yield RespostaConcluida(preparo.resposta)
        return

    partes: list[str] = []
    proposta: Proposta | None = None
    terminou = False
    parada = Parada.TERMINOU
    substituto: str | None = None
    codigo: CodigoDoStream | None = None
    despachada = False
    # Qualquer evento do provedor conta: so a falha dele, sem nada, devolve o pedido.
    recebeu = False
    devolver = False
    # So o `Fim` o traz. Todo encerramento da reserva leva este MESMO valor:
    # repetir com outro levanta `AIReservationStateError`.
    observado: AIObservedUsage | None = None
    try:
        yield PerguntaGravada(preparo.pergunta)
        with fabrica() as session:
            mark_ai_dispatched(
                session,
                reservation_id=preparo.reservation_id,
                clock=clock,
                response_window=tutoria.limite + FOLGA_DO_ORFAO,
            )
            session.commit()
        despachada = True
        # O teto TOTAL de parede vale tambem SEM evento chegando (a leitura do
        # SDK e bloqueante e o timeout dele e por leitura): ver `leitura.py`.
        eventos = ler_com_prazo(
            tutoria.provedor.responder(preparo.turno),
            teto_segundos=tutoria.limite.total_seconds(),
            espera=espera,
        )
        inicio = clock()
        try:
            for evento in eventos:
                recebeu = True
                if isinstance(evento, Delta):
                    try:
                        rejeitar_nul(evento.texto)
                        # UnicodeEncodeError e ValueError: mesmo erro de provedor.
                        evento.texto.encode("utf-8")
                    except ValueError as erro:
                        raise ProvedorIndisponivelError(
                            "o provedor enviou texto nao persistivel"
                        ) from erro
                    partes.append(evento.texto)
                    yield Trecho(evento.texto)
                elif isinstance(evento, Proposta):
                    proposta = evento
                elif isinstance(evento, Fim):
                    terminou = True
                    parada = evento.parada
                    substituto = evento.substituto
                    if evento.consumo is not None:
                        observado = evento.consumo.para_a_cota()
                # Limite TOTAL, pelo relogio injetavel.
                if clock() - inicio > tutoria.limite:
                    raise TempoEsgotadoError("a resposta passou do limite total")
        finally:
            eventos.close()
    except TempoEsgotadoError as erro:
        codigo = CodigoDoStream.TEMPO_ESGOTADO
        devolver = not recebeu and erro.devolve_o_pedido
    except AIReservationNotFoundError:
        # So o despacho a levanta, antes de chamar o modelo. Se a conta foi
        # excluida, este e o fim; se ela esta viva, o `_encerrar` volta a levantar.
        codigo = CodigoDoStream.TEMPO_ESGOTADO
    except ProvedorIndisponivelError as erro:
        codigo = CodigoDoStream.PROVEDOR_INDISPONIVEL
        devolver = not recebeu and erro.devolve_o_pedido
    except BaseException as erro:
        if not despachada:
            outcome = AIOutcome.NOT_DISPATCHED
        elif isinstance(erro, GeneratorExit):
            outcome = AIOutcome.FAILED
        else:
            outcome = AIOutcome.UNKNOWN
        _encerrar(
            fabrica,
            preparo.resposta_id,
            "".join(partes),
            StatusDaMensagem.INTERROMPIDA,
            user_id=preparo.user_id,
            reservation_id=preparo.reservation_id,
            outcome_ia=outcome,
            observado=observado,
            clock=clock,
        )
        raise

    texto = "".join(partes)
    dados: DadosDaProposta | None = None
    if codigo is None and not terminou:
        # O corte que o SDK nao denuncia: sem `Fim`, a resposta nao terminou.
        codigo = CodigoDoStream.PROVEDOR_INDISPONIVEL
    cortada = parada is Parada.CORTADA
    if cortada:
        # Um limite de tamanho cortou a resposta (pendencias 45 e 120): o texto
        # parcial fica gravado e visivel, mas `interrompida`, e a proposta --
        # que pode ter chegado pela metade -- nao vira acao.
        proposta = None
    if parada is Parada.RECUSADA:
        # A recusa (pendencia 120): o parcial que veio antes dela nao e
        # resposta, e a orientacao da API e descarta-lo. A resposta vai a
        # `falhou`, com o motivo -- e, com `codigo`, a proposta nem e validada.
        # A recusa VENCE um limite total estourado: com o `Fim` recebido, o
        # limite so pode ter passado nesse ultimo evento, e o motivo
        # verdadeiro e a recusa (o `Fim` e o ultimo evento do provedor).
        texto = ""
        codigo = CodigoDoStream.RESPOSTA_RECUSADA
    if codigo is None and proposta is not None:
        dados = _validar_proposta(proposta)
        if dados is None:
            codigo = CodigoDoStream.PROPOSTA_INVALIDA

    try:
        final = _gravar_o_final(
            fabrica,
            preparo,
            texto,
            codigo,
            dados,
            clock,
            cortada,
            substituto,
            observado,
            devolver,
        )
    except (DBAPIError, PoolEsgotadoError) as erro:
        if not e_falha_transitoria_do_banco(erro):
            raise
        _falhar_por_banco_ocupado(
            fabrica, preparo, texto, erro, observado, devolver, clock
        )
        final = RespostaFalhou(CodigoDoStream.BANCO_OCUPADO)
    yield final


def _gravar_o_final(
    fabrica: Callable[[], Session],
    preparo: ParaGerar,
    texto: str,
    codigo: CodigoDoStream | None,
    dados: DadosDaProposta | None,
    clock: Clock,
    cortada: bool,
    substituto: str | None,
    observado: AIObservedUsage | None,
    devolver: bool,
) -> RespostaConcluida | RespostaFalhou:
    """Grava o desfecho do turno e devolve o evento que o anuncia.

    O relogio so e lido quando ha acao a datar, no `_completar`."""
    if codigo is not None:
        _encerrar(
            fabrica,
            preparo.resposta_id,
            texto,
            StatusDaMensagem.FALHOU,
            codigo,
            user_id=preparo.user_id,
            reservation_id=preparo.reservation_id,
            outcome_ia=AIOutcome.FAILED,
            observado=observado,
            devolver=devolver,
            clock=clock,
        )
        return RespostaFalhou(codigo)

    status = StatusDaMensagem.INTERROMPIDA if cortada else StatusDaMensagem.COMPLETA
    motivo = RESPOSTA_LONGA if cortada else None
    desfecho = _completar(
        fabrica,
        preparo.resposta_id,
        texto,
        dados,
        clock(),
        status,
        motivo,
        substituto,
        user_id=preparo.user_id,
        reservation_id=preparo.reservation_id,
        observado=observado,
        idioma=preparo.idioma,
    )
    if isinstance(desfecho, _Recolhida):
        # Recolhida como orfa enquanto gerava (ja esta `interrompida`), ou
        # apagada com a conta.
        return RespostaFalhou(CodigoDoStream.TEMPO_ESGOTADO)
    if isinstance(desfecho, _PreCondicaoRecusada):
        # Gravada `falhou` pelo `_completar`, ja commitada.
        return RespostaFalhou(CodigoDoStream.PROPOSTA_INVALIDA)
    return RespostaConcluida(desfecho)


def _falhar_por_banco_ocupado(
    fabrica: Callable[[], Session],
    preparo: ParaGerar,
    texto: str,
    erro: DBAPIError | PoolEsgotadoError,
    observado: AIObservedUsage | None,
    devolver: bool,
    clock: Clock,
) -> None:
    """Tenta UMA vez, best-effort, gravar `falhou`/`banco_ocupado` (#177).

    Com a resposta `falhou`, o "Tentar de novo" com o mesmo
    `client_message_id` gera de novo; sem isso esbarraria no 409
    `mensagem_em_andamento` ate o recolhimento de orfaos. Se a segunda
    tentativa tambem cortar de forma transitoria, a linha fica para o
    recolhimento -- o banco segue ocupado, e insistir aqui seguraria o stream.

    O log leva so o motivo (SQLSTATE ou pool) e o id: a mensagem do erro traz
    o SQL, e o traceback tambem (#166).
    """
    _LOG.warning(
        "banco ocupado (%s) ao gravar o final da resposta %s",
        motivo_da_falha_transitoria(erro),
        preparo.resposta_id,
    )
    try:
        _encerrar(
            fabrica,
            preparo.resposta_id,
            texto,
            StatusDaMensagem.FALHOU,
            CodigoDoStream.BANCO_OCUPADO,
            user_id=preparo.user_id,
            reservation_id=preparo.reservation_id,
            outcome_ia=AIOutcome.FAILED,
            observado=observado,
            devolver=devolver,
            clock=clock,
        )
    except (DBAPIError, PoolEsgotadoError) as segundo:
        if not e_falha_transitoria_do_banco(segundo):
            raise
        _LOG.warning(
            "banco ocupado (%s) ao gravar a falha da resposta %s;"
            " fica para o recolhimento de orfaos",
            motivo_da_falha_transitoria(segundo),
            preparo.resposta_id,
        )


def _validar_proposta(proposta: Proposta) -> DadosDaProposta | None:
    """A entrada validada pelo esquema da ferramenta chamada, ou `None`."""
    esquema = _ESQUEMA_DA_FERRAMENTA.get(proposta.nome)
    if esquema is None:
        return None
    try:
        return esquema.model_validate(proposta.entrada)
    except ValidationError:
        return None


# O nome da restricao unica do identificador de confirmacao: e por ele que o
# IntegrityError do conflito e reconhecido (o mesmo cuidado do `missions`).
UNICIDADE_DA_CONFIRMACAO = "uq_tutor_actions_operation_id"


@dataclass(frozen=True)
class Executada:
    acao: TutorAction
    missao: Mission


@dataclass(frozen=True)
class PlanoExecutado:
    acao: TutorAction
    plano: PlanoLido


@dataclass(frozen=True)
class SemanaEncerrada:
    """A semana proposta ja encerrou na hora de confirmar (409)."""

    acao: TutorAction


@dataclass(frozen=True)
class SemanaDistante:
    """A semana proposta ficou alem da proxima (409)."""

    acao: TutorAction


@dataclass(frozen=True)
class PlanoNaoReplanejavel:
    """O plano nao possui mais itens editaveis na confirmacao (409)."""

    acao: TutorAction


@dataclass(frozen=True)
class PrazoExpirado:
    """O prazo proposto ja passou. A acao foi GRAVADA como `falhou`: o
    chamador commita e so depois traduz em 422."""

    acao: TutorAction


@dataclass(frozen=True)
class ReagendamentoInvalido:
    """A missao nao aceita mais o reagendamento proposto (F17). A acao foi
    GRAVADA como `falhou`: o chamador commita e so depois traduz em 409."""

    acao: TutorAction


@dataclass(frozen=True)
class ForaDoLimite:
    """A proposta saiu dos limites de negocio da avulsa (pendencia 26):
    estimativa fora de 1..1440 minutos ou prazo alem de 365 dias. A acao foi
    GRAVADA como `falhou` com `codigo`: o chamador commita e so depois traduz
    em 422 com o mesmo `code`."""

    acao: TutorAction
    codigo: str


@dataclass(frozen=True)
class PropostaInvalida:
    """A entrada gravada nao passa mais no esquema atual da ferramenta
    (pendencia 47). A acao foi GRAVADA como `falhou`: o chamador commita e so
    depois traduz em 422."""

    acao: TutorAction


@dataclass(frozen=True)
class DivisaoExecutada:
    acao: TutorAction
    missao: Mission
    missoes_criadas: tuple[Mission, ...]


@dataclass(frozen=True)
class DivisaoInvalida:
    """A missao nao pode mais ser dividida (concluida ou do ciclo)."""

    acao: TutorAction


@dataclass(frozen=True)
class EnvioInvalido:
    """A missao ja possui evidencia registrada."""

    acao: TutorAction


@dataclass(frozen=True)
class MissaoExpirada:
    """A missao do ciclo ja passou do prazo de envio."""

    acao: TutorAction


@dataclass(frozen=True)
class SemEvidencia:
    """A missao nao possui evidencia para avaliacao."""

    acao: TutorAction


@dataclass(frozen=True)
class AvaliacaoJaConcluida:
    """A missao ja possui avaliacao concluida."""

    acao: TutorAction


@dataclass(frozen=True)
class ParaAvaliarEntrega:
    """Pre-validacao curta concluida; o router deve fechar a transacao e avaliar."""

    acao_id: int
    mission_id: int
    operation_id: str
    tutoria: Tutoria


@dataclass(frozen=True)
class AvaliacaoExecutada:
    acao: TutorAction
    missao: Mission
    lida: MissaoLida
    avaliacao: MissionEvaluation
    recompensa: Recompensa | None


@dataclass(frozen=True)
class AvaliacaoFalhou:
    acao: TutorAction
    codigo: str


ResultadoDaConfirmacao = (
    Executada
    | DivisaoExecutada
    | PlanoExecutado
    | AvaliacaoExecutada
    | ParaAvaliarEntrega
    | PrazoExpirado
    | ReagendamentoInvalido
    | ForaDoLimite
    | PropostaInvalida
    | SemanaEncerrada
    | SemanaDistante
    | PlanoNaoReplanejavel
    | DivisaoInvalida
    | EnvioInvalido
    | MissaoExpirada
    | SemEvidencia
    | AvaliacaoJaConcluida
    | AvaliacaoFalhou
)

# O `error_code` gravado na acao para cada recusa de limite da avulsa.
_CODIGO_DO_LIMITE: dict[type[Exception], str] = {
    EstimativaForaDoLimite: ESTIMATIVA_FORA_DO_LIMITE,
    PrazoForaDoLimite: PRAZO_FORA_DO_LIMITE,
}

# O que o `reagendar_missao` recusa porque a MISSAO mudou depois da proposta
# (F17): sumiu, e de outro, foi concluida, ja tem aquele prazo ou tem prazo
# derivado. Todos viram `reagendamento_invalido`: a tela oferece a mesma
# saida (pedir outra proposta). `PrazoExpiradoError` tem destino proprio, e
# `OperacaoReutilizadaError` sobe sem gravar nada.
_MISSAO_MUDOU = (
    MissaoNaoEncontradaError,
    NaoPertenceAoUsuarioError,
    TransicaoIlegalError,
    PrazoInalteradoError,
    PrazoDerivadoError,
)


def confirmar_acao(
    session: Session,
    user_id: int,
    action_id: int,
    operation_id: str,
    *,
    clock: Clock,
    avaliador_disponivel: bool = True,
    obter_tutoria: Callable[[], Tutoria | None] | None = None,
) -> ResultadoDaConfirmacao:
    """Confirma a proposta e a executa, na mesma transacao.

    Mesma ordem da conclusao da missao: TRAVA primeiro, hora e idempotencia
    depois. O reenvio do mesmo `operation_id` devolve o resultado de antes; um
    `operation_id` gasto em outra acao e chave gasta; uma acao ja decidida,
    com chave nova, e transicao ilegal. So entao o `kind` decide o que
    executar.

    A ordem das travas e acao -> missao (F14): a acao aqui, a missao dentro do
    `reagendar_missao`. Nenhum caminho trava a missao antes de uma acao.
    """
    acao = _buscar_acao(session, user_id, action_id)
    agora = clock()

    if acao.operation_id == operation_id:
        return _resultado_anterior(session, acao, agora)
    if (
        session.scalar(
            select(TutorAction.id).where(
                TutorAction.user_id == user_id, TutorAction.operation_id == operation_id
            )
        )
        is not None
    ):
        raise OperacaoReutilizadaError(_reuso_da_confirmacao(operation_id))

    validar_transicao_da_acao(acao.state, EstadoDaAcao.EXECUTADA)
    try:
        if acao.kind is TipoDeAcao.REAGENDAR_MISSAO:
            return _confirmar_reagendamento(session, user_id, acao, operation_id, clock)
        if acao.kind is TipoDeAcao.PROPOR_PLANO:
            return _confirmar_plano(session, user_id, acao, operation_id, clock)
        if acao.kind is TipoDeAcao.DIVIDIR_MISSAO:
            return _confirmar_divisao(session, user_id, acao, operation_id, clock)
        if acao.kind is TipoDeAcao.ENVIAR_ATIVIDADE:
            return _confirmar_envio(session, user_id, acao, operation_id, clock)
        if acao.kind is TipoDeAcao.PEDIR_AVALIACAO:
            return _preparar_confirmacao_avaliacao(
                session,
                user_id,
                acao,
                operation_id,
                clock,
                avaliador_disponivel=avaliador_disponivel,
                obter_tutoria=obter_tutoria,
            )
        try:
            dados = MissionCreate.model_validate(acao.payload)
        except ValidationError:
            return _falhar_por_proposta_invalida(session, acao, operation_id, agora)
        if dados.deadline <= agora:
            # `operation_id` e `decided_at` entram JUNTO com o `state`, nunca
            # antes: gravar os dois com a acao ainda `proposta` violaria o
            # CHECK `ck_tutor_actions_decisao_datada` no flush interno do
            # `criar_missao`, que roda antes de `acao.state` mudar.
            _gravar_falha(acao, PRAZO_EXPIRADO, operation_id, agora)
            session.flush()
            return PrazoExpirado(acao)
        try:
            # O passado ja saiu acima como `prazo_expirado`; aqui so sobra o
            # teto (estimativa e horizonte de 365 dias), o mesmo da tela.
            validar_limites_da_avulsa(dados.estimated_minutes, dados.deadline, agora)
        except (EstimativaForaDoLimite, PrazoForaDoLimite) as recusa:
            return _falhar_por_limite(session, acao, recusa, operation_id, agora)
        missao = criar_missao(
            session,
            user_id=user_id,
            instructions=dados.instructions,
            completion_criterion=dados.completion_criterion,
            difficulty=dados.difficulty,
            estimated_minutes=dados.estimated_minutes,
            deadline=dados.deadline,
        )
        acao.state = EstadoDaAcao.EXECUTADA
        acao.mission_id = missao.id
        acao.operation_id = operation_id
        acao.decided_at = agora
        session.flush()
    except IntegrityError as erro:
        _relancar_como_reuso_se_unico(erro, operation_id)
    return Executada(acao, missao)


def _relancar_como_reuso_se_unico(erro: IntegrityError, operation_id: str) -> NoReturn:
    if UNICIDADE_DA_CONFIRMACAO not in str(erro.orig):
        raise erro
    raise OperacaoReutilizadaError(_reuso_da_confirmacao(operation_id)) from erro


def _flush_ou_reuso(session: Session, operation_id: str) -> None:
    try:
        session.flush()
    except IntegrityError as erro:
        _relancar_como_reuso_se_unico(erro, operation_id)


def _entrada_sem_retrato(payload: object, campos_do_retrato: tuple[str, ...]) -> object:
    return (
        {
            campo: valor
            for campo, valor in payload.items()
            if campo not in campos_do_retrato
        }
        if isinstance(payload, dict)
        else payload
    )


def _confirmar_reagendamento(
    session: Session,
    user_id: int,
    acao: TutorAction,
    operation_id: str,
    clock: Clock,
) -> ResultadoDaConfirmacao:
    """Executa a proposta de reagendamento pelo MESMO `reagendar_missao` da
    tela, com `origin = kairya` e a chave da confirmacao (F15, F17).

    Revalida so os tres campos do modelo; o retrato (`CAMPOS_DO_RETRATO`) e o
    que a pessoa viu, e nao decide nada -- o `previous_deadline` do historico
    e o prazo que a trava da missao le. O `payload` vem do banco, gravado ja
    validado; a revalidacao e a mesma cautela da criacao, e a entrada que nao
    passa mais no esquema atual vira `proposta_invalida` (pendencia 47).

    Toda recusa do `reagendar_missao` vem antes da primeira escrita dele, e e
    isso que deixa gravar a falha na acao aqui, na mesma transacao. O
    `IntegrityError` da UNIQUE da chave (tambem no `flush` da falha) e
    traduzido pelo `try` do `confirmar_acao`, que envolve esta chamada.
    """
    # O JSONB nao garante objeto: o tipo do mapeamento vale para o que o codigo
    # grava hoje, nao para toda linha antiga. O que nao e objeto segue inteiro
    # para o `model_validate`, que o recusa pelo mesmo caminho da pendencia 47.
    entrada = _entrada_sem_retrato(acao.payload, CAMPOS_DO_RETRATO)
    try:
        dados = RescheduleProposal.model_validate(entrada)
    except ValidationError:
        return _falhar_por_proposta_invalida(session, acao, operation_id, clock())
    try:
        missao = reagendar_missao(
            session,
            user_id,
            dados.mission_id,
            operation_id,
            novo_prazo=dados.new_deadline,
            motivo=dados.reason,
            origem=OrigemDoReagendamento.KAIRYA,
            clock=clock,
        )
    except PrazoExpiradoError:
        _gravar_falha(acao, PRAZO_EXPIRADO, operation_id, clock())
        session.flush()
        return PrazoExpirado(acao)
    except PrazoForaDoLimite as recusa:
        return _falhar_por_limite(session, acao, recusa, operation_id, clock())
    except _MISSAO_MUDOU:
        _gravar_falha(acao, REAGENDAMENTO_INVALIDO, operation_id, clock())
        session.flush()
        return ReagendamentoInvalido(acao)
    _exigir_elo_da_kairya(session, user_id, operation_id)
    acao.state = EstadoDaAcao.EXECUTADA
    acao.mission_id = missao.id
    acao.operation_id = operation_id
    acao.decided_at = clock()
    session.flush()
    return Executada(acao, missao)


def _confirmar_plano(
    session: Session,
    user_id: int,
    acao: TutorAction,
    operation_id: str,
    clock: Clock,
) -> ResultadoDaConfirmacao:
    """Executa `propose_plan` criando ou replanejando na mesma transacao."""
    entrada = _entrada_sem_retrato(acao.payload, CAMPOS_DO_RETRATO_DO_PLANO)
    try:
        dados = PlanCreate.model_validate(entrada)
    except ValidationError:
        return _falhar_por_proposta_invalida(session, acao, operation_id, clock())

    diarias = [
        NovaDiaria(
            instructions=dia.instructions,
            completion_criterion=dia.completion_criterion,
            difficulty=dia.difficulty,
            estimated_minutes=dia.estimated_minutes,
        )
        for dia in dados.days
    ]
    especial = NovaEspecial(
        instructions=dados.bonus.instructions,
        completion_criterion=dados.bonus.completion_criterion,
        estimated_minutes=dados.bonus.estimated_minutes,
    )

    try:
        plano_existente = session.scalar(
            select(WeeklyPlan.id)
            .where(
                WeeklyPlan.user_id == user_id,
                WeeklyPlan.week_start == dados.week_start,
            )
            .with_for_update()
        )
        if plano_existente is not None:
            plano_lido = replanejar_plano(
                session,
                user_id=user_id,
                semana=dados.week_start,
                diarias=diarias,
                especial=especial,
                clock=clock,
            )
        else:
            try:
                with session.begin_nested():
                    plano_lido = criar_plano(
                        session,
                        user_id=user_id,
                        semana=dados.week_start,
                        diarias=diarias,
                        especial=especial,
                        clock=clock,
                    )
            except PlanoExistenteError:
                plano_lido = replanejar_plano(
                    session,
                    user_id=user_id,
                    semana=dados.week_start,
                    diarias=diarias,
                    especial=especial,
                    clock=clock,
                )
    except SemanaEncerradaError:
        _gravar_falha(acao, SEMANA_ENCERRADA, operation_id, clock())
        session.flush()
        return SemanaEncerrada(acao)
    except SemanaDistanteError:
        _gravar_falha(acao, SEMANA_DISTANTE, operation_id, clock())
        session.flush()
        return SemanaDistante(acao)
    except PlanoNaoReplanejavelError:
        _gravar_falha(acao, PLANO_NAO_REPLANEJAVEL, operation_id, clock())
        session.flush()
        return PlanoNaoReplanejavel(acao)

    plano_id = session.scalar(
        select(WeeklyPlan.id).where(
            WeeklyPlan.user_id == user_id,
            WeeklyPlan.week_start == dados.week_start,
        )
    )
    assert plano_id is not None
    acao.state = EstadoDaAcao.EXECUTADA
    acao.plan_id = plano_id
    acao.mission_id = None
    acao.operation_id = operation_id
    acao.decided_at = clock()
    session.flush()
    return PlanoExecutado(acao, plano_lido)


def _confirmar_divisao(
    session: Session,
    user_id: int,
    acao: TutorAction,
    operation_id: str,
    clock: Clock,
) -> ResultadoDaConfirmacao:
    """Executa `split_mission` atualizando a missao original e criando Partes 2..N."""
    entrada = _entrada_sem_retrato(acao.payload, CAMPOS_INTERNOS_DA_DIVISAO)
    try:
        dados = SplitMissionProposal.model_validate(entrada)
    except ValidationError:
        return _falhar_por_proposta_invalida(session, acao, operation_id, clock())

    partes = [
        ParteDaDivisao(
            instructions=parte.instructions,
            completion_criterion=parte.completion_criterion,
            difficulty=parte.difficulty,
            estimated_minutes=parte.estimated_minutes,
            deadline=parte.deadline,
        )
        for parte in dados.parts
    ]
    try:
        resultado = dividir_missao(
            session, user_id, dados.mission_id, partes=partes, clock=clock
        )
    except PrazoExpiradoError:
        _gravar_falha(acao, PRAZO_EXPIRADO, operation_id, clock())
        session.flush()
        return PrazoExpirado(acao)
    except (EstimativaForaDoLimite, PrazoForaDoLimite) as recusa:
        return _falhar_por_limite(session, acao, recusa, operation_id, clock())
    except TransicaoIlegalError, PrazoDerivadoError:
        _gravar_falha(acao, DIVISAO_INVALIDA, operation_id, clock())
        session.flush()
        return DivisaoInvalida(acao)

    acao.state = EstadoDaAcao.EXECUTADA
    acao.mission_id = resultado.missao_original.id
    acao.operation_id = operation_id
    acao.decided_at = clock()
    acao.payload = {
        **(acao.payload if isinstance(acao.payload, dict) else {}),
        "created_mission_ids": [m.id for m in resultado.missoes_criadas],
    }
    session.flush()
    return DivisaoExecutada(acao, resultado.missao_original, resultado.missoes_criadas)


def _confirmar_envio(
    session: Session,
    user_id: int,
    acao: TutorAction,
    operation_id: str,
    clock: Clock,
) -> ResultadoDaConfirmacao:
    """Executa `submit_activity` gravando evidencia (e concluindo se aberta)."""
    entrada = _entrada_sem_retrato(acao.payload, CAMPOS_DO_RETRATO_DA_MISSAO)
    try:
        dados = SubmitActivityProposal.model_validate(entrada)
    except ValidationError:
        return _falhar_por_proposta_invalida(session, acao, operation_id, clock())

    try:
        missao = registrar_evidencia(
            session,
            user_id,
            dados.mission_id,
            operation_id,
            texto=dados.evidence_text,
            clock=clock,
        )
    except MissaoExpiradaError:
        _gravar_falha(acao, MISSAO_EXPIRADA, operation_id, clock())
        session.flush()
        return MissaoExpirada(acao)
    except TransicaoIlegalError:
        _gravar_falha(acao, ENVIO_INVALIDO, operation_id, clock())
        session.flush()
        return EnvioInvalido(acao)

    acao.state = EstadoDaAcao.EXECUTADA
    acao.mission_id = missao.id
    acao.operation_id = operation_id
    acao.decided_at = clock()
    session.flush()
    return Executada(acao, missao)


def _preparar_confirmacao_avaliacao(
    session: Session,
    user_id: int,
    acao: TutorAction,
    operation_id: str,
    clock: Clock,
    *,
    avaliador_disponivel: bool,
    obter_tutoria: Callable[[], Tutoria | None] | None,
) -> ResultadoDaConfirmacao:
    """Valida pre-condicoes da avaliacao em transacao curta antes de liberar o banco."""
    entrada = _entrada_sem_retrato(acao.payload, CAMPOS_DO_RETRATO_DA_MISSAO)
    try:
        dados = RequestEvaluationProposal.model_validate(entrada)
    except ValidationError:
        return _falhar_por_proposta_invalida(session, acao, operation_id, clock())

    agora = clock()
    missao = buscar_para_escrever(session, user_id, dados.mission_id, travar=False)
    ler_missao(session, missao, agora)
    if missao.evidence is None:
        _gravar_falha(acao, SEM_EVIDENCIA, operation_id, agora)
        session.flush()
        return SemEvidencia(acao)
    avaliacao = missao.evaluation
    if avaliacao is not None and avaliacao.state is EstadoDaAvaliacao.CONCLUIDA:
        _gravar_falha(acao, AVALIACAO_JA_CONCLUIDA, operation_id, agora)
        session.flush()
        return AvaliacaoJaConcluida(acao)
    tutoria = None if obter_tutoria is None else obter_tutoria()
    limite_orfao = (
        timedelta(seconds=54) + FOLGA_DO_ORFAO
        if tutoria is None
        else tutoria.limite + FOLGA_DO_ORFAO
    )
    if (
        avaliacao is not None
        and avaliacao.state is EstadoDaAvaliacao.AVALIANDO
        and avaliacao.requested_at >= agora - limite_orfao
    ):
        raise AvaliacaoEmAndamentoError(
            f"missao {dados.mission_id} ja esta sendo avaliada"
        )
    if not avaliador_disponivel or tutoria is None:
        raise ProvedorNaoConfiguradoError("a Kairya esta sem provedor configurado")
    return ParaAvaliarEntrega(
        acao_id=acao.id,
        mission_id=dados.mission_id,
        operation_id=operation_id,
        tutoria=tutoria,
    )


def finalizar_avaliacao_executada(
    session: Session,
    *,
    user_id: int,
    action_id: int,
    mission_id: int,
    operation_id: str,
    clock: Clock,
) -> ResultadoDaConfirmacao:
    """Marca a acao como executada em transacao curta apos avaliacao concluida."""
    acao = _buscar_acao(session, user_id, action_id)
    agora = clock()
    if acao.operation_id == operation_id:
        return _resultado_anterior(session, acao, agora)
    # Mitiga corrida TOCTOU entre o commit da avaliacao e esta transacao final:
    # se outra requisicao marcou `falhou (avaliacao_ja_concluida)` nesse intervalo,
    # esta requisicao concluiu a avaliacao e promove a acao para `executada`.
    if not (
        acao.state is EstadoDaAcao.FALHOU and acao.error_code == AVALIACAO_JA_CONCLUIDA
    ):
        validar_transicao_da_acao(acao.state, EstadoDaAcao.EXECUTADA)
    acao.state = EstadoDaAcao.EXECUTADA
    acao.mission_id = mission_id
    acao.operation_id = operation_id
    acao.error_code = None
    acao.decided_at = agora
    _flush_ou_reuso(session, operation_id)
    missao = _carregar_missao_completa(session, mission_id)
    assert missao.evaluation is not None
    return AvaliacaoExecutada(
        acao,
        missao,
        _leitura_da_missao(session, missao, agora),
        missao.evaluation,
        recompensa_do_bonus(session, missao),
    )


def _carregar_missao_completa(session: Session, mission_id: int) -> Mission:
    missao = session.scalar(
        select(Mission)
        .options(
            selectinload(Mission.evidence),
            selectinload(Mission.evaluation),
            selectinload(Mission.reschedules),
            selectinload(Mission.focus_sessions),
        )
        .where(Mission.id == mission_id)
    )
    assert missao is not None
    return missao


def _leitura_da_missao(
    session: Session, missao: Mission, agora: datetime
) -> MissaoLida:
    if missao.mission_type is MissionType.AVULSA:
        return leitura_da_avulsa(missao)
    return ler_missao(session, missao, agora)


def finalizar_avaliacao_falhou(
    session: Session,
    *,
    user_id: int,
    action_id: int,
    operation_id: str,
    codigo: str,
    clock: Clock,
) -> ResultadoDaConfirmacao:
    """Marca a acao como falhou em transacao curta quando o avaliador falha."""
    acao = _buscar_acao(session, user_id, action_id)
    agora = clock()
    if acao.operation_id == operation_id:
        return _resultado_anterior(session, acao, agora)
    validar_transicao_da_acao(acao.state, EstadoDaAcao.FALHOU)
    _gravar_falha(acao, codigo, operation_id, agora)
    _flush_ou_reuso(session, operation_id)
    return AvaliacaoFalhou(acao, codigo)


def _exigir_elo_da_kairya(session: Session, user_id: int, operation_id: str) -> None:
    """O elo desta chave tem de ser da Kairya.

    O `reagendar_missao` trata a mesma chave, na mesma missao, com o mesmo
    prazo e o mesmo motivo como REENVIO, e devolve a missao sem gravar. Se a
    chave foi gasta pela TELA, a acao se diria executada por um reagendamento
    que a pessoa fez sozinha (`origin = usuario`): e chave gasta. Uma chave
    gasta por outra confirmacao da Kairya ja foi recusada antes (ou o sera pela
    UNIQUE de `tutor_actions`).
    """
    origem = session.scalar(
        select(MissionReschedule.origin).where(
            MissionReschedule.user_id == user_id,
            MissionReschedule.operation_id == operation_id,
        )
    )
    if origem is not OrigemDoReagendamento.KAIRYA:
        raise OperacaoReutilizadaError(_reuso_da_confirmacao(operation_id))


def _falhar_por_limite(
    session: Session,
    acao: TutorAction,
    recusa: EstimativaForaDoLimite | PrazoForaDoLimite,
    operation_id: str,
    agora: datetime,
) -> ForaDoLimite:
    """Grava `falhou` com o code do limite recusado, como o `prazo_expirado`."""
    codigo = _CODIGO_DO_LIMITE[type(recusa)]
    _gravar_falha(acao, codigo, operation_id, agora)
    session.flush()
    return ForaDoLimite(acao, codigo)


def _falhar_por_proposta_invalida(
    session: Session, acao: TutorAction, operation_id: str, agora: datetime
) -> PropostaInvalida:
    """Grava `falhou`/`proposta_invalida`: a entrada gravada nao passa mais
    no esquema atual (pendencia 47). Recusar, e nao ler com tolerancia: a
    missao nasceria ou mudaria com um valor que a tela ja nao aceita."""
    _gravar_falha(acao, PROPOSTA_INVALIDA, operation_id, agora)
    session.flush()
    return PropostaInvalida(acao)


def _gravar_falha(
    acao: TutorAction, codigo: str, operation_id: str, agora: datetime
) -> None:
    """`falhou` com o codigo, a chave e o instante JUNTOS (o CHECK
    `ck_tutor_actions_decisao_datada` recusa a chave numa acao `proposta`)."""
    acao.state = EstadoDaAcao.FALHOU
    acao.error_code = codigo
    acao.operation_id = operation_id
    acao.decided_at = agora


def rejeitar_acao(
    session: Session, user_id: int, action_id: int, *, clock: Clock
) -> TutorAction:
    """Recusa a proposta. Recusar de novo devolve a mesma recusa, com o
    instante da primeira."""
    acao = _buscar_acao(session, user_id, action_id)
    if acao.state is EstadoDaAcao.RECUSADA:
        return acao
    validar_transicao_da_acao(acao.state, EstadoDaAcao.RECUSADA)
    acao.state = EstadoDaAcao.RECUSADA
    acao.decided_at = clock()
    session.flush()
    return acao


def listar_mensagens(session: Session, user_id: int) -> list[TutorMessage]:
    """As ultimas `MENSAGENS_NA_TELA` mensagens, em ordem cronologica, com as
    acoes embutidas (`selectin` no relacionamento)."""
    recentes = session.scalars(
        select(TutorMessage)
        .where(TutorMessage.user_id == user_id)
        .order_by(TutorMessage.id.desc())
        .limit(MENSAGENS_NA_TELA)
    ).all()
    return list(reversed(recentes))


def _recolher_orfaos(session: Session, user_id: int, antes_de: datetime) -> None:
    """Marca como `interrompida` a `gerando` velha demais para estar viva.

    Sem isto, um processo morto no meio de uma resposta travaria a conversa
    para sempre: o indice parcial nao deixa nascer outra `gerando`.
    """
    session.execute(
        update(TutorMessage)
        .where(
            TutorMessage.user_id == user_id,
            TutorMessage.status == StatusDaMensagem.GERANDO,
            TutorMessage.created_at < antes_de,
        )
        .values(status=StatusDaMensagem.INTERROMPIDA)
    )


def _historico(
    session: Session, pergunta: TutorMessage, quantas: int
) -> list[TutorMessage]:
    """As ultimas `quantas` mensagens COMPLETAS, em ordem cronologica, sempre
    com a `pergunta` deste turno: reenviada, ela pode ser mais antiga que todas
    as outras, e toma o lugar da primeira.

    As `interrompida` e `falhou` ficam fora: meio texto confunde o modelo.
    Fica fora tambem a PERGUNTA cuja tentativa mais recente foi recusada
    (`resposta_recusada`): sem isso, o texto que disparou a recusa voltaria ao
    modelo em todo turno seguinte. Ela continua gravada e na tela; reenviada,
    a tentativa mais recente passa a ser a nova, e ela volta ao contexto.
    """
    tentativa = aliased(TutorMessage)
    posterior = aliased(TutorMessage)
    recusada_por_ultimo = (
        select(tentativa.id)
        .where(
            tentativa.reply_to_id == TutorMessage.id,
            tentativa.status == StatusDaMensagem.FALHOU,
            tentativa.error_code == CodigoDoStream.RESPOSTA_RECUSADA,
            ~select(posterior.id)
            .where(
                posterior.reply_to_id == TutorMessage.id,
                posterior.id > tentativa.id,
            )
            # Dois niveis de subconsulta: sem isto, o SQLAlchemy poe
            # `tutor_messages` no FROM da interna e ela deixa de olhar a
            # pergunta de fora (medido no SQL compilado).
            .correlate_except(posterior)
            .exists(),
        )
        .exists()
    )
    recentes = session.scalars(
        select(TutorMessage)
        .where(
            TutorMessage.user_id == pergunta.user_id,
            TutorMessage.status == StatusDaMensagem.COMPLETA,
            ~recusada_por_ultimo,
        )
        .order_by(TutorMessage.id.desc())
        .limit(quantas)
    ).all()
    historico = list(reversed(recentes))
    if pergunta in historico:
        return historico
    return [pergunta, *historico[1:]]


def _travar_conta(session: Session, user_id: int, resposta_id: int) -> bool:
    """Trava a linha do usuario; `False` se a conta foi excluida.

    A exclusao ja apagou a conversa e acertou a reserva: nao ha o que gravar.
    So a ausencia da CONTA e fim normal. Com ela viva, reserva ausente e defeito,
    e sobe: calada, deixaria uma vaga global presa. A resposta ausente so sobe em
    `_completar`; em `_encerrar`, o `UPDATE` nao acha linha e a reserva e liquidada.
    """
    conta = session.scalar(select(User.id).where(User.id == user_id).with_for_update())
    if conta is None:
        _LOG.info("a resposta %s terminou depois da exclusao da conta", resposta_id)
        return False
    return True


def _encerrar(
    fabrica: Callable[[], Session],
    resposta_id: int,
    texto: str,
    status: StatusDaMensagem,
    codigo: CodigoDoStream | None = None,
    *,
    user_id: int,
    reservation_id: UUID,
    outcome_ia: AIOutcome,
    observado: AIObservedUsage | None,
    clock: Clock,
    devolver: bool = False,
) -> None:
    """Grava o fim sem sucesso -- so sobre uma linha ainda `gerando`.

    Com a conta excluida, nada e gravado (`_travar_conta`). `devolver` devolve o
    pedido a cota do aluno."""
    with fabrica() as session:
        if not _travar_conta(session, user_id, resposta_id):
            return
        session.execute(
            update(TutorMessage)
            .where(
                TutorMessage.id == resposta_id,
                TutorMessage.status == StatusDaMensagem.GERANDO,
            )
            .values(status=status, content=texto, error_code=codigo)
        )
        finalize_ai_request(
            session,
            reservation_id=reservation_id,
            outcome=outcome_ia,
            observed_usage=observado,
            clock=clock,
            refund_user_request=devolver,
        )
        session.commit()


def _recusar_pre_condicao(
    session: Session,
    resposta: TutorMessage,
    *,
    reservation_id: UUID,
    observado: AIObservedUsage | None,
    agora: datetime,
) -> _PreCondicaoRecusada:
    resposta.status = StatusDaMensagem.FALHOU
    resposta.error_code = CodigoDoStream.PROPOSTA_INVALIDA
    finalize_ai_request(
        session,
        reservation_id=reservation_id,
        outcome=AIOutcome.SUCCEEDED,
        observed_usage=observado,
        clock=lambda: agora,
    )
    session.commit()
    return _PreCondicaoRecusada()


def _completar(
    fabrica: Callable[[], Session],
    resposta_id: int,
    texto: str,
    dados: DadosDaProposta | None,
    agora: datetime,
    status: StatusDaMensagem,
    motivo: str | None,
    substituto: str | None,
    *,
    user_id: int,
    reservation_id: UUID,
    observado: AIObservedUsage | None,
    idioma: Idioma,
) -> TutorMessage | _Recolhida | _PreCondicaoRecusada:
    """Grava a resposta que chegou ao `Fim` e a acao proposta, na MESMA transacao.

    `status` e `completa`, ou `interrompida` quando um limite de tamanho
    cortou a resposta -- e entao `motivo` e `RESPOSTA_LONGA`, gravado no
    `error_code`, e `dados` e sempre None: nenhuma proposta, de criacao ou de
    reagendamento, vira acao.

    `substituto` e o modelo que serviu a resposta depois de uma recusa
    (fallback, pendencia 174), gravado em `fallback_model`; `None` quando foi
    o modelo pedido. So aqui: a resposta que nao veio (`falhou`, inclusive a
    cadeia esgotada) nao grava quem tentou.

    A trava na linha evita a corrida com o recolhimento de orfaos: se a linha
    ja nao esta `gerando`, ela foi recolhida, e nada e gravado. A conta excluida
    tem o mesmo fim (`_travar_conta`).

    A proposta de reagendamento confere a pre-condicao aqui, com a resposta
    travada (F16): a missao existe, e do usuario, e avulsa e nao esta
    concluida. Se nao, a resposta vai a `falhou`/`proposta_invalida` com o
    texto, e nenhuma acao nasce.
    """
    with fabrica() as session:
        if not _travar_conta(session, user_id, resposta_id):
            return _Recolhida()
        resposta = session.get(TutorMessage, resposta_id, with_for_update=True)
        assert resposta is not None
        if resposta.status is not StatusDaMensagem.GERANDO:
            finalize_ai_request(
                session,
                reservation_id=reservation_id,
                outcome=AIOutcome.SUCCEEDED,
                observed_usage=observado,
                clock=lambda: agora,
            )
            session.commit()
            return _Recolhida()
        resposta.content = texto
        if isinstance(dados, RescheduleProposal):
            payload = _payload_do_reagendamento(session, resposta.user_id, dados)
            kind_proposto: TipoDeAcao | None = TipoDeAcao.REAGENDAR_MISSAO
        elif isinstance(dados, PlanCreate):
            payload = _payload_do_plano(session, resposta.user_id, dados, agora)
            kind_proposto = TipoDeAcao.PROPOR_PLANO
        elif isinstance(dados, SplitMissionProposal):
            payload = _payload_da_divisao(session, resposta.user_id, dados)
            kind_proposto = TipoDeAcao.DIVIDIR_MISSAO
        elif isinstance(dados, SubmitActivityProposal):
            payload = _payload_do_envio(session, resposta.user_id, dados, agora)
            kind_proposto = TipoDeAcao.ENVIAR_ATIVIDADE
        elif isinstance(dados, RequestEvaluationProposal):
            payload = _payload_da_avaliacao(session, resposta.user_id, dados, agora)
            kind_proposto = TipoDeAcao.PEDIR_AVALIACAO
        elif dados is not None:
            payload = dados.model_dump(mode="json")
            kind_proposto = TipoDeAcao.CRIAR_MISSAO
        else:
            payload = None
            kind_proposto = None
        if kind_proposto is not None:
            if payload is None:
                return _recusar_pre_condicao(
                    session,
                    resposta,
                    reservation_id=reservation_id,
                    observado=observado,
                    agora=agora,
                )
            session.add(
                TutorAction(
                    user_id=resposta.user_id,
                    message_id=resposta.id,
                    kind=kind_proposto,
                    payload=payload,
                    state=EstadoDaAcao.PROPOSTA,
                    created_at=agora,
                )
            )
        if (
            status is StatusDaMensagem.COMPLETA
            and kind_proposto is not None
            and not texto.strip()
        ):
            resposta.content = _frase_da_proposta(kind_proposto, idioma)
        resposta.status = status
        resposta.error_code = motivo
        resposta.fallback_model = substituto
        finalize_ai_request(
            session,
            reservation_id=reservation_id,
            outcome=AIOutcome.SUCCEEDED,
            observed_usage=observado,
            clock=lambda: agora,
        )
        # O refresh vem antes do commit, na mesma conexao: depois do commit,
        # ele pediria outra ao pool, que sob carga pode estar esgotado -- e o
        # stream diria `banco_ocupado` sobre uma resposta ja gravada.
        session.flush()
        session.refresh(resposta)
        session.commit()
        return resposta


def _payload_do_plano(
    session: Session, user_id: int, dados: PlanCreate, agora: datetime
) -> dict[str, object] | None:
    """Valida janela/editabilidade e grava snapshot fiel dos itens preservados."""
    hoje = dia_de(agora)
    segunda_atual = segunda_da_semana(hoje)
    if (
        dados.week_start > segunda_atual + timedelta(days=DIAS_DA_SEMANA)
        or dados.week_start + timedelta(days=DIAS_DA_SEMANA - 1) < hoje
    ):
        return None
    plano = session.scalar(
        select(WeeklyPlan).where(
            WeeklyPlan.user_id == user_id,
            WeeklyPlan.week_start == dados.week_start,
        )
    )
    if plano is None:
        return dados.model_dump(mode="json") | {
            "mode": "create",
            "preserved_days": [],
            "special_preserved": False,
        }

    diarias: dict[date, Mission] = {}
    especiais: list[Mission] = []
    for missao in session.scalars(select(Mission).where(Mission.plan_id == plano.id)):
        if missao.mission_type is MissionType.DIARIA:
            diarias[dia_da_diaria(missao)] = missao
        else:
            especiais.append(missao)
    (especial,) = especiais

    preserved_days: list[str] = []
    days_payload: list[dict[str, object]] = []
    for indice, nova in enumerate(dados.days):
        dia = dados.week_start + timedelta(days=indice)
        atual = diarias[dia]
        if dia > hoje and atual.state is MissionState.PENDENTE:
            days_payload.append(nova.model_dump(mode="json"))
        else:
            preserved_days.append(dia.isoformat())
            days_payload.append(
                {
                    "instructions": atual.instructions,
                    "completion_criterion": atual.completion_criterion,
                    "difficulty": atual.difficulty,
                    "estimated_minutes": atual.estimated_minutes,
                }
            )
    if especial.state is MissionState.PENDENTE:
        special_preserved = False
        bonus_payload: dict[str, object] = dados.bonus.model_dump(mode="json")
    else:
        special_preserved = True
        bonus_payload = {
            "instructions": especial.instructions,
            "completion_criterion": especial.completion_criterion,
            "estimated_minutes": especial.estimated_minutes,
        }
    if len(preserved_days) == DIAS_DA_SEMANA and special_preserved:
        return None
    return {
        "week_start": dados.week_start.isoformat(),
        "days": days_payload,
        "bonus": bonus_payload,
        "mode": "replan",
        "preserved_days": preserved_days,
        "special_preserved": special_preserved,
    }


def _payload_do_reagendamento(
    session: Session, user_id: int, dados: RescheduleProposal
) -> dict[str, object] | None:
    """A entrada do modelo, com o prazo em UTC, mais o retrato escrito pelo
    backend (`CAMPOS_DO_RETRATO`, F16) -- ou `None` se a missao nao pode ser
    reagendada. O modelo nunca escolhe o retrato: `extra='forbid'` recusou
    qualquer campo a mais antes daqui.

    O prazo vai em UTC pelo mesmo motivo do `reagendar_missao`: o cartao e a
    confirmacao leem o MESMO instante na mesma grafia (`Z`), qualquer que
    seja o offset que o modelo escreveu.
    """
    alvo = missao_reagendavel(session, user_id, dados.mission_id)
    if alvo is None:
        return None
    normalizada = dados.model_copy(
        update={"new_deadline": dados.new_deadline.astimezone(UTC)}
    )
    retrato = RetratoDoReagendamento(
        instructions=alvo.instructions, previous_deadline=alvo.deadline
    )
    return normalizada.model_dump(mode="json") | retrato.model_dump(mode="json")


def _payload_da_divisao(
    session: Session, user_id: int, dados: SplitMissionProposal
) -> dict[str, object] | None:
    alvo = missao_reagendavel(session, user_id, dados.mission_id)
    if alvo is None:
        return None
    partes = [
        parte.model_copy(update={"deadline": parte.deadline.astimezone(UTC)})
        for parte in dados.parts
    ]
    normalizada = dados.model_copy(update={"parts": partes})
    return normalizada.model_dump(mode="json") | {
        "mission_instructions": alvo.instructions
    }


def _payload_do_envio(
    session: Session, user_id: int, dados: SubmitActivityProposal, agora: datetime
) -> dict[str, object] | None:
    missao = session.get(Mission, dados.mission_id)
    if missao is None or missao.user_id != user_id:
        return None
    try:
        lida = ler_missao(session, missao, agora)
    except MissaoNaoEncontradaError:
        return None
    if missao.state is MissionState.CONCLUIDA:
        if missao.evidence is not None:
            return None
    elif lida.availability in NAO_CONCLUIVEIS:
        return None
    return dados.model_dump(mode="json") | {"mission_instructions": missao.instructions}


def _payload_da_avaliacao(
    session: Session, user_id: int, dados: RequestEvaluationProposal, agora: datetime
) -> dict[str, object] | None:
    missao = session.get(Mission, dados.mission_id)
    if missao is None or missao.user_id != user_id:
        return None
    try:
        ler_missao(session, missao, agora)
    except MissaoNaoEncontradaError:
        return None
    if missao.evidence is None:
        return None
    if (
        missao.evaluation is not None
        and missao.evaluation.state is EstadoDaAvaliacao.CONCLUIDA
    ):
        return None
    return dados.model_dump(mode="json") | {"mission_instructions": missao.instructions}


def _buscar_acao(session: Session, user_id: int, action_id: int) -> TutorAction:
    """A acao do usuario, travada (`FOR UPDATE`), ou `AcaoNaoEncontradaError`.

    `populate_existing` junto com a trava, pelo motivo de
    `buscar_para_escrever`: sem ele, uma acao que ja estava no identity map
    desta sessao NAO e sobrescrita pela linha travada, e a decisao seria
    tomada sobre o estado de antes da espera -- uma proposta recusada por
    outra conexao seria executada (provado por
    `test_a_acao_ja_carregada_na_sessao_e_relida_depois_da_trava`).
    """
    acao = session.scalar(
        select(TutorAction)
        .where(TutorAction.id == action_id, TutorAction.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if acao is None:
        # O filtro de dono impediu qualquer trava alheia. A classificação
        # interna preserva o diagnóstico; HTTP usa o mesmo 404 em ambos.
        owner = session.scalar(
            select(TutorAction.user_id).where(TutorAction.id == action_id)
        )
        if owner is not None:
            raise AcaoNaoEncontradaError(
                f"acao {action_id} pertence a outro usuario, nao ao {user_id}"
            )
        raise AcaoNaoEncontradaError(f"acao {action_id} nao existe")
    return acao


def _resultado_anterior(
    session: Session, acao: TutorAction, agora: datetime
) -> ResultadoDaConfirmacao:
    """O que a confirmacao com esta chave produziu da primeira vez. So
    `executada` e `falhou` (prazo expirado ou reagendamento invalido) gravam
    `operation_id`. Os limites da avulsa (pendencia 26) e a proposta que nao
    passa mais no esquema (pendencia 47) tambem gravam."""
    if acao.state is EstadoDaAcao.EXECUTADA:
        if acao.kind is TipoDeAcao.PROPOR_PLANO:
            assert acao.plan_id is not None
            return PlanoExecutado(
                acao, ler_plano_por_id(session, acao.plan_id, clock=lambda: agora)
            )
        missao = session.get(Mission, acao.mission_id)
        assert missao is not None
        if acao.kind is TipoDeAcao.DIVIDIR_MISSAO:
            ids_criadas = [
                mid
                for mid in acao.payload.get("created_mission_ids", [])
                if isinstance(mid, int)
            ]
            criadas = (
                tuple(
                    session.scalars(
                        select(Mission)
                        .where(Mission.id.in_(ids_criadas))
                        .order_by(Mission.id)
                    ).all()
                )
                if ids_criadas
                else ()
            )
            return DivisaoExecutada(acao, missao, criadas)
        if acao.kind is TipoDeAcao.PEDIR_AVALIACAO:
            assert acao.mission_id is not None
            missao_completa = _carregar_missao_completa(session, acao.mission_id)
            assert missao_completa.evaluation is not None
            return AvaliacaoExecutada(
                acao,
                missao_completa,
                _leitura_da_missao(session, missao_completa, agora),
                missao_completa.evaluation,
                recompensa_do_bonus(session, missao_completa),
            )
        return Executada(acao, missao)
    if acao.error_code == SEMANA_ENCERRADA:
        return SemanaEncerrada(acao)
    if acao.error_code == SEMANA_DISTANTE:
        return SemanaDistante(acao)
    if acao.error_code == PLANO_NAO_REPLANEJAVEL:
        return PlanoNaoReplanejavel(acao)
    if acao.error_code == REAGENDAMENTO_INVALIDO:
        return ReagendamentoInvalido(acao)
    if acao.error_code == DIVISAO_INVALIDA:
        return DivisaoInvalida(acao)
    if acao.error_code == ENVIO_INVALIDO:
        return EnvioInvalido(acao)
    if acao.error_code == MISSAO_EXPIRADA:
        return MissaoExpirada(acao)
    if acao.error_code == SEM_EVIDENCIA:
        return SemEvidencia(acao)
    if acao.error_code == AVALIACAO_JA_CONCLUIDA:
        return AvaliacaoJaConcluida(acao)
    if acao.error_code in {f.value for f in FalhaDaAvaliacao}:
        assert acao.error_code is not None
        return AvaliacaoFalhou(acao, acao.error_code)
    if acao.error_code in (ESTIMATIVA_FORA_DO_LIMITE, PRAZO_FORA_DO_LIMITE):
        return ForaDoLimite(acao, acao.error_code)
    if acao.error_code == PROPOSTA_INVALIDA:
        return PropostaInvalida(acao)
    return PrazoExpirado(acao)


def _reuso_da_confirmacao(operation_id: str) -> str:
    return (
        f"o identificador de operacao '{operation_id}' ja pertence a outra "
        "confirmacao; envie um identificador novo"
    )
