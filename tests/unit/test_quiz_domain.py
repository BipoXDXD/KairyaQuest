"""O fim do tempo do simulado, com a tolerancia de rede."""

from datetime import UTC, datetime, timedelta

import pytest

from kairyaquest.modules.quizzes.domain import QuizState, effective_state

PRAZO = datetime(2026, 12, 12, 14, tzinfo=UTC)


@pytest.mark.parametrize(
    ("depois_do_prazo", "esperado"),
    [
        (timedelta(seconds=-1), QuizState.ANSWERING),
        (timedelta(seconds=9), QuizState.ANSWERING),
        (timedelta(seconds=10), QuizState.GRADING),
    ],
)
def test_estado_efetivo(depois_do_prazo: timedelta, esperado: QuizState) -> None:
    agora = PRAZO + depois_do_prazo
    assert effective_state(QuizState.ANSWERING, PRAZO, agora) is esperado


def test_sem_tempo_continua_respondendo() -> None:
    agora = PRAZO + timedelta(days=6)
    assert effective_state(QuizState.ANSWERING, None, agora) is QuizState.ANSWERING


@pytest.mark.parametrize(
    "estado", [QuizState.GRADING, QuizState.COMPLETED, QuizState.ABANDONED]
)
def test_os_outros_estados_nao_mudam_com_o_tempo(estado: QuizState) -> None:
    assert effective_state(estado, PRAZO, PRAZO + timedelta(days=1)) is estado
