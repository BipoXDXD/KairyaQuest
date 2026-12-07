"""Regras puras de preferencias de cobranca da Kairya e horario silencioso."""

from dataclasses import FrozenInstanceError
from datetime import UTC, datetime

import pytest

from kairyaquest.modules.users.preferences_domain import (
    FUSO_PREFERENCIAS,
    CoachingIntensity,
    CoachingPreferences,
    em_horario_silencioso,
    validar_janela_silenciosa,
)


def test_enum_e_fuso_de_preferencias() -> None:
    assert [m.value for m in CoachingIntensity] == ["gentle", "balanced", "firm"]
    assert FUSO_PREFERENCIAS.key == "America/Sao_Paulo"


def test_coaching_preferences_e_imutavel() -> None:
    prefs = CoachingPreferences(
        intensity=CoachingIntensity.BALANCED,
        reminders_paused=False,
        quiet_start_hour=None,
        quiet_end_hour=None,
        updated_at=None,
    )
    with pytest.raises(FrozenInstanceError):
        prefs.reminders_paused = True  # type: ignore[misc]


def test_janela_ausente_nunca_esta_em_horario_silencioso() -> None:
    agora = datetime(2026, 12, 6, 3, 0, tzinfo=UTC)
    assert em_horario_silencioso(None, None, agora) is False


@pytest.mark.parametrize(
    ("hora_sp", "esperado"),
    [
        (8, False),
        (9, True),
        (11, True),
        (12, False),
        (23, False),
    ],
)
def test_janela_diurna_usa_intervalo_semiaberto_em_sao_paulo(
    hora_sp: int, esperado: bool
) -> None:
    # 09..12 em America/Sao_Paulo (-03:00) == 12..15 em UTC
    agora = datetime(2026, 12, 6, (hora_sp + 3) % 24, 30, tzinfo=UTC)
    assert em_horario_silencioso(9, 12, agora) is esperado


@pytest.mark.parametrize(
    ("hora_sp", "esperado"),
    [
        (21, False),
        (22, True),
        (23, True),
        (0, True),
        (6, True),
        (7, False),
        (12, False),
    ],
)
def test_janela_noturna_com_virada_de_meia_noite(hora_sp: int, esperado: bool) -> None:
    # 22..07 em America/Sao_Paulo (-03:00)
    agora = datetime(2026, 12, 6, hora_sp, 15, tzinfo=FUSO_PREFERENCIAS)
    assert em_horario_silencioso(22, 7, agora) is esperado


@pytest.mark.parametrize(
    ("inicio", "fim"),
    [
        (22, None),
        (None, 7),
        (10, 10),
        (-1, 7),
        (24, 7),
        (22, -1),
        (22, 24),
        (True, 7),
        (22, False),
    ],
)
def test_rejeita_janela_invalida(inicio: int | None, fim: int | None) -> None:
    agora = datetime(2026, 12, 6, 12, 0, tzinfo=UTC)
    with pytest.raises(ValueError):
        validar_janela_silenciosa(inicio, fim)
    with pytest.raises(ValueError):
        em_horario_silencioso(inicio, fim, agora)


def test_rejeita_agora_sem_fuso() -> None:
    naive = datetime(2026, 12, 6, 12, 0)
    with pytest.raises(ValueError, match="fuso"):
        em_horario_silencioso(22, 7, naive)
