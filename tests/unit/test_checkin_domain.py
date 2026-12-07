"""Testes unitarios das regras puras do check-in proativo da Kairya."""

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta, tzinfo

import pytest

from kairyaquest.modules.missions.domain import MissionState, MissionType
from kairyaquest.modules.tutoring.checkin_domain import (
    CheckInAction,
    CheckInReason,
    CheckInStatus,
    avaliar_checkin,
    classificar_avulsas_para_checkin,
    data_civil_checkin,
)
from kairyaquest.modules.users.preferences_domain import (
    FUSO_PREFERENCIAS,
    CoachingIntensity,
    CoachingPreferences,
)


class _TzSemOffset(tzinfo):
    def utcoffset(self, dt: datetime | None) -> timedelta | None:
        return None

    def dst(self, dt: datetime | None) -> timedelta | None:
        return None

    def tzname(self, dt: datetime | None) -> str | None:
        return "BROKEN"


@dataclass(frozen=True)
class _MissaoFalsa:
    id: int
    mission_type: MissionType
    state: MissionState
    deadline: datetime | None


def _prefs(
    *,
    intensity: CoachingIntensity = CoachingIntensity.BALANCED,
    reminders_paused: bool = False,
    quiet_start_hour: int | None = None,
    quiet_end_hour: int | None = None,
) -> CoachingPreferences:
    return CoachingPreferences(
        intensity=intensity,
        reminders_paused=reminders_paused,
        quiet_start_hour=quiet_start_hour,
        quiet_end_hour=quiet_end_hour,
        updated_at=None,
    )


def test_data_civil_checkin_usa_fuso_de_sao_paulo_na_virada_do_dia() -> None:
    antes_meia_noite_sp = datetime(2026, 12, 7, 2, 59, tzinfo=UTC)  # 23:59 -03:00
    depois_meia_noite_sp = datetime(2026, 12, 7, 3, 1, tzinfo=UTC)  # 00:01 -03:00

    assert data_civil_checkin(antes_meia_noite_sp) == date(2026, 12, 6)
    assert data_civil_checkin(depois_meia_noite_sp) == date(2026, 12, 7)


@pytest.mark.parametrize(
    "agora",
    [
        datetime(2026, 12, 6, 12, 0),
        datetime(2026, 12, 6, 12, 0, tzinfo=_TzSemOffset()),
    ],
)
def test_data_civil_checkin_rejeita_datetime_sem_fuso(agora: datetime) -> None:
    with pytest.raises(ValueError, match="fuso"):
        data_civil_checkin(agora)


def test_classificar_avulsas_conta_atrasadas_proximas_e_prioridade() -> None:
    agora = datetime(2026, 12, 6, 15, 0, tzinfo=UTC)
    missoes = [
        # Ignoradas: diaria, especial, avulsa concluida e avulsa alem de 24h
        _MissaoFalsa(1, MissionType.DIARIA, MissionState.PENDENTE, None),
        _MissaoFalsa(2, MissionType.ESPECIAL, MissionState.EM_ANDAMENTO, None),
        _MissaoFalsa(
            3, MissionType.AVULSA, MissionState.CONCLUIDA, agora - timedelta(hours=5)
        ),
        _MissaoFalsa(
            4,
            MissionType.AVULSA,
            MissionState.PENDENTE,
            agora + timedelta(hours=24, seconds=1),
        ),
        # Proximas: exatamente em `now` e exatamente em `now + 24h`
        _MissaoFalsa(5, MissionType.AVULSA, MissionState.PENDENTE, agora),
        _MissaoFalsa(
            6,
            MissionType.AVULSA,
            MissionState.EM_ANDAMENTO,
            agora + timedelta(hours=24),
        ),
        # Atrasadas: -1h e -4h (id 8 e mais atrasada e deve vencer no desempate)
        _MissaoFalsa(
            7, MissionType.AVULSA, MissionState.PENDENTE, agora - timedelta(hours=1)
        ),
        _MissaoFalsa(
            8, MissionType.AVULSA, MissionState.EM_ANDAMENTO, agora - timedelta(hours=4)
        ),
    ]

    overdue, upcoming, next_id = classificar_avulsas_para_checkin(missoes, agora)
    assert overdue == 2
    assert upcoming == 2
    assert next_id == 8


