"""Contratos HTTP do check-in proativo da Kairya."""

from datetime import date

from pydantic import BaseModel, ConfigDict

from kairyaquest.modules.tutoring.checkin_domain import (
    CheckInAction,
    CheckInReason,
    CheckInStatus,
)
from kairyaquest.modules.users.preferences_domain import CoachingIntensity


class CheckInDismissRequest(BaseModel):
    """Corpo vazio obrigatorio para dispensar o check-in do dia."""

    model_config = ConfigDict(extra="forbid")


class CheckInRead(BaseModel):
    """Estado deterministico do check-in proativo da Kairya."""

    model_config = ConfigDict(from_attributes=True)

    status: CheckInStatus
    intensity: CoachingIntensity
    civil_date: date
    reason_codes: list[CheckInReason]
    pending_daily: bool
    overdue_missions_count: int
    upcoming_missions_count: int
    due_flashcards_count: int
    next_mission_id: int | None
    suggested_action: CheckInAction | None
