"""Agenda v1: intervalos literais e limites do instante efetivo, sem banco."""

import json
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import pytest

from kairyaquest.core.errors import DomainError
from kairyaquest.modules.flashcards.domain import ReviewResult, schedule_review
from kairyaquest.modules.flashcards.errors import (
    FlashcardConteudoAlteradoError,
    FlashcardNaoEncontradoError,
    FlashcardOperacaoReutilizadaError,
    FlashcardSugestaoIndisponivelError,
)

AGORA = datetime(2026, 12, 4, 12, tzinfo=UTC)


@pytest.mark.parametrize(
    ("etapa", "nova_etapa", "dias"),
    [(0, 1, 1), (1, 2, 3), (2, 3, 7), (3, 4, 14), (4, 5, 30), (5, 5, 30)],
)
def test_lembrei_avanca_e_conserva_teto(etapa: int, nova_etapa: int, dias: int) -> None:
    agenda = schedule_review(
        step=etapa,
        lower_bound=AGORA,
        result=ReviewResult.REMEMBERED,
        declared_at=AGORA,
        received_at=AGORA,
    )
    assert agenda.step == nova_etapa
    assert agenda.effective_at == AGORA
    assert agenda.due_at == AGORA + timedelta(days=dias)


@pytest.mark.parametrize("etapa", range(6))
def test_errei_reinicia_e_retorna_em_dez_minutos(etapa: int) -> None:
    agenda = schedule_review(
        step=etapa,
        lower_bound=AGORA,
        result=ReviewResult.AGAIN,
        declared_at=AGORA,
        received_at=AGORA,
    )
    assert agenda.step == 0
    assert agenda.due_at == datetime(2026, 12, 4, 12, 10, tzinfo=UTC)
    assert agenda.effective_at == AGORA


@pytest.mark.parametrize(
    ("declarado", "efetivo"),
    [
        (datetime(2026, 12, 3, tzinfo=UTC), datetime(2026, 12, 4, 12, tzinfo=UTC)),
        (datetime(2026, 12, 4, 13, tzinfo=UTC), datetime(2026, 12, 4, 13, tzinfo=UTC)),
        (datetime(2026, 12, 8, tzinfo=UTC), datetime(2026, 12, 4, 14, tzinfo=UTC)),
    ],
)
def test_limita_relogio_do_cliente(declarado: datetime, efetivo: datetime) -> None:
    agenda = schedule_review(
        step=0,
        lower_bound=AGORA,
        result=ReviewResult.REMEMBERED,
        declared_at=declarado,
        received_at=datetime(2026, 12, 4, 14, tzinfo=UTC),
    )
    assert agenda.effective_at == efetivo
    assert agenda.due_at == efetivo + timedelta(days=1)


def test_normaliza_offset_para_utc_sem_alterar_instante() -> None:
    local = datetime(2026, 12, 4, 9, tzinfo=timezone(timedelta(hours=-3)))
    agenda = schedule_review(
        step=0,
        lower_bound=local,
        result=ReviewResult.AGAIN,
        declared_at=local,
        received_at=local,
    )
    assert agenda.effective_at.isoformat() == "2026-12-04T12:00:00+00:00"
    assert agenda.due_at.isoformat() == "2026-12-04T12:10:00+00:00"


@pytest.mark.parametrize("etapa", [-1, 6, True])
def test_recusa_etapa_invalida(etapa: int) -> None:
    with pytest.raises(ValueError, match="etapa"):
        schedule_review(
            step=etapa,
            lower_bound=AGORA,
            result=ReviewResult.AGAIN,
            declared_at=AGORA,
            received_at=AGORA,
        )


@pytest.mark.parametrize("campo", ["lower_bound", "declared_at", "received_at"])
def test_recusa_instante_sem_fuso(campo: str) -> None:
    instantes = {"lower_bound": AGORA, "declared_at": AGORA, "received_at": AGORA}
    instantes[campo] = AGORA.replace(tzinfo=None)
    with pytest.raises(ValueError, match="fuso"):
        schedule_review(step=0, result=ReviewResult.AGAIN, **instantes)


def test_recusa_relogio_do_servidor_anterior_ao_historico() -> None:
    with pytest.raises(ValueError, match="recebimento"):
        schedule_review(
            step=0,
            lower_bound=AGORA,
            result=ReviewResult.AGAIN,
            declared_at=AGORA,
            received_at=AGORA - timedelta(seconds=1),
        )


def test_recusa_vencimento_nao_representavel() -> None:
    instante = datetime.max.replace(tzinfo=UTC)
    with pytest.raises(ValueError, match="representavel"):
        schedule_review(
            step=5,
            lower_bound=instante,
            result=ReviewResult.REMEMBERED,
            declared_at=instante,
            received_at=instante,
        )


def test_fixture_compartilhada_da_agenda_v1() -> None:
    """F5 consome o mesmo arquivo para a projecao local em TypeScript."""
    caminho = (
        Path(__file__).resolve().parents[1] / "fixtures/flashcard_schedule_v1.json"
    )
    fixture = json.loads(caminho.read_text())
    for caso in fixture["cases"]:
        agenda = schedule_review(
            step=caso["step"],
            result=ReviewResult(caso["result"]),
            lower_bound=datetime.fromisoformat(fixture["lower_bound"]),
            declared_at=datetime.fromisoformat(caso["declared_at"]),
            received_at=datetime.fromisoformat(fixture["received_at"]),
        )
        assert agenda.step == caso["expected_step"]
        assert agenda.effective_at == datetime.fromisoformat(caso["effective_at"])
        assert agenda.due_at == datetime.fromisoformat(caso["due_at"])


@pytest.mark.parametrize(
    "erro_cls",
    [
        FlashcardNaoEncontradoError,
        FlashcardOperacaoReutilizadaError,
        FlashcardConteudoAlteradoError,
        FlashcardSugestaoIndisponivelError,
    ],
)
def test_erros_de_flashcards_derivam_de_domain_error(
    erro_cls: type[DomainError],
) -> None:
    erro = erro_cls("motivo de dominio")
    assert isinstance(erro, DomainError)
    assert str(erro) == "motivo de dominio"
