"""Transporte HTTP da tutoria. Nenhuma rota trata erro: `main.py` traduz."""

from collections.abc import Generator
from typing import Annotated, cast

from fastapi import APIRouter, Depends, Path, Request, Response
from fastapi.responses import StreamingResponse
from sqlalchemy import Engine
from sqlalchemy.orm import Session, sessionmaker

from kairyaquest.core.clock import Clock, get_clock
from kairyaquest.core.database import SessaoDaRequisicao, get_engine
from kairyaquest.core.errors import (
    AvaliacaoDaTutoriaFalhouError,
    AvaliacaoJaConcluidaError,
    DivisaoInvalidaError,
    EnvioInvalidoError,
    EstimativaForaDoLimite,
    MissaoExpiradaError,
    PlanoNaoReplanejavelError,
    PrazoExpiradoError,
    PrazoForaDoLimite,
    PropostaInvalidaError,
    ProvedorNaoConfiguradoError,
    ReagendamentoInvalidoError,
    SemanaDistanteError,
    SemanaEncerradaError,
    SemEvidenciaError,
)
from kairyaquest.modules.missions.cycle_schemas import PlanRead
from kairyaquest.modules.missions.cycle_service import leitura_da_avulsa, ler_missao
from kairyaquest.modules.missions.domain import MissionType
from kairyaquest.modules.missions.schemas import (
    MAIOR_INTEIRO_DA_COLUNA,
    EvaluationSummaryRead,
    MissionRead,
)
from kairyaquest.modules.missions.service import (
    ESTIMATIVA_MAXIMA_DA_AVULSA,
    ESTIMATIVA_MINIMA_DA_AVULSA,
    HORIZONTE_DO_PRAZO_DA_AVULSA,
)
from kairyaquest.modules.progression.schemas import RewardRead
from kairyaquest.modules.tutoring.checkin_schemas import (
    CheckInDismissRequest,
    CheckInRead,
)
from kairyaquest.modules.tutoring.checkin_service import (
    dispensar_checkin_de_hoje,
    ler_checkin,
)
from kairyaquest.modules.tutoring.dependencies import (
    AvaliadorDeEntrega,
    get_avaliador_de_entrega,
    get_tutoria,
)
from kairyaquest.modules.tutoring.domain import ESTIMATIVA_FORA_DO_LIMITE
from kairyaquest.modules.tutoring.schemas import (
    ActionConfirm,
    ActionRead,
    ConfirmRead,
    DeltaRead,
    ErrorRead,
    MessageCreate,
    MessageRead,
    RejectRead,
    StatusRead,
)
from kairyaquest.modules.tutoring.service import (
    AvaliacaoExecutada,
    AvaliacaoFalhou,
    AvaliacaoJaConcluida,
    DivisaoExecutada,
    DivisaoInvalida,
    EnvioInvalido,
    EventoDoTurno,
    ForaDoLimite,
    MissaoExpirada,
    ParaAvaliarEntrega,
    PerguntaGravada,
    PlanoExecutado,
    PlanoNaoReplanejavel,
    PrazoExpirado,
    PropostaInvalida,
    ReagendamentoInvalido,
    RespostaConcluida,
    RespostaFalhou,
    ResultadoDaConfirmacao,
    SemanaDistante,
    SemanaEncerrada,
    SemEvidencia,
    Tutoria,
    confirmar_acao,
    finalizar_avaliacao_executada,
    finalizar_avaliacao_falhou,
    listar_mensagens,
    preparar_turno,
    rejeitar_acao,
    transmitir,
)
from kairyaquest.modules.tutoring.sse import evento_sse, fechando_ao_cancelar
from kairyaquest.modules.users.auth_dependencies import (
    Authenticated,
    get_authenticated_account,
    require_auth_csrf,
)

router = APIRouter(
    prefix="/api/tutoring",
    tags=["tutoring"],
    dependencies=[Depends(get_authenticated_account)],
)

