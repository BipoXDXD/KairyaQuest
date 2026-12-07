"""Regras puras de analytics de estudo: split de foco na meia-noite BRT,
intensidade e ordenacao de retencao por baralho."""

from datetime import UTC, date, datetime, timedelta

import pytest

from kairyaquest.modules.missions.cycle_domain import FUSO_DO_CICLO
from kairyaquest.modules.missions.domain import FocusSegment
from kairyaquest.modules.progression.analytics import (
    RetencaoDeBaralho,
    nivel_de_intensidade,
    ordenar_retencao_de_baralhos,
    repartir_foco_por_dia,
)

# 2026-12-06 18:00 UTC = 2026-12-06 15:00 BRT
AGORA = datetime(2026, 12, 6, 18, 0, tzinfo=UTC)


def test_repartir_foco_lista_vazia() -> None:
    assert repartir_foco_por_dia([], AGORA) == {}


def test_repartir_foco_rejeita_agora_sem_fuso() -> None:
    with pytest.raises(ValueError, match="fuso"):
        repartir_foco_por_dia([], datetime(2026, 12, 6, 18, 0))


def test_repartir_foco_rejeita_janela_invertida() -> None:
    with pytest.raises(ValueError, match="janela"):
        repartir_foco_por_dia(
            [],
            AGORA,
            primeiro_dia=date(2026, 12, 6),
            ultimo_dia=date(2026, 12, 5),
        )


def test_repartir_foco_cruzando_meia_noite_brt_sem_perder_nem_duplicar() -> None:
    # 2026-12-05 23:45:00 BRT -> 2026-12-06 00:30:00 BRT (total: 2700s)
    inicio = datetime(2026, 12, 5, 23, 45, 0, tzinfo=FUSO_DO_CICLO)
    fim = datetime(2026, 12, 6, 0, 30, 0, tzinfo=FUSO_DO_CICLO)
    seg = FocusSegment(started_at=inicio.astimezone(UTC), ended_at=fim.astimezone(UTC))

    resultado = repartir_foco_por_dia([seg], AGORA)

    assert resultado == {
        date(2026, 12, 5): 900,
        date(2026, 12, 6): 1800,
    }
    assert sum(resultado.values()) == 2700


def test_repartir_foco_segmento_aberto_cruzando_varios_dias_e_recorte_janela() -> None:
    # Comeca em 2026-12-04 22:00 BRT e segue aberto ate agora (2026-12-06 15:00 BRT)
    inicio = datetime(2026, 12, 4, 22, 0, 0, tzinfo=FUSO_DO_CICLO)
    seg = FocusSegment(started_at=inicio, ended_at=None)

    completo = repartir_foco_por_dia([seg], AGORA)
    assert completo == {
        date(2026, 12, 4): 2 * 3600,
        date(2026, 12, 5): 24 * 3600,
        date(2026, 12, 6): 15 * 3600,
    }

    recortado = repartir_foco_por_dia(
        [seg],
        AGORA,
        primeiro_dia=date(2026, 12, 5),
        ultimo_dia=date(2026, 12, 6),
    )
    assert recortado == {
        date(2026, 12, 5): 24 * 3600,
        date(2026, 12, 6): 15 * 3600,
    }


