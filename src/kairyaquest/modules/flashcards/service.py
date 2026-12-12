"""Casos de uso privados de baralhos e cartoes, sem camada HTTP ou commit."""

from dataclasses import dataclass

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.flashcards.domain import instante_em_utc
from kairyaquest.modules.flashcards.errors import (
    FlashcardConteudoAlteradoError,
    FlashcardNaoEncontradoError,
)
from kairyaquest.modules.flashcards.models import Flashcard, FlashcardDeck
from kairyaquest.modules.flashcards.operations import (
    operation_fingerprint,
    record_operation_or_replay,
)
from kairyaquest.modules.flashcards.portable import (
    parse_import_payload,
    serialize_deck_delimited,
    serialize_deck_json,
)
from kairyaquest.modules.flashcards.schemas import (
    CardArchiveRead,
    CardPatch,
    CardRead,
    CardsCreate,
    CardsCreated,
    DeckArchiveRead,
    DeckCreate,
    DeckImportRead,
    DeckImportRequest,
    DeckListRead,
    DeckPatch,
    DeckRead,
    DeckSnapshot,
    DeckSummaryRead,
    ImportFormat,
    encode_deck_cursor,
)
from kairyaquest.modules.flashcards.snapshot import build_deck_snapshot
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.users.account_limits import exigir_espaco
from kairyaquest.modules.users.auth_domain import AuthenticatedAccount

MAX_BARALHOS_ATIVOS = 100
MAX_CARTOES_ATIVOS = 5_000

_EXPORT_FORMATS: dict[ImportFormat, tuple[str, str]] = {
    "json": ("application/json; charset=utf-8", "json"),
    "tsv": ("text/tab-separated-values; charset=utf-8", "tsv"),
    "csv": ("text/csv; charset=utf-8", "csv"),
}


@dataclass(frozen=True)
class ExportedDeck:
    """Representacao pronta para resposta HTTP de exportacao de baralho."""

    content: str
    media_type: str
    filename: str


def _exigir_vaga_de_baralho(session: Session, user_id: int) -> None:
    """`record_operation_or_replay` ja travou a conta, aqui e nos cartoes."""
    ativos = session.scalars(
        select(func.count())
        .select_from(FlashcardDeck)
        .where(FlashcardDeck.user_id == user_id, FlashcardDeck.archived_at.is_(None))
    ).one()
    exigir_espaco(
        usados=ativos,
        novos=1,
        limite=MAX_BARALHOS_ATIVOS,
        codigo="limite_de_baralhos",
    )


def _exigir_vaga_de_cartoes(session: Session, user_id: int, *, novos: int) -> None:
    """Arquivar o baralho arquiva os cartoes dele: basta olhar o cartao."""
    ativos = session.scalars(
        select(func.count())
        .select_from(Flashcard)
        .where(Flashcard.user_id == user_id, Flashcard.archived_at.is_(None))
    ).one()
    exigir_espaco(
        usados=ativos,
        novos=novos,
        limite=MAX_CARTOES_ATIVOS,
        codigo="limite_de_cartoes",
    )


def create_deck(
    session: Session,
    *,
    user_id: int,
    data: DeckCreate,
    clock: Clock,
) -> DeckRead:
    """Cria um baralho privado de forma idempotente pelo `operation_id`."""
    if data.mission_id is not None:
        # A trava que a FK pediria no INSERT, antes da trava da conta: a conclusao
        # trava a missao e depois a conta, e a ordem inversa seria deadlock.
        mission_exists = session.scalar(
            select(Mission.id)
            .where(
                Mission.id == data.mission_id,
                Mission.user_id == user_id,
            )
            .with_for_update(read=True, key_share=True)
        )
        if mission_exists is None:
            raise FlashcardNaoEncontradoError(
                f"missao {data.mission_id} nao encontrada para usuario {user_id}"
            )

    fingerprint = operation_fingerprint(
        "create_deck",
        {"title": data.title, "mission_id": data.mission_id},
    )
    created_holder: list[FlashcardDeck] = []

    def _create() -> list[int]:
        _exigir_vaga_de_baralho(session, user_id)
        now = instante_em_utc(clock())
        deck = FlashcardDeck(
            user_id=user_id,
            title=data.title,
            mission_id=data.mission_id,
            content_version=1,
            created_at=now,
            updated_at=now,
        )
        session.add(deck)
        session.flush()
        created_holder.append(deck)
        return [deck.id]

    result_ids, replayed = record_operation_or_replay(
        session,
        user_id=user_id,
        operation_id=data.operation_id,
        kind="create_deck",
        fingerprint=fingerprint,
        create_ids=_create,
    )
    deck = (
        session.execute(
            select(FlashcardDeck).where(
                FlashcardDeck.id == result_ids[0],
                FlashcardDeck.user_id == user_id,
            )
        ).scalar_one()
        if replayed
        else created_holder[0]
    )
    return DeckRead.model_validate(deck)


