"""Contratos recusam dados impossiveis antes da primeira escrita."""

from base64 import urlsafe_b64encode
from typing import Any

import pytest
from pydantic import ValidationError

from kairyaquest.modules.flashcards.schemas import (
    CardInput,
    CardPatch,
    CardsCreate,
    DeckCreate,
    DeckListQuery,
    ReviewEvent,
    ReviewSync,
    SuggestionCreate,
    decode_deck_cursor,
    encode_deck_cursor,
)

OPERACAO = "3f2a8c1e-5b7d-4e9a-8c6f-1d2e3f4a5b6c"
CARTAO = {"question": "O que retorna?", "answer": "2 < 3", "subject": "Lógica"}
EVENTO: dict[str, Any] = {
    "operation_id": OPERACAO,
    "card_id": 1,
    "expected_content_version": 1,
    "expected_review_version": 0,
    "result": "remembered",
    "reviewed_at": "2026-12-04T09:00:00-03:00",
}


@pytest.mark.parametrize(
    ("campo", "teto"), [("question", 500), ("answer", 4000), ("subject", 120)]
)
def test_texto_no_teto_preserva_unicode_e_espacos(campo: str, teto: int) -> None:
    texto = " " + "漢" * (teto - 2) + " "
    assert getattr(CardInput.model_validate(CARTAO | {campo: texto}), campo) == texto


@pytest.mark.parametrize(
    ("campo", "teto"), [("question", 500), ("answer", 4000), ("subject", 120)]
)
@pytest.mark.parametrize("invalido", ["", "nul", "longo"])
def test_texto_invalido_recusado(campo: str, teto: int, invalido: str) -> None:
    texto = (
        "a\x00b"
        if invalido == "nul"
        else "x" * (teto + 1)
        if invalido == "longo"
        else ""
    )
    with pytest.raises(ValidationError) as erro:
        CardInput.model_validate(CARTAO | {campo: texto})
    assert erro.value.errors()[0]["loc"] == (campo,)


def test_html_e_texto_simples_sem_sanitizar_material() -> None:
    texto = "<script>isto é material, não execução</script>"
    assert CardInput.model_validate(CARTAO | {"answer": texto}).answer == texto


def test_identidade_extra_recusada() -> None:
    with pytest.raises(ValidationError, match="extra_forbidden"):
        DeckCreate.model_validate(
            {"operation_id": OPERACAO, "title": "Lógica", "user_id": 1}
        )


@pytest.mark.parametrize("identificador", [0, -1, True, "1", 2**31])
def test_id_de_missao_deve_caber_na_coluna(identificador: Any) -> None:
    with pytest.raises(ValidationError):
        DeckCreate.model_validate(
            {"operation_id": OPERACAO, "title": "Lógica", "mission_id": identificador}
        )


@pytest.mark.parametrize("titulo", ["", "x" * 121, "a\x00b"])
def test_recusa_titulo_invalido(titulo: str) -> None:
    with pytest.raises(ValidationError):
        DeckCreate(operation_id=OPERACAO, title=titulo)


@pytest.mark.parametrize("quantidade", [0, 101])
def test_lote_de_cartoes_limitado(quantidade: int) -> None:
    with pytest.raises(ValidationError):
        CardsCreate.model_validate(
            {"operation_id": OPERACAO, "cards": [CARTAO] * quantidade}
        )


def test_lote_no_teto_e_missao_opcional() -> None:
    assert (
        len(
            CardsCreate.model_validate(
                {"operation_id": OPERACAO, "cards": [CARTAO] * 100}
            ).cards
        )
        == 100
    )
    assert DeckCreate(operation_id=OPERACAO, title="Lógica").mission_id is None


@pytest.mark.parametrize("versao", [0, -1, True])
def test_patch_exige_versao_real(versao: int) -> None:
    with pytest.raises(ValidationError):
        CardPatch.model_validate(CARTAO | {"expected_content_version": versao})


def test_evento_normaliza_instante_para_utc() -> None:
    evento = ReviewEvent.model_validate(EVENTO)
    assert evento.model_dump(mode="json")["reviewed_at"] == "2026-12-04T12:00:00Z"


@pytest.mark.parametrize(
    "instante", ["2026-12-04T12:00:00", "9999-12-31T23:59:59-03:00"]
)
def test_evento_recusa_instante_sem_fuso_ou_irrepresentavel(instante: str) -> None:
    with pytest.raises(ValidationError):
        ReviewEvent.model_validate(EVENTO | {"reviewed_at": instante})


def test_sync_recusa_operacao_repetida_antes_de_escrever() -> None:
    with pytest.raises(ValidationError, match="operation_id"):
        ReviewSync.model_validate({"events": [EVENTO, EVENTO]})


@pytest.mark.parametrize("quantidade", [0, 101])
def test_sync_limita_lote(quantidade: int) -> None:
    with pytest.raises(ValidationError):
        ReviewSync.model_validate({"events": [EVENTO] * quantidade})


def test_sync_aceita_evento_valido() -> None:
    assert ReviewSync.model_validate({"events": [EVENTO]}).events[0].card_id == 1


@pytest.mark.parametrize("quantidade", [0, 11, True])
def test_sugestao_limita_quantidade(quantidade: int) -> None:
    with pytest.raises(ValidationError):
        SuggestionCreate(
            operation_id=OPERACAO,
            subject="Lógica",
            source_text="Fonte",
            count=quantidade,
        )


@pytest.mark.parametrize("fonte", ["", "x" * 4001, "a\x00b"])
def test_sugestao_recusa_fonte_invalida(fonte: str) -> None:
    with pytest.raises(ValidationError):
        SuggestionCreate(
            operation_id=OPERACAO, subject="Lógica", source_text=fonte, count=1
        )


def test_cursor_de_baralho_ida_e_volta_e_nulo() -> None:
    cursor = encode_deck_cursor(42)
    assert decode_deck_cursor(cursor) == 42
    query = DeckListQuery(cursor=cursor)
    assert query.after_id() == 42
    assert DeckListQuery(cursor=None).after_id() is None


@pytest.mark.parametrize(
    "cursor",
    [
        "",
        "áéíó",
        "!!!",
        urlsafe_b64encode(b"[]").decode("ascii"),
        urlsafe_b64encode(b'{"id":1}').decode("ascii"),
        urlsafe_b64encode(b'{"v":2,"id":1}').decode("ascii"),
        urlsafe_b64encode(b'{"v":1,"id":true}').decode("ascii"),
        urlsafe_b64encode(b'{"v":1,"id":0}').decode("ascii"),
    ],
)
def test_cursor_invalido_recusado(cursor: str) -> None:
    with pytest.raises(ValidationError):
        DeckListQuery(cursor=cursor)
