"""Primitivas compartilhadas de trava de linha e idempotencia da missao."""

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from kairyaquest.core.errors import (
    MissaoNaoEncontradaError,
    NaoPertenceAoUsuarioError,
    OperacaoReutilizadaError,
)
from kairyaquest.modules.missions.models import Mission, MissionOperation

UNICIDADE_DA_OPERACAO = "uq_mission_operations_operation_id"


def mensagem_de_reuso(operation_id: str) -> str:
    """A mensagem do reuso de identificador, sem vazar a outra operacao."""
    return (
        f"o identificador de operacao '{operation_id}' ja pertence a outra "
        "operacao; envie um identificador novo"
    )


def gravar_operacao(session: Session, operation_id: str) -> None:
    """`flush` que traduz colisao de `(user_id, operation_id)` em 409."""
    try:
        session.flush()
    except IntegrityError as erro:
        if UNICIDADE_DA_OPERACAO not in str(erro.orig):
            raise
        raise OperacaoReutilizadaError(mensagem_de_reuso(operation_id)) from erro


def operacao_gravada(
    session: Session, user_id: int, operation_id: str
) -> MissionOperation | None:
    return session.scalar(
        select(MissionOperation).where(
            MissionOperation.user_id == user_id,
            MissionOperation.operation_id == operation_id,
        )
    )


def exigir_mesma_operacao(
    ja_feita: MissionOperation, mission_id: int, operation_id: str, kind: str
) -> None:
    """Garante que o reenvio pertence a mesma missao e ao mesmo tipo."""
    if ja_feita.mission_id != mission_id or ja_feita.kind != kind:
        raise OperacaoReutilizadaError(mensagem_de_reuso(operation_id))


def buscar_para_escrever(
    session: Session, user_id: int, mission_id: int, *, travar: bool = False
) -> Mission:
    """A missao do usuario, ou o erro que explica o bloqueio (README s8)."""
    owner = session.scalar(select(Mission.user_id).where(Mission.id == mission_id))
    if owner is None:
        raise MissaoNaoEncontradaError(f"missao {mission_id} nao existe")
    if owner != user_id:
        raise NaoPertenceAoUsuarioError(
            f"missao {mission_id} nao pertence ao usuario {user_id}"
        )
    query = select(Mission).where(Mission.id == mission_id, Mission.user_id == user_id)
    if travar:
        query = query.with_for_update().execution_options(populate_existing=True)
    missao = session.scalar(query)
    if missao is None:
        raise MissaoNaoEncontradaError(f"missao {mission_id} nao existe")
    return missao