def test_classificar_avulsas_escolhe_proxima_e_desempata_por_id() -> None:
    agora = datetime(2026, 12, 6, 15, 0, tzinfo=UTC)
    missoes = [
        _MissaoFalsa(
            20, MissionType.AVULSA, MissionState.PENDENTE, agora + timedelta(hours=2)
        ),
        _MissaoFalsa(
            10, MissionType.AVULSA, MissionState.PENDENTE, agora + timedelta(hours=2)
        ),
        _MissaoFalsa(
            15, MissionType.AVULSA, MissionState.PENDENTE, agora + timedelta(hours=10)
        ),
    ]

    overdue, upcoming, next_id = classificar_avulsas_para_checkin(missoes, agora)
    assert overdue == 0
    assert upcoming == 3
    assert next_id == 10


def test_classificar_avulsas_vazia_e_avulsa_sem_prazo() -> None:
    agora = datetime(2026, 12, 6, 15, 0, tzinfo=UTC)
    assert classificar_avulsas_para_checkin([], agora) == (0, 0, None)

    with pytest.raises(ValueError, match="sem prazo"):
        classificar_avulsas_para_checkin(
            [_MissaoFalsa(99, MissionType.AVULSA, MissionState.PENDENTE, None)],
            agora,
        )


def test_precedencia_exata_de_status_e_janela_silenciosa_cruzando_meia_noite() -> None:
    noite_sp = datetime(2026, 12, 6, 23, 30, tzinfo=FUSO_PREFERENCIAS)

    # 1. reminders_paused tem precedencia maxima sobre quiet_hours e dismissed_today
    pausado = avaliar_checkin(
        preferencias=_prefs(
            intensity=CoachingIntensity.FIRM,
            reminders_paused=True,
            quiet_start_hour=22,
            quiet_end_hour=7,
        ),
        dismissed_today=True,
        pending_daily=True,
        overdue_missions_count=2,
        upcoming_missions_count=1,
        due_flashcards_count=3,
        next_mission_id=42,
        agora=noite_sp,
    )
    assert pausado.status is CheckInStatus.SUPPRESSED_PAUSED
    assert pausado.intensity is CoachingIntensity.FIRM
    assert pausado.reason_codes == ()
    assert pausado.suggested_action is None

    # 2. quiet_hours (22..7 cruzando meia-noite) vence dismissed_today e pendencias
    silencio = avaliar_checkin(
        preferencias=_prefs(quiet_start_hour=22, quiet_end_hour=7),
        dismissed_today=True,
        pending_daily=True,
        overdue_missions_count=1,
        upcoming_missions_count=0,
        due_flashcards_count=0,
        next_mission_id=7,
        agora=datetime(2026, 12, 7, 0, 1, tzinfo=FUSO_PREFERENCIAS),
    )
    assert silencio.status is CheckInStatus.SUPPRESSED_QUIET_HOURS
    assert silencio.reason_codes == ()
    assert silencio.suggested_action is None

    # 3. dismissed_today vence pendencias ativas fora da janela silenciosa
    dispensado = avaliar_checkin(
        preferencias=_prefs(quiet_start_hour=22, quiet_end_hour=7),
        dismissed_today=True,
        pending_daily=True,
        overdue_missions_count=0,
        upcoming_missions_count=0,
        due_flashcards_count=2,
        next_mission_id=None,
        agora=datetime(2026, 12, 7, 7, 0, tzinfo=FUSO_PREFERENCIAS),
    )
    assert dispensado.status is CheckInStatus.DISMISSED_TODAY
    assert dispensado.reason_codes == ()
    assert dispensado.suggested_action is None

    # 4. Tudo zerado vira clear
    limpo = avaliar_checkin(
        preferencias=_prefs(intensity=CoachingIntensity.GENTLE),
        dismissed_today=False,
        pending_daily=False,
        overdue_missions_count=0,
        upcoming_missions_count=0,
        due_flashcards_count=0,
        next_mission_id=None,
        agora=datetime(2026, 12, 7, 10, 0, tzinfo=FUSO_PREFERENCIAS),
    )
    assert limpo.status is CheckInStatus.CLEAR
    assert limpo.intensity is CoachingIntensity.GENTLE
    assert limpo.reason_codes == ()
    assert limpo.suggested_action is None


