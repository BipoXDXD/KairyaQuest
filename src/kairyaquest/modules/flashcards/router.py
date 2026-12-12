"""Transporte HTTP e handlers de erro de flashcards."""

import logging
from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, Path, Query, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import Engine
from sqlalchemy.orm import sessionmaker

from kairyaquest.core.clock import Clock, get_clock
from kairyaquest.core.database import SessaoDaRequisicao, get_engine
from kairyaquest.core.errors import ProvedorNaoConfiguradoError
from kairyaquest.modules.ai_usage.domain import AIPolicy
from kairyaquest.modules.ai_usage.errors import (
    AILimitExceededError,
    AIRequestTooLargeError,
    AIReservationConflictError,
    AIUnavailableError,
)
from kairyaquest.modules.flashcards.dependencies import (
    get_ai_policy,
    get_flashcards_provider,
    get_response_window,
)
from kairyaquest.modules.flashcards.errors import (
    FlashcardConteudoAlteradoError,
    FlashcardNaoEncontradoError,
    FlashcardOperacaoReutilizadaError,
    FlashcardSugestaoIndisponivelError,
)
from kairyaquest.modules.flashcards.portable import PortableImportError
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
    DeckListQuery,
    DeckListRead,
    DeckPatch,
    DeckRead,
    DeckSnapshot,
    ImportFormat,
    ReviewSync,
    SuggestionCreate,
    SuggestionRead,
    SyncRead,
)
from kairyaquest.modules.flashcards.service import (
    archive_card,
    archive_deck,
    create_cards,
    create_deck,
    download_deck,
    export_deck,
    import_deck,
    list_decks,
    update_card,
    update_deck,
)
from kairyaquest.modules.flashcards.suggestions import suggest_flashcards
from kairyaquest.modules.flashcards.sync import sync_reviews
from kairyaquest.modules.tutoring.provider import ProvedorEstruturado
from kairyaquest.modules.users.auth_dependencies import (
    Authenticated,
    get_authenticated_account,
    require_auth_csrf,
)

_log = logging.getLogger(__name__)
_NOT_FOUND_DETAIL = "flashcard nao encontrado"
ResourceIdPath = Annotated[int, Path(ge=1, le=2**31 - 1)]

router = APIRouter(
    prefix="/api/flashcards",
    tags=["flashcards"],
    dependencies=[Depends(get_authenticated_account)],
)


def register_flashcards_exception_handlers(app: FastAPI) -> None:
    """Registra os handlers HTTP do modulo seguindo o padrao de main.py."""

    @app.exception_handler(FlashcardNaoEncontradoError)
    def _not_found(_request: Request, exc: FlashcardNaoEncontradoError) -> JSONResponse:
        _log.info("flashcard nao encontrado: %s", exc)
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content={"detail": _NOT_FOUND_DETAIL, "code": "flashcard_nao_encontrado"},
        )

    @app.exception_handler(FlashcardOperacaoReutilizadaError)
    def _operation_reused(
        _request: Request, exc: FlashcardOperacaoReutilizadaError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={"detail": str(exc), "code": "flashcard_operacao_reutilizada"},
        )

    @app.exception_handler(FlashcardConteudoAlteradoError)
    def _content_changed(
        _request: Request, exc: FlashcardConteudoAlteradoError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={"detail": str(exc), "code": "flashcard_conteudo_alterado"},
        )

    @app.exception_handler(FlashcardSugestaoIndisponivelError)
    def _suggestion_unavailable(
        _request: Request, exc: FlashcardSugestaoIndisponivelError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={"detail": str(exc), "code": "flashcard_sugestao_indisponivel"},
        )

    @app.exception_handler(PortableImportError)
    def _invalid_import(_request: Request, exc: PortableImportError) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content={"detail": str(exc), "code": "flashcard_importacao_invalida"},
        )

    @app.exception_handler(AIUnavailableError)
    def _ai_unavailable(_request: Request, exc: AIUnavailableError) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={"detail": str(exc), "code": exc.code},
        )

    @app.exception_handler(AILimitExceededError)
    def _ai_limit(_request: Request, exc: AILimitExceededError) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            content={"detail": str(exc), "code": exc.code},
            headers={"Retry-After": str(exc.retry_after)},
        )

    @app.exception_handler(AIRequestTooLargeError)
    def _ai_too_large(_request: Request, exc: AIRequestTooLargeError) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content={"detail": str(exc), "code": exc.code},
        )

    @app.exception_handler(AIReservationConflictError)
    def _ai_conflict(
        _request: Request, exc: AIReservationConflictError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={"detail": str(exc), "code": exc.code},
        )

    @app.exception_handler(ProvedorNaoConfiguradoError)
    def _provider_missing(
        _request: Request, exc: ProvedorNaoConfiguradoError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={"detail": str(exc), "code": "provedor_nao_configurado"},
        )


