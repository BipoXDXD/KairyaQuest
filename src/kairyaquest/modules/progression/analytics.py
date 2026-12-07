"""Analytics de estudo, heatmap diario, previsao de 7d e retencao por baralho.

Importacao estritamente unidirecional (`progression -> flashcards.models`,
`progression -> flashcards.domain`, `progression -> missions`) para preservar
a fronteira entre modulos sem criar ciclo novo.
"""

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Literal

from sqlalchemy import Select, case, func, literal, or_, select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.flashcards.domain import ReviewResult
from kairyaquest.modules.flashcards.models import (
    Flashcard,
    FlashcardDeck,
    FlashcardReview,
)
from kairyaquest.modules.missions.cycle_domain import (
    FUSO_DO_CICLO,
    dia_de,
    fim_do_dia,
    inicio_do_dia,
)
from kairyaquest.modules.missions.domain import (
    FocusSegmentLike,
    MissionState,
    prazo_em_utc,
)
from kairyaquest.modules.missions.models import Mission, MissionFocusSession
from kairyaquest.modules.progression.summary import calcular_retencao

FUSO_ANALYTICS = FUSO_DO_CICLO.key
JanelaDeAnalytics = Literal[30, 90]
NivelDeIntensidade = Literal[0, 1, 2, 3, 4]

_JANELAS_VALIDAS = (30, 90)
_DIAS_PREVISAO = 7
_DIAS_RETENCAO_BARALHO = 30
_PESO_MISSAO_SEGUNDOS = 1200
_PESO_REVISAO_SEGUNDOS = 60
_LIMIARES_DE_INTENSIDADE: tuple[tuple[int, NivelDeIntensidade], ...] = (
    (4200, 4),
    (2100, 3),
    (900, 2),
)


@dataclass(frozen=True)
class AtividadeDiaria:
    """Atividade agregada de um dia civil em America/Sao_Paulo."""

    date: date
    focus_seconds: int
    missions_completed: int
    flashcards_reviewed: int
    intensity_level: NivelDeIntensidade


@dataclass(frozen=True)
class PrevisaoDoDia:
    """Previsao de cartoes ativos com vencimento em um dia civil."""

    date: date
    due_count: int


@dataclass(frozen=True)
class RetencaoDeBaralho:
    """Retencao dos ultimos 30 dias e pendencias atuais de um baralho ativo."""

    deck_id: int
    deck_title: str
    card_count: int
    due_count: int
    reviewed_30d: int
    retention_rate_30d: float | None


@dataclass(frozen=True)
class AnalyticsDeEstudo:
    """Snapshot analitico de atividade diaria, previsao 7d e retencao."""

    window_days: JanelaDeAnalytics
    timezone: str
    daily_activity: tuple[AtividadeDiaria, ...]
    due_forecast_7d: tuple[PrevisaoDoDia, ...]
    deck_retention: tuple[RetencaoDeBaralho, ...]


def repartir_foco_por_dia(
    segmentos: Sequence[FocusSegmentLike],
    agora: datetime,
    *,
    primeiro_dia: date | None = None,
    ultimo_dia: date | None = None,
) -> dict[date, int]:
    """Reparte segmentos de foco pelos dias civis em `America/Sao_Paulo`.

    Segmentos abertos (`ended_at is None`) sao encerrados em `agora`; a soma
    entre dias preserva exatos os segundos sem perder nem duplicar na virada
    da meia-noite.
    """
    agora_u = prazo_em_utc(agora)
    if (
        primeiro_dia is not None
        and ultimo_dia is not None
        and ultimo_dia < primeiro_dia
    ):
        raise ValueError("fim da janela nao pode ser anterior ao inicio")

    limite_inicio = (
        None if primeiro_dia is None else prazo_em_utc(inicio_do_dia(primeiro_dia))
    )
    limite_fim = (
        agora_u
        if ultimo_dia is None
        else min(agora_u, prazo_em_utc(fim_do_dia(ultimo_dia)))
    )

    totais: dict[date, timedelta] = defaultdict(timedelta)
    for seg in segmentos:
        inicio = prazo_em_utc(seg.started_at)
        fim = agora_u if seg.ended_at is None else prazo_em_utc(seg.ended_at)
        if limite_inicio is not None:
            inicio = max(inicio, limite_inicio)
        fim = min(fim, limite_fim)
        if fim <= inicio:
            continue
        cursor = inicio
        while cursor < fim:
            dia_atual = dia_de(cursor)
            proximo_dia = prazo_em_utc(fim_do_dia(dia_atual))
            parte_fim = min(fim, proximo_dia)
            totais[dia_atual] += parte_fim - cursor
            cursor = parte_fim

    return {
        dia: segundos
        for dia, duracao in sorted(totais.items())
        if (segundos := int(duracao.total_seconds())) > 0
    }