def list_decks(
    session: Session,
    *,
    user_id: int,
    limit: int,
    cursor_id: int | None,
    clock: Clock,
) -> DeckListRead:
    """Lista baralhos paginados por ID e contagens restritas ao proprietario."""
    now = instante_em_utc(clock())
    total_decks = (
        session.scalar(
            select(func.count())
            .select_from(FlashcardDeck)
            .where(
                FlashcardDeck.user_id == user_id,
                FlashcardDeck.archived_at.is_(None),
            )
        )
        or 0
    )
    card_count_expr = func.count(Flashcard.id)
    due_count_expr = func.count(
        case((Flashcard.due_at <= now, Flashcard.id), else_=None)
    )
    stmt = (
        select(FlashcardDeck, card_count_expr, due_count_expr)
        .outerjoin(
            Flashcard,
            (Flashcard.deck_id == FlashcardDeck.id)
            & (Flashcard.user_id == FlashcardDeck.user_id)
            & Flashcard.archived_at.is_(None),
        )
        .where(
            FlashcardDeck.user_id == user_id,
            FlashcardDeck.archived_at.is_(None),
        )
        .group_by(FlashcardDeck.id)
        .order_by(FlashcardDeck.id.asc())
        .limit(limit + 1)
    )
    if cursor_id is not None:
        stmt = stmt.where(FlashcardDeck.id > cursor_id)

    rows = session.execute(stmt).all()
    has_more = len(rows) > limit
    page_rows = rows[:limit]
    next_cursor = encode_deck_cursor(page_rows[-1][0].id) if has_more else None
    items = [
        DeckSummaryRead(
            id=deck.id,
            title=deck.title,
            mission_id=deck.mission_id,
            content_version=deck.content_version,
            created_at=deck.created_at,
            updated_at=deck.updated_at,
            card_count=int(card_count),
            due_count=int(due_count),
        )
        for deck, card_count, due_count in page_rows
    ]
    return DeckListRead(
        items=items,
        next_cursor=next_cursor,
        total_decks=int(total_decks),
    )


def create_cards(
    session: Session,
    *,
    user_id: int,
    deck_id: int,
    data: CardsCreate,
    clock: Clock,
) -> CardsCreated:
    """Cria um lote de cartoes em transacao unica apos autorizar o baralho."""
    deck = session.scalar(
        select(FlashcardDeck)
        .where(
            FlashcardDeck.id == deck_id,
            FlashcardDeck.user_id == user_id,
            FlashcardDeck.archived_at.is_(None),
        )
        .with_for_update()
    )
    if deck is None:
        raise FlashcardNaoEncontradoError(
            f"baralho {deck_id} nao encontrado para usuario {user_id}"
        )

    fingerprint = operation_fingerprint(
        "create_cards",
        {
            "deck_id": deck_id,
            "cards": [card.model_dump(mode="json") for card in data.cards],
        },
    )

    def _create() -> list[int]:
        _exigir_vaga_de_cartoes(session, user_id, novos=len(data.cards))
        now = instante_em_utc(clock())
        cards = [
            Flashcard(
                user_id=user_id,
                deck_id=deck_id,
                question=item.question,
                answer=item.answer,
                subject=item.subject,
                content_version=1,
                review_version=0,
                step=0,
                due_at=now,
                created_at=now,
                last_reviewed_at=None,
            )
            for item in data.cards
        ]
        session.add_all(cards)
        session.flush()
        return [card.id for card in cards]

    card_ids, _replayed = record_operation_or_replay(
        session,
        user_id=user_id,
        operation_id=data.operation_id,
        kind="create_cards",
        fingerprint=fingerprint,
        create_ids=_create,
    )
    return CardsCreated(
        operation_id=data.operation_id,
        deck_id=deck_id,
        card_ids=card_ids,
    )


