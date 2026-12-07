"""Contratos HTTP da progressao. Chaves em ingles: contrato externo (README s3)."""

from __future__ import annotations

from datetime import date, datetime

from pydantic import BaseModel

from kairyaquest.modules.progression.analytics import (
    AnalyticsDeEstudo,
    JanelaDeAnalytics,
    NivelDeIntensidade,
)
from kairyaquest.modules.progression.domain import ConquistaDoPainel, Rank
from kairyaquest.modules.progression.service import Progresso, Recompensa
from kairyaquest.modules.progression.summary import ResumoDeEstudo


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
