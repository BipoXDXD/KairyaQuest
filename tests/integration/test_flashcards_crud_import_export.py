"""Testes de integracao de CRUD, soft-archive, sync e import/export."""

from __future__ import annotations

import csv
import io
import json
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
from kairyaquest.main import app as main_app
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
from kairyaquest.modules.users import auth_errors
from kairyaquest.modules.users.auth_crypto import hash_password
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import AuthSession, UserCredential
from kairyaquest.modules.users.auth_router import router as auth_router
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.models import User

ORIGIN = "https://study.example.org"
PASSWORD = "uma frase longa exclusiva para testes crud e portabilidade"
NOW = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)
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


crud_app = _build_test_app()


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
    client.headers.update(
        {
            "Origin": ORIGIN,
            "X-CSRF-Token": csrf.json()["csrf_token"],
            "Content-Type": "application/json",
        }
    )


@pytest.fixture
def relogio() -> Iterator[Relogio]:
    clock = Relogio(NOW)
    crud_app.dependency_overrides[get_clock] = lambda: clock
    yield clock
    crud_app.dependency_overrides.pop(get_clock, None)


@pytest.fixture
def env_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)


@pytest.fixture
def contas(
    session: Session, relogio: Relogio, env_auth: None
) -> Iterator[dict[str, Any]]:
    crud_app.dependency_overrides[get_session] = lambda: session
    user_a, sess_a, raw_a = _criar_conta(session, label="crud-a", now=NOW)
    user_b, sess_b, raw_b = _criar_conta(session, label="crud-b", now=NOW)
    with (
        TestClient(crud_app, base_url=ORIGIN) as client_a,
        TestClient(crud_app, base_url=ORIGIN) as client_b,
        TestClient(crud_app, base_url=ORIGIN) as anon,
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
            crud_app.dependency_overrides.pop(get_session, None)


def _criar_baralho_e_cartoes(
    client: TestClient, title: str, cards: list[dict[str, str]]
) -> tuple[int, list[int]]:
    deck_id = client.post(
        "/api/flashcards/decks",
        json={"operation_id": str(uuid4()), "title": title, "mission_id": None},
    ).json()["id"]
    card_ids = client.post(
        f"/api/flashcards/decks/{deck_id}/cards",
        json={"operation_id": str(uuid4()), "cards": cards},
    ).json()["card_ids"]
    return int(deck_id), [int(cid) for cid in card_ids]


def test_novas_rotas_exigem_auth_e_csrf(contas: dict[str, Any]) -> None:
    anon: TestClient = contas["anon"]
    client_a: TestClient = contas["a"]

    assert anon.get("/api/flashcards/decks/1/export").status_code == 401
    for method, url, body in [
        (
            "PATCH",
            "/api/flashcards/decks/1",
            {"title": "X", "expected_content_version": 1},
        ),
        ("DELETE", "/api/flashcards/decks/1", None),
        ("DELETE", "/api/flashcards/cards/1", None),
        (
            "POST",
            "/api/flashcards/decks/import",
            {
                "operation_id": str(uuid4()),
                "format": "csv",
                "title": "T",
                "payload": "Q,A,S",
            },
        ),
    ]:
        r_anon = anon.request(
            method,
            url,
            json=body,
            headers={"Origin": ORIGIN, "Content-Type": "application/json"},
        )
        assert r_anon.status_code == 401
        r_csrf = client_a.request(
            method,
            url,
            json=body,
            headers={"X-CSRF-Token": "invalido"},
        )
        assert r_csrf.status_code == 403


def test_patch_deck_renomeia_controla_versao_e_isola_conta(
    contas: dict[str, Any],
) -> None:
    client_a: TestClient = contas["a"]
    client_b: TestClient = contas["b"]
    deck_id, _ = _criar_baralho_e_cartoes(client_a, "Original", [CARD_1])

    contas["clock"].instante = NOW + timedelta(minutes=10)
    r_ok = client_a.patch(
        f"/api/flashcards/decks/{deck_id}",
        json={"title": "Renomeado", "expected_content_version": 1},
    )
    assert r_ok.status_code == 200
    body = r_ok.json()
    assert body["title"] == "Renomeado"
    assert body["content_version"] == 2
    assert body["updated_at"] == "2026-12-06T14:10:00Z"

    r_conflict = client_a.patch(
        f"/api/flashcards/decks/{deck_id}",
        json={"title": "Antigo", "expected_content_version": 1},
    )
    assert r_conflict.status_code == 409
    assert r_conflict.json()["code"] == "flashcard_conteudo_alterado"

    r_other = client_b.patch(
        f"/api/flashcards/decks/{deck_id}",
        json={"title": "Alheio", "expected_content_version": 2},
    )
    r_missing = client_a.patch(
        "/api/flashcards/decks/999999",
        json={"title": "Ausente", "expected_content_version": 1},
    )
    assert r_other.status_code == 404
    assert r_other.json() == r_missing.json()


def test_archive_card_e_deck_preservam_historico_e_excluem_de_leituras(
    contas: dict[str, Any], session: Session
) -> None:
    client_a: TestClient = contas["a"]
    client_b: TestClient = contas["b"]
    deck_id, [card_1, card_2] = _criar_baralho_e_cartoes(
        client_a, "Estruturas", [CARD_1, CARD_2]
    )

    # Registra uma revisao em card_1 antes do arquivamento.
    r_sync_1 = client_a.post(
        "/api/flashcards/reviews/sync",
        json={
            "events": [
                {
                    "operation_id": str(uuid4()),
                    "card_id": card_1,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "remembered",
                    "reviewed_at": "2026-12-06T14:00:00Z",
                }
            ]
        },
    )
    assert r_sync_1.status_code == 200

    # Arquiva card_1 -> 200 e isola de list/snapshot/export/patch/delete repetido.
    contas["clock"].instante = NOW + timedelta(minutes=5)
    r_del_card = client_a.delete(f"/api/flashcards/cards/{card_1}")
    assert r_del_card.status_code == 200
    assert r_del_card.json() == {
        "id": card_1,
        "deck_id": deck_id,
        "archived_at": "2026-12-06T14:05:00Z",
    }
    assert client_b.delete(f"/api/flashcards/cards/{card_2}").status_code == 404
    assert client_a.delete(f"/api/flashcards/cards/{card_1}").status_code == 404
    assert (
        client_a.patch(
            f"/api/flashcards/cards/{card_1}",
            json={**CARD_1, "expected_content_version": 2},
        ).status_code
        == 404
    )

    listed = client_a.get("/api/flashcards/decks").json()
    assert listed["total_decks"] == 1
    assert listed["items"][0]["card_count"] == 1
    assert listed["items"][0]["due_count"] == 1

    snap = client_a.get(f"/api/flashcards/decks/{deck_id}/download").json()
    assert [c["id"] for c in snap["cards"]] == [card_2]

    # Arquiva o baralho -> arquiva card_2 ativo; card_1 preserva timestamp anterior.
    contas["clock"].instante = NOW + timedelta(minutes=15)
    r_del_deck = client_a.delete(f"/api/flashcards/decks/{deck_id}")
    assert r_del_deck.status_code == 200
    assert r_del_deck.json() == {
        "id": deck_id,
        "archived_at": "2026-12-06T14:15:00Z",
    }
    assert client_b.delete(f"/api/flashcards/decks/{deck_id}").status_code == 404
    assert client_a.delete(f"/api/flashcards/decks/{deck_id}").status_code == 404
    assert (
        client_a.patch(
            f"/api/flashcards/decks/{deck_id}",
            json={"title": "Depois", "expected_content_version": 2},
        ).status_code
        == 404
    )
    assert (
        client_a.post(
            f"/api/flashcards/decks/{deck_id}/cards",
            json={"operation_id": str(uuid4()), "cards": [CARD_1]},
        ).status_code
        == 404
    )
    assert client_a.get(f"/api/flashcards/decks/{deck_id}/download").status_code == 404
    assert client_a.get(f"/api/flashcards/decks/{deck_id}/export").status_code == 404
    assert client_a.delete(f"/api/flashcards/cards/{card_2}").status_code == 404

    listed_after = client_a.get("/api/flashcards/decks").json()
    assert listed_after["total_decks"] == 0
    assert listed_after["items"] == []

    session.expire_all()
    c1_db = session.get(Flashcard, card_1)
    c2_db = session.get(Flashcard, card_2)
    deck_db = session.get(FlashcardDeck, deck_id)
    assert c1_db is not None and c2_db is not None and deck_db is not None
    assert c1_db.archived_at == NOW + timedelta(minutes=5)
    assert c1_db.content_version == 2
    assert c2_db.archived_at == NOW + timedelta(minutes=15)
    assert c2_db.content_version == 2
    assert deck_db.archived_at == NOW + timedelta(minutes=15)
    assert deck_db.content_version == 2
    assert (
        session.scalar(
            select(func.count())
            .select_from(FlashcardReview)
            .where(FlashcardReview.card_id == card_1)
        )
        == 1
    )


def test_sync_reviews_em_cartao_ou_baralho_arquivado_gera_conflict_sem_desarquivar(
    contas: dict[str, Any], session: Session
) -> None:
    client_a: TestClient = contas["a"]
    deck_active, [card_active, card_archived] = _criar_baralho_e_cartoes(
        client_a, "Ativo", [CARD_1, CARD_2]
    )
    assert client_a.delete(f"/api/flashcards/cards/{card_archived}").status_code == 200

    # Simula baralho arquivado com cartao cujo archived_at ainda seria nulo
    # para validar a checagem defensiva de deck arquivado em sync_reviews.
    deck_arch_id, [card_in_arch_deck] = _criar_baralho_e_cartoes(
        client_a, "Baralho Arquivado", [CARD_1]
    )
    deck_arch_row = session.get(FlashcardDeck, deck_arch_id)
    assert deck_arch_row is not None
    deck_arch_row.archived_at = NOW + timedelta(minutes=1)
    session.flush()

    op_arch = str(uuid4())
    op_deck_arch = str(uuid4())
    op_ok = str(uuid4())
    contas["clock"].instante = NOW + timedelta(minutes=5)
    r_sync = client_a.post(
        "/api/flashcards/reviews/sync",
        json={
            "events": [
                {
                    "operation_id": op_arch,
                    "card_id": card_archived,
                    "expected_content_version": 2,
                    "expected_review_version": 0,
                    "result": "remembered",
                    "reviewed_at": "2026-12-06T14:04:00Z",
                },
                {
                    "operation_id": op_deck_arch,
                    "card_id": card_in_arch_deck,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "remembered",
                    "reviewed_at": "2026-12-06T14:04:00Z",
                },
                {
                    "operation_id": op_ok,
                    "card_id": card_active,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "remembered",
                    "reviewed_at": "2026-12-06T14:04:00Z",
                },
            ]
        },
    )
    assert r_sync.status_code == 200
    body = r_sync.json()
    assert [(r["status"], r["reason"], r["effective_at"]) for r in body["results"]] == [
        ("conflict", "content_changed", None),
        ("conflict", "content_changed", None),
        ("applied", None, "2026-12-06T14:04:00Z"),
    ]
    assert [c["id"] for c in body["cards"]] == [card_active]

    session.expire_all()
    c_arch_db = session.get(Flashcard, card_archived)
    assert c_arch_db is not None and c_arch_db.archived_at is not None
    assert c_arch_db.review_version == 0
    assert deck_active > 0


def test_export_json_tsv_csv_headers_e_protecao_contra_formula_injection(
    contas: dict[str, Any],
) -> None:
    client_a: TestClient = contas["a"]
    client_b: TestClient = contas["b"]
    deck_id, [card_1, card_2] = _criar_baralho_e_cartoes(
        client_a,
        "Seguranca",
        [
            {"question": "=1+1", "answer": "  +cmd", "subject": "\t@evil"},
            {"question": "Arquivado", "answer": "Nao sai", "subject": "ED"},
        ],
    )
    assert client_a.delete(f"/api/flashcards/cards/{card_2}").status_code == 200

    r_json = client_a.get(f"/api/flashcards/decks/{deck_id}/export?format=json")
    assert r_json.status_code == 200
    assert r_json.headers["content-type"] == "application/json; charset=utf-8"
    assert r_json.headers["cache-control"] == "private, no-store"
    assert r_json.headers["x-content-type-options"] == "nosniff"
    assert (
        r_json.headers["content-disposition"]
        == f'attachment; filename="deck-{deck_id}.json"'
    )
    exported_json = r_json.json()
    assert exported_json == {
        "schema_version": 1,
        "exported_at": "2026-12-06T14:00:00Z",
        "title": "Seguranca",
        "cards": [{"question": "=1+1", "answer": "  +cmd", "subject": "\t@evil"}],
    }

    r_csv = client_a.get(f"/api/flashcards/decks/{deck_id}/export?format=csv")
    assert r_csv.status_code == 200
    assert r_csv.headers["content-type"] == "text/csv; charset=utf-8"
    assert (
        r_csv.headers["content-disposition"]
        == f'attachment; filename="deck-{deck_id}.csv"'
    )
    csv_rows = list(csv.reader(io.StringIO(r_csv.text, newline=""), delimiter=","))
    assert csv_rows == [
        ["question", "answer", "subject"],
        ["'=1+1", "'  +cmd", "'\t@evil"],
    ]

    r_tsv = client_a.get(f"/api/flashcards/decks/{deck_id}/export?format=tsv")
    assert r_tsv.status_code == 200
    assert r_tsv.headers["content-type"] == "text/tab-separated-values; charset=utf-8"
    assert (
        r_tsv.headers["content-disposition"]
        == f'attachment; filename="deck-{deck_id}.tsv"'
    )
    tsv_rows = list(csv.reader(io.StringIO(r_tsv.text, newline=""), delimiter="\t"))
    assert tsv_rows == [
        ["question", "answer", "subject"],
        ["'=1+1", "'  +cmd", "'\t@evil"],
    ]

    assert (
        client_a.get(f"/api/flashcards/decks/{deck_id}/export?format=xml").status_code
        == 422
    )
    assert client_b.get(f"/api/flashcards/decks/{deck_id}/export").status_code == 404
    assert card_1 > 0


def test_import_json_csv_tsv_idempotencia_replay_e_validacao(
    contas: dict[str, Any], session: Session
) -> None:
    client_a: TestClient = contas["a"]

    # 1. Import JSON valido e idempotencia.
    op_json = str(uuid4())
    json_payload = json.dumps(
        {
            "schema_version": 1,
            "exported_at": "2026-12-06T12:00:00Z",
            "title": "Importado JSON",
            "cards": [CARD_1, CARD_2],
        }
    )
    req_json = {
        "operation_id": op_json,
        "format": "json",
        "payload": json_payload,
    }
    r1 = client_a.post("/api/flashcards/decks/import", json=req_json)
    assert r1.status_code == 201
    b1 = r1.json()
    assert b1["operation_id"] == op_json
    assert b1["deck"]["title"] == "Importado JSON"
    assert b1["imported_count"] == 2
    assert len(b1["card_ids"]) == 2
    assert b1["card_ids"] == sorted(b1["card_ids"])

    op_row = session.scalar(
        select(FlashcardOperation).where(
            FlashcardOperation.user_id == contas["user_a"].id,
            FlashcardOperation.operation_id == UUID(op_json),
        )
    )
    assert op_row is not None
    assert op_row.kind == "import_deck"
    assert op_row.result_ids == b1["card_ids"]

    r_replay = client_a.post("/api/flashcards/decks/import", json=req_json)
    assert r_replay.status_code == 201
    assert r_replay.json() == b1

    # Reuso do operation_id com payload diferente -> 409.
    r_reuse = client_a.post(
        "/api/flashcards/decks/import",
        json={**req_json, "title": "Outro Titulo"},
    )
    assert r_reuse.status_code == 409
    assert r_reuse.json()["code"] == "flashcard_operacao_reutilizada"

    # 2. Import TSV 2 colunas com default_subject e 100 cartoes no limite.
    tsv_100 = "\n".join(f"Pergunta {i}\tResposta {i}" for i in range(100))
    r_tsv = client_a.post(
        "/api/flashcards/decks/import",
        json={
            "operation_id": str(uuid4()),
            "format": "tsv",
            "title": "Lote 100",
            "default_subject": "Algoritmos",
            "payload": tsv_100,
        },
    )
    assert r_tsv.status_code == 201
    assert r_tsv.json()["imported_count"] == 100
    assert len(r_tsv.json()["card_ids"]) == 100

    # 3. Payload invalido (NUL, sem subject, JSON ruim, >262144 bytes) -> 422.
    decks_antes = session.scalar(select(func.count()).select_from(FlashcardDeck))
    for bad_req in [
        {
            "operation_id": str(uuid4()),
            "format": "csv",
            "title": "NUL",
            "payload": "Q,A,S\x00",
        },
        {
            "operation_id": str(uuid4()),
            "format": "csv",
            "title": "Sem subject",
            "payload": "Q,A",
        },
        {
            "operation_id": str(uuid4()),
            "format": "json",
            "payload": "{malformado",
        },
        {
            "operation_id": str(uuid4()),
            "format": "csv",
            "title": "Grande UTF-8",
            "payload": "á" * 150_000,
        },
    ]:
        r_bad = client_a.post("/api/flashcards/decks/import", json=bad_req)
        assert r_bad.status_code == 422
        assert r_bad.json()["code"] == "flashcard_importacao_invalida"
    total_depois = session.scalar(select(func.count()).select_from(FlashcardDeck))
    assert total_depois == decks_antes


def test_import_deck_replay_preserva_lote_original_mesmo_acima_de_100_cartoes(
    contas: dict[str, Any],
) -> None:
    client_a: TestClient = contas["a"]
    op_import = str(uuid4())
    req_import = {
        "operation_id": op_import,
        "format": "tsv",
        "title": "Lote Cheio",
        "default_subject": "ED",
        "payload": "\n".join(f"Pergunta {i}\tResposta {i}" for i in range(100)),
    }
    r_import = client_a.post("/api/flashcards/decks/import", json=req_import)
    assert r_import.status_code == 201
    imported = r_import.json()
    deck_id = imported["deck"]["id"]
    assert imported["imported_count"] == 100
    assert len(imported["card_ids"]) == 100

    r_extra = client_a.post(
        f"/api/flashcards/decks/{deck_id}/cards",
        json={"operation_id": str(uuid4()), "cards": [CARD_1, CARD_2]},
    )
    assert r_extra.status_code == 201
    extra_ids = r_extra.json()["card_ids"]
    assert len(extra_ids) == 2

    r_replay = client_a.post("/api/flashcards/decks/import", json=req_import)
    assert r_replay.status_code == 201
    assert r_replay.json() == imported
    assert set(r_replay.json()["card_ids"]).isdisjoint(extra_ids)

    snap = client_a.get(f"/api/flashcards/decks/{deck_id}/download")
    assert snap.status_code == 200
    assert len(snap.json()["cards"]) == 102


def test_main_app_registra_novas_rotas_e_handler_422() -> None:
    paths = main_app.openapi()["paths"]
    assert "post" in paths["/api/flashcards/decks/import"]
    assert "get" in paths["/api/flashcards/decks/{deck_id}/export"]
    assert "patch" in paths["/api/flashcards/decks/{deck_id}"]
    assert "delete" in paths["/api/flashcards/decks/{deck_id}"]
    assert "delete" in paths["/api/flashcards/cards/{card_id}"]