TutoriaConfigurada = Annotated[Tutoria | None, Depends(get_tutoria)]
AvaliadorConfigurado = Annotated[
    AvaliadorDeEntrega | None, Depends(get_avaliador_de_entrega)
]
Relogio = Annotated[Clock, Depends(get_clock)]
IdDaAcao = Annotated[int, Path(ge=1, le=MAIOR_INTEIRO_DA_COLUNA)]


@router.get("/status")
def status(tutoria: TutoriaConfigurada) -> StatusRead:
    return StatusRead(available=tutoria is not None)


@router.get("/check-in")
def ler_check_in(
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: Relogio,
    response: Response,
) -> CheckInRead:
    response.headers["Cache-Control"] = "private, no-store"
    return CheckInRead.model_validate(
        ler_checkin(session, account.user_id, clock=clock)
    )


@router.post("/check-in/dismiss", dependencies=[Depends(require_auth_csrf)])
def dispensar_check_in(
    account: Authenticated,
    _dados: CheckInDismissRequest,
    session: SessaoDaRequisicao,
    clock: Relogio,
) -> CheckInRead:
    leitura = dispensar_checkin_de_hoje(session, account.user_id, clock=clock)
    session.commit()
    return CheckInRead.model_validate(leitura)


@router.get("/messages")
def listar(account: Authenticated, session: SessaoDaRequisicao) -> list[MessageRead]:
    return [
        MessageRead.model_validate(m)
        for m in listar_mensagens(session, account.user_id)
    ]


@router.post("/messages", dependencies=[Depends(require_auth_csrf)])
def enviar(
    account: Authenticated,
    dados: MessageCreate,
    tutoria: TutoriaConfigurada,
    engine: Annotated[Engine, Depends(get_engine)],
    clock: Relogio,
) -> StreamingResponse:
    """Prepara e COMMITA antes de abrir o stream; so entao transmite.

    Os erros da preparacao (sem chave, 409, 429) saem como JSON comum, antes de
    qualquer byte do stream, e nada foi gravado. A transmissao usa sessoes
    proprias, nunca a da requisicao (a dela fecha antes do `finally` do gerador).
    """
    if tutoria is None:
        raise ProvedorNaoConfiguradoError("a Kairya esta sem provedor configurado")
    fabrica = sessionmaker(bind=engine, expire_on_commit=False)
    with fabrica() as session:
        preparo = preparar_turno(
            session,
            user_id=account.user_id,
            client_message_id=dados.client_message_id,
            conteudo=dados.content,
            tutoria=tutoria,
            clock=clock,
        )
        session.commit()
    eventos = transmitir(fabrica, preparo, tutoria, clock=clock)
    return StreamingResponse(
        fechando_ao_cancelar(_em_sse(eventos)), media_type="text/event-stream"
    )


def _em_sse(eventos: Generator[EventoDoTurno]) -> Generator[str]:
    """Traduz os eventos do servico para o formato do contrato.

    O `finally` repassa o fechamento: fechar este gerador (o que o invoucro
    `fechando_ao_cancelar` faz na desconexao) precisa chegar ao `transmitir`,
    que grava `interrompida`. Um `for` sobre outro gerador nao faz isso
    sozinho, de forma IMEDIATA e DETERMINISTICA -- sem este `finally`, o
    fechamento so chegaria la se algo mais (o SO notando o socket do cliente
    morto, ou o CPython destruindo um generator sem referencia) abandonasse a
    cadeia primeiro, o que e tardio e nao portavel. Este `finally` fica
    porque e a garantia que nao depende disso. A medicao completa esta em
    `docs/HANDOFF.md` e na emenda M1 da spec do 1b; a prova deterministica de
    que esta guarda especifica fecha o gerador esta em
    `tests/unit/test_tutoring_router_sse.py::test_fechar_o_em_sse_fecha_o_gerador_de_eventos`.
    """
    try:
        for evento in eventos:
            if isinstance(evento, PerguntaGravada):
                dados = MessageRead.model_validate(evento.mensagem)
                yield evento_sse("user_message", dados.model_dump_json())
            elif isinstance(evento, RespostaConcluida):
                dados = MessageRead.model_validate(evento.mensagem)
                yield evento_sse("done", dados.model_dump_json())
            elif isinstance(evento, RespostaFalhou):
                erro = ErrorRead(code=evento.codigo)
                yield evento_sse("error", erro.model_dump_json())
            else:
                trecho = DeltaRead(text=evento.texto)
                yield evento_sse("delta", trecho.model_dump_json())
    finally:
        eventos.close()


