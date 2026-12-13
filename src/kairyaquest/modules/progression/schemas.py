"""Contratos HTTP da progressao. Chaves em ingles: contrato externo (README s3)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from kairyaquest.modules.missions.domain import Veredito
from kairyaquest.modules.progression.analytics import (
    AnalyticsDeEstudo,
    JanelaDeAnalytics,
    NivelDeIntensidade,
)
from kairyaquest.modules.progression.domain import ConquistaDoPainel, Rank
from kairyaquest.modules.progression.service import Progresso, Recompensa
from kairyaquest.modules.progression.summary import ResumoDeEstudo
from kairyaquest.modules.progression.weekly import (
    FUSO_DA_SEMANA,
    Atencao,
    NumerosDaSemana,
    Periodo,
    SemanaLida,
)
from kairyaquest.modules.quizzes.schemas import (
    QuizCompletedRead,
    QuizCountsRead,
    QuizSchema,
)


class AchievementRead(BaseModel):
    code: str
    title: str
    description: str
    unlocked_at: datetime | None


class ProgressRead(BaseModel):
    xp_total: int
    level: int
    level_floor_xp: int
    next_level_xp: int
    rank: Rank
    achievements: list[AchievementRead]

    @classmethod
    def do_progresso(cls, progresso: Progresso) -> ProgressRead:
        return cls(
            xp_total=progresso.xp_total,
            level=progresso.faixa.nivel,
            level_floor_xp=progresso.faixa.piso,
            next_level_xp=progresso.faixa.proximo,
            rank=progresso.rank,
            achievements=[
                AchievementRead(
                    code=item.conquista.codigo.value,
                    title=item.conquista.titulo,
                    description=item.conquista.descricao,
                    unlocked_at=item.unlocked_at,
                )
                for item in progresso.conquistas
            ],
        )


class UnlockedAchievementRead(BaseModel):
    code: str
    title: str
    description: str

    @classmethod
    def da_conquista(cls, conquista: ConquistaDoPainel) -> UnlockedAchievementRead:
        return cls(
            code=conquista.codigo.value,
            title=conquista.titulo,
            description=conquista.descricao,
        )


class RewardRead(BaseModel):
    xp_awarded: int
    xp_total: int
    level_before: int
    level_after: int
    achievements_unlocked: list[UnlockedAchievementRead]

    @classmethod
    def da_recompensa(cls, recompensa: Recompensa) -> RewardRead:
        return cls(
            xp_awarded=recompensa.xp_awarded,
            xp_total=recompensa.xp_total,
            level_before=recompensa.level_before,
            level_after=recompensa.level_after,
            achievements_unlocked=[
                UnlockedAchievementRead.da_conquista(c)
                for c in recompensa.achievements_unlocked
            ],
        )


class QuizCompletionRead(QuizSchema):
    """O simulado concluido e o XP dele; sem XP quando nao foi o primeiro do dia."""

    quiz: QuizCompletedRead
    reward: RewardRead | None


class ProgressSummaryRead(BaseModel):
    """Resumo analitico de foco, missoes e retencao em flashcards."""

    focus_seconds_7d: int
    focus_seconds_30d: int
    missions_completed_7d: int
    missions_completed_30d: int
    streak: int
    flashcards_due: int
    flashcards_reviewed_7d: int
    flashcards_retention_rate: float | None

    @classmethod
    def do_resumo(cls, resumo: ResumoDeEstudo) -> ProgressSummaryRead:
        return cls(
            focus_seconds_7d=resumo.focus_seconds_7d,
            focus_seconds_30d=resumo.focus_seconds_30d,
            missions_completed_7d=resumo.missions_completed_7d,
            missions_completed_30d=resumo.missions_completed_30d,
            streak=resumo.streak,
            flashcards_due=resumo.flashcards_due,
            flashcards_reviewed_7d=resumo.flashcards_reviewed_7d,
            flashcards_retention_rate=resumo.flashcards_retention_rate,
        )


class DailyActivityRead(BaseModel):
    date: date
    focus_seconds: int
    missions_completed: int
    flashcards_reviewed: int
    intensity_level: NivelDeIntensidade


class DueForecastDayRead(BaseModel):
    date: date
    due_count: int


class DeckRetentionRead(BaseModel):
    deck_id: int
    deck_title: str
    card_count: int
    due_count: int
    reviewed_30d: int
    retention_rate_30d: float | None


class ProgressAnalyticsRead(BaseModel):
    """Analytics de estudo: atividade diaria, previsao 7d e retencao por baralho."""

    window_days: JanelaDeAnalytics
    timezone: str
    daily_activity: list[DailyActivityRead]
    due_forecast_7d: list[DueForecastDayRead]
    deck_retention: list[DeckRetentionRead]

    @classmethod
    def dos_analytics(cls, analytics: AnalyticsDeEstudo) -> ProgressAnalyticsRead:
        return cls(
            window_days=analytics.window_days,
            timezone=analytics.timezone,
            daily_activity=[
                DailyActivityRead(
                    date=d.date,
                    focus_seconds=d.focus_seconds,
                    missions_completed=d.missions_completed,
                    flashcards_reviewed=d.flashcards_reviewed,
                    intensity_level=d.intensity_level,
                )
                for d in analytics.daily_activity
            ],
            due_forecast_7d=[
                DueForecastDayRead(date=p.date, due_count=p.due_count)
                for p in analytics.due_forecast_7d
            ],
            deck_retention=[
                DeckRetentionRead(
                    deck_id=r.deck_id,
                    deck_title=r.deck_title,
                    card_count=r.card_count,
                    due_count=r.due_count,
                    reviewed_30d=r.reviewed_30d,
                    retention_rate_30d=r.retention_rate_30d,
                )
                for r in analytics.deck_retention
            ],
        )


class _ContratoDaSemana(BaseModel):
    """Base da semana: um campo a mais e erro, e nao sobra ignorada."""

    model_config = ConfigDict(extra="forbid")


class CivilPeriodRead(_ContratoDaSemana):
    """Dias civis de America/Sao_Paulo, com as duas pontas incluidas."""

    start: date
    end: date

    @classmethod
    def do_periodo(cls, periodo: Periodo) -> CivilPeriodRead:
        return cls(start=periodo.inicio, end=periodo.fim)


class WeeklyTotalsRead(_ContratoDaSemana):
    """Totais de um trecho. Sem revisao, a retencao e `None`, nunca zero."""

    focus_minutes: int = Field(ge=0)
    missions_completed: int = Field(ge=0)
    flashcards_reviewed: int = Field(ge=0)
    retention_percent: int | None = Field(ge=0, le=100)
    quizzes_completed: int = Field(ge=0)

    @classmethod
    def dos_numeros(cls, numeros: NumerosDaSemana) -> WeeklyTotalsRead:
        return cls(
            focus_minutes=numeros.focus_minutes,
            missions_completed=numeros.missions_completed,
            flashcards_reviewed=numeros.flashcards_reviewed,
            retention_percent=numeros.retention_percent,
            quizzes_completed=numeros.quizzes_completed,
        )


class DailyFocusRead(_ContratoDaSemana):
    date: date
    focus_minutes: int = Field(ge=0)


class OverdueMissionsRead(_ContratoDaSemana):
    code: Literal["overdue_missions"]
    count: int = Field(ge=1)


class DueFlashcardsRead(_ContratoDaSemana):
    code: Literal["due_flashcards"]
    count: int = Field(ge=1)


class EvaluationNeedsWorkRead(_ContratoDaSemana):
    code: Literal["evaluation_needs_work"]
    mission_id: int
    title: str = Field(max_length=80)
    verdict: Literal[Veredito.PARCIAL, Veredito.NAO_ATENDE]


AttentionRead = Annotated[
    OverdueMissionsRead | DueFlashcardsRead | EvaluationNeedsWorkRead,
    Field(discriminator="code"),
]


def _itens_de_atencao(atencao: Atencao) -> list[AttentionRead]:
    """Na ordem do painel: atrasadas, cartoes e avaliacao. Sem caso, sem item."""
    itens: list[AttentionRead] = []
    if atencao.atrasadas:
        itens.append(
            OverdueMissionsRead(code="overdue_missions", count=atencao.atrasadas)
        )
    if atencao.cartoes_a_revisar:
        itens.append(
            DueFlashcardsRead(code="due_flashcards", count=atencao.cartoes_a_revisar)
        )
    if atencao.avaliacao is not None:
        itens.append(
            EvaluationNeedsWorkRead(
                code="evaluation_needs_work",
                mission_id=atencao.avaliacao.mission_id,
                title=atencao.avaliacao.titulo,
                verdict=atencao.avaliacao.veredito,
            )
        )
    return itens


class WeeklyProgressRead(_ContratoDaSemana):
    """A semana no Diario, comparada com o mesmo trecho da anterior.

    `daily_focus` vai de segunda a domingo: dia futuro vem com zero, e a tela o
    reconhece por `period.end`. `attention` e o que esta aberto agora e nao
    depende de `week`. As diferencas sao calculadas na tela. `quiz_results` e nulo
    sem simulado concluido na semana.
    """

    timezone: str
    week: Literal["current", "previous"]
    period: CivilPeriodRead
    comparison_period: CivilPeriodRead
    totals: WeeklyTotalsRead
    comparison: WeeklyTotalsRead
    daily_focus: list[DailyFocusRead] = Field(min_length=7, max_length=7)
    attention: list[AttentionRead] = Field(max_length=3)
    quiz_results: QuizCountsRead | None

    @classmethod
    def da_semana(cls, lida: SemanaLida) -> WeeklyProgressRead:
        return cls(
            timezone=FUSO_DA_SEMANA,
            week=lida.semana.value,
            period=CivilPeriodRead.do_periodo(lida.periodo),
            comparison_period=CivilPeriodRead.do_periodo(lida.periodo_comparado),
            totals=WeeklyTotalsRead.dos_numeros(lida.totais),
            comparison=WeeklyTotalsRead.dos_numeros(lida.comparacao),
            daily_focus=[
                DailyFocusRead(date=dia, focus_minutes=minutos)
                for dia, minutos in lida.foco_por_dia
            ],
            attention=_itens_de_atencao(lida.atencao),
            quiz_results=None
            if lida.quiz_results is None
            else QuizCountsRead(
                correct=lida.quiz_results.correct,
                partial=lida.quiz_results.partial,
                wrong=lida.quiz_results.wrong,
            ),
        )
