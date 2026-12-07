"""Casos de uso das preferencias de cobranca da Kairya.

Como nos outros `service`, nada aqui commita: quem abre a transacao a fecha.
"""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from kairyaquest.modules.users.models import UserCoachingPreference
from kairyaquest.modules.users.preferences_domain import (
    CoachingIntensity,
    CoachingPreferences,
    validar_janela_silenciosa,
)


def _de_linha(row: UserCoachingPreference) -> CoachingPreferences:
    return CoachingPreferences(
        intensity=CoachingIntensity(row.intensity),
        reminders_paused=row.reminders_paused,
        quiet_start_hour=row.quiet_start_hour,
        quiet_end_hour=row.quiet_end_hour,
        updated_at=row.updated_at,
    )


def ler_preferencias(session: Session, user_id: int) -> CoachingPreferences:
    """Devolve as preferencias persistidas ou os valores padrao sem gravar."""
    row = session.scalar(
        select(UserCoachingPreference).where(UserCoachingPreference.user_id == user_id)
    )
    if row is None:
        return CoachingPreferences(
            intensity=CoachingIntensity.BALANCED,
            reminders_paused=False,
            quiet_start_hour=None,
            quiet_end_hour=None,
            updated_at=None,
        )
    return _de_linha(row)


def atualizar_preferencias(
    session: Session,
    user_id: int,
    *,
    intensity: CoachingIntensity | None = None,
    reminders_paused: bool | None = None,
    update_quiet_hours: bool = False,
    quiet_start_hour: int | None = None,
    quiet_end_hour: int | None = None,
    now: datetime,
) -> CoachingPreferences:
    """Atualiza parcialmente e de forma atomica as preferencias do usuario."""
    if intensity is None and reminders_paused is None and not update_quiet_hours:
        raise ValueError("ao menos um campo deve ser informado")

    atual = ler_preferencias(session, user_id)
    nova_intensidade = atual.intensity if intensity is None else intensity
    nova_pausa = (
        atual.reminders_paused if reminders_paused is None else reminders_paused
    )
    novo_inicio = quiet_start_hour if update_quiet_hours else atual.quiet_start_hour
    novo_fim = quiet_end_hour if update_quiet_hours else atual.quiet_end_hour
    validar_janela_silenciosa(novo_inicio, novo_fim)

    updates: dict[str, object] = {"updated_at": now}
    if intensity is not None:
        updates["intensity"] = intensity.value
    if reminders_paused is not None:
        updates["reminders_paused"] = reminders_paused
    if update_quiet_hours:
        updates["quiet_start_hour"] = quiet_start_hour
        updates["quiet_end_hour"] = quiet_end_hour

    stmt = (
        pg_insert(UserCoachingPreference)
        .values(
            user_id=user_id,
            intensity=nova_intensidade.value,
            reminders_paused=nova_pausa,
            quiet_start_hour=novo_inicio,
            quiet_end_hour=novo_fim,
            updated_at=now,
        )
        .on_conflict_do_update(
            index_elements=[UserCoachingPreference.user_id],
            set_=updates,
        )
        .returning(UserCoachingPreference)
    )
    gravado = session.execute(stmt).scalar_one()
    return _de_linha(gravado)