def test_active_ordena_motivos_por_prioridade_e_define_acao_sugerida() -> None:
    agora = datetime(2026, 12, 6, 14, 0, tzinfo=FUSO_PREFERENCIAS)

    todos = avaliar_checkin(
        preferencias=_prefs(intensity=CoachingIntensity.FIRM),
        dismissed_today=False,
        pending_daily=True,
        overdue_missions_count=1,
        upcoming_missions_count=2,
        due_flashcards_count=4,
        next_mission_id=5,
        agora=agora,
    )
    assert todos.status is CheckInStatus.ACTIVE
    assert todos.reason_codes == (
        CheckInReason.OVERDUE_MISSIONS,
        CheckInReason.PENDING_DAILY,
        CheckInReason.UPCOMING_MISSIONS,
        CheckInReason.DUE_FLASHCARDS,
    )
    assert todos.suggested_action is CheckInAction.RESUME_MISSION

    so_diaria = avaliar_checkin(
        preferencias=_prefs(),
        dismissed_today=False,
        pending_daily=True,
        overdue_missions_count=0,
        upcoming_missions_count=1,
        due_flashcards_count=3,
        next_mission_id=9,
        agora=agora,
    )
    assert so_diaria.reason_codes == (
        CheckInReason.PENDING_DAILY,
        CheckInReason.UPCOMING_MISSIONS,
        CheckInReason.DUE_FLASHCARDS,
    )
    assert so_diaria.suggested_action is CheckInAction.START_DAILY

    so_proxima = avaliar_checkin(
        preferencias=_prefs(),
        dismissed_today=False,
        pending_daily=False,
        overdue_missions_count=0,
        upcoming_missions_count=1,
        due_flashcards_count=2,
        next_mission_id=9,
        agora=agora,
    )
    assert so_proxima.reason_codes == (
        CheckInReason.UPCOMING_MISSIONS,
        CheckInReason.DUE_FLASHCARDS,
    )
    assert so_proxima.suggested_action is CheckInAction.RESUME_MISSION

    so_flashcards = avaliar_checkin(
        preferencias=_prefs(),
        dismissed_today=False,
        pending_daily=False,
        overdue_missions_count=0,
        upcoming_missions_count=0,
        due_flashcards_count=5,
        next_mission_id=None,
        agora=agora,
    )
    assert so_flashcards.reason_codes == (CheckInReason.DUE_FLASHCARDS,)
    assert so_flashcards.suggested_action is CheckInAction.REVIEW_FLASHCARDS

    sem_flashcards = avaliar_checkin(
        preferencias=_prefs(),
        dismissed_today=False,
        pending_daily=True,
        overdue_missions_count=0,
        upcoming_missions_count=0,
        due_flashcards_count=0,
        next_mission_id=None,
        agora=agora,
    )
    assert sem_flashcards.reason_codes == (CheckInReason.PENDING_DAILY,)
    assert sem_flashcards.suggested_action is CheckInAction.START_DAILY


@pytest.mark.parametrize(
    ("overdue", "upcoming", "flashcards"),
    [
        (-1, 0, 0),
        (0, -1, 0),
        (0, 0, -1),
    ],
)
def test_avaliar_checkin_rejeita_contadores_negativos(
    overdue: int, upcoming: int, flashcards: int
) -> None:
    with pytest.raises(ValueError, match="negativos"):
        avaliar_checkin(
            preferencias=_prefs(),
            dismissed_today=False,
            pending_daily=False,
            overdue_missions_count=overdue,
            upcoming_missions_count=upcoming,
            due_flashcards_count=flashcards,
            next_mission_id=None,
            agora=datetime(2026, 12, 6, 12, 0, tzinfo=UTC),
        )
