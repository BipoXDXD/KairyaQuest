"""Integracao real do modulo flashcards em `kairyaquest.main.app` (A9)."""

from __future__ import annotations

from collections.abc import Callable, Generator, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlsplit
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, select, text
from sqlalchemy.orm import Session, sessionmaker

from kairyaquest.core.clock import Clock, get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_engine, get_session
from kairyaquest.main import app
from kairyaquest.modules.ai_usage.domain import AIPolicy, AIRequestKind
from kairyaquest.modules.ai_usage.service import reserve_ai_request
from kairyaquest.modules.flashcards.dependencies import (
    get_ai_policy,
    get_flashcards_provider,
)
from kairyaquest.modules.flashcards.models import (
    Flashcard,
    FlashcardDeck,
    FlashcardOperation,
    FlashcardReview,
    FlashcardSuggestion,
)
from kairyaquest.modules.flashcards.operations import operation_fingerprint
from kairyaquest.modules.tutoring.dependencies import get_tutoria
from kairyaquest.modules.tutoring.provider import (
    Delta,
    EventoDoProvedor,
    Ferramenta,
    Fim,
    Parada,
    SaidaEstruturada,
    Turno,
)
from kairyaquest.modules.tutoring.service import Tutoria
from kairyaquest.modules.users.auth_crypto import hash_password, token_digest
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE, issue_csrf
from kairyaquest.modules.users.auth_dependencies import get_auth_configuration
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import AuthSession, UserCredential
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.models import User

ORIGIN = "https://study.example.org"
PASSWORD = "FlashcardsMainForte!1"
NOW = datetime(2026, 12, 6, 10, 0, tzinfo=UTC)

OPEN_POLICY = AIPolicy(
    user_daily_requests=10,
    global_daily_requests=100,
    user_daily_tokens=50_000,
    global_daily_tokens=500_000,
    global_requests_per_minute=50,
    global_tokens_per_minute=200_000,
    user_concurrency=2,
    global_concurrency=10,
    reserved_ttl_seconds=120,
)


def _auth_config() -> ConfiguracaoDeAuth:
    return ConfiguracaoDeAuth(
        _env_file=None,
        auth_public_origin=ORIGIN,
        auth_csrf_secret="c" * 32,
        auth_abuse_secret="a" * 32,
    )


class _FlashcardsMainClient(TestClient):
    def __init__(
        self,
        *,
        auth_config: ConfiguracaoDeAuth,
        session_cookie: str,
        clock_fn: Callable[[], datetime],
    ) -> None:
        super().__init__(app, base_url=ORIGIN)
        self._auth_config = auth_config
        self._clock_fn = clock_fn
        self._session_cookie = session_cookie
        self.headers["Origin"] = ORIGIN
        self.cookies.set(
            SESSION_COOKIE, session_cookie, domain="study.example.org", path="/"
        )

    def build_request(self, method: str, url: Any, **kwargs: Any) -> Any:
        path = urlsplit(str(url)).path
        if method.upper() in {"POST", "PUT", "PATCH", "DELETE"} and path.startswith(
            "/api/"
        ):
            self.headers["X-CSRF-Token"] = issue_csrf(
                context="session:" + token_digest(self._session_cookie),
                secret=self._auth_config.auth_csrf_secret.get_secret_value().encode(),  # type: ignore[union-attr]
                now=self._clock_fn(),
            )
        return super().build_request(method, url, **kwargs)


class _FakeProvider:
    def __init__(self, outcome: dict[str, Any] | None) -> None:
        self.outcome = outcome
        self.structured_calls = 0
        self.chat_calls = 0

    def generate_structured(
        self,
        turno: Turno,
        ferramenta: Ferramenta,
        *,
        max_tokens: int,
        label: str,
    ) -> SaidaEstruturada:
        self.structured_calls += 1
        return SaidaEstruturada(self.outcome, None)

    def responder(self, turno: Turno) -> Generator[EventoDoProvedor]:
        self.chat_calls += 1
        yield Delta("Resposta.")
        yield Fim(Parada.TERMINOU)

    def avaliar(
        self, turno: Turno, ferramenta: Ferramenta
    ) -> SaidaEstruturada:  # pragma: no cover
        return SaidaEstruturada(None, None)


