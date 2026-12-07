"""Regras puras de preferencias de cobranca da Kairya e janela silenciosa."""

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from zoneinfo import ZoneInfo

FUSO_PREFERENCIAS = ZoneInfo("America/Sao_Paulo")


class CoachingIntensity(StrEnum):
    """Tom das cobrancas da Kairya."""

    GENTLE = "gentle"
    BALANCED = "balanced"
    FIRM = "firm"


@dataclass(frozen=True)
class CoachingPreferences:
    """Retrato imutavel das preferencias efetivas de cobranca do usuario."""

    intensity: CoachingIntensity
    reminders_paused: bool
    quiet_start_hour: int | None
    quiet_end_hour: int | None
    updated_at: datetime | None


def _eh_hora_valida(hora: object) -> bool:
    return not isinstance(hora, bool) and isinstance(hora, int) and 0 <= hora <= 23


def validar_janela_silenciosa(
    quiet_start_hour: int | None, quiet_end_hour: int | None
) -> None:
    """Garante paridade e validade da janela silenciosa (`0..23`, inicio != fim)."""
    if (quiet_start_hour is None) != (quiet_end_hour is None):
        raise ValueError(
            "quiet_start_hour e quiet_end_hour devem ser informados juntos "
            "ou ambos nulos"
        )
    if quiet_start_hour is None:
        return
    if not _eh_hora_valida(quiet_start_hour) or not _eh_hora_valida(quiet_end_hour):
        raise ValueError("horas da janela silenciosa devem ser inteiros entre 0 e 23")
    if quiet_start_hour == quiet_end_hour:
        raise ValueError("quiet_start_hour e quiet_end_hour nao podem ser iguais")


def em_horario_silencioso(
    quiet_start_hour: int | None,
    quiet_end_hour: int | None,
    agora: datetime,
) -> bool:
    """Indica se `agora` cai na janela `[inicio, fim)` em `America/Sao_Paulo`."""
    validar_janela_silenciosa(quiet_start_hour, quiet_end_hour)
    if quiet_start_hour is None:
        return False
    assert quiet_end_hour is not None
    if agora.tzinfo is None or agora.utcoffset() is None:
        raise ValueError("agora precisa ter fuso horario (datetime aware)")
    hour = agora.astimezone(FUSO_PREFERENCIAS).hour
    if quiet_start_hour < quiet_end_hour:
        return quiet_start_hour <= hour < quiet_end_hour
    return hour >= quiet_start_hour or hour < quiet_end_hour
