"""Contratos HTTP, isolamento, idempotencia, versoes e concorrencia de flashcards."""

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select, text
from sqlalchemy.orm import Session, sessionmaker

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
from kairyaquest.modules.flashcards.models import (
    Flashcard,
    FlashcardDeck,
    FlashcardOperation,
    FlashcardReview,
)
from kairyaquest.modules.flashcards.router import (
    register_flashcards_exception_handlers,
)
from kairyaquest.modules.flashcards.router import router as flashcards_router
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.progression.models import XpEntry
from kairyaquest.modules.users import auth_errors
from kairyaquest.modules.users.auth_crypto import hash_password
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE, issue_csrf
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import AuthSession, UserCredential
from kairyaquest.modules.users.auth_router import router as auth_router
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.models import User

ORIGIN = "https://study.example.org"
PASSWORD = "uma frase longa exclusiva para testes de flashcards"
NOW = datetime(2026, 12, 5, 14, 0, tzinfo=UTC)
OP_DECK = "11111111-1111-4111-8111-111111111111"
OP_CARDS = "22222222-2222-4222-8222-222222222222"
OP_OTHER = "33333333-3333-4333-8333-333333333333"
CARD_1 = {"question": "O que e pilha?", "answer": "LIFO", "subject": "ED"}
CARD_2 = {"question": "O que e fila?", "answer": "FIFO", "subject": "ED"}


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


flashcards_app = _build_test_app()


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
    session.add(
        UserCredential(
            user_id=user.id,
            canonical_email=f"{label}-{uuid4()}@example.org",
            delivery_email=f"{label}@example.org",
            password_hash=hash_password(PASSWORD),
            email_verified_at=now,
            security_generation=1,
            created_at=now,
            updated_at=now,
        )
    )
    session.flush()
    email = session.scalar(
        select(UserCredential.canonical_email).where(UserCredential.user_id == user.id)
    )
    assert email is not None
    row, raw, _ = create_session(
        session,
        email=email,
        password=PASSWORD,
        config=ConfiguracaoDeAuth(),
        clock=lambda: now,
    )
    return user, row, raw


def _configurar_cliente(client: TestClient, raw_cookie: str, now: datetime) -> None:
    client.cookies.set(SESSION_COOKIE, raw_cookie, domain="study.example.org", path="/")
    csrf = client.get("/api/auth/csrf")
    assert csrf.status_code == 200
    client.headers.update({"Origin": ORIGIN, "X-CSRF-Token": csrf.json()["csrf_token"]})


@pytest.fixture
def relogio() -> Iterator[Relogio]:
    clock = Relogio(NOW)
    flashcards_app.dependency_overrides[get_clock] = lambda: clock
    yield clock
    flashcards_app.dependency_overrides.pop(get_clock, None)


@pytest.fixture
def env_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)


@pytest.fixture
def contas(
    session: Session, relogio: Relogio, env_auth: None
) -> Iterator[dict[str, Any]]:
    flashcards_app.dependency_overrides[get_session] = lambda: session
    user_a, sess_a, raw_a = _criar_conta(session, label="conta-a", now=NOW)
    user_b, sess_b, raw_b = _criar_conta(session, label="conta-b", now=NOW)
    with (
        TestClient(flashcards_app, base_url=ORIGIN) as client_a,
        TestClient(flashcards_app, base_url=ORIGIN) as client_b,
        TestClient(flashcards_app, base_url=ORIGIN) as anon,
    ):
        _configurar_cliente(client_a, raw_a, NOW)
        _configurar_cliente(client_b, raw_b, NOW)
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
            flashcards_app.dependency_overrides.pop(get_session, None)


def _xp_total(session: Session) -> int:
    return session.scalar(select(func.count()).select_from(XpEntry)) or 0