class _MainHarness:
    def __init__(self, engine: Engine) -> None:
        self.engine = engine
        self.fabrica: sessionmaker[Session] = sessionmaker(
            bind=engine, expire_on_commit=False
        )
        self.user_ids: list[int] = []

    def create_account(self, label: str) -> tuple[int, str]:
        email = f"a9-{label}-{uuid4().hex[:10]}@example.org"
        with self.fabrica() as session:
            user = User(display_name=f"A9 {label}", state=AccountState.ACTIVE)
            session.add(user)
            session.flush()
            session.add(
                UserCredential(
                    user_id=user.id,
                    canonical_email=email,
                    delivery_email=email,
                    password_hash=hash_password(PASSWORD),
                    email_verified_at=NOW,
                    security_generation=1,
                    created_at=NOW,
                    updated_at=NOW,
                )
            )
            session.commit()
            self.user_ids.append(user.id)
            return user.id, email

    @contextmanager
    def client(
        self,
        email: str,
        *,
        extra_overrides: dict[Callable[..., Any], Callable[..., Any]] | None = None,
        clock: Clock | None = None,
    ) -> Iterator[_FlashcardsMainClient]:
        config = _auth_config()
        effective_clock = (lambda: NOW) if clock is None else clock
        with self.fabrica() as session:
            _, raw, _ = create_session(
                session,
                email=email,
                password=PASSWORD,
                config=config,
                clock=effective_clock,
            )
            session.commit()

        def _req_session() -> Iterator[Session]:
            with self.fabrica() as s:
                yield s

        overrides: dict[Callable[..., Any], Callable[..., Any]] = {
            get_engine: lambda: self.engine,
            get_session: _req_session,
            get_clock: lambda: effective_clock,
            get_auth_configuration: lambda: config,
        }
        if extra_overrides:
            overrides.update(extra_overrides)
        previous = app.dependency_overrides.copy()
        app.dependency_overrides.update(overrides)
        try:
            with _FlashcardsMainClient(
                auth_config=config, session_cookie=raw, clock_fn=effective_clock
            ) as client:
                yield client
        finally:
            app.dependency_overrides.clear()
            app.dependency_overrides.update(previous)

    def cleanup(self) -> None:
        with self.fabrica() as session:
            if self.user_ids:
                session.execute(
                    delete(FlashcardSuggestion).where(
                        FlashcardSuggestion.user_id.in_(self.user_ids)
                    )
                )
                session.execute(
                    delete(FlashcardReview).where(
                        FlashcardReview.user_id.in_(self.user_ids)
                    )
                )
                session.execute(
                    delete(FlashcardOperation).where(
                        FlashcardOperation.user_id.in_(self.user_ids)
                    )
                )
                session.execute(
                    delete(Flashcard).where(Flashcard.user_id.in_(self.user_ids))
                )
                session.execute(
                    delete(FlashcardDeck).where(
                        FlashcardDeck.user_id.in_(self.user_ids)
                    )
                )
            session.execute(text("DELETE FROM ai_reservations"))
            session.execute(text("DELETE FROM ai_usage_buckets"))
            if self.user_ids:
                session.execute(
                    delete(AuthSession).where(AuthSession.user_id.in_(self.user_ids))
                )
                session.execute(
                    delete(UserCredential).where(
                        UserCredential.user_id.in_(self.user_ids)
                    )
                )
                session.execute(delete(User).where(User.id.in_(self.user_ids)))
            session.commit()


@pytest.fixture
def harness(banco_migrado: Engine) -> Iterator[_MainHarness]:
    item = _MainHarness(banco_migrado)
    try:
        yield item
    finally:
        item.cleanup()


