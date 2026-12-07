"""Contratos de flashcards: identidade vem da sessao, nunca da entrada."""

import base64
import binascii
import json
from typing import Annotated, Any, Literal, Self
from uuid import UUID

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    model_validator,
)

from kairyaquest.core.validation import TextoPersistivel
from kairyaquest.modules.flashcards.domain import ReviewResult, instante_em_utc

ResourceId = Annotated[int, Field(strict=True, ge=1, le=2**31 - 1)]
ContentVersion = Annotated[int, Field(strict=True, ge=1, le=2**31 - 1)]
ReviewVersion = Annotated[int, Field(strict=True, ge=0, le=2**31 - 1)]
InstantUTC = Annotated[AwareDatetime, AfterValidator(instante_em_utc)]
ShortText = Annotated[TextoPersistivel, Field(min_length=1, max_length=120)]
ImportFormat = Literal["json", "tsv", "csv"]
ReviewStatus = Literal["applied", "conflict"]
ReviewConflictReason = Literal["content_changed", "review_changed"]


class FlashcardSchema(BaseModel):
    model_config = ConfigDict(extra="forbid", from_attributes=True)


class CardInput(FlashcardSchema):
    question: TextoPersistivel = Field(min_length=1, max_length=500)
    answer: TextoPersistivel = Field(min_length=1, max_length=4000)
    subject: ShortText


class DeckCreate(FlashcardSchema):
    operation_id: UUID
    title: ShortText
    mission_id: ResourceId | None = None


class CardsCreate(FlashcardSchema):
    operation_id: UUID
    cards: list[CardInput] = Field(min_length=1, max_length=100)


class CardsCreated(FlashcardSchema):
    operation_id: UUID
    deck_id: ResourceId
    card_ids: list[ResourceId] = Field(min_length=1, max_length=100)


class CardPatch(CardInput):
    expected_content_version: ContentVersion


class DeckPatch(FlashcardSchema):
    title: ShortText
    expected_content_version: ContentVersion


class DeckArchiveRead(FlashcardSchema):
    id: ResourceId
    archived_at: InstantUTC


class CardArchiveRead(FlashcardSchema):
    id: ResourceId
    deck_id: ResourceId
    archived_at: InstantUTC


class DeckRead(FlashcardSchema):
    id: ResourceId
    title: ShortText
    mission_id: ResourceId | None
    content_version: ContentVersion
    created_at: InstantUTC
    updated_at: InstantUTC


class CardRead(CardInput):
    id: ResourceId
    deck_id: ResourceId
    content_version: ContentVersion
    review_version: ReviewVersion
    step: Annotated[int, Field(strict=True, ge=0, le=5)]
    due_at: InstantUTC
    created_at: InstantUTC
    last_reviewed_at: InstantUTC | None


class ReviewEvent(FlashcardSchema):
    operation_id: UUID
    card_id: ResourceId
    expected_content_version: ContentVersion
    expected_review_version: ReviewVersion
    result: ReviewResult
    reviewed_at: InstantUTC


class ReviewSync(FlashcardSchema):
    events: list[ReviewEvent] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def unique_operations(self) -> Self:
        if len({event.operation_id for event in self.events}) != len(self.events):
            raise ValueError("operation_id repetido no lote")
        return self


class ReviewReceipt(FlashcardSchema):
    operation_id: UUID
    card_id: ResourceId
    status: ReviewStatus
    reason: ReviewConflictReason | None
    effective_at: InstantUTC | None
    received_at: InstantUTC


class DeckSnapshot(FlashcardSchema):
    schema_version: Literal[1] = 1
    schedule_version: Literal[1] = 1
    account_id: UUID
    generated_at: InstantUTC
    deck: DeckRead
    cards: list[CardRead]


class SyncRead(FlashcardSchema):
    schema_version: Literal[1] = 1
    schedule_version: Literal[1] = 1
    generated_at: InstantUTC
    results: list[ReviewReceipt]
    cards: list[CardRead]


class SuggestionCreate(FlashcardSchema):
    operation_id: UUID
    subject: ShortText
    source_text: TextoPersistivel = Field(min_length=1, max_length=4000)
    count: Annotated[int, Field(strict=True, ge=1, le=10)]


class SuggestionRead(FlashcardSchema):
    operation_id: UUID
    status: Literal["ready"] = "ready"
    candidates: list[CardInput] = Field(min_length=1, max_length=10)


DEFAULT_DECK_LIST_LIMIT = 20
MAX_DECK_LIST_LIMIT = 100


def encode_deck_cursor(deck_id: int) -> str:
    """Codifica um identificador de baralho como cursor opaco URL-safe."""
    payload = json.dumps({"v": 1, "id": deck_id}, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(payload).decode("ascii")


def decode_deck_cursor(cursor: str) -> int:
    """Decodifica e valida estritamente um cursor opaco de listagem."""
    if not cursor or not cursor.isascii():
        raise ValueError("cursor de paginacao invalido")
    try:
        raw = base64.b64decode(cursor.encode("ascii"), altchars=b"-_", validate=True)
        parsed: Any = json.loads(raw.decode("utf-8"))
    except (binascii.Error, UnicodeDecodeError, json.JSONDecodeError) as erro:
        raise ValueError("cursor de paginacao invalido") from erro
    if not isinstance(parsed, dict) or set(parsed.keys()) != {"v", "id"}:
        raise ValueError("cursor de paginacao invalido")
    deck_id = parsed["id"]
    if parsed["v"] != 1 or type(deck_id) is not int or not 1 <= deck_id <= 2**31 - 1:
        raise ValueError("cursor de paginacao invalido")
    return deck_id


def _validate_optional_cursor(cursor: str | None) -> str | None:
    if cursor is not None:
        decode_deck_cursor(cursor)
    return cursor


class DeckListQuery(FlashcardSchema):
    limit: int = Field(default=DEFAULT_DECK_LIST_LIMIT, ge=1, le=MAX_DECK_LIST_LIMIT)
    cursor: Annotated[str | None, AfterValidator(_validate_optional_cursor)] = None

    def after_id(self) -> int | None:
        return None if self.cursor is None else decode_deck_cursor(self.cursor)


class DeckSummaryRead(DeckRead):
    card_count: int = Field(ge=0)
    due_count: int = Field(ge=0)


class DeckListRead(FlashcardSchema):
    items: list[DeckSummaryRead]
    next_cursor: str | None
    total_decks: int = Field(ge=0)


class DeckImportRequest(FlashcardSchema):
    operation_id: UUID
    format: ImportFormat
    title: ShortText | None = None
    default_subject: ShortText | None = None
    payload: str = Field(min_length=1, max_length=262144)


class DeckImportRead(FlashcardSchema):
    operation_id: UUID
    deck: DeckRead
    imported_count: Annotated[int, Field(strict=True, ge=1, le=100)]
    card_ids: list[ResourceId] = Field(min_length=1, max_length=100)