def _missao_do_usuario(session: Session, user_id: int) -> int:
    missao = Mission(
        user_id=user_id,
        mission_type="avulsa",
        instructions="Praticar",
        completion_criterion="Feito",
        difficulty=1,
        estimated_minutes=15,
        deadline=NOW + timedelta(days=2),
        state="pendente",
    )
    session.add(missao)
    session.flush()
    return missao.id


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("GET", "/api/flashcards/decks", None),
        (
            "POST",
            "/api/flashcards/decks",
            {"operation_id": OP_DECK, "title": "Deck", "mission_id": None},
        ),
        (
            "POST",
            "/api/flashcards/decks/1/cards",
            {"operation_id": OP_CARDS, "cards": [CARD_1]},
        ),
        (
            "PATCH",
            "/api/flashcards/cards/1",
            {**CARD_1, "expected_content_version": 1},
        ),
        ("GET", "/api/flashcards/decks/1/download", None),
    ],
)
def test_fronteira_auth_e_sessao(
    contas: dict[str, Any], method: str, path: str, body: dict[str, Any] | None
) -> None:
    anon: TestClient = contas["anon"]
    r_anon = anon.request(method, path, json=body, headers={"Origin": ORIGIN})
    assert r_anon.status_code == 401
    assert r_anon.json()["code"] == "authentication_required"

    client_a: TestClient = contas["a"]
    r_session = client_a.request(
        method,
        path,
        json=body,
        headers={"X-Session-ID": str(contas["sess_b"].id)},
    )
    assert r_session.status_code == 409
    assert r_session.json()["code"] == "session_changed"


def test_mutacao_exige_json_e_csrf(contas: dict[str, Any]) -> None:
    client_a: TestClient = contas["a"]
    r_tipo = client_a.post(
        "/api/flashcards/decks",
        content="{}",
        headers={"Content-Type": "text/plain"},
    )
    assert r_tipo.status_code == 415

    r_csrf = client_a.post(
        "/api/flashcards/decks",
        json={"operation_id": OP_DECK, "title": "Sem CSRF", "mission_id": None},
        headers={"X-CSRF-Token": "invalido"},
    )
    assert r_csrf.status_code == 403
    assert r_csrf.json()["code"] == "csrf_rejected"


def test_criar_baralho_replay_conflito_e_missao_opcional(
    contas: dict[str, Any], session: Session
) -> None:
    client_a: TestClient = contas["a"]
    client_b: TestClient = contas["b"]
    xp_antes = _xp_total(session)
    missao_a = _missao_do_usuario(session, contas["user_a"].id)

    payload = {"operation_id": OP_DECK, "title": "Estruturas", "mission_id": missao_a}
    r1 = client_a.post("/api/flashcards/decks", json=payload)
    assert r1.status_code == 201
    deck = r1.json()
    assert deck["title"] == "Estruturas"
    assert deck["mission_id"] == missao_a
    assert deck["content_version"] == 1

    contas["clock"].instante = NOW + timedelta(minutes=5)
    r2 = client_a.post("/api/flashcards/decks", json=payload)
    assert r2.status_code == 201
    assert r2.json() == deck

    r_conflito = client_a.post(
        "/api/flashcards/decks",
        json={"operation_id": OP_DECK, "title": "Outro titulo", "mission_id": missao_a},
    )
    assert r_conflito.status_code == 409
    assert r_conflito.json()["code"] == "flashcard_operacao_reutilizada"

    # Mesmo UUID em outra conta e independente.
    r_b = client_b.post(
        "/api/flashcards/decks",
        json={"operation_id": OP_DECK, "title": "Deck de B", "mission_id": None},
    )
    assert r_b.status_code == 201
    assert r_b.json()["id"] != deck["id"]

    # Missao alheia e inexistente produzem exatamente o mesmo 404 sem escrever.
    r_missao_alheia = client_b.post(
        "/api/flashcards/decks",
        json={"operation_id": OP_OTHER, "title": "Invasao", "mission_id": missao_a},
    )
    r_missao_ausente = client_b.post(
        "/api/flashcards/decks",
        json={"operation_id": OP_OTHER, "title": "Invasao", "mission_id": 999999},
    )
    assert r_missao_alheia.status_code == 404
    assert r_missao_alheia.json() == r_missao_ausente.json()
    assert r_missao_alheia.json()["code"] == "flashcard_nao_encontrado"

    total_decks = session.scalar(select(func.count()).select_from(FlashcardDeck))
    assert total_decks == 2
    assert _xp_total(session) == xp_antes