def update_card(
    session: Session,
    *,
    user_id: int,
    card_id: int,
    data: CardPatch,
    clock: Clock,
) -> CardRead:
    """Atualiza conteudo do cartao sob trava, reinicia agenda e preserva historico."""
    card = session.scalar(
        select(Flashcard)
        .join(
            FlashcardDeck,
            (FlashcardDeck.id == Flashcard.deck_id)
            & (FlashcardDeck.user_id == Flashcard.user_id),
        )
        .where(
            Flashcard.id == card_id,
            Flashcard.user_id == user_id,
            Flashcard.archived_at.is_(None),
            FlashcardDeck.archived_at.is_(None),
        )
        .with_for_update(of=Flashcard)
    )
    if card is None:
        raise FlashcardNaoEncontradoError(
            f"cartao {card_id} nao encontrado para usuario {user_id}"
        )
    if card.content_version != data.expected_content_version:
        raise FlashcardConteudoAlteradoError(
            "versao de conteudo esperada nao corresponde mais ao cartao"
        )

    now = instante_em_utc(clock())
    card.question = data.question
    card.answer = data.answer
    card.subject = data.subject
    card.content_version += 1
    card.review_version += 1
    card.step = 0
    card.due_at = now
    session.flush()
    return CardRead.model_validate(card)


def download_deck(
    session: Session,
    *,
    account: AuthenticatedAccount,
    deck_id: int,
    clock: Clock,
) -> DeckSnapshot:
    """Devolve o snapshot autoritativo consistente do baralho da conta."""
    return build_deck_snapshot(session, account=account, deck_id=deck_id, clock=clock)


def update_deck(
    session: Session,
    *,
    user_id: int,
    deck_id: int,
    data: DeckPatch,
    clock: Clock,
) -> DeckRead:
    """Renomeia baralho ativo sob trava e controle otimista de versao."""
    deck = session.scalar(
        select(FlashcardDeck)
        .where(
            FlashcardDeck.id == deck_id,
            FlashcardDeck.user_id == user_id,
            FlashcardDeck.archived_at.is_(None),
        )
        .with_for_update()
    )
    if deck is None:
        raise FlashcardNaoEncontradoError(
            f"baralho {deck_id} nao encontrado para usuario {user_id}"
        )
    if deck.content_version != data.expected_content_version:
        raise FlashcardConteudoAlteradoError(
            "versao de conteudo esperada nao corresponde mais ao baralho"
        )
    now = instante_em_utc(clock())
    deck.title = data.title
    deck.content_version += 1
    deck.updated_at = now
    session.flush()
    return DeckRead.model_validate(deck)


def archive_deck(
    session: Session,
    *,
    user_id: int,
    deck_id: int,
    clock: Clock,
) -> DeckArchiveRead:
    """Arquiva baralho ativo e todos os seus cartoes ativos em cascata logica."""
    deck = session.scalar(
        select(FlashcardDeck)
        .where(
            FlashcardDeck.id == deck_id,
            FlashcardDeck.user_id == user_id,
            FlashcardDeck.archived_at.is_(None),
        )
        .with_for_update()
    )
    if deck is None:
        raise FlashcardNaoEncontradoError(
            f"baralho {deck_id} nao encontrado para usuario {user_id}"
        )
    now = instante_em_utc(clock())
    deck.archived_at = now
    deck.content_version += 1
    deck.updated_at = now
    active_cards = list(
        session.scalars(
            select(Flashcard)
            .where(
                Flashcard.deck_id == deck_id,
                Flashcard.user_id == user_id,
                Flashcard.archived_at.is_(None),
            )
            .order_by(Flashcard.id.asc())
            .with_for_update()
        )
    )
    for card in active_cards:
        card.archived_at = now
        card.content_version += 1
    session.flush()
    return DeckArchiveRead(id=deck.id, archived_at=now)


