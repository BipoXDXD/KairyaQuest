"""Regras puras do diario de estudo unificado e cursor opaco, sem banco."""

import base64
import json
from datetime import UTC, datetime, timedelta, timezone
from unittest.mock import MagicMock

import pytest

from kairyaquest.core.errors import CursorInvalidoError
from kairyaquest.modules.progression.journal import (
    _trecho,
    decode_journal_cursor,
    encode_journal_cursor,
    ler_diario_de_estudo,
    validar_janela_diario,
)

AGORA = datetime(2026, 12, 6, 18, 0, tzinfo=UTC)


def _b64(payload: bytes) -> str:
    return base64.urlsafe_b64encode(payload).decode("ascii")


def test_cursor_roundtrip_normaliza_para_utc_e_aceita_sem_padding() -> None:
    brt = timezone(timedelta(hours=-3))
    instante_brt = datetime(2026, 12, 6, 15, 0, 0, tzinfo=brt)

    cursor = encode_journal_cursor(instante_brt, 3, 42)
    decodificado = decode_journal_cursor(cursor)
    assert decodificado.occurred_at == AGORA
    assert decodificado.kind_order == 3
    assert decodificado.source_id == 42

    sem_padding = cursor.rstrip("=")
    decodificado_sem_padding = decode_journal_cursor(sem_padding)
    assert decodificado_sem_padding == decodificado


@pytest.mark.parametrize(
    ("kind_order", "source_id"),
    [
        (0, 1),
        (7, 1),
        (1, 0),
        (1, -4),
    ],
)
def test_encode_cursor_rejeita_argumentos_invalidos(
    kind_order: int, source_id: int
) -> None:
    with pytest.raises(ValueError):
        encode_journal_cursor(AGORA, kind_order, source_id)


@pytest.mark.parametrize(
    "cursor_invalido",
    [
        "",
        "ábc",
        "!!!",
        "a",
        "a+b/c=",
        _b64(b"\xff\xfe"),
        _b64(b"{nao-e-json"),
        _b64(json.dumps({"a": 1}).encode("utf-8")),
        _b64(json.dumps([]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06T18:00:00+00:00", 1]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06T18:00:00+00:00", 1, 2, 3]).encode("utf-8")),
        _b64(json.dumps([123, 1, 1]).encode("utf-8")),
        _b64(json.dumps(["data-invalida", 1, 1]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06T18:00:00", 1, 1]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06", 1, 1]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06T18:00:00+00:00", True, 1]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06T18:00:00+00:00", 0, 1]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06T18:00:00+00:00", 7, 1]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06T18:00:00+00:00", "1", 1]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06T18:00:00+00:00", 1, True]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06T18:00:00+00:00", 1, 0]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06T18:00:00+00:00", 1, -1]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06T18:00:00+00:00", 1, 1.5]).encode("utf-8")),
        _b64(json.dumps(["2026-12-06T18:00:00+00:00", 1, 2**63]).encode("utf-8")),
        _b64(json.dumps(["9999-12-31T23:59:59-03:00", 1, 1]).encode("utf-8")),
        _b64(json.dumps(["0001-01-01T00:00:00+03:00", 1, 1]).encode("utf-8")),
        "a" * 257,
    ],
)
def test_decode_cursor_rejeita_entradas_malformadas(cursor_invalido: str) -> None:
    with pytest.raises(CursorInvalidoError):
        decode_journal_cursor(cursor_invalido)


@pytest.mark.parametrize("days", [7, 30, 90])
def test_validar_janela_aceita_valores_permitidos(days: int) -> None:
    assert validar_janela_diario(days) == days


@pytest.mark.parametrize("days", [0, 1, 14, 15, 60, 180])
def test_validar_janela_recusa_valores_fora_do_contrato(days: int) -> None:
    with pytest.raises(ValueError, match="7, 30 ou 90"):
        validar_janela_diario(days)


def test_trecho_normaliza_espacos_e_trunca_textos_longos() -> None:
    assert _trecho("  Estudar   SQL  ") == "Estudar SQL"
    longo = "a " * 80
    resumido = _trecho(longo, limite=20)
    assert resumido.endswith("…")
    assert len(resumido) <= 20


def test_servico_rejeita_days_e_limit_invalidos() -> None:
    fake_session = MagicMock()
    with pytest.raises(ValueError, match="7, 30 ou 90"):
        ler_diario_de_estudo(
            fake_session,
            1,
            days=14,  # type: ignore[arg-type]
            clock=lambda: AGORA,
        )
    with pytest.raises(ValueError, match="limit"):
        ler_diario_de_estudo(fake_session, 1, limit=0, clock=lambda: AGORA)
    with pytest.raises(ValueError, match="limit"):
        ler_diario_de_estudo(fake_session, 1, limit=51, clock=lambda: AGORA)