def test_listagem_paginada_cursor_opaco_e_contagens_do_dono(
    contas: dict[str, Any], session: Session
) -> None:
    client_a: TestClient = contas["a"]
    client_b: TestClient = contas["b"]

    r_vazio = client_a.get("/api/flashcards/decks")
    assert r_vazio.status_code == 200
    assert r_vazio.json() == {"items": [], "next_cursor": None, "total_decks": 0}

    decks_a: list[int] = []
    for idx in range(5):
        resp = client_a.post(
            "/api/flashcards/decks",
            json={
                "operation_id": str(uuid4()),
                "title": f"Deck {idx}",
                "mission_id": None,
            },
        )
        assert resp.status_code == 201
        decks_a.append(resp.json()["id"])

    # B cria baralho e cartoes que nunca podem vazar para A.
    deck_b = client_b.post(
        "/api/flashcards/decks",
        json={"operation_id": str(uuid4()), "title": "Deck B", "mission_id": None},
    ).json()["id"]
    client_b.post(
        f"/api/flashcards/decks/{deck_b}/cards",
        json={"operation_id": str(uuid4()), "cards": [CARD_1, CARD_2]},
    )

    # No primeiro baralho de A, cria 2 cartoes e agenda 1 para o futuro.
    c_resp = client_a.post(
        f"/api/flashcards/decks/{decks_a[0]}/cards",
        json={"operation_id": str(uuid4()), "cards": [CARD_1, CARD_2]},
    )
    assert c_resp.status_code == 201
    segundo_id = c_resp.json()["card_ids"][1]
    segundo = session.get(Flashcard, segundo_id)
    assert segundo is not None
    segundo.due_at = NOW + timedelta(days=2)
    session.flush()

    p1 = client_a.get("/api/flashcards/decks", params={"limit": 2})
    assert p1.status_code == 200
    b1 = p1.json()
    assert b1["total_decks"] == 5
    assert [d["id"] for d in b1["items"]] == decks_a[:2]
    assert b1["items"][0]["card_count"] == 2
    assert b1["items"][0]["due_count"] == 1
    assert b1["items"][1]["card_count"] == 0
    assert b1["items"][1]["due_count"] == 0
    assert b1["next_cursor"] is not None

    p2 = client_a.get(
        "/api/flashcards/decks", params={"limit": 2, "cursor": b1["next_cursor"]}
    )
    assert p2.status_code == 200
    assert [d["id"] for d in p2.json()["items"]] == decks_a[2:4]
    assert p2.json()["next_cursor"] is not None

    p3 = client_a.get(
        "/api/flashcards/decks",
        params={"limit": 2, "cursor": p2.json()["next_cursor"]},
    )
    assert p3.status_code == 200
    assert [d["id"] for d in p3.json()["items"]] == decks_a[4:]
    assert p3.json()["next_cursor"] is None

    # Limites e cursor invalido -> 422.
    assert client_a.get("/api/flashcards/decks", params={"limit": 0}).status_code == 422
    assert (
        client_a.get("/api/flashcards/decks", params={"limit": 101}).status_code == 422
    )
    assert (
        client_a.get("/api/flashcards/decks", params={"cursor": "lixo"}).status_code
        == 422
    )


