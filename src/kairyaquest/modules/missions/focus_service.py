"""Casos de uso de sessoes de foco por missao (B1.1).

Ordem global de travas: `Mission` (`FOR UPDATE` em `buscar_para_escrever`)
sempre precede `MissionFocusSession` (`FOR UPDATE` ordenado por `id`), evitando
deadlocks entre `start`, `pause`, `resume` e `complete`.
"""

from datetime import datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.core.errors import MissaoExpiradaError
from kairyaquest.modules.missions.cycle_domain import NAO_CONCLUIVEIS
from kairyaquest.modules.missions.cycle_service import ler_missao
from kairyaquest.modules.missions.domain import (
    FocusSummary,
    MissionState,
    TipoDeOperacao,
    TransicaoIlegalError,
    resumo_de_foco,
)
from kairyaquest.modules.missions.models import (
    Mission,
    MissionFocusSession,
    MissionOperation,
)
from kairyaquest.modules.missions.operations import (
    buscar_para_escrever,
    exigir_mesma_operacao,
    gravar_operacao,
    operacao_gravada,
)

PAUSA_FOCO = TipoDeOperacao.PAUSA_FOCO
RETOMADA_FOCO = TipoDeOperacao.RETOMADA_FOCO


def resumo_de_foco_da_missao(missao: Mission) -> FocusSummary:
    """Calcula o estado de foco atual a partir da missao e de seus segmentos."""
    return resumo_de_foco(missao.state, missao.focus_sessions)


def abrir_foco_ao_iniciar(
    session: Session, missao: Mission, agora: datetime
) -> MissionFocusSession:
    """Abre o primeiro segmento de foco ao iniciar a missao (com ela travada)."""
    sessao_foco = MissionFocusSession(
        mission_id=missao.id,
        user_id=missao.user_id,
        started_at=agora,
        ended_at=None,
    )
    session.add(sessao_foco)
    session.flush()
    session.expire(missao, ["focus_sessions"])
    return sessao_foco


def fechar_foco_ao_concluir(session: Session, missao: Mission, agora: datetime) -> None:
    """Fecha o segmento de foco aberto ao concluir a missao, se houver."""
    aberta = _sessao_aberta_travada(session, missao.id)
    if aberta is None:
        return
    aberta.ended_at = agora
    session.flush()
    session.expire(missao, ["focus_sessions"])


def pausar_foco(
    session: Session,
    user_id: int,
    mission_id: int,
    operation_id: UUID | str,
    *,
    clock: Clock,
) -> Mission:
    """Pausa o segmento ativo de foco de forma idempotente."""
    op_key = str(operation_id)
    missao = buscar_para_escrever(session, user_id, mission_id, travar=True)
    agora = clock()
    lida = ler_missao(session, missao, agora)

    ja_feita = operacao_gravada(session, user_id, op_key)
    if ja_feita is not None:
        exigir_mesma_operacao(ja_feita, mission_id, op_key, PAUSA_FOCO)
        return missao

    if lida.availability in NAO_CONCLUIVEIS:
        raise MissaoExpiradaError(
            f"missao {mission_id} nao pode ter o foco pausado: "
            f"{lida.availability.value}"
        )
    if missao.state is not MissionState.EM_ANDAMENTO:
        raise TransicaoIlegalError(
            f"nao e possivel pausar o foco de uma missao '{missao.state.value}'"
        )

    aberta = _sessao_aberta_travada(session, missao.id)
    if aberta is None:
        raise TransicaoIlegalError(
            "nao e possivel pausar o foco: nenhuma sessao de foco em andamento"
        )

    session.add(
        MissionOperation(
            user_id=user_id,
            operation_id=op_key,
            mission_id=missao.id,
            kind=PAUSA_FOCO,
        )
    )
    gravar_operacao(session, op_key)
    aberta.ended_at = agora
    session.flush()
    session.expire(missao, ["focus_sessions"])
    return missao


def retomar_foco(
    session: Session,
    user_id: int,
    mission_id: int,
    operation_id: UUID | str,
    *,
    clock: Clock,
) -> Mission:
    """Retoma o cronometro de foco de uma missao em andamento de forma idempotente."""
    op_key = str(operation_id)
    missao = buscar_para_escrever(session, user_id, mission_id, travar=True)
    agora = clock()
    lida = ler_missao(session, missao, agora)

    ja_feita = operacao_gravada(session, user_id, op_key)
    if ja_feita is not None:
        exigir_mesma_operacao(ja_feita, mission_id, op_key, RETOMADA_FOCO)
        return missao

    if lida.availability in NAO_CONCLUIVEIS:
        raise MissaoExpiradaError(
            f"missao {mission_id} nao pode ter o foco retomado: "
            f"{lida.availability.value}"
        )
    if missao.state is not MissionState.EM_ANDAMENTO:
        raise TransicaoIlegalError(
            f"nao e possivel retomar o foco de uma missao '{missao.state.value}'"
        )

    aberta = _sessao_aberta_travada(session, missao.id)
    if aberta is not None:
        raise TransicaoIlegalError(
            "nao e possivel retomar o foco: ja existe sessao em andamento"
        )

    session.add(
        MissionOperation(
            user_id=user_id,
            operation_id=op_key,
            mission_id=missao.id,
            kind=RETOMADA_FOCO,
        )
    )
    gravar_operacao(session, op_key)
    session.add(
        MissionFocusSession(
            mission_id=missao.id,
            user_id=missao.user_id,
            started_at=agora,
            ended_at=None,
        )
    )
    session.flush()
    session.expire(missao, ["focus_sessions"])
    return missao


def _sessao_aberta_travada(
    session: Session, mission_id: int
) -> MissionFocusSession | None:
    return session.scalar(
        select(MissionFocusSession)
        .where(
            MissionFocusSession.mission_id == mission_id,
            MissionFocusSession.ended_at.is_(None),
        )
        .order_by(MissionFocusSession.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