def archive_card(
    session: Session,
    *,
    user_id: int,
    card_id: int,
    clock: Clock,
) -> CardArchiveRead:
    """Arquiva cartao ativo de baralho ativo preservando historico de revisoes."""
    card = session.scalar(
        select(Flashcard)
        .join(
            FlashcardDeck,
            (FlashcardDeck.id == Flashcard.deck_id)
            & (FlashcardDeck.user_id == Flashcard.user_id),
        )
        .where(
            Flashcard.id == card_id,
            Flashcard.user_id == user_id,
            Flashcard.archived_at.is_(None),
            FlashcardDeck.archived_at.is_(None),
        )
        .with_for_update(of=Flashcard)
    )
    if card is None:
        raise FlashcardNaoEncontradoError(
            f"cartao {card_id} nao encontrado para usuario {user_id}"
        )
    now = instante_em_utc(clock())
    card.archived_at = now
    card.content_version += 1
    session.flush()
    return CardArchiveRead(id=card.id, deck_id=card.deck_id, archived_at=now)


def export_deck(
    session: Session,
    *,
    user_id: int,
    deck_id: int,
    export_format: ImportFormat,
    clock: Clock,
) -> ExportedDeck:
    """Exporta baralho ativo e seus cartoes ativos em JSON, TSV ou CSV seguro."""
    rows = session.execute(
        select(FlashcardDeck, Flashcard)
        .outerjoin(
            Flashcard,
            (Flashcard.deck_id == FlashcardDeck.id)
            & (Flashcard.user_id == FlashcardDeck.user_id)
            & Flashcard.archived_at.is_(None),
        )
        .where(
            FlashcardDeck.id == deck_id,
            FlashcardDeck.user_id == user_id,
            FlashcardDeck.archived_at.is_(None),
        )
        .order_by(Flashcard.id.asc())
    ).all()
    if not rows:
        raise FlashcardNaoEncontradoError(
            f"baralho {deck_id} nao encontrado para usuario {user_id}"
        )
    deck = rows[0][0]
    cards = [card for _, card in rows if card is not None]
    media_type, ext = _EXPORT_FORMATS[export_format]
    content = (
        serialize_deck_json(deck.title, cards, instante_em_utc(clock()))
        if export_format == "json"
        else serialize_deck_delimited(cards, "\t" if export_format == "tsv" else ",")
    )
    return ExportedDeck(
        content=content,
        media_type=media_type,
        filename=f"deck-{deck.id}.{ext}",
    )


def import_deck(
    session: Session,
    *,
    user_id: int,
    data: DeckImportRequest,
    clock: Clock,
) -> DeckImportRead:
    """Importa baralho e cartoes de forma idempotente pelo `operation_id`."""
    parsed = parse_import_payload(
        data.format,
        data.payload,
        title=data.title,
        default_subject=data.default_subject,
    )
    fingerprint = operation_fingerprint(
        "import_deck",
        {
            "format": data.format,
            "title": data.title,
            "default_subject": data.default_subject,
            "payload": data.payload,
        },
    )
    created_holder: list[FlashcardDeck] = []

    def _create() -> list[int]:
        _exigir_vaga_de_baralho(session, user_id)
        _exigir_vaga_de_cartoes(session, user_id, novos=len(parsed.cards))
        now = instante_em_utc(clock())
        deck = FlashcardDeck(
            user_id=user_id,
            title=parsed.title,
            mission_id=None,
            content_version=1,
            created_at=now,
            updated_at=now,
        )
        session.add(deck)
        session.flush()
        cards = [
            Flashcard(
                user_id=user_id,
                deck_id=deck.id,
                question=item.question,
                answer=item.answer,
                subject=item.subject,
                content_version=1,
                review_version=0,
                step=0,
                due_at=now,
                created_at=now,
                last_reviewed_at=None,
            )
            for item in parsed.cards
        ]
        session.add_all(cards)
        session.flush()
        created_holder.append(deck)
        return [card.id for card in cards]

    result_ids, replayed = record_operation_or_replay(
        session,
        user_id=user_id,
        operation_id=data.operation_id,
        kind="import_deck",
        fingerprint=fingerprint,
        create_ids=_create,
    )
    deck = (
        session.execute(
            select(FlashcardDeck)
            .join(
                Flashcard,
                (Flashcard.deck_id == FlashcardDeck.id)
                & (Flashcard.user_id == FlashcardDeck.user_id),
            )
            .where(
                Flashcard.id == result_ids[0],
                Flashcard.user_id == user_id,
            )
        ).scalar_one()
        if replayed
        else created_holder[0]
    )
    return DeckImportRead(
        operation_id=data.operation_id,
        deck=DeckRead.model_validate(deck),
        imported_count=len(result_ids),
        card_ids=result_ids,
    )
