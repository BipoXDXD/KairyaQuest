"""Codec portavel JSON/CSV/TSV de baralhos com protecao contra formula injection."""

from __future__ import annotations

import csv
import io
import json
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Literal, Protocol

from pydantic import Field, TypeAdapter, ValidationError

from kairyaquest.modules.flashcards.domain import instante_em_utc
from kairyaquest.modules.flashcards.schemas import (
    CardInput,
    FlashcardSchema,
    InstantUTC,
    ShortText,
)

MAX_IMPORT_PAYLOAD_BYTES = 262_144
MAX_IMPORT_CARDS = 100
ImportFormat = Literal["json", "tsv", "csv"]
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
_SHORT_TEXT_ADAPTER: TypeAdapter[str] = TypeAdapter(ShortText)


class PortableImportError(ValueError):
    """Payload de importacao invalido ou fora dos limites do contrato."""


class HasCardFields(Protocol):
    """Subconjunto minimo de um cartao para exportacao sem historico SM-2."""

    question: str
    answer: str
    subject: str


@dataclass(frozen=True)
class ParsedDeckImport:
    """Resultado validado da importacao pronta para persistencia."""

    title: str
    cards: tuple[CardInput, ...]


class _JsonImportPayload(FlashcardSchema):
    schema_version: Annotated[int, Field(strict=True, ge=1, le=1)]
    title: ShortText | None = None
    exported_at: InstantUTC | None = None
    cards: list[CardInput] = Field(min_length=1, max_length=MAX_IMPORT_CARDS)


def neutralize_formula_cell(value: str) -> str:
    """Prefixa `'` em celulas com risco de formula injection em CSV/TSV."""
    stripped = value
    while True:
        if stripped.startswith(_FORMULA_PREFIXES):
            return f"'{value}"
        next_stripped = stripped.lstrip().lstrip("\ufeff")
        if next_stripped == stripped:
            return value
        stripped = next_stripped


def serialize_deck_json(
    title: str,
    cards: Sequence[HasCardFields],
    exported_at: datetime,
) -> str:
    """Serializa baralho em JSON v1 portavel sem dados de conta ou SM-2."""
    exported_iso = instante_em_utc(exported_at).isoformat().replace("+00:00", "Z")
    body = {
        "schema_version": 1,
        "exported_at": exported_iso,
        "title": title,
        "cards": [
            {
                "question": card.question,
                "answer": card.answer,
                "subject": card.subject,
            }
            for card in cards
        ],
    }
    return json.dumps(body, ensure_ascii=False)


def serialize_deck_delimited(
    cards: Sequence[HasCardFields],
    delimiter: Literal[",", "\t"],
) -> str:
    """Serializa cartoes em UTF-8 CSV ou TSV neutralizando formula injection."""
    if delimiter not in {",", "\t"}:
        raise ValueError("delimitador suportado: ',' ou '\\t'")
    buffer = io.StringIO(newline="")
    writer = csv.writer(
        buffer,
        delimiter=delimiter,
        quoting=csv.QUOTE_MINIMAL,
        lineterminator="\n",
    )
    writer.writerow(["question", "answer", "subject"])
    for card in cards:
        writer.writerow(
            [
                neutralize_formula_cell(card.question),
                neutralize_formula_cell(card.answer),
                neutralize_formula_cell(card.subject),
            ]
        )
    return buffer.getvalue()


def _validate_short_text(value: str, field_name: str) -> str:
    try:
        return _SHORT_TEXT_ADAPTER.validate_python(value)
    except ValidationError as erro:
        raise PortableImportError(f"{field_name} invalido") from erro


def _parse_json_import(payload: str, title: str | None) -> ParsedDeckImport:
    try:
        raw = json.loads(payload)
    except json.JSONDecodeError as erro:
        raise PortableImportError("payload JSON malformado") from erro
    try:
        parsed = _JsonImportPayload.model_validate(raw)
    except ValidationError as erro:
        raise PortableImportError("payload JSON invalido") from erro
    resolved_title = title if title is not None else parsed.title
    if resolved_title is None:
        raise PortableImportError("titulo do baralho obrigatorio")
    return ParsedDeckImport(title=resolved_title, cards=tuple(parsed.cards))


def _parse_delimited_import(
    *,
    payload: str,
    delimiter: Literal[",", "\t"],
    title: str | None,
    default_subject: str | None,
) -> ParsedDeckImport:
    if title is None:
        raise PortableImportError("titulo do baralho obrigatorio")
    clean_payload = payload.removeprefix("\ufeff")
    try:
        raw_rows = list(
            csv.reader(
                io.StringIO(clean_payload, newline=""),
                delimiter=delimiter,
                strict=True,
            )
        )
    except csv.Error as erro:
        raise PortableImportError("payload delimitado malformado") from erro
    rows = [row for row in raw_rows if row]
    if rows and [cell.strip().lower() for cell in rows[0]] in (
        ["question", "answer", "subject"],
        ["question", "answer"],
    ):
        rows = rows[1:]
    if not rows or len(rows) > MAX_IMPORT_CARDS:
        raise PortableImportError("quantidade de cartoes deve estar entre 1 e 100")

    cards: list[CardInput] = []
    for row in rows:
        if len(row) == 2:
            if default_subject is None:
                raise PortableImportError(
                    "default_subject obrigatorio para linhas com 2 colunas"
                )
            question, answer, subject = row[0], row[1], default_subject
        elif len(row) == 3:
            question, answer, subject = row
        else:
            raise PortableImportError("linha deve ter 2 ou 3 colunas")
        try:
            cards.append(
                CardInput.model_validate(
                    {"question": question, "answer": answer, "subject": subject}
                )
            )
        except ValidationError as erro:
            raise PortableImportError("cartao invalido no payload") from erro
    return ParsedDeckImport(title=title, cards=tuple(cards))


def parse_import_payload(
    format: ImportFormat,
    payload: str,
    title: str | None = None,
    default_subject: str | None = None,
) -> ParsedDeckImport:
    """Valida e converte payload JSON/CSV/TSV em baralho e cartoes validados."""
    if format not in {"json", "tsv", "csv"}:
        raise PortableImportError("formato de importacao invalido")
    if "\x00" in payload:
        raise PortableImportError("payload nao pode conter o caractere NUL")
    if not payload.strip():
        raise PortableImportError("payload nao pode ser vazio")
    if (
        len(payload) > MAX_IMPORT_PAYLOAD_BYTES
        or len(payload.encode("utf-8")) > MAX_IMPORT_PAYLOAD_BYTES
    ):
        raise PortableImportError("payload excede o limite de 262144 bytes")
    if title is not None:
        title = _validate_short_text(title, "title")
    if default_subject is not None:
        default_subject = _validate_short_text(default_subject, "default_subject")

    if format == "json":
        return _parse_json_import(payload, title)
    delimiter: Literal[",", "\t"] = "," if format == "csv" else "\t"
    return _parse_delimited_import(
        payload=payload,
        delimiter=delimiter,
        title=title,
        default_subject=default_subject,
    )