def nivel_de_intensidade(
    *,
    focus_seconds: int,
    missions_completed: int,
    flashcards_reviewed: int,
) -> NivelDeIntensidade:
    """Calcula um nivel deterministico de 0 a 4 para o heatmap diario."""
    if focus_seconds < 0 or missions_completed < 0 or flashcards_reviewed < 0:
        raise ValueError("metricas diarias nao podem ser negativas")
    if focus_seconds == 0 and missions_completed == 0 and flashcards_reviewed == 0:
        return 0
    pontos = (
        focus_seconds
        + missions_completed * _PESO_MISSAO_SEGUNDOS
        + flashcards_reviewed * _PESO_REVISAO_SEGUNDOS
    )
    for limiar, nivel in _LIMIARES_DE_INTENSIDADE:
        if pontos >= limiar:
            return nivel
    return 1


def ordenar_retencao_de_baralhos(
    itens: Sequence[RetencaoDeBaralho],
) -> tuple[RetencaoDeBaralho, ...]:
    """Ordena por menor retencao (`None` por ultimo), maior `due_count`, `deck_id`."""
    return tuple(
        sorted(
            itens,
            key=lambda item: (
                item.retention_rate_30d is None,
                item.retention_rate_30d if item.retention_rate_30d is not None else 0.0,
                -item.due_count,
                item.deck_id,
            ),
        )
    )


def _atividade_do_dia(
    dia: date,
    focus_seconds: int,
    missions_completed: int,
    flashcards_reviewed: int,
) -> AtividadeDiaria:
    return AtividadeDiaria(
        date=dia,
        focus_seconds=focus_seconds,
        missions_completed=missions_completed,
        flashcards_reviewed=flashcards_reviewed,
        intensity_level=nivel_de_intensidade(
            focus_seconds=focus_seconds,
            missions_completed=missions_completed,
            flashcards_reviewed=flashcards_reviewed,
        ),
    )


def _mapa_por_dia(session: Session, stmt: Select[Any]) -> dict[date, int]:
    return {dia: int(total) for dia, total in session.execute(stmt).all()}


def _ler_atividade_diaria(
    session: Session,
    user_id: int,
    *,
    primeiro_dia: date,
    hoje: date,
    window_days: JanelaDeAnalytics,
    agora: datetime,
) -> tuple[AtividadeDiaria, ...]:
    inicio_janela_brt = prazo_em_utc(inicio_do_dia(primeiro_dia))

    segmentos = session.execute(
        select(MissionFocusSession.started_at, MissionFocusSession.ended_at).where(
            MissionFocusSession.user_id == user_id,
            MissionFocusSession.started_at < agora,
            or_(
                MissionFocusSession.ended_at.is_(None),
                MissionFocusSession.ended_at > inicio_janela_brt,
            ),
        )
    ).all()
    foco_por_dia = repartir_foco_por_dia(
        segmentos,
        agora,
        primeiro_dia=primeiro_dia,
        ultimo_dia=hoje,
    )

    dia_missao = func.date(func.timezone(FUSO_ANALYTICS, Mission.completed_at)).label(
        "dia"
    )
    missoes_por_dia = _mapa_por_dia(
        session,
        select(dia_missao, func.count(Mission.id))
        .where(
            Mission.user_id == user_id,
            Mission.state == MissionState.CONCLUIDA,
            Mission.completed_at.is_not(None),
            Mission.completed_at >= inicio_janela_brt,
            Mission.completed_at <= agora,
        )
        .group_by(dia_missao),
    )

    dia_revisao = func.date(
        func.timezone(FUSO_ANALYTICS, FlashcardReview.effective_at)
    ).label("dia")
    revisoes_por_dia = _mapa_por_dia(
        session,
        select(dia_revisao, func.count(FlashcardReview.id))
        .where(
            FlashcardReview.user_id == user_id,
            FlashcardReview.status == "applied",
            FlashcardReview.effective_at.is_not(None),
            FlashcardReview.effective_at >= inicio_janela_brt,
            FlashcardReview.effective_at <= agora,
        )
        .group_by(dia_revisao),
    )

    resultado: list[AtividadeDiaria] = []
    for offset in range(window_days):
        dia = primeiro_dia + timedelta(days=offset)
        resultado.append(
            _atividade_do_dia(
                dia=dia,
                focus_seconds=foco_por_dia.get(dia, 0),
                missions_completed=int(missoes_por_dia.get(dia, 0)),
                flashcards_reviewed=int(revisoes_por_dia.get(dia, 0)),
            )
        )
    return tuple(resultado)