def _resolver_tutoria(request: Request) -> Tutoria | None:
    provedor = request.app.dependency_overrides.get(get_tutoria, get_tutoria)
    return cast(Tutoria | None, provedor())


@router.post("/actions/{action_id}/confirm", dependencies=[Depends(require_auth_csrf)])
def confirmar(
    account: Authenticated,
    action_id: IdDaAcao,
    dados: ActionConfirm,
    request: Request,
    session: SessaoDaRequisicao,
    clock: Relogio,
    avaliador: AvaliadorConfigurado,
) -> ConfirmRead:
    """Confirma a proposta. O prazo expirado, o reagendamento que nao vale
    mais (F17) e a proposta que nao passa no esquema atual (pendencia 47) sao
    GRAVADOS e so depois viram 422/409: o commit vem antes de
    levantar, ou a falha morreria com a transacao.

    Para `request_reward_evaluation`, resolve o provedor apenas apos autorizar
    a acao, fecha a transacao curta antes de chamar o avaliador LLM e persiste
    o desfecho em outra transacao curta."""
    resultado = confirmar_acao(
        session,
        account.user_id,
        action_id,
        dados.operation_id,
        clock=clock,
        avaliador_disponivel=avaliador is not None,
        obter_tutoria=lambda: _resolver_tutoria(request),
    )
    session.commit()
    if isinstance(resultado, ParaAvaliarEntrega):
        assert avaliador is not None
        fabrica = sessionmaker(bind=session.get_bind(), expire_on_commit=False)
        session.close()
        try:
            avaliador(
                fabrica,
                resultado.tutoria,
                user_id=account.user_id,
                mission_id=resultado.mission_id,
                clock=clock,
            )
        except AvaliacaoDaTutoriaFalhouError as erro:
            with fabrica() as sessao_final:
                desfecho = finalizar_avaliacao_falhou(
                    sessao_final,
                    user_id=account.user_id,
                    action_id=action_id,
                    operation_id=dados.operation_id,
                    codigo=erro.codigo,
                    clock=clock,
                )
                sessao_final.commit()
                return _resposta_da_confirmacao(desfecho, sessao_final, clock)
        with fabrica() as sessao_final:
            desfecho = finalizar_avaliacao_executada(
                sessao_final,
                user_id=account.user_id,
                action_id=action_id,
                mission_id=resultado.mission_id,
                operation_id=dados.operation_id,
                clock=clock,
            )
            sessao_final.commit()
            return _resposta_da_confirmacao(desfecho, sessao_final, clock)
    return _resposta_da_confirmacao(resultado, session, clock)


