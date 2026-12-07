"""Casos de uso do check-in proativo da Kairya (100% deterministicos, sem LLM)."""

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.missions.cycle_domain import Availability
from kairyaquest.modules.missions.cycle_service import ler_ciclo
from kairyaquest.modules.missions.domain import MissionState, MissionType
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.progression.summary import ler_resumo_de_estudo
from kairyaquest.modules.tutoring.checkin_domain import (
    CheckInSnapshot,
    avaliar_checkin,
    classificar_avulsas_para_checkin,
    data_civil_checkin,
)
from kairyaquest.modules.tutoring.models import UserCheckinDismissal
from kairyaquest.modules.users.preferences_service import ler_preferencias


def ler_checkin(session: Session, user_id: int, *, clock: Clock) -> CheckInSnapshot:
    """Avalia o check-in do usuario sem chamadas a IA nem consumo de cota."""
    agora = clock()
    civil_date = data_civil_checkin(agora)
    preferencias = ler_preferencias(session, user_id)

    dismissed_today = (
        session.scalar(
            select(UserCheckinDismissal.civil_date).where(
                UserCheckinDismissal.user_id == user_id,
                UserCheckinDismissal.civil_date == civil_date,
            )
        )
        is not None
    )

    ciclo = ler_ciclo(session, user_id, clock=lambda: agora)
    pending_daily = (
        ciclo.missao is not None
        and ciclo.missao.availability is Availability.DISPONIVEL
    )

    avulsas = session.scalars(
        select(Mission).where(
            Mission.user_id == user_id,
            Mission.mission_type == MissionType.AVULSA,
            Mission.state != MissionState.CONCLUIDA,
        )
    ).all()
    overdue_count, upcoming_count, next_mission_id = classificar_avulsas_para_checkin(
        avulsas, agora
    )

    due_flashcards_count = ler_resumo_de_estudo(
        session, user_id, clock=lambda: agora
    ).flashcards_due

    return avaliar_checkin(
        preferencias=preferencias,
        dismissed_today=dismissed_today,
        pending_daily=pending_daily,
        overdue_missions_count=overdue_count,
        upcoming_missions_count=upcoming_count,
        due_flashcards_count=due_flashcards_count,
        next_mission_id=next_mission_id,
        agora=agora,
    )


def dispensar_checkin_de_hoje(
    session: Session, user_id: int, *, clock: Clock
) -> CheckInSnapshot:
    """Registra dispensa idempotente para o dia civil em `America/Sao_Paulo`."""
    agora = clock()
    civil_date = data_civil_checkin(agora)
    stmt = (
        pg_insert(UserCheckinDismissal)
        .values(
            user_id=user_id,
            civil_date=civil_date,
            dismissed_at=agora,
        )
        .on_conflict_do_nothing(
            index_elements=[
                UserCheckinDismissal.user_id,
                UserCheckinDismissal.civil_date,
            ]
        )
    )
    session.execute(stmt)
    session.flush()
    return ler_checkin(session, user_id, clock=lambda: agora)