def test_criar_cartoes_replay_conflito_e_isolamento(
    contas: dict[str, Any], session: Session
) -> None:
    client_a: TestClient = contas["a"]
    client_b: TestClient = contas["b"]
    xp_antes = _xp_total(session)

    deck_1 = client_a.post(
        "/api/flashcards/decks",
        json={"operation_id": OP_DECK, "title": "Baralho 1", "mission_id": None},
    ).json()["id"]
    deck_2 = client_a.post(
        "/api/flashcards/decks",
        json={"operation_id": str(uuid4()), "title": "Baralho 2", "mission_id": None},
    ).json()["id"]

    r1 = client_a.post(
        f"/api/flashcards/decks/{deck_1}/cards",
        json={"operation_id": OP_CARDS, "cards": [CARD_1, CARD_2]},
    )
    assert r1.status_code == 201
    created = r1.json()
    assert created["operation_id"] == OP_CARDS
    assert created["deck_id"] == deck_1
    assert len(created["card_ids"]) == 2

    # Replay identico.
    r2 = client_a.post(
        f"/api/flashcards/decks/{deck_1}/cards",
        json={"operation_id": OP_CARDS, "cards": [CARD_1, CARD_2]},
    )
    assert r2.status_code == 201
    assert r2.json() == created

    # Mesmo operation_id com outro corpo ou outro deck_id -> 409.
    r_outro_corpo = client_a.post(
        f"/api/flashcards/decks/{deck_1}/cards",
        json={"operation_id": OP_CARDS, "cards": [CARD_1]},
    )
    assert r_outro_corpo.status_code == 409
    assert r_outro_corpo.json()["code"] == "flashcard_operacao_reutilizada"

    r_outro_deck = client_a.post(
        f"/api/flashcards/decks/{deck_2}/cards",
        json={"operation_id": OP_CARDS, "cards": [CARD_1, CARD_2]},
    )
    assert r_outro_deck.status_code == 409
    assert r_outro_deck.json()["code"] == "flashcard_operacao_reutilizada"

    # Reutilizar operation_id de create_deck em create_cards -> 409.
    r_outro_kind = client_a.post(
        f"/api/flashcards/decks/{deck_1}/cards",
        json={"operation_id": OP_DECK, "cards": [CARD_1]},
    )
    assert r_outro_kind.status_code == 409

    # Isolamento A/B: deck alheio e inexistente dao o mesmo 404 (mesmo com op gasta).
    r_b_alheio = client_b.post(
        f"/api/flashcards/decks/{deck_1}/cards",
        json={"operation_id": OP_CARDS, "cards": [CARD_1]},
    )
    r_b_ausente = client_b.post(
        "/api/flashcards/decks/999999/cards",
        json={"operation_id": OP_CARDS, "cards": [CARD_1]},
    )
    assert r_b_alheio.status_code == 404
    assert r_b_alheio.json() == r_b_ausente.json()
    assert r_b_alheio.json()["code"] == "flashcard_nao_encontrado"

    assert session.scalar(select(func.count()).select_from(Flashcard)) == 2
    assert _xp_total(session) == xp_antes


def test_editar_cartao_incrementa_versoes_reinicia_agenda_e_preserva_historico(
    contas: dict[str, Any], session: Session
) -> None:
    client_a: TestClient = contas["a"]
    client_b: TestClient = contas["b"]
    xp_antes = _xp_total(session)

    deck_id = client_a.post(
        "/api/flashcards/decks",
        json={"operation_id": OP_DECK, "title": "Edicao", "mission_id": None},
    ).json()["id"]
    card_id = client_a.post(
        f"/api/flashcards/decks/{deck_id}/cards",
        json={"operation_id": OP_CARDS, "cards": [CARD_1]},
    ).json()["card_ids"][0]

    # Simula cartao ja revisado e historico imutavel persistido.
    card = session.get(Flashcard, card_id)
    assert card is not None
    card.step = 3
    card.review_version = 2
    card.due_at = NOW + timedelta(days=7)
    card.last_reviewed_at = NOW
    session.add(
        FlashcardReview(
            user_id=contas["user_a"].id,
            operation_id=UUID(OP_OTHER),
            card_id=card_id,
            fingerprint="a" * 64,
            expected_content_version=1,
            expected_review_version=0,
            result="remembered",
            reviewed_at=NOW,
            effective_at=NOW,
            received_at=NOW,
            status="applied",
            reason=None,
        )
    )
    session.flush()

    contas["clock"].instante = NOW + timedelta(hours=1)
    r_edit = client_a.patch(
        f"/api/flashcards/cards/{card_id}",
        json={
            "question": "O que e pilha (revisado)?",
            "answer": "Estrutura LIFO",
            "subject": "Estruturas",
            "expected_content_version": 1,
        },
    )
    assert r_edit.status_code == 200
    body = r_edit.json()
    assert body["content_version"] == 2
    assert body["review_version"] == 3
    assert body["step"] == 0
    assert body["due_at"] == "2026-12-05T15:00:00Z"

    # Versao esperada antiga -> 409 sem escrita.
    r_conflito = client_a.patch(
        f"/api/flashcards/cards/{card_id}",
        json={
            "question": "Desatualizada",
            "answer": "Nao aplica",
            "subject": "Estruturas",
            "expected_content_version": 1,
        },
    )
    assert r_conflito.status_code == 409
    assert r_conflito.json()["code"] == "flashcard_conteudo_alterado"

    # Historico de revisoes intacto.
    reviews = session.scalars(
        select(FlashcardReview).where(FlashcardReview.card_id == card_id)
    ).all()
    assert len(reviews) == 1
    assert reviews[0].expected_content_version == 1

    # Isolamento A/B 404 identico.
    r_b_alheio = client_b.patch(
        f"/api/flashcards/cards/{card_id}",
        json={**CARD_1, "expected_content_version": 2},
    )
    r_b_ausente = client_b.patch(
        "/api/flashcards/cards/999999",
        json={**CARD_1, "expected_content_version": 1},
    )
    assert r_b_alheio.status_code == 404
    assert r_b_alheio.json() == r_b_ausente.json()
    assert _xp_total(session) == xp_antes


