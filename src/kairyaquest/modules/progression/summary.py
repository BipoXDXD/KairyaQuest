"""Resumo analitico de estudo e retencao (B1.2).

Importacao estritamente unidirecional (`progression -> flashcards.models`,
`progression -> flashcards.domain`, `progression -> missions`) para preservar
a fronteira entre modulos sem criar ciclo novo.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.flashcards.domain import ReviewResult
from kairyaquest.modules.flashcards.models import (
    Flashcard,
    FlashcardDeck,
    FlashcardReview,
)
from kairyaquest.modules.missions.cycle_domain import dia_de, sequencia
from kairyaquest.modules.missions.cycle_service import carregar_historico
from kairyaquest.modules.missions.domain import (
    FocusSegmentLike,
    MissionState,
    prazo_em_utc,
)
from kairyaquest.modules.missions.models import Mission, MissionFocusSession


@dataclass(frozen=True)
class ResumoDeEstudo:
    """Metricas de estudo do usuario em 7d/30d, sequencia e flashcards."""

    focus_seconds_7d: int
    focus_seconds_30d: int
    missions_completed_7d: int
    missions_completed_30d: int
    streak: int
    flashcards_due: int
    flashcards_reviewed_7d: int
    flashcards_retention_rate: float | None


def segundos_focados_na_janela(
    segmentos: Sequence[FocusSegmentLike],
    inicio_janela: datetime,
    agora: datetime,
) -> int:
    """Soma a intersecao em segundos dos segmentos com `[inicio_janela, agora]`."""
    inicio_u = prazo_em_utc(inicio_janela)
    agora_u = prazo_em_utc(agora)
    if agora_u < inicio_u:
        raise ValueError("fim da janela nao pode ser anterior ao inicio")
    total = timedelta()
    for seg in segmentos:
        inicio_seg = prazo_em_utc(seg.started_at)
        fim_seg = agora_u if seg.ended_at is None else prazo_em_utc(seg.ended_at)
        recorte_inicio = max(inicio_seg, inicio_u)
        recorte_fim = min(fim_seg, agora_u)
        if recorte_fim > recorte_inicio:
            total += recorte_fim - recorte_inicio
    return int(total.total_seconds())


def calcular_retencao(acertos: int, total: int) -> float | None:
    """Taxa de acerto em `[0.0, 1.0]`, ou `None` quando nao ha revisoes."""
    if total == 0:
        return None
    return acertos / total


def contar_cartoes_a_revisar(session: Session, user_id: int, agora: datetime) -> int:
    """Cartoes vencidos do aluno, fora os arquivados e os de baralho arquivado."""
    return session.execute(
        select(func.count(Flashcard.id))
        .join(
            FlashcardDeck,
            (FlashcardDeck.user_id == Flashcard.user_id)
            & (FlashcardDeck.id == Flashcard.deck_id),
        )
        .where(
            Flashcard.user_id == user_id,
            Flashcard.archived_at.is_(None),
            FlashcardDeck.archived_at.is_(None),
            Flashcard.due_at <= agora,
        )
    ).scalar_one()


def ler_resumo_de_estudo(
    session: Session, user_id: int, *, clock: Clock
) -> ResumoDeEstudo:
    """Agrega foco, missoes concluidas, sequencia e flashcards do usuario."""
    agora = prazo_em_utc(clock())
    inicio_7d = agora - timedelta(days=7)
    inicio_30d = agora - timedelta(days=30)

    segmentos = session.execute(
        select(MissionFocusSession.started_at, MissionFocusSession.ended_at).where(
            MissionFocusSession.user_id == user_id,
            MissionFocusSession.started_at < agora,
            or_(
                MissionFocusSession.ended_at.is_(None),
                MissionFocusSession.ended_at > inicio_30d,
            ),
        )
    ).all()

    missoes_row = session.execute(
        select(
            func.count(
                case((Mission.completed_at >= inicio_7d, Mission.id), else_=None)
            ).label("m7"),
            func.count(Mission.id).label("m30"),
        ).where(
            Mission.user_id == user_id,
            Mission.state == MissionState.CONCLUIDA,
            Mission.completed_at.is_not(None),
            Mission.completed_at >= inicio_30d,
            Mission.completed_at <= agora,
        )
    ).one()

    streak = sequencia(carregar_historico(session, user_id), dia_de(agora))

    revisoes_row = session.execute(
        select(
            func.count(
                case(
                    (FlashcardReview.effective_at >= inicio_7d, FlashcardReview.id),
                    else_=None,
                )
            ).label("r7"),
            func.count(FlashcardReview.id).label("r30"),
            func.count(
                case(
                    (
                        FlashcardReview.result == ReviewResult.REMEMBERED,
                        FlashcardReview.id,
                    ),
                    else_=None,
                )
            ).label("remembered_30"),
        ).where(
            FlashcardReview.user_id == user_id,
            FlashcardReview.status == "applied",
            FlashcardReview.effective_at.is_not(None),
            FlashcardReview.effective_at >= inicio_30d,
            FlashcardReview.effective_at <= agora,
        )
    ).one()

    return ResumoDeEstudo(
        focus_seconds_7d=segundos_focados_na_janela(segmentos, inicio_7d, agora),
        focus_seconds_30d=segundos_focados_na_janela(segmentos, inicio_30d, agora),
        missions_completed_7d=int(missoes_row.m7),
        missions_completed_30d=int(missoes_row.m30),
        streak=streak,
        flashcards_due=contar_cartoes_a_revisar(session, user_id, agora),
        flashcards_reviewed_7d=int(revisoes_row.r7),
        flashcards_retention_rate=calcular_retencao(
            int(revisoes_row.remembered_30), int(revisoes_row.r30)
        ),
    )