def test_repartir_foco_ignora_segmento_futuro_ou_zero_e_soma_subsegundos() -> None:
    segmentos = [
        # No futuro: ignorado
        FocusSegment(
            started_at=AGORA + timedelta(minutes=1),
            ended_at=AGORA + timedelta(minutes=10),
        ),
        # Termina exatamente na meia-noite -> nao toca dia 6
        FocusSegment(
            started_at=datetime(2026, 12, 5, 23, 59, 0, tzinfo=FUSO_DO_CICLO),
            ended_at=datetime(2026, 12, 6, 0, 0, 0, tzinfo=FUSO_DO_CICLO),
        ),
        # Dois sub-segundos no mesmo dia somam 1s
        FocusSegment(
            started_at=AGORA - timedelta(seconds=10, milliseconds=600),
            ended_at=AGORA - timedelta(seconds=10),
        ),
        FocusSegment(
            started_at=AGORA - timedelta(seconds=5, milliseconds=600),
            ended_at=AGORA - timedelta(seconds=5),
        ),
        # Sub-segundo isolado no dia 3 -> 0s inteiros, omitido do dicionario
        FocusSegment(
            started_at=datetime(2026, 12, 3, 12, 0, 0, tzinfo=FUSO_DO_CICLO),
            ended_at=datetime(2026, 12, 3, 12, 0, 0, 400_000, tzinfo=FUSO_DO_CICLO),
        ),
    ]

    assert repartir_foco_por_dia(segmentos, AGORA) == {
        date(2026, 12, 5): 60,
        date(2026, 12, 6): 1,
    }


@pytest.mark.parametrize(
    ("focus_seconds", "missions_completed", "flashcards_reviewed", "esperado"),
    [
        (0, 0, 0, 0),
        (1, 0, 0, 1),
        (0, 0, 1, 1),
        (899, 0, 0, 1),
        (900, 0, 0, 2),
        (0, 1, 0, 2),
        (0, 0, 15, 2),
        (900, 1, 0, 3),
        (0, 2, 0, 3),
        (4200, 0, 0, 4),
        (1800, 2, 0, 4),
        (0, 4, 0, 4),
    ],
)
def test_nivel_de_intensidade_deterministico(
    focus_seconds: int,
    missions_completed: int,
    flashcards_reviewed: int,
    esperado: int,
) -> None:
    assert (
        nivel_de_intensidade(
            focus_seconds=focus_seconds,
            missions_completed=missions_completed,
            flashcards_reviewed=flashcards_reviewed,
        )
        == esperado
    )


@pytest.mark.parametrize(
    ("kwargs"),
    [
        {"focus_seconds": -1, "missions_completed": 0, "flashcards_reviewed": 0},
        {"focus_seconds": 0, "missions_completed": -1, "flashcards_reviewed": 0},
        {"focus_seconds": 0, "missions_completed": 0, "flashcards_reviewed": -1},
    ],
)
def test_nivel_de_intensidade_recusa_valores_negativos(kwargs: dict[str, int]) -> None:
    with pytest.raises(ValueError, match="negativas"):
        nivel_de_intensidade(**kwargs)


def test_ordenar_retencao_de_baralhos() -> None:
    itens = [
        RetencaoDeBaralho(
            deck_id=10,
            deck_title="Sem revisoes A",
            card_count=5,
            due_count=1,
            reviewed_30d=0,
            retention_rate_30d=None,
        ),
        RetencaoDeBaralho(
            deck_id=4,
            deck_title="Empate retencao menor id",
            card_count=10,
            due_count=3,
            reviewed_30d=4,
            retention_rate_30d=0.5,
        ),
        RetencaoDeBaralho(
            deck_id=9,
            deck_title="Empate retencao mais pendentes",
            card_count=10,
            due_count=5,
            reviewed_30d=2,
            retention_rate_30d=0.5,
        ),
        RetencaoDeBaralho(
            deck_id=2,
            deck_title="Empate retencao mesmo due maior id=2",
            card_count=10,
            due_count=3,
            reviewed_30d=4,
            retention_rate_30d=0.5,
        ),
        RetencaoDeBaralho(
            deck_id=1,
            deck_title="Pior retencao",
            card_count=3,
            due_count=0,
            reviewed_30d=2,
            retention_rate_30d=0.0,
        ),
        RetencaoDeBaralho(
            deck_id=3,
            deck_title="Sem revisoes mais pendentes",
            card_count=5,
            due_count=4,
            reviewed_30d=0,
            retention_rate_30d=None,
        ),
    ]

    ordenados = ordenar_retencao_de_baralhos(itens)
    assert [i.deck_id for i in ordenados] == [1, 9, 2, 4, 3, 10]
