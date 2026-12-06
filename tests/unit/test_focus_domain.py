"""Regras puras de sessoes de foco por missao, sem banco nem relogio."""

from datetime import UTC, datetime, timedelta, timezone

import pytest

from kairyaquest.modules.missions.domain import (
    FocusSegment,
    FocusState,
    FocusSummary,
    MissionState,
    TipoDeOperacao,
    resumo_de_foco,
)

SAO_PAULO = timezone(timedelta(hours=-3))
T0 = datetime(2026, 12, 6, 10, 0, tzinfo=UTC)


def test_tipos_de_operacao_incluem_foco() -> None:
    assert [t.value for t in TipoDeOperacao] == [
        "complete",
        "start",
        "reschedule",
        "focus_pause",
        "focus_resume",
    ]


def test_missao_pendente_sem_segmentos_fica_idle() -> None:
    resumo = resumo_de_foco(MissionState.PENDENTE, [])
    assert resumo == FocusSummary(
        state=FocusState.IDLE,
        accumulated_seconds=0,
        active_started_at=None,
    )


def test_missao_pendente_com_segmento_recusa() -> None:
    with pytest.raises(ValueError, match="pendente"):
        resumo_de_foco(
            MissionState.PENDENTE,
            [FocusSegment(started_at=T0, ended_at=None)],
        )


def test_missao_em_andamento_com_segmento_aberto_fica_running_em_utc() -> None:
    inicio_sp = T0.astimezone(SAO_PAULO)
    resumo = resumo_de_foco(
        MissionState.EM_ANDAMENTO,
        [
            FocusSegment(
                started_at=T0 - timedelta(minutes=10),
                ended_at=T0 - timedelta(minutes=5),
            ),
            FocusSegment(started_at=inicio_sp, ended_at=None),
        ],
    )
    assert resumo.state is FocusState.RUNNING
    assert resumo.accumulated_seconds == 300
    assert resumo.active_started_at == T0
    assert resumo.active_started_at is not None
    assert resumo.active_started_at.tzinfo is UTC


@pytest.mark.parametrize(
    ("segmentos", "esperado"),
    [
        ([], 0),
        (
            [
                FocusSegment(
                    started_at=T0,
                    ended_at=T0 + timedelta(seconds=12, milliseconds=700),
                ),
                FocusSegment(
                    started_at=T0 + timedelta(seconds=20),
                    ended_at=T0 + timedelta(seconds=25, milliseconds=600),
                ),
            ],
            18,
        ),
    ],
    ids=["sem-segmentos-legado", "soma-truncada-em-segundos"],
)
def test_missao_em_andamento_sem_aberto_fica_paused(
    segmentos: list[FocusSegment], esperado: int
) -> None:
    resumo = resumo_de_foco(MissionState.EM_ANDAMENTO, segmentos)
    assert resumo == FocusSummary(
        state=FocusState.PAUSED,
        accumulated_seconds=esperado,
        active_started_at=None,
    )


def test_missao_concluida_fica_completed_com_acumulado() -> None:
    resumo = resumo_de_foco(
        MissionState.CONCLUIDA,
        [
            FocusSegment(started_at=T0, ended_at=T0 + timedelta(minutes=2)),
            FocusSegment(
                started_at=T0 + timedelta(minutes=5),
                ended_at=T0 + timedelta(minutes=6, seconds=30),
            ),
        ],
    )
    assert resumo == FocusSummary(
        state=FocusState.COMPLETED,
        accumulated_seconds=210,
        active_started_at=None,
    )


def test_missao_concluida_com_segmento_aberto_recusa() -> None:
    with pytest.raises(ValueError, match="concluida"):
        resumo_de_foco(
            MissionState.CONCLUIDA,
            [FocusSegment(started_at=T0, ended_at=None)],
        )


def test_recusa_mais_de_um_segmento_aberto() -> None:
    with pytest.raises(ValueError, match="mais de um segmento"):
        resumo_de_foco(
            MissionState.EM_ANDAMENTO,
            [
                FocusSegment(started_at=T0, ended_at=None),
                FocusSegment(started_at=T0 + timedelta(seconds=10), ended_at=None),
            ],
        )


def test_recusa_segmento_com_termino_anterior_ao_inicio() -> None:
    with pytest.raises(ValueError, match="anterior"):
        resumo_de_foco(
            MissionState.EM_ANDAMENTO,
            [FocusSegment(started_at=T0, ended_at=T0 - timedelta(seconds=1))],
        )


def test_recusa_segmentos_sobrepostos() -> None:
    with pytest.raises(ValueError, match="sobrepostos"):
        resumo_de_foco(
            MissionState.EM_ANDAMENTO,
            [
                FocusSegment(started_at=T0, ended_at=T0 + timedelta(seconds=30)),
                FocusSegment(
                    started_at=T0 + timedelta(seconds=20),
                    ended_at=T0 + timedelta(seconds=40),
                ),
            ],
        )


def test_recusa_segmento_aberto_anterior_a_fechado() -> None:
    with pytest.raises(ValueError, match="sobrepostos"):
        resumo_de_foco(
            MissionState.EM_ANDAMENTO,
            [
                FocusSegment(started_at=T0, ended_at=T0 + timedelta(seconds=30)),
                FocusSegment(started_at=T0 + timedelta(seconds=10), ended_at=None),
            ],
        )


def test_recusa_segmento_fechado_iniciado_apos_segmento_aberto() -> None:
    with pytest.raises(ValueError, match="sobrepostos"):
        resumo_de_foco(
            MissionState.EM_ANDAMENTO,
            [
                FocusSegment(started_at=T0, ended_at=None),
                FocusSegment(
                    started_at=T0 + timedelta(seconds=10),
                    ended_at=T0 + timedelta(seconds=20),
                ),
            ],
        )
