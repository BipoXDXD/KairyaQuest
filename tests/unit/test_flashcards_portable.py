"""Testes unitarios do codec portavel JSON/CSV/TSV e protecao anti-injection."""

from __future__ import annotations

import csv
import io
import json
from datetime import UTC, datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any

import pytest

from kairyaquest.modules.flashcards.portable import (
    MAX_IMPORT_PAYLOAD_BYTES,
    PortableImportError,
    neutralize_formula_cell,
    parse_import_payload,
    serialize_deck_delimited,
    serialize_deck_json,
)

NOW = datetime(2026, 12, 6, 15, 30, tzinfo=UTC)


def _card(
    question: str = "O que e pilha?",
    answer: str = "LIFO",
    subject: str = "ED",
) -> SimpleNamespace:
    return SimpleNamespace(
        question=question,
        answer=answer,
        subject=subject,
        user_id=99,
        account_id="acct-secret",
        step=3,
        due_at=NOW,
        review_version=5,
    )


def _json_payload(**overrides: Any) -> str:
    base: dict[str, Any] = {
        "schema_version": 1,
        "title": "T",
        "cards": [{"question": "Q", "answer": "A", "subject": "S"}],
    }
    base.update(overrides)
    return json.dumps(base)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("=1+1", "'=1+1"),
        ("+cmd|' /C calc'!A0", "'+cmd|' /C calc'!A0"),
        ("-2+3", "'-2+3"),
        ("@SUM(1,2)", "'@SUM(1,2)"),
        ("\t=1+1", "'\t=1+1"),
        ("\r=1+1", "'\r=1+1"),
        ("  =1+1", "'  =1+1"),
        ("\n\t +2", "'\n\t +2"),
        ("   \n\r@evil", "'   \n\r@evil"),
        ("\ufeff=1+1", "'\ufeff=1+1"),
        (" \ufeff +2+3", "' \ufeff +2+3"),
        ("\x0b@SUM(A1)", "'\x0b@SUM(A1)"),
        ("\ufeff\t", "'\ufeff\t"),
        ("Texto normal", "Texto normal"),
        ("   ", "   "),
        ("", ""),
    ],
)
def test_neutraliza_formula_injection(raw: str, expected: str) -> None:
    assert neutralize_formula_cell(raw) == expected


def test_serialize_deck_json_v1_sem_dados_privados_nem_sm2() -> None:
    brt = timezone(timedelta(hours=-3))
    local_time = datetime(2026, 12, 6, 12, 30, tzinfo=brt)
    raw = serialize_deck_json("Algoritmos", [_card()], local_time)
    parsed = json.loads(raw)
    assert parsed == {
        "schema_version": 1,
        "exported_at": "2026-12-06T15:30:00Z",
        "title": "Algoritmos",
        "cards": [{"question": "O que e pilha?", "answer": "LIFO", "subject": "ED"}],
    }
    assert "user_id" not in raw
    assert "account_id" not in raw
    assert "review_version" not in raw
    assert "due_at" not in raw


def test_serialize_deck_json_recusa_instante_sem_fuso() -> None:
    with pytest.raises(ValueError, match="fuso"):
        serialize_deck_json("Algoritmos", [_card()], datetime(2026, 12, 6, 12, 30))


def test_serialize_deck_delimited_csv_e_tsv_neutralizam_formulas() -> None:
    cards = [
        _card(question='=HYPERLINK("http://x")', answer=" +42", subject="\t@cmd"),
        _card(question="Com, virgula\ne quebra", answer="Tab\taqui", subject="Geral"),
    ]
    csv_text = serialize_deck_delimited(cards, ",")
    csv_rows = list(csv.reader(io.StringIO(csv_text, newline=""), delimiter=","))
    assert csv_rows == [
        ["question", "answer", "subject"],
        ['\'=HYPERLINK("http://x")', "' +42", "'\t@cmd"],
        ["Com, virgula\ne quebra", "Tab\taqui", "Geral"],
    ]

    tsv_text = serialize_deck_delimited(cards, "\t")
    tsv_rows = list(csv.reader(io.StringIO(tsv_text, newline=""), delimiter="\t"))
    assert tsv_rows == [
        ["question", "answer", "subject"],
        ['\'=HYPERLINK("http://x")', "' +42", "'\t@cmd"],
        ["Com, virgula\ne quebra", "Tab\taqui", "Geral"],
    ]


