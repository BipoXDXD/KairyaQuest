"""Regras puras e 100% deterministicas do check-in proativo da Kairya."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from enum import StrEnum
from typing import Protocol

from kairyaquest.modules.missions.cycle_domain import dia_de
from kairyaquest.modules.missions.domain import (
    MissionState,
    MissionType,
    prazo_em_utc,
)
from kairyaquest.modules.users.preferences_domain import (
    CoachingIntensity,
    CoachingPreferences,
    em_horario_silencioso,
)

JANELA_PROXIMA_MISSAO = timedelta(hours=24)


class CheckInStatus(StrEnum):
    """Estado efetivo do check-in proativo, em ordem estrita de precedencia."""

    ACTIVE = "active"
    CLEAR = "clear"
    DISMISSED_TODAY = "dismissed_today"
    SUPPRESSED_PAUSED = "suppressed_paused"
    SUPPRESSED_QUIET_HOURS = "suppressed_quiet_hours"


class CheckInReason(StrEnum):
    """Motivos de um check-in ativo, em ordem de prioridade."""

    OVERDUE_MISSIONS = "overdue_missions"
    PENDING_DAILY = "pending_daily"
    UPCOMING_MISSIONS = "upcoming_missions"
    DUE_FLASHCARDS = "due_flashcards"


class CheckInAction(StrEnum):
    """Acao principal sugerida pelo check-in."""

    RESUME_MISSION = "resume_mission"
    START_DAILY = "start_daily"
    REVIEW_FLASHCARDS = "review_flashcards"
    TALK_TO_KAIRYA = "talk_to_kairya"


_ACAO_POR_MOTIVO: dict[CheckInReason, CheckInAction] = {
    CheckInReason.OVERDUE_MISSIONS: CheckInAction.RESUME_MISSION,
    CheckInReason.PENDING_DAILY: CheckInAction.START_DAILY,
    CheckInReason.UPCOMING_MISSIONS: CheckInAction.RESUME_MISSION,
    CheckInReason.DUE_FLASHCARDS: CheckInAction.REVIEW_FLASHCARDS,
}


class AvulsaParaCheckin(Protocol):
    """Projecao minima de uma missao para classificacao do check-in."""

    @property
    def id(self) -> int: ...

    @property
    def mission_type(self) -> MissionType: ...

    @property
    def state(self) -> MissionState: ...

    @property
    def deadline(self) -> datetime | None: ...


@dataclass(frozen=True)
class CheckInSnapshot:
    """Retrato deterministico do check-in para um instante em Sao Paulo."""

    status: CheckInStatus
    intensity: CoachingIntensity
    civil_date: date
    reason_codes: tuple[CheckInReason, ...]
    pending_daily: bool
    overdue_missions_count: int
    upcoming_missions_count: int
    due_flashcards_count: int
    next_mission_id: int | None
    suggested_action: CheckInAction | None


def data_civil_checkin(agora: datetime) -> date:
    """Converte um instante aware para a data civil em `America/Sao_Paulo`."""
    if agora.tzinfo is None or agora.utcoffset() is None:
        raise ValueError("agora precisa ter fuso horario (datetime aware)")
    return dia_de(agora)


def classificar_avulsas_para_checkin(
    missoes: Sequence[AvulsaParaCheckin], agora: datetime
) -> tuple[int, int, int | None]:
    """Conta avulsas atrasadas/proximas e escolhe a missao prioritaria."""
    now_utc = prazo_em_utc(agora)
    horizon_utc = now_utc + JANELA_PROXIMA_MISSAO
    overdue = 0
    upcoming = 0
    candidatas: list[tuple[datetime, int]] = []

    for missao in missoes:
        if (
            missao.mission_type is not MissionType.AVULSA
            or missao.state is MissionState.CONCLUIDA
        ):
            continue
        if missao.deadline is None:
            raise ValueError(f"missao avulsa {missao.id} sem prazo")
        deadline_utc = prazo_em_utc(missao.deadline)
        if deadline_utc < now_utc:
            overdue += 1
            candidatas.append((deadline_utc, missao.id))
        elif deadline_utc <= horizon_utc:
            upcoming += 1
            candidatas.append((deadline_utc, missao.id))

    next_mission_id = min(candidatas)[1] if candidatas else None
    return overdue, upcoming, next_mission_id


def avaliar_checkin(
    *,
    preferencias: CoachingPreferences,
    dismissed_today: bool,
    pending_daily: bool,
    overdue_missions_count: int,
    upcoming_missions_count: int,
    due_flashcards_count: int,
    next_mission_id: int | None,
    agora: datetime,
) -> CheckInSnapshot:
    """Resolve status, motivos ordenados e acao sugerida sem IA nem efeitos."""
    civil_date = data_civil_checkin(agora)
    if (
        overdue_missions_count < 0
        or upcoming_missions_count < 0
        or due_flashcards_count < 0
    ):
        raise ValueError("contadores de check-in nao podem ser negativos")

    if preferencias.reminders_paused:
        status = CheckInStatus.SUPPRESSED_PAUSED
    elif em_horario_silencioso(
        preferencias.quiet_start_hour, preferencias.quiet_end_hour, agora
    ):
        status = CheckInStatus.SUPPRESSED_QUIET_HOURS
    elif dismissed_today:
        status = CheckInStatus.DISMISSED_TODAY
    elif (
        not pending_daily
        and overdue_missions_count == 0
        and upcoming_missions_count == 0
        and due_flashcards_count == 0
    ):
        status = CheckInStatus.CLEAR
    else:
        status = CheckInStatus.ACTIVE

    if status is not CheckInStatus.ACTIVE:
        return CheckInSnapshot(
            status=status,
            intensity=preferencias.intensity,
            civil_date=civil_date,
            reason_codes=(),
            pending_daily=pending_daily,
            overdue_missions_count=overdue_missions_count,
            upcoming_missions_count=upcoming_missions_count,
            due_flashcards_count=due_flashcards_count,
            next_mission_id=next_mission_id,
            suggested_action=None,
        )

    reasons: list[CheckInReason] = []
    if overdue_missions_count > 0:
        reasons.append(CheckInReason.OVERDUE_MISSIONS)
    if pending_daily:
        reasons.append(CheckInReason.PENDING_DAILY)
    if upcoming_missions_count > 0:
        reasons.append(CheckInReason.UPCOMING_MISSIONS)
    if due_flashcards_count > 0:
        reasons.append(CheckInReason.DUE_FLASHCARDS)

    return CheckInSnapshot(
        status=status,
        intensity=preferencias.intensity,
        civil_date=civil_date,
        reason_codes=tuple(reasons),
        pending_daily=pending_daily,
        overdue_missions_count=overdue_missions_count,
        upcoming_missions_count=upcoming_missions_count,
        due_flashcards_count=due_flashcards_count,
        next_mission_id=next_mission_id,
        suggested_action=_ACAO_POR_MOTIVO[reasons[0]],
    )
