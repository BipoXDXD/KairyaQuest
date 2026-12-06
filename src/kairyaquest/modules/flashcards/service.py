"""Casos de uso privados de baralhos e cartoes, sem camada HTTP ou commit."""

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
from kairyaquest.modules.flashcards.schemas import (
    CardPatch,
    CardRead,
    CardsCreate,
    CardsCreated,
    DeckCreate,
    DeckListRead,
    DeckRead,
    DeckSnapshot,
    DeckSummaryRead,
    encode_deck_cursor,
)
from kairyaquest.modules.flashcards.snapshot import build_deck_snapshot
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.users.auth_domain import AuthenticatedAccount


def create_deck(
    session: Session,
    *,
    user_id: int,
    data: DeckCreate,
    clock: Clock,
) -> DeckRead:
    """Cria um baralho privado de forma idempotente pelo `operation_id`."""
    if data.mission_id is not None:
        mission_exists = session.scalar(
            select(Mission.id).where(
                Mission.id == data.mission_id,
                Mission.user_id == user_id,
            )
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
            .where(FlashcardDeck.user_id == user_id)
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
            & (Flashcard.user_id == FlashcardDeck.user_id),
        )
        .where(FlashcardDeck.user_id == user_id)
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
        .where(FlashcardDeck.id == deck_id, FlashcardDeck.user_id == user_id)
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
        .where(Flashcard.id == card_id, Flashcard.user_id == user_id)
        .with_for_update()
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