def test_listagem_limite_padrao_vinte(contas: dict[str, Any]) -> None:
    client_a: TestClient = contas["a"]
    for idx in range(21):
        resp = client_a.post(
            "/api/flashcards/decks",
            json={
                "operation_id": str(uuid4()),
                "title": f"Lote {idx}",
                "mission_id": None,
            },
        )
        assert resp.status_code == 201
    p1 = client_a.get("/api/flashcards/decks").json()
    assert len(p1["items"]) == 20
    assert p1["total_decks"] == 21
    assert p1["next_cursor"] is not None
    p2 = client_a.get(
        "/api/flashcards/decks", params={"cursor": p1["next_cursor"]}
    ).json()
    assert len(p2["items"]) == 1
    assert p2["next_cursor"] is None


def test_download_snapshot_consistente_ordenado_e_isolado(
    contas: dict[str, Any], session: Session
) -> None:
    client_a: TestClient = contas["a"]
    client_b: TestClient = contas["b"]

    deck_vazio = client_a.post(
        "/api/flashcards/decks",
        json={"operation_id": str(uuid4()), "title": "Vazio", "mission_id": None},
    ).json()["id"]
    snap_vazio = client_a.get(f"/api/flashcards/decks/{deck_vazio}/download")
    assert snap_vazio.status_code == 200
    assert snap_vazio.json()["cards"] == []

    deck_id = client_a.post(
        "/api/flashcards/decks",
        json={"operation_id": OP_DECK, "title": "Snapshot", "mission_id": None},
    ).json()["id"]
    ids = client_a.post(
        f"/api/flashcards/decks/{deck_id}/cards",
        json={"operation_id": OP_CARDS, "cards": [CARD_1, CARD_2]},
    ).json()["card_ids"]

    # Primeiro cartao vence depois do segundo: ordenacao deve ser (due_at, id).
    c1 = session.get(Flashcard, ids[0])
    assert c1 is not None
    c1.due_at = NOW + timedelta(days=1)
    session.flush()

    contas["clock"].instante = NOW + timedelta(minutes=10)
    snap = client_a.get(f"/api/flashcards/decks/{deck_id}/download")
    assert snap.status_code == 200
    data = snap.json()
    assert data["schema_version"] == 1
    assert data["schedule_version"] == 1
    assert data["account_id"] == str(contas["user_a"].account_id)
    assert data["generated_at"] == "2026-12-05T14:10:00Z"
    assert data["deck"]["id"] == deck_id
    assert [c["id"] for c in data["cards"]] == [ids[1], ids[0]]

    r_b_alheio = client_b.get(f"/api/flashcards/decks/{deck_id}/download")
    r_b_ausente = client_b.get("/api/flashcards/decks/999999/download")
    assert r_b_alheio.status_code == 404
    assert r_b_alheio.json() == r_b_ausente.json()
    assert r_b_alheio.json()["code"] == "flashcard_nao_encontrado"