@router.get("/decks")
def listar_baralhos(
    account: Authenticated,
    session: SessaoDaRequisicao,
    consulta: Annotated[DeckListQuery, Query()],
    clock: Annotated[Clock, Depends(get_clock)],
) -> DeckListRead:
    return list_decks(
        session,
        user_id=account.user_id,
        limit=consulta.limit,
        cursor_id=consulta.after_id(),
        clock=clock,
    )


@router.post(
    "/decks",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_auth_csrf)],
)
def criar_baralho(
    account: Authenticated,
    dados: DeckCreate,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> DeckRead:
    deck = create_deck(session, user_id=account.user_id, data=dados, clock=clock)
    session.commit()
    return deck


@router.post(
    "/decks/import",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_auth_csrf)],
)
def importar_baralho(
    account: Authenticated,
    dados: DeckImportRequest,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> DeckImportRead:
    imported = import_deck(session, user_id=account.user_id, data=dados, clock=clock)
    session.commit()
    return imported


@router.patch(
    "/decks/{deck_id}",
    dependencies=[Depends(require_auth_csrf)],
)
def editar_baralho(
    account: Authenticated,
    deck_id: ResourceIdPath,
    dados: DeckPatch,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> DeckRead:
    updated = update_deck(
        session,
        user_id=account.user_id,
        deck_id=deck_id,
        data=dados,
        clock=clock,
    )
    session.commit()
    return updated


@router.delete(
    "/decks/{deck_id}",
    dependencies=[Depends(require_auth_csrf)],
)
def arquivar_baralho(
    account: Authenticated,
    deck_id: ResourceIdPath,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> DeckArchiveRead:
    archived = archive_deck(
        session, user_id=account.user_id, deck_id=deck_id, clock=clock
    )
    session.commit()
    return archived


@router.post(
    "/decks/{deck_id}/cards",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_auth_csrf)],
)
def criar_cartoes(
    account: Authenticated,
    deck_id: ResourceIdPath,
    dados: CardsCreate,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> CardsCreated:
    created = create_cards(
        session,
        user_id=account.user_id,
        deck_id=deck_id,
        data=dados,
        clock=clock,
    )
    session.commit()
    return created


@router.patch(
    "/cards/{card_id}",
    dependencies=[Depends(require_auth_csrf)],
)
def editar_cartao(
    account: Authenticated,
    card_id: ResourceIdPath,
    dados: CardPatch,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> CardRead:
    updated = update_card(
        session,
        user_id=account.user_id,
        card_id=card_id,
        data=dados,
        clock=clock,
    )
    session.commit()
    return updated


@router.delete(
    "/cards/{card_id}",
    dependencies=[Depends(require_auth_csrf)],
)
def arquivar_cartao(
    account: Authenticated,
    card_id: ResourceIdPath,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> CardArchiveRead:
    archived = archive_card(
        session, user_id=account.user_id, card_id=card_id, clock=clock
    )
    session.commit()
    return archived


@router.get("/decks/{deck_id}/download")
def baixar_baralho(
    account: Authenticated,
    deck_id: ResourceIdPath,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> DeckSnapshot:
    return download_deck(session, account=account, deck_id=deck_id, clock=clock)


@router.get("/decks/{deck_id}/export")
def exportar_baralho(
    account: Authenticated,
    deck_id: ResourceIdPath,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
    format: Annotated[ImportFormat, Query()] = "json",
) -> Response:
    exported = export_deck(
        session,
        user_id=account.user_id,
        deck_id=deck_id,
        export_format=format,
        clock=clock,
    )
    return Response(
        content=exported.content.encode("utf-8"),
        media_type=exported.media_type,
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'attachment; filename="{exported.filename}"',
        },
    )


@router.post(
    "/reviews/sync",
    dependencies=[Depends(require_auth_csrf)],
)
def sincronizar_revisoes(
    account: Authenticated,
    dados: ReviewSync,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> SyncRead:
    resultado = sync_reviews(
        session,
        user_id=account.user_id,
        events=dados.events,
        clock=clock,
    )
    session.commit()
    return resultado


@router.post(
    "/suggestions",
    dependencies=[Depends(require_auth_csrf)],
)
def sugerir_cartoes(
    account: Authenticated,
    dados: SuggestionCreate,
    engine: Annotated[Engine, Depends(get_engine)],
    policy: Annotated[AIPolicy, Depends(get_ai_policy)],
    provider: Annotated[ProvedorEstruturado | None, Depends(get_flashcards_provider)],
    clock: Annotated[Clock, Depends(get_clock)],
    response_window: Annotated[timedelta, Depends(get_response_window)],
) -> SuggestionRead:
    fabrica = sessionmaker(bind=engine, expire_on_commit=False)
    return suggest_flashcards(
        fabrica,
        user_id=account.user_id,
        data=dados,
        policy=policy,
        provider=provider,
        clock=clock,
        response_window=response_window,
    )