def test_serialize_deck_delimited_recusa_delimitador_invalido() -> None:
    with pytest.raises(ValueError, match="delimitador"):
        serialize_deck_delimited([_card()], ";")  # type: ignore[arg-type]


def test_parse_json_ida_e_volta_e_override_titulo() -> None:
    exported = serialize_deck_json("Original", [_card()], NOW)
    parsed = parse_import_payload("json", exported)
    assert parsed.title == "Original"
    assert len(parsed.cards) == 1
    assert parsed.cards[0].question == "O que e pilha?"

    overridden = parse_import_payload("json", exported, title="Renomeado")
    assert overridden.title == "Renomeado"

    without_json_title = json.dumps(
        {
            "schema_version": 1,
            "cards": [{"question": "Q", "answer": "A", "subject": "S"}],
        }
    )
    with_override = parse_import_payload("json", without_json_title, title="Fornecido")
    assert with_override.title == "Fornecido"


@pytest.mark.parametrize(
    "bad_payload",
    [
        "{not-json",
        "[]",
        _json_payload(schema_version=2),
        _json_payload(schema_version=True),
        _json_payload(cards=[]),
        _json_payload(cards=[{"question": "Q", "answer": "A", "subject": "S"}] * 101),
        _json_payload(user_id=1),
        _json_payload(
            cards=[{"question": "Q", "answer": "A", "subject": "S", "step": 1}]
        ),
        _json_payload(cards=[{"question": "", "answer": "A", "subject": "S"}]),
        json.dumps(
            {
                "schema_version": 1,
                "cards": [{"question": "Q", "answer": "A", "subject": "S"}],
            }
        ),
    ],
)
def test_parse_json_invalido_recusado(bad_payload: str) -> None:
    with pytest.raises(PortableImportError):
        parse_import_payload("json", bad_payload)


def test_parse_csv_e_tsv_com_e_sem_cabecalho_e_default_subject() -> None:
    csv_3col = "question,answer,subject\nQ1,A1,S1\n\nQ2,A2,S2\n"
    parsed_csv = parse_import_payload("csv", csv_3col, title="CSV 3")
    assert parsed_csv.title == "CSV 3"
    assert [(c.question, c.answer, c.subject) for c in parsed_csv.cards] == [
        ("Q1", "A1", "S1"),
        ("Q2", "A2", "S2"),
    ]

    tsv_2col_no_header = "Q1\tA1\nQ2\tA2\n"
    parsed_tsv = parse_import_payload(
        "tsv", tsv_2col_no_header, title="TSV 2", default_subject="Matematica"
    )
    assert [(c.question, c.answer, c.subject) for c in parsed_tsv.cards] == [
        ("Q1", "A1", "Matematica"),
        ("Q2", "A2", "Matematica"),
    ]

    csv_2col_header = "\ufeffquestion,answer\nQ1,A1\n"
    parsed_2h = parse_import_payload(
        "csv", csv_2col_header, title="CSV 2", default_subject="Fisica"
    )
    assert parsed_2h.cards[0].subject == "Fisica"


@pytest.mark.parametrize(
    ("fmt", "payload", "title", "default_subject"),
    [
        ("xml", "x", "T", None),
        ("csv", "Q,A,S\x00", "T", None),
        ("csv", "   \n  ", "T", None),
        ("csv", "a" * (MAX_IMPORT_PAYLOAD_BYTES + 1), "T", None),
        ("csv", "á" * 150_000, "T", None),
        ("csv", "Q,A,S", None, None),
        ("csv", "Q,A,S", "", None),
        ("csv", "Q,A", "T", ""),
        ("csv", "Q,A", "T", None),
        ("csv", '"unclosed', "T", None),
        ("csv", "question,answer,subject\n", "T", None),
        ("csv", "\n".join(f"Q{i},A{i},S" for i in range(101)), "T", None),
        ("csv", "so-uma-coluna", "T", None),
        ("csv", "a,b,c,d", "T", None),
        ("csv", ",A,S", "T", None),
        ("tsv", f"{'q' * 501}\tA\tS", "T", None),
        ("tsv", f"Q\t{'a' * 4001}\tS", "T", None),
        ("tsv", f"Q\tA\t{'s' * 121}", "T", None),
    ],
)
def test_parse_import_recusa_limites_e_malformacoes(
    fmt: Any,
    payload: str,
    title: str | None,
    default_subject: str | None,
) -> None:
    with pytest.raises(PortableImportError):
        parse_import_payload(fmt, payload, title=title, default_subject=default_subject)