def test_concorrencia_real_criacao_de_baralho_e_cartoes(
    banco_migrado: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)

    fabrica = sessionmaker(bind=banco_migrado, expire_on_commit=False)
    with fabrica() as setup:
        user, _sess, raw_cookie = _criar_conta(setup, label="concorrente", now=NOW)
        user_id = user.id
        setup.commit()

    def _override_session() -> Iterator[Session]:
        with fabrica() as s:
            yield s

    flashcards_app.dependency_overrides[get_session] = _override_session
    flashcards_app.dependency_overrides[get_clock] = lambda: lambda: NOW

    try:
        csrf_token = issue_csrf(
            context="session:" + _sha256_token(raw_cookie),
            secret=b"c" * 32,
            now=NOW,
        )
        headers = {"Origin": ORIGIN, "X-CSRF-Token": csrf_token}
        op_deck = str(uuid4())
        op_cards = str(uuid4())

        def post_deck(title: str) -> tuple[int, dict[str, Any]]:
            with TestClient(flashcards_app, base_url=ORIGIN) as c:
                c.cookies.set(
                    SESSION_COOKIE, raw_cookie, domain="study.example.org", path="/"
                )
                r = c.post(
                    "/api/flashcards/decks",
                    json={"operation_id": op_deck, "title": title, "mission_id": None},
                    headers=headers,
                )
                return r.status_code, r.json()

        with ThreadPoolExecutor(max_workers=2) as pool:
            f1 = pool.submit(post_deck, "Mesmo titulo")
            f2 = pool.submit(post_deck, "Mesmo titulo")
            res1, res2 = f1.result(), f2.result()

        assert res1[0] == 201 and res2[0] == 201
        assert res1[1]["id"] == res2[1]["id"]
        deck_id = res1[1]["id"]

        def post_cards() -> tuple[int, dict[str, Any]]:
            with TestClient(flashcards_app, base_url=ORIGIN) as c:
                c.cookies.set(
                    SESSION_COOKIE, raw_cookie, domain="study.example.org", path="/"
                )
                r = c.post(
                    f"/api/flashcards/decks/{deck_id}/cards",
                    json={"operation_id": op_cards, "cards": [CARD_1, CARD_2]},
                    headers=headers,
                )
                return r.status_code, r.json()

        with ThreadPoolExecutor(max_workers=2) as pool:
            c1 = pool.submit(post_cards)
            c2 = pool.submit(post_cards)
            cres1, cres2 = c1.result(), c2.result()

        assert cres1[0] == 201 and cres2[0] == 201
        assert cres1[1] == cres2[1]

        # Concorrencia com mesmo operation_id e corpo divergente -> um 201, um 409.
        op_race = str(uuid4())
        with ThreadPoolExecutor(max_workers=2) as pool:
            d1 = pool.submit(
                lambda: _post_deck_op(raw_cookie, headers, op_race, "Titulo A")
            )
            d2 = pool.submit(
                lambda: _post_deck_op(raw_cookie, headers, op_race, "Titulo B")
            )
            dr1, dr2 = d1.result(), d2.result()
        statuses = sorted([dr1[0], dr2[0]])
        assert statuses == [201, 409]

        with fabrica() as check:
            assert (
                check.scalar(
                    select(func.count())
                    .select_from(FlashcardDeck)
                    .where(FlashcardDeck.user_id == user_id)
                )
                == 2
            )
            assert (
                check.scalar(
                    select(func.count())
                    .select_from(Flashcard)
                    .where(Flashcard.user_id == user_id)
                )
                == 2
            )
            assert (
                check.scalar(
                    select(func.count())
                    .select_from(FlashcardOperation)
                    .where(FlashcardOperation.user_id == user_id)
                )
                == 3
            )
    finally:
        flashcards_app.dependency_overrides.pop(get_session, None)
        flashcards_app.dependency_overrides.pop(get_clock, None)
        with Session(banco_migrado) as cleanup:
            cleanup.execute(
                text("DELETE FROM flashcard_operations WHERE user_id = :u"),
                {"u": user_id},
            )
            cleanup.execute(
                text("DELETE FROM flashcards WHERE user_id = :u"), {"u": user_id}
            )
            cleanup.execute(
                text("DELETE FROM flashcard_decks WHERE user_id = :u"), {"u": user_id}
            )
            cleanup.execute(
                text("DELETE FROM auth_sessions WHERE user_id = :u"), {"u": user_id}
            )
            cleanup.execute(
                text("DELETE FROM user_credentials WHERE user_id = :u"), {"u": user_id}
            )
            cleanup.execute(text("DELETE FROM users WHERE id = :u"), {"u": user_id})
            cleanup.commit()


def _sha256_token(raw: str) -> str:
    from kairyaquest.modules.users.auth_crypto import token_digest

    return token_digest(raw)


def _post_deck_op(
    raw_cookie: str, headers: dict[str, str], op_id: str, title: str
) -> tuple[int, dict[str, Any]]:
    with TestClient(flashcards_app, base_url=ORIGIN) as c:
        c.cookies.set(SESSION_COOKIE, raw_cookie, domain="study.example.org", path="/")
        r = c.post(
            "/api/flashcards/decks",
            json={"operation_id": op_id, "title": title, "mission_id": None},
            headers=headers,
        )
        return r.status_code, r.json()