def test_fluxo_completo_flashcards_e_handlers_montados_no_main_app(
    harness: _MainHarness,
) -> None:
    _user_id, email = harness.create_account("crud-sync")
    op_deck = str(uuid4())
    op_cards = str(uuid4())
    op_sync = str(uuid4())

    with harness.client(email) as client:
        created = client.post(
            "/api/flashcards/decks",
            json={"operation_id": op_deck, "title": "Estruturas"},
        )
        assert created.status_code == 201
        assert created.headers.get("cache-control") == "private, no-store"
        deck_id = created.json()["id"]

        # Conflito de idempotencia -> 409 flashcard_operacao_reutilizada
        reused = client.post(
            "/api/flashcards/decks",
            json={"operation_id": op_deck, "title": "Outro titulo"},
        )
        assert reused.status_code == 409
        assert reused.json()["code"] == "flashcard_operacao_reutilizada"
        assert reused.headers.get("cache-control") == "private, no-store"

        listed = client.get("/api/flashcards/decks")
        assert listed.status_code == 200
        assert [d["id"] for d in listed.json()["items"]] == [deck_id]

        cards = client.post(
            f"/api/flashcards/decks/{deck_id}/cards",
            json={
                "operation_id": op_cards,
                "cards": [
                    {"question": "O que e pilha?", "answer": "LIFO", "subject": "ED"}
                ],
            },
        )
        assert cards.status_code == 201
        card_id = cards.json()["card_ids"][0]

        patched = client.patch(
            f"/api/flashcards/cards/{card_id}",
            json={
                "expected_content_version": 1,
                "question": "O que e stack?",
                "answer": "LIFO",
                "subject": "ED",
            },
        )
        assert patched.status_code == 200
        assert patched.json()["content_version"] == 2
        review_version = patched.json()["review_version"]

        # Versao desatualizada -> 409 flashcard_conteudo_alterado
        stale = client.patch(
            f"/api/flashcards/cards/{card_id}",
            json={
                "expected_content_version": 1,
                "question": "X",
                "answer": "Y",
                "subject": "ED",
            },
        )
        assert stale.status_code == 409
        assert stale.json()["code"] == "flashcard_conteudo_alterado"

        dl = client.get(f"/api/flashcards/decks/{deck_id}/download")
        assert dl.status_code == 200
        assert dl.json()["deck"]["id"] == deck_id

        # Baralho inexistente -> 404 flashcard_nao_encontrado
        missing = client.get("/api/flashcards/decks/999999/download")
        assert missing.status_code == 404
        assert missing.json()["code"] == "flashcard_nao_encontrado"

        synced = client.post(
            "/api/flashcards/reviews/sync",
            json={
                "events": [
                    {
                        "operation_id": op_sync,
                        "card_id": card_id,
                        "expected_content_version": 2,
                        "expected_review_version": review_version,
                        "result": "remembered",
                        "reviewed_at": (NOW + timedelta(seconds=5)).isoformat(),
                    }
                ]
            },
        )
        assert synced.status_code == 200
        assert synced.json()["results"][0]["status"] == "applied"


