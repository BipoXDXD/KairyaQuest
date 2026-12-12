"""As janelas da semana: funcoes puras do instante, sem banco nem relogio."""

from datetime import UTC, date, datetime

import pytest

from kairyaquest.modules.missions.cycle_domain import FUSO_DO_CICLO
from kairyaquest.modules.progression.weekly import (
    Janela,
    Semana,
    em_percentual,
    janelas_da_semana,
    semana_inicial,
)


def _sp(ano: int, mes: int, dia: int, hora: int = 0, minuto: int = 0) -> datetime:
    return datetime(ano, mes, dia, hora, minuto, tzinfo=FUSO_DO_CICLO)


def test_mesmo_trecho_para_no_mesmo_instante() -> None:
    agora = _sp(2026, 12, 11, 10, 30)  # sexta

    atual, comparada = janelas_da_semana(Semana.CURRENT, agora)

    assert atual == Janela(_sp(2026, 12, 7), agora)
    assert comparada == Janela(_sp(2026, 11, 30), _sp(2026, 12, 4, 10, 30))


def test_semana_passada_compara_duas_semanas_inteiras() -> None:
    passada, comparada = janelas_da_semana(Semana.PREVIOUS, _sp(2026, 12, 11, 10, 30))

    assert passada == Janela(_sp(2026, 11, 30), _sp(2026, 12, 7))
    assert comparada == Janela(_sp(2026, 11, 23), _sp(2026, 11, 30))


def test_domingo_a_noite_e_segunda_a_meia_noite_sao_semanas_diferentes() -> None:
    """O instante vem em UTC, onde os dois ja sao segunda-feira."""
    domingo = datetime(2026, 12, 14, 2, 59, tzinfo=UTC)
    segunda = datetime(2026, 12, 14, 3, 0, tzinfo=UTC)

    assert janelas_da_semana(Semana.CURRENT, domingo)[0].inicio == _sp(2026, 12, 7)
    atual, comparada = janelas_da_semana(Semana.CURRENT, segunda)
    assert atual == Janela(_sp(2026, 12, 14), _sp(2026, 12, 14))
    assert comparada == Janela(_sp(2026, 12, 7), _sp(2026, 12, 7))


def test_virada_de_ano_nao_parte_a_semana() -> None:
    atual, comparada = janelas_da_semana(Semana.CURRENT, _sp(2027, 1, 1, 9))  # sexta

    assert atual == Janela(_sp(2026, 12, 28), _sp(2027, 1, 1, 9))
    assert comparada == Janela(_sp(2026, 12, 21), _sp(2026, 12, 25, 9))


@pytest.mark.parametrize(
    ("dia", "esperada"),
    [
        (date(2026, 12, 7), Semana.PREVIOUS),
        (date(2026, 12, 8), Semana.CURRENT),
        (date(2026, 12, 13), Semana.CURRENT),
    ],
    ids=["segunda", "terca", "domingo"],
)
def test_a_segunda_abre_na_semana_que_acabou(dia: date, esperada: Semana) -> None:
    assert semana_inicial(dia) is esperada


@pytest.mark.parametrize(
    ("taxa", "percentual"),
    [(None, None), (0.0, 0), (1 / 3, 33), (2 / 3, 67), (0.125, 13), (1.0, 100)],
)
def test_o_percentual_arredonda_como_os_outros_paineis(
    taxa: float | None, percentual: int | None
) -> None:
    """Metade sobe, como o `Math.round` do resumo e dos analytics: a mesma taxa
    nao pode aparecer com dois numeros na tela."""
    assert em_percentual(taxa) == percentual
