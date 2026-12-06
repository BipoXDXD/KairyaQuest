"""Lotes de revisao, recibos imutaveis, replay e isolamento em flashcards."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_session
from kairyaquest.core.json_mutacao import exigir_json_na_mutacao
from kairyaquest.main import (
    _auth_rate_limited,
    _auth_required,
    _auth_unavailable,
    _csrf_rejected,
    _invalid_auth_token,
    _session_changed,
    _session_not_found,
)
from kairyaquest.modules.flashcards.domain import ReviewResult
from kairyaquest.modules.flashcards.models import Flashcard, FlashcardReview
from kairyaquest.modules.flashcards.router import (
    register_flashcards_exception_handlers,
)
from kairyaquest.modules.flashcards.router import router as flashcards_router
from kairyaquest.modules.flashcards.schemas import ReviewEvent
from kairyaquest.modules.flashcards.sync import sync_reviews
from kairyaquest.modules.progression.models import XpEntry
from kairyaquest.modules.users import auth_errors
from kairyaquest.modules.users.auth_crypto import hash_password
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import AuthSession, UserCredential
from kairyaquest.modules.users.auth_router import router as auth_router
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.models import User

ORIGIN = "https://study.example.org"
PASSWORD = "uma frase longa exclusiva para testes de sync de flashcards"
NOW = datetime(2026, 12, 5, 16, 0, tzinfo=UTC)
CARD_1 = {"question": "O que e grafo?", "answer": "Vertices e arestas", "subject": "ED"}
CARD_2 = {"question": "O que e arvore?", "answer": "Grafo aciclico", "subject": "ED"}


def _build_test_app() -> FastAPI:
    app = FastAPI(dependencies=[Depends(exigir_json_na_mutacao)])
    app.include_router(auth_router)
    app.include_router(flashcards_router)
    register_flashcards_exception_handlers(app)
    app.exception_handler(auth_errors.AuthenticationRequiredError)(_auth_required)
    app.exception_handler(auth_errors.AuthUnavailableError)(_auth_unavailable)
    app.exception_handler(auth_errors.CsrfRejectedError)(_csrf_rejected)
    app.exception_handler(auth_errors.SessionChangedError)(_session_changed)
    app.exception_handler(auth_errors.SessionNotFoundError)(_session_not_found)
    app.exception_handler(auth_errors.InvalidAuthTokenError)(_invalid_auth_token)
    app.exception_handler(auth_errors.AuthenticationRateLimitError)(_auth_rate_limited)
    return app


sync_app = _build_test_app()


class Relogio:
    def __init__(self, instante: datetime) -> None:
        self.instante = instante

    def __call__(self) -> datetime:
        return self.instante


def _criar_conta(
    session: Session, *, label: str, now: datetime
) -> tuple[User, AuthSession, str]:
    user = User(display_name=label, state=AccountState.ACTIVE)
    session.add(user)
    session.flush()
    email = f"{label}-{uuid4()}@example.org"
    session.add(
        UserCredential(
            user_id=user.id,
            canonical_email=email,
            delivery_email=email,
            password_hash=hash_password(PASSWORD),
            email_verified_at=now,
            security_generation=1,
            created_at=now,
            updated_at=now,
        )
    )
    session.flush()
    row, raw, _ = create_session(
        session,
        email=email,
        password=PASSWORD,
        config=ConfiguracaoDeAuth(),
        clock=lambda: now,
    )
    return user, row, raw


def _configurar_cliente(client: TestClient, raw_cookie: str) -> None:
    client.cookies.set(SESSION_COOKIE, raw_cookie, domain="study.example.org", path="/")
    csrf = client.get("/api/auth/csrf")
    assert csrf.status_code == 200
    client.headers.update({"Origin": ORIGIN, "X-CSRF-Token": csrf.json()["csrf_token"]})


@pytest.fixture
def relogio() -> Iterator[Relogio]:
    clock = Relogio(NOW)
    sync_app.dependency_overrides[get_clock] = lambda: clock
    yield clock
    sync_app.dependency_overrides.pop(get_clock, None)


@pytest.fixture
def env_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)


@pytest.fixture
def contas(
    session: Session, relogio: Relogio, env_auth: None
) -> Iterator[dict[str, Any]]:
    sync_app.dependency_overrides[get_session] = lambda: session
    user_a, sess_a, raw_a = _criar_conta(session, label="sync-a", now=NOW)
    user_b, sess_b, raw_b = _criar_conta(session, label="sync-b", now=NOW)
    with (
        TestClient(sync_app, base_url=ORIGIN) as client_a,
        TestClient(sync_app, base_url=ORIGIN) as client_b,
        TestClient(sync_app, base_url=ORIGIN) as anon,
    ):
        _configurar_cliente(client_a, raw_a)
        _configurar_cliente(client_b, raw_b)
        try:
            yield {
                "a": client_a,
                "b": client_b,
                "anon": anon,
                "user_a": user_a,
                "user_b": user_b,
                "sess_a": sess_a,
                "sess_b": sess_b,
                "clock": relogio,
            }
        finally:
            sync_app.dependency_overrides.pop(get_session, None)


def _criar_baralho_e_cartoes(
    client: TestClient, cards: list[dict[str, str]]
) -> tuple[int, list[int]]:
    deck_id = client.post(
        "/api/flashcards/decks",
        json={"operation_id": str(uuid4()), "title": "Sync Deck", "mission_id": None},
    ).json()["id"]
    card_ids = client.post(
        f"/api/flashcards/decks/{deck_id}/cards",
        json={"operation_id": str(uuid4()), "cards": cards},
    ).json()["card_ids"]
    return int(deck_id), [int(cid) for cid in card_ids]


def _xp_total(session: Session) -> int:
    return session.scalar(select(func.count()).select_from(XpEntry)) or 0


def test_sync_exige_autenticacao_csrf_e_sessao(contas: dict[str, Any]) -> None:
    payload = {
        "events": [
            {
                "operation_id": str(uuid4()),
                "card_id": 1,
                "expected_content_version": 1,
                "expected_review_version": 0,
                "result": "remembered",
                "reviewed_at": "2026-12-05T16:00:00Z",
            }
        ]
    }
    r_anon = contas["anon"].post(
        "/api/flashcards/reviews/sync", json=payload, headers={"Origin": ORIGIN}
    )
    assert r_anon.status_code == 401
    assert r_anon.json()["code"] == "authentication_required"

    r_sess = contas["a"].post(
        "/api/flashcards/reviews/sync",
        json=payload,
        headers={"X-Session-ID": str(contas["sess_b"].id)},
    )
    assert r_sess.status_code == 409
    assert r_sess.json()["code"] == "session_changed"

    r_csrf = contas["a"].post(
        "/api/flashcards/reviews/sync",
        json=payload,
        headers={"X-CSRF-Token": "invalido"},
    )
    assert r_csrf.status_code == 403
    assert r_csrf.json()["code"] == "csrf_rejected"


def test_replay_devolve_recibo_antigo_e_card_atual(
    contas: dict[str, Any], session: Session
) -> None:
    client_a: TestClient = contas["a"]
    xp_antes = _xp_total(session)
    _deck_id, [card_id] = _criar_baralho_e_cartoes(client_a, [CARD_1])

    # Aparelho A envia op_a e avanca cartao (step=1, review_version=1).
    op_a = str(uuid4())
    evento_a = {
        "operation_id": op_a,
        "card_id": card_id,
        "expected_content_version": 1,
        "expected_review_version": 0,
        "result": "remembered",
        "reviewed_at": "2026-12-05T13:00:00-03:00",
    }
    r1 = client_a.post("/api/flashcards/reviews/sync", json={"events": [evento_a]})
    assert r1.status_code == 200
    body1 = r1.json()
    assert body1["schema_version"] == 1
    assert body1["schedule_version"] == 1
    assert body1["results"][0]["status"] == "applied"
    assert body1["results"][0]["effective_at"] == "2026-12-05T16:00:00Z"
    assert body1["results"][0]["received_at"] == "2026-12-05T16:00:00Z"
    assert body1["cards"][0]["step"] == 1
    assert body1["cards"][0]["review_version"] == 1

    # Aparelho B avanca o mesmo cartao (step=2, review_version=2).
    contas["clock"].instante = NOW + timedelta(hours=1)
    evento_b = {
        "operation_id": str(uuid4()),
        "card_id": card_id,
        "expected_content_version": 1,
        "expected_review_version": 1,
        "result": "remembered",
        "reviewed_at": "2026-12-05T17:00:00Z",
    }
    r2 = client_a.post("/api/flashcards/reviews/sync", json={"events": [evento_b]})
    assert r2.status_code == 200
    assert r2.json()["cards"][0]["step"] == 2
    assert r2.json()["cards"][0]["review_version"] == 2

    # Replay de op_a (mesmo instante UTC) devolve recibo A original + estado de B.
    contas["clock"].instante = NOW + timedelta(hours=2)
    r_replay = client_a.post(
        "/api/flashcards/reviews/sync",
        json={"events": [{**evento_a, "reviewed_at": "2026-12-05T16:00:00Z"}]},
    )
    assert r_replay.status_code == 200
    replay_body = r_replay.json()
    assert replay_body["results"] == body1["results"]
    assert replay_body["cards"][0]["step"] == 2
    assert replay_body["cards"][0]["review_version"] == 2
    assert replay_body["cards"][0]["due_at"] == r2.json()["cards"][0]["due_at"]
    assert _xp_total(session) == xp_antes


def test_ultimo_item_invalido_nao_aplica_primeiro(
    contas: dict[str, Any], session: Session
) -> None:
    client_a: TestClient = contas["a"]
    client_b: TestClient = contas["b"]
    _deck_a, [card_a] = _criar_baralho_e_cartoes(client_a, [CARD_1])
    _deck_b, [card_b] = _criar_baralho_e_cartoes(client_b, [CARD_2])

    # Persiste uma operacao valida de A para depois tentar reuso no 2o item do lote.
    op_gasta = str(uuid4())
    r_gasta = client_a.post(
        "/api/flashcards/reviews/sync",
        json={
            "events": [
                {
                    "operation_id": op_gasta,
                    "card_id": card_a,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "again",
                    "reviewed_at": "2026-12-05T16:00:00Z",
                }
            ]
        },
    )
    assert r_gasta.status_code == 200
    card_antes = session.get(Flashcard, card_a)
    assert card_antes is not None
    assert card_antes.review_version == 1

    # Caso 1: 1o item valido, 2o item com cartao de outra conta -> 404 sem aplicar 1o.
    op_novo_1 = str(uuid4())
    r_404_alheio = client_a.post(
        "/api/flashcards/reviews/sync",
        json={
            "events": [
                {
                    "operation_id": op_novo_1,
                    "card_id": card_a,
                    "expected_content_version": 1,
                    "expected_review_version": 1,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T16:00:00Z",
                },
                {
                    "operation_id": str(uuid4()),
                    "card_id": card_b,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T16:00:00Z",
                },
            ]
        },
    )
    r_404_ausente = client_a.post(
        "/api/flashcards/reviews/sync",
        json={
            "events": [
                {
                    "operation_id": str(uuid4()),
                    "card_id": 999999,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T16:00:00Z",
                }
            ]
        },
    )
    assert r_404_alheio.status_code == 404
    assert r_404_alheio.json() == r_404_ausente.json()
    assert r_404_alheio.json()["code"] == "flashcard_nao_encontrado"

    # Caso 2: 1o item valido, 2o item reutiliza op_gasta com outro resultado -> 409.
    r_409 = client_a.post(
        "/api/flashcards/reviews/sync",
        json={
            "events": [
                {
                    "operation_id": op_novo_1,
                    "card_id": card_a,
                    "expected_content_version": 1,
                    "expected_review_version": 1,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T16:00:00Z",
                },
                {
                    "operation_id": op_gasta,
                    "card_id": card_a,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T16:00:00Z",
                },
            ]
        },
    )
    assert r_409.status_code == 409
    assert r_409.json()["code"] == "flashcard_operacao_reutilizada"

    # Caso 3: ID repetido dentro do mesmo lote -> 422 sem escrita.
    op_dup = str(uuid4())
    r_422 = client_a.post(
        "/api/flashcards/reviews/sync",
        json={
            "events": [
                {
                    "operation_id": op_dup,
                    "card_id": card_a,
                    "expected_content_version": 1,
                    "expected_review_version": 1,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T16:00:00Z",
                },
                {
                    "operation_id": op_dup,
                    "card_id": card_a,
                    "expected_content_version": 1,
                    "expected_review_version": 1,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T16:00:00Z",
                },
            ]
        },
    )
    assert r_422.status_code == 422

    session.expire_all()
    card_depois = session.get(Flashcard, card_a)
    assert card_depois is not None
    assert card_depois.review_version == 1
    assert (
        session.scalar(
            select(func.count())
            .select_from(FlashcardReview)
            .where(FlashcardReview.operation_id == UUID(op_novo_1))
        )
        == 0
    )


def test_mesmo_uuid_em_duas_contas(contas: dict[str, Any], session: Session) -> None:
    client_a: TestClient = contas["a"]
    client_b: TestClient = contas["b"]
    _deck_a, [card_a] = _criar_baralho_e_cartoes(client_a, [CARD_1])
    _deck_b, [card_b] = _criar_baralho_e_cartoes(client_b, [CARD_2])

    op_compartilhado = str(uuid4())
    ra = client_a.post(
        "/api/flashcards/reviews/sync",
        json={
            "events": [
                {
                    "operation_id": op_compartilhado,
                    "card_id": card_a,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T16:00:00Z",
                }
            ]
        },
    )
    rb = client_b.post(
        "/api/flashcards/reviews/sync",
        json={
            "events": [
                {
                    "operation_id": op_compartilhado,
                    "card_id": card_b,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "again",
                    "reviewed_at": "2026-12-05T16:00:00Z",
                }
            ]
        },
    )
    assert ra.status_code == 200
    assert rb.status_code == 200
    assert ra.json()["cards"][0]["step"] == 1
    assert rb.json()["cards"][0]["step"] == 0
    assert (
        session.scalar(
            select(func.count())
            .select_from(FlashcardReview)
            .where(FlashcardReview.operation_id == UUID(op_compartilhado))
        )
        == 2
    )


def test_conteudo_alterado_preserva_pratica_e_encadeamento(
    contas: dict[str, Any], session: Session
) -> None:
    client_a: TestClient = contas["a"]
    xp_antes = _xp_total(session)
    _deck_id, [card_1, card_2] = _criar_baralho_e_cartoes(client_a, [CARD_1, CARD_2])

    # Edita card_1 -> content_version=2, review_version=1.
    r_patch = client_a.patch(
        f"/api/flashcards/cards/{card_1}",
        json={
            "question": "O que e grafo direcionado?",
            "answer": "Arestas com direcao",
            "subject": "ED",
            "expected_content_version": 1,
        },
    )
    assert r_patch.status_code == 200

    # Cliente offline envia evento encadeado sobre content_version=1 para card_1,
    # junto com cadeia valida (v0 -> v1) e invalida (v0 de novo -> conflict).
    op_c1_a = str(uuid4())
    op_c1_b = str(uuid4())
    op_c2_a = str(uuid4())
    op_c2_b = str(uuid4())
    op_c2_c = str(uuid4())
    contas["clock"].instante = NOW + timedelta(minutes=30)
    r_sync = client_a.post(
        "/api/flashcards/reviews/sync",
        json={
            "events": [
                {
                    "operation_id": op_c1_a,
                    "card_id": card_1,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T16:10:00Z",
                },
                {
                    "operation_id": op_c1_b,
                    "card_id": card_1,
                    "expected_content_version": 1,
                    "expected_review_version": 1,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T16:20:00Z",
                },
                {
                    "operation_id": op_c2_a,
                    "card_id": card_2,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T16:05:00Z",
                },
                {
                    "operation_id": op_c2_b,
                    "card_id": card_2,
                    "expected_content_version": 1,
                    "expected_review_version": 1,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T16:15:00Z",
                },
                {
                    "operation_id": op_c2_c,
                    "card_id": card_2,
                    "expected_content_version": 1,
                    "expected_review_version": 1,
                    "result": "again",
                    "reviewed_at": "2026-12-05T16:25:00Z",
                },
            ]
        },
    )
    assert r_sync.status_code == 200
    res = r_sync.json()
    receipts = res["results"]
    assert [r["status"] for r in receipts] == [
        "conflict",
        "conflict",
        "applied",
        "applied",
        "conflict",
    ]
    assert receipts[0]["reason"] == "content_changed"
    assert receipts[0]["effective_at"] is None
    assert receipts[1]["reason"] == "content_changed"
    assert receipts[4]["reason"] == "review_changed"
    assert receipts[4]["effective_at"] is None

    # card_1 nao avancou agenda, mas conservou os dois recibos no historico.
    cards_map = {c["id"]: c for c in res["cards"]}
    assert cards_map[card_1]["content_version"] == 2
    assert cards_map[card_1]["review_version"] == 1
    assert cards_map[card_1]["step"] == 0
    assert cards_map[card_2]["review_version"] == 2
    assert cards_map[card_2]["step"] == 2

    assert (
        session.scalar(
            select(func.count())
            .select_from(FlashcardReview)
            .where(FlashcardReview.card_id == card_1)
        )
        == 2
    )
    assert _xp_total(session) == xp_antes


def test_sync_direto_recusa_lote_vazio_ou_duplicado_no_servico(
    contas: dict[str, Any], session: Session
) -> None:
    with pytest.raises(ValueError, match="ao menos um evento"):
        sync_reviews(session, user_id=contas["user_a"].id, events=[], clock=lambda: NOW)

    op = uuid4()
    evento = ReviewEvent(
        operation_id=op,
        card_id=1,
        expected_content_version=1,
        expected_review_version=0,
        result=ReviewResult.REMEMBERED,
        reviewed_at=NOW,
    )
    with pytest.raises(ValueError, match="operation_id repetido"):
        sync_reviews(
            session,
            user_id=contas["user_a"].id,
            events=[evento, evento],
            clock=lambda: NOW,
        )