def test_sugestoes_flashcards_no_main_app_com_politica_real_e_handlers_a7(
    harness: _MainHarness, monkeypatch: pytest.MonkeyPatch, tmp_path: Any
) -> None:
    import os

    user_id, email = harness.create_account("sugestoes-main")
    for name in list(os.environ):
        if name.startswith("KAIRYAQUEST_AI_"):
            monkeypatch.delenv(name, raising=False)
    monkeypatch.chdir(tmp_path)
    # Fora do `.env`, a janela da resposta ainda le `Settings`; a engine e do harness.
    monkeypatch.setenv("KAIRYAQUEST_DATABASE_URL", "postgresql+psycopg://u:p@h/d")

    provider = _FakeProvider(
        {"candidates": [{"question": "Q1", "answer": "A1", "subject": "ED"}]}
    )

    # 1. Sem override de get_ai_policy: default fechado -> 503 ai_unavailable
    with harness.client(
        email, extra_overrides={get_flashcards_provider: lambda: provider}
    ) as client:
        closed_resp = client.post(
            "/api/flashcards/suggestions",
            json={
                "operation_id": str(uuid4()),
                "subject": "ED",
                "source_text": "Pilha segue LIFO.",
                "count": 1,
            },
        )
        assert closed_resp.status_code == 503
        assert closed_resp.json()["code"] == "ai_unavailable"
        assert closed_resp.headers.get("cache-control") == "private, no-store"
        assert provider.structured_calls == 0

    # 2. Sem provedor configurado com politica aberta -> 503 provedor_nao_configurado
    with harness.client(
        email,
        extra_overrides={
            get_ai_policy: lambda: OPEN_POLICY,
            get_flashcards_provider: lambda: None,
        },
    ) as client:
        no_prov = client.post(
            "/api/flashcards/suggestions",
            json={
                "operation_id": str(uuid4()),
                "subject": "ED",
                "source_text": "Pilha segue LIFO.",
                "count": 1,
            },
        )
        assert no_prov.status_code == 503
        assert no_prov.json()["code"] == "provedor_nao_configurado"

    # 3. Falha do provedor -> 503 flashcard_sugestao_indisponivel
    failing_provider = _FakeProvider(None)
    op_fail = str(uuid4())
    with harness.client(
        email,
        extra_overrides={
            get_ai_policy: lambda: OPEN_POLICY,
            get_flashcards_provider: lambda: failing_provider,
        },
    ) as client:
        r_fail = client.post(
            "/api/flashcards/suggestions",
            json={
                "operation_id": op_fail,
                "subject": "ED",
                "source_text": "Texto",
                "count": 1,
            },
        )
        assert r_fail.status_code == 503
        assert r_fail.json()["code"] == "flashcard_sugestao_indisponivel"

    # 4. Conflito de fingerprint A7 -> 409 ai_operation_reused
    op_a7 = str(uuid4())
    with harness.fabrica() as s:
        reserve_ai_request(
            s,
            user_id=user_id,
            kind=AIRequestKind.CARD_GENERATION,
            operation_id=op_a7,
            fingerprint=operation_fingerprint(
                "suggest_flashcards",
                {"subject": "ED", "source_text": "Outro", "count": 1},
            ),
            estimated_input_tokens=10,
            max_output_tokens=100,
            policy=OPEN_POLICY,
            clock=lambda: NOW,
        )
        s.commit()

    with harness.client(
        email,
        extra_overrides={
            get_ai_policy: lambda: OPEN_POLICY,
            get_flashcards_provider: lambda: provider,
        },
    ) as client:
        r_conflict = client.post(
            "/api/flashcards/suggestions",
            json={
                "operation_id": op_a7,
                "subject": "ED",
                "source_text": "Texto diferente",
                "count": 1,
            },
        )
        assert r_conflict.status_code == 409
        assert r_conflict.json()["code"] == "ai_operation_reused"

    # 5. Orcamento compartilhado (user_daily_requests=2): sugestao+chat -> 429
    with harness.fabrica() as s:
        s.execute(
            delete(FlashcardSuggestion).where(FlashcardSuggestion.user_id == user_id)
        )
        s.execute(text("DELETE FROM ai_reservations"))
        s.execute(text("DELETE FROM ai_usage_buckets"))
        s.commit()

    shared_policy = AIPolicy(
        user_daily_requests=2,
        global_daily_requests=100,
        user_daily_tokens=50_000,
        global_daily_tokens=500_000,
        global_requests_per_minute=50,
        global_tokens_per_minute=200_000,
        user_concurrency=2,
        global_concurrency=10,
        reserved_ttl_seconds=120,
    )
    tutoria = Tutoria(
        provedor=provider,
        historico=20,
        limite=timedelta(seconds=60),
        modelo="fake",
        turnos_por_dia=60,
        politica_ia=shared_policy,
    )
    with harness.client(
        email,
        extra_overrides={
            get_ai_policy: lambda: shared_policy,
            get_flashcards_provider: lambda: provider,
            get_tutoria: lambda: tutoria,
        },
    ) as client:
        sug_ok = client.post(
            "/api/flashcards/suggestions",
            json={
                "operation_id": str(uuid4()),
                "subject": "ED",
                "source_text": "Fila segue FIFO.",
                "count": 1,
            },
        )
        assert sug_ok.status_code == 200
        assert sug_ok.json()["status"] == "ready"
        assert sug_ok.json()["candidates"][0]["question"] == "Q1"

        chat_ok = client.post(
            "/api/tutoring/messages",
            json={"client_message_id": "a9-chat-1", "content": "Oi"},
        )
        assert chat_ok.status_code == 200

        sug_429 = client.post(
            "/api/flashcards/suggestions",
            json={
                "operation_id": str(uuid4()),
                "subject": "ED",
                "source_text": "Arvore binaria.",
                "count": 1,
            },
        )
        assert sug_429.status_code == 429
        assert sug_429.json()["code"] == "ai_limit_exceeded"
        assert int(sug_429.headers["Retry-After"]) >= 1

    # Limpar TutorMessage do chat criado por este usuario antes do cleanup de User
    with harness.fabrica() as s:
        from kairyaquest.modules.tutoring.models import TutorMessage

        s.execute(delete(TutorMessage).where(TutorMessage.user_id == user_id))
        s.commit()
    with harness.fabrica() as s:
        assert (
            s.scalar(select(Flashcard.id).where(Flashcard.user_id == user_id)) is None
        )
