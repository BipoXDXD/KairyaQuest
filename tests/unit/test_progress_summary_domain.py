"""Regras puras do resumo de estudo e retencao (B1.2), sem banco."""

from datetime import UTC, datetime, timedelta

import pytest

from kairyaquest.modules.missions.domain import FocusSegment
from kairyaquest.modules.progression.summary import (
    calcular_retencao,
    segundos_focados_na_janela,
)

AGORA = datetime(2026, 12, 6, 18, 0, tzinfo=UTC)


def test_janela_vazia_retorna_zero() -> None:
    assert segundos_focados_na_janela([], AGORA - timedelta(days=7), AGORA) == 0


def test_segmento_ativo_que_cruza_inicio_da_janela_conta_so_a_parte_interna() -> None:
    inicio_7d = AGORA - timedelta(days=7)
    inicio_30d = AGORA - timedelta(days=30)
    # Comecou 8 dias atras e segue aberto ate agora
    seg = FocusSegment(started_at=AGORA - timedelta(days=8), ended_at=None)

    assert segundos_focados_na_janela([seg], inicio_7d, AGORA) == 7 * 86400
    assert segundos_focados_na_janela([seg], inicio_30d, AGORA) == 8 * 86400


def test_segmento_fechado_na_borda_e_fora_da_janela() -> None:
    inicio_7d = AGORA - timedelta(days=7)
    segmentos = [
        # Termina exatamente no inicio da janela -> 0s dentro
        FocusSegment(started_at=inicio_7d - timedelta(seconds=30), ended_at=inicio_7d),
        # Comeca antes e termina 45s depois do inicio da janela -> 45s
        FocusSegment(
            started_at=inicio_7d - timedelta(seconds=15),
            ended_at=inicio_7d + timedelta(seconds=45),
        ),
        # Comeca depois de agora -> ignorado
        FocusSegment(
            started_at=AGORA + timedelta(seconds=10),
            ended_at=AGORA + timedelta(seconds=50),
        ),
    ]
    assert segundos_focados_na_janela(segmentos, inicio_7d, AGORA) == 45


def test_segundos_truncados_em_inteiros() -> None:
    inicio_7d = AGORA - timedelta(days=7)
    segmentos = [
        FocusSegment(
            started_at=AGORA - timedelta(seconds=10, milliseconds=600),
            ended_at=AGORA - timedelta(seconds=10),
        ),
        FocusSegment(
            started_at=AGORA - timedelta(seconds=5, milliseconds=600),
            ended_at=AGORA - timedelta(seconds=5),
        ),
    ]
    assert segundos_focados_na_janela(segmentos, inicio_7d, AGORA) == 1


def test_janela_invertida_recusa() -> None:
    with pytest.raises(ValueError, match="janela"):
        segundos_focados_na_janela([], AGORA + timedelta(seconds=1), AGORA)


@pytest.mark.parametrize(
    ("acertos", "total", "esperado"),
    [
        (0, 0, None),
        (0, 4, 0.0),
        (3, 4, 0.75),
        (5, 5, 1.0),
    ],
)
def test_calcular_retencao(acertos: int, total: int, esperado: float | None) -> None:
    assert calcular_retencao(acertos, total) == esperado