def _resposta_da_confirmacao(
    resultado: ResultadoDaConfirmacao, session: Session, clock: Clock
) -> ConfirmRead:
    if isinstance(resultado, PrazoExpirado):
        raise PrazoExpiradoError("o prazo proposto ja passou; peca outra proposta")
    if isinstance(resultado, ForaDoLimite):
        raise _recusa_de_limite(resultado.codigo)
    if isinstance(resultado, ReagendamentoInvalido):
        raise ReagendamentoInvalidoError(
            "a missao mudou depois da proposta; peca outra proposta"
        )
    if isinstance(resultado, PropostaInvalida):
        raise PropostaInvalidaError(
            "a proposta nao vale mais nas regras atuais; peca outra proposta"
        )
    if isinstance(resultado, SemanaEncerrada):
        raise SemanaEncerradaError("a semana proposta ja encerrou; peca outra proposta")
    if isinstance(resultado, SemanaDistante):
        raise SemanaDistanteError(
            "a semana proposta ficou distante demais; peca outra proposta"
        )
    if isinstance(resultado, PlanoNaoReplanejavel):
        raise PlanoNaoReplanejavelError(
            "o plano nao possui mais itens editaveis; peca outra proposta"
        )
    if isinstance(resultado, DivisaoInvalida):
        raise DivisaoInvalidaError(
            "a missao nao pode mais ser dividida; peca outra proposta"
        )
    if isinstance(resultado, EnvioInvalido):
        raise EnvioInvalidoError(
            "a missao ja possui evidencia registrada; peca outra proposta"
        )
    if isinstance(resultado, MissaoExpirada):
        raise MissaoExpiradaError(
            "a missao do ciclo ja passou do prazo para envio de atividade"
        )
    if isinstance(resultado, SemEvidencia):
        raise SemEvidenciaError("a missao ainda nao possui evidencia para ser avaliada")
    if isinstance(resultado, AvaliacaoJaConcluida):
        raise AvaliacaoJaConcluidaError("a missao ja possui avaliacao concluida")
    if isinstance(resultado, AvaliacaoFalhou):
        raise AvaliacaoDaTutoriaFalhouError(resultado.codigo)
    if isinstance(resultado, PlanoExecutado):
        return ConfirmRead(
            action=ActionRead.model_validate(resultado.acao),
            plan=PlanRead.da_leitura(resultado.plano),
        )
    if isinstance(resultado, DivisaoExecutada):
        return ConfirmRead(
            action=ActionRead.model_validate(resultado.acao),
            mission=MissionRead.da_leitura(leitura_da_avulsa(resultado.missao)),
            created_missions=[
                MissionRead.da_leitura(leitura_da_avulsa(m))
                for m in resultado.missoes_criadas
            ],
        )
    if isinstance(resultado, AvaliacaoExecutada):
        return ConfirmRead(
            action=ActionRead.model_validate(resultado.acao),
            mission=MissionRead.da_leitura(resultado.lida),
            evaluation=EvaluationSummaryRead.da_avaliacao(resultado.avaliacao),
            reward=(
                None
                if resultado.recompensa is None
                else RewardRead.da_recompensa(resultado.recompensa)
            ),
        )
    assert not isinstance(resultado, ParaAvaliarEntrega)
    lida = (
        leitura_da_avulsa(resultado.missao)
        if resultado.missao.mission_type is MissionType.AVULSA
        else ler_missao(session, resultado.missao, clock())
    )
    return ConfirmRead(
        action=ActionRead.model_validate(resultado.acao),
        mission=MissionRead.da_leitura(lida),
    )


@router.post("/actions/{action_id}/reject", dependencies=[Depends(require_auth_csrf)])
def recusar(
    account: Authenticated,
    action_id: IdDaAcao,
    session: SessaoDaRequisicao,
    clock: Relogio,
) -> RejectRead:
    acao = rejeitar_acao(session, account.user_id, action_id, clock=clock)
    session.commit()
    return RejectRead(action=ActionRead.model_validate(acao))


def _recusa_de_limite(codigo: str) -> EstimativaForaDoLimite | PrazoForaDoLimite:
    """O erro de dominio do limite que a confirmacao gravou; o `main.py` o
    traduz no 422 com o mesmo `code` da criacao pela tela."""
    if codigo == ESTIMATIVA_FORA_DO_LIMITE:
        return EstimativaForaDoLimite(
            f"a estimativa proposta precisa ficar entre {ESTIMATIVA_MINIMA_DA_AVULSA}"
            f" e {ESTIMATIVA_MAXIMA_DA_AVULSA} minutos; peca outra proposta"
        )
    return PrazoForaDoLimite(
        f"o prazo proposto passa de {HORIZONTE_DO_PRAZO_DA_AVULSA.days} dias a "
        "partir de agora; peca outra proposta"
    )