def _ler_previsao_7d(
    session: Session,
    user_id: int,
    *,
    hoje: date,
) -> tuple[PrevisaoDoDia, ...]:
    fim_hoje_brt = prazo_em_utc(fim_do_dia(hoje))
    fim_previsao_brt = prazo_em_utc(
        fim_do_dia(hoje + timedelta(days=_DIAS_PREVISAO - 1))
    )

    dia_vencimento = func.date(func.timezone(FUSO_ANALYTICS, Flashcard.due_at))
    dia_previsao = case(
        (Flashcard.due_at < fim_hoje_brt, literal(hoje)),
        else_=dia_vencimento,
    ).label("dia")

    contagem_rows = _mapa_por_dia(
        session,
        select(dia_previsao, func.count(Flashcard.id))
        .join(
            FlashcardDeck,
            (FlashcardDeck.user_id == Flashcard.user_id)
            & (FlashcardDeck.id == Flashcard.deck_id),
        )
        .where(
            Flashcard.user_id == user_id,
            Flashcard.archived_at.is_(None),
            FlashcardDeck.archived_at.is_(None),
            Flashcard.due_at < fim_previsao_brt,
        )
        .group_by(dia_previsao),
    )

    return tuple(
        PrevisaoDoDia(
            date=(dia := hoje + timedelta(days=offset)),
            due_count=int(contagem_rows.get(dia, 0)),
        )
        for offset in range(_DIAS_PREVISAO)
    )


def _ler_retencao_por_baralho(
    session: Session,
    user_id: int,
    *,
    agora: datetime,
) -> tuple[RetencaoDeBaralho, ...]:
    inicio_30d = agora - timedelta(days=_DIAS_RETENCAO_BARALHO)

    cards_agg = (
        select(
            Flashcard.deck_id.label("deck_id"),
            func.count(Flashcard.id).label("card_count"),
            func.count(
                case((Flashcard.due_at <= agora, Flashcard.id), else_=None)
            ).label("due_count"),
        )
        .where(
            Flashcard.user_id == user_id,
            Flashcard.archived_at.is_(None),
        )
        .group_by(Flashcard.deck_id)
        .subquery()
    )

    reviews_agg = (
        select(
            Flashcard.deck_id.label("deck_id"),
            func.count(FlashcardReview.id).label("reviewed_30d"),
            func.count(
                case(
                    (
                        FlashcardReview.result == ReviewResult.REMEMBERED,
                        FlashcardReview.id,
                    ),
                    else_=None,
                )
            ).label("remembered_30d"),
        )
        .join(
            Flashcard,
            (Flashcard.user_id == FlashcardReview.user_id)
            & (Flashcard.id == FlashcardReview.card_id),
        )
        .where(
            FlashcardReview.user_id == user_id,
            FlashcardReview.status == "applied",
            FlashcardReview.effective_at.is_not(None),
            FlashcardReview.effective_at >= inicio_30d,
            FlashcardReview.effective_at <= agora,
        )
        .group_by(Flashcard.deck_id)
        .subquery()
    )

    rows = session.execute(
        select(
            FlashcardDeck.id,
            FlashcardDeck.title,
            func.coalesce(cards_agg.c.card_count, 0).label("card_count"),
            func.coalesce(cards_agg.c.due_count, 0).label("due_count"),
            func.coalesce(reviews_agg.c.reviewed_30d, 0).label("reviewed_30d"),
            func.coalesce(reviews_agg.c.remembered_30d, 0).label("remembered_30d"),
        )
        .outerjoin(cards_agg, cards_agg.c.deck_id == FlashcardDeck.id)
        .outerjoin(reviews_agg, reviews_agg.c.deck_id == FlashcardDeck.id)
        .where(
            FlashcardDeck.user_id == user_id,
            FlashcardDeck.archived_at.is_(None),
        )
    ).all()

    itens = [
        RetencaoDeBaralho(
            deck_id=int(row.id),
            deck_title=row.title,
            card_count=int(row.card_count),
            due_count=int(row.due_count),
            reviewed_30d=int(row.reviewed_30d),
            retention_rate_30d=calcular_retencao(
                int(row.remembered_30d), int(row.reviewed_30d)
            ),
        )
        for row in rows
    ]
    return ordenar_retencao_de_baralhos(itens)


def ler_analytics_de_estudo(
    session: Session,
    user_id: int,
    *,
    window_days: JanelaDeAnalytics,
    clock: Clock,
) -> AnalyticsDeEstudo:
    """Agrega atividade diaria (30/90d), previsao 7d e retencao por baralho."""
    if window_days not in _JANELAS_VALIDAS:
        raise ValueError("window_days deve ser 30 ou 90")
    agora = prazo_em_utc(clock())
    hoje = dia_de(agora)
    primeiro_dia = hoje - timedelta(days=window_days - 1)

    return AnalyticsDeEstudo(
        window_days=window_days,
        timezone=FUSO_ANALYTICS,
        daily_activity=_ler_atividade_diaria(
            session,
            user_id,
            primeiro_dia=primeiro_dia,
            hoje=hoje,
            window_days=window_days,
            agora=agora,
        ),
        due_forecast_7d=_ler_previsao_7d(session, user_id, hoje=hoje),
        deck_retention=_ler_retencao_por_baralho(session, user_id, agora=agora),
    )
