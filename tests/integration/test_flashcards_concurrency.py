"""Concorrencia real em PostgreSQL para sync de flashcards sem aplicacao dupla."""

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select, text
from sqlalchemy.orm import Session, sessionmaker

from integration.palco_da_exclusao import Palco, pid_de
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
from kairyaquest.modules.flashcards.errors import FlashcardOperacaoReutilizadaError
from kairyaquest.modules.flashcards.models import Flashcard, FlashcardReview
from kairyaquest.modules.flashcards.router import (
    register_flashcards_exception_handlers,
)
from kairyaquest.modules.flashcards.router import router as flashcards_router
from kairyaquest.modules.flashcards.schemas import ReviewEvent
from kairyaquest.modules.flashcards.sync import sync_reviews
from kairyaquest.modules.progression.models import XpEntry
from kairyaquest.modules.users import auth_errors
from kairyaquest.modules.users.auth_crypto import hash_password, token_digest
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE, issue_csrf
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import UserCredential
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.models import User

ORIGIN = "https://study.example.org"
PASSWORD = "ConcorrenciaForte!1"
NOW = datetime(2026, 12, 5, 18, 0, tzinfo=UTC)
CARD_A = {"question": "Q1", "answer": "A1", "subject": "ED"}
CARD_B = {"question": "Q2", "answer": "A2", "subject": "ED"}


def _build_app() -> FastAPI:
    app = FastAPI(dependencies=[Depends(exigir_json_na_mutacao)])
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


concurrency_app = _build_app()


def _setup_user_and_cards(
    engine: Engine,
) -> tuple[int, str, int, int]:
    fabrica = sessionmaker(bind=engine, expire_on_commit=False)
    with fabrica() as s:
        user = User(display_name="race-sync", state=AccountState.ACTIVE)
        s.add(user)
        s.flush()
        email = f"race-{uuid4()}@example.org"
        s.add(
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
        s.flush()
        _sess, raw_cookie, _ = create_session(
            s,
            email=email,
            password=PASSWORD,
            config=ConfiguracaoDeAuth(),
            clock=lambda: NOW,
        )
        s.commit()
        user_id = user.id

    csrf = issue_csrf(
        context="session:" + token_digest(raw_cookie),
        secret=b"c" * 32,
        now=NOW,
    )
    headers = {"Origin": ORIGIN, "X-CSRF-Token": csrf}
    with TestClient(concurrency_app, base_url=ORIGIN) as c:
        c.cookies.set(SESSION_COOKIE, raw_cookie, domain="study.example.org", path="/")
        deck_id = c.post(
            "/api/flashcards/decks",
            json={"operation_id": str(uuid4()), "title": "Race", "mission_id": None},
            headers=headers,
        ).json()["id"]
        card_ids = c.post(
            f"/api/flashcards/decks/{deck_id}/cards",
            json={"operation_id": str(uuid4()), "cards": [CARD_A, CARD_B]},
            headers=headers,
        ).json()["card_ids"]
    return user_id, raw_cookie, int(card_ids[0]), int(card_ids[1])


def _post_sync(
    raw_cookie: str,
    headers: dict[str, str],
    events: list[dict[str, Any]],
) -> tuple[int, dict[str, Any]]:
    with TestClient(concurrency_app, base_url=ORIGIN) as c:
        c.cookies.set(SESSION_COOKIE, raw_cookie, domain="study.example.org", path="/")
        r = c.post(
            "/api/flashcards/reviews/sync", json={"events": events}, headers=headers
        )
        return r.status_code, r.json()


@dataclass(frozen=True)
class Disputa:
    """Uma conta real com dois cartoes ainda sem revisao."""

    fabrica: sessionmaker[Session]
    user_id: int
    raw_cookie: str
    card_1: int
    card_2: int


@pytest.fixture
def disputa(
    banco_migrado: Engine, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Disputa]:
    """Commita de verdade, para outras conexoes enxergarem, e apaga no fim."""
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)

    fabrica = sessionmaker(bind=banco_migrado, expire_on_commit=False)

    def _override_session() -> Iterator[Session]:
        with fabrica() as s:
            yield s

    concurrency_app.dependency_overrides[get_session] = _override_session
    concurrency_app.dependency_overrides[get_clock] = lambda: lambda: NOW
    user_id = 0
    try:
        user_id, raw_cookie, card_1, card_2 = _setup_user_and_cards(banco_migrado)
        yield Disputa(fabrica, user_id, raw_cookie, card_1, card_2)
    finally:
        concurrency_app.dependency_overrides.pop(get_session, None)
        concurrency_app.dependency_overrides.pop(get_clock, None)
        if user_id:
            with Session(banco_migrado) as cleanup:
                cleanup.execute(
                    text("DELETE FROM flashcard_reviews WHERE user_id = :u"),
                    {"u": user_id},
                )
                cleanup.execute(
                    text("DELETE FROM flashcard_operations WHERE user_id = :u"),
                    {"u": user_id},
                )
                cleanup.execute(
                    text("DELETE FROM flashcards WHERE user_id = :u"), {"u": user_id}
                )
                cleanup.execute(
                    text("DELETE FROM flashcard_decks WHERE user_id = :u"),
                    {"u": user_id},
                )
                cleanup.execute(
                    text("DELETE FROM auth_sessions WHERE user_id = :u"),
                    {"u": user_id},
                )
                cleanup.execute(
                    text("DELETE FROM user_credentials WHERE user_id = :u"),
                    {"u": user_id},
                )
                cleanup.execute(text("DELETE FROM users WHERE id = :u"), {"u": user_id})
                cleanup.commit()


def test_disputa_mesma_versao(disputa: Disputa) -> None:
    fabrica, raw_cookie = disputa.fabrica, disputa.raw_cookie
    card_1, card_2 = disputa.card_1, disputa.card_2
    csrf = issue_csrf(
        context="session:" + token_digest(raw_cookie),
        secret=b"c" * 32,
        now=NOW,
    )
    headers = {"Origin": ORIGIN, "X-CSRF-Token": csrf}

    # 1. Dois dispositivos disputam a mesma versao (v0) com operacoes distintas:
    #    exatamente um aplica e o outro recebe conflict review_changed.
    op_dev_1 = str(uuid4())
    op_dev_2 = str(uuid4())
    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(
            _post_sync,
            raw_cookie,
            headers,
            [
                {
                    "operation_id": op_dev_1,
                    "card_id": card_1,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T18:00:00Z",
                }
            ],
        )
        f2 = pool.submit(
            _post_sync,
            raw_cookie,
            headers,
            [
                {
                    "operation_id": op_dev_2,
                    "card_id": card_1,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "again",
                    "reviewed_at": "2026-12-05T18:00:00Z",
                }
            ],
        )
        r1, r2 = f1.result(), f2.result()

    assert r1[0] == 200 and r2[0] == 200
    statuses = sorted([r1[1]["results"][0]["status"], r2[1]["results"][0]["status"]])
    assert statuses == ["applied", "conflict"]
    reasons = {r1[1]["results"][0]["reason"], r2[1]["results"][0]["reason"]}
    assert reasons == {None, "review_changed"}

    # 2. Perda de resposta apos commit / corrida de replay com mesmo UUID:
    #    ambos retornam 200 com exatamente o mesmo recibo applied e sem reavancar.
    op_replay = str(uuid4())
    ev_replay = [
        {
            "operation_id": op_replay,
            "card_id": card_1,
            "expected_content_version": 1,
            "expected_review_version": 1,
            "result": "remembered",
            "reviewed_at": "2026-12-05T18:00:00Z",
        }
    ]
    with ThreadPoolExecutor(max_workers=2) as pool:
        p1 = pool.submit(_post_sync, raw_cookie, headers, ev_replay)
        p2 = pool.submit(_post_sync, raw_cookie, headers, ev_replay)
        pr1, pr2 = p1.result(), p2.result()
    assert pr1[0] == 200 and pr2[0] == 200
    assert pr1[1] == pr2[1]
    assert pr1[1]["results"][0]["status"] == "applied"
    assert pr1[1]["cards"][0]["review_version"] == 2

    # 3. Mesmo operation_id simultaneo em cartoes distintos (card_1 vs card_2):
    #    um vence (200) e o outro sofre rollback de savepoint (409, sem parcial).
    op_cross = str(uuid4())
    with ThreadPoolExecutor(max_workers=2) as pool:
        x1 = pool.submit(
            _post_sync,
            raw_cookie,
            headers,
            [
                {
                    "operation_id": op_cross,
                    "card_id": card_1,
                    "expected_content_version": 1,
                    "expected_review_version": 2,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T18:00:00Z",
                }
            ],
        )
        x2 = pool.submit(
            _post_sync,
            raw_cookie,
            headers,
            [
                {
                    "operation_id": op_cross,
                    "card_id": card_2,
                    "expected_content_version": 1,
                    "expected_review_version": 0,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T18:00:00Z",
                }
            ],
        )
        xr1, xr2 = x1.result(), x2.result()
    assert sorted([xr1[0], xr2[0]]) == [200, 409]

    # 4. Ordem oposta de cartoes [card_2, card_1] vs [card_1, card_2] sem deadlock.
    with fabrica() as s_chk:
        c1_ver = s_chk.get(Flashcard, card_1)
        c2_ver = s_chk.get(Flashcard, card_2)
        assert c1_ver is not None and c2_ver is not None
        v1, v2 = c1_ver.review_version, c2_ver.review_version
    with ThreadPoolExecutor(max_workers=2) as pool:
        o1 = pool.submit(
            _post_sync,
            raw_cookie,
            headers,
            [
                {
                    "operation_id": str(uuid4()),
                    "card_id": card_2,
                    "expected_content_version": 1,
                    "expected_review_version": v2,
                    "result": "again",
                    "reviewed_at": "2026-12-05T18:00:00Z",
                },
                {
                    "operation_id": str(uuid4()),
                    "card_id": card_1,
                    "expected_content_version": 1,
                    "expected_review_version": v1,
                    "result": "again",
                    "reviewed_at": "2026-12-05T18:00:00Z",
                },
            ],
        )
        o2 = pool.submit(
            _post_sync,
            raw_cookie,
            headers,
            [
                {
                    "operation_id": str(uuid4()),
                    "card_id": card_1,
                    "expected_content_version": 1,
                    "expected_review_version": v1,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T18:00:00Z",
                },
                {
                    "operation_id": str(uuid4()),
                    "card_id": card_2,
                    "expected_content_version": 1,
                    "expected_review_version": v2,
                    "result": "remembered",
                    "reviewed_at": "2026-12-05T18:00:00Z",
                },
            ],
        )
        or1, or2 = o1.result(), o2.result()
    assert or1[0] == 200 and or2[0] == 200
    # Exatamente um lote aplicou e o outro registrou conflito em ambos os cartoes.
    assert sorted(
        [
            [r["status"] for r in or1[1]["results"]],
            [r["status"] for r in or2[1]["results"]],
        ]
    ) == [["applied", "applied"], ["conflict", "conflict"]]

    with fabrica() as check:
        assert (
            check.scalar(
                select(func.count())
                .select_from(FlashcardReview)
                .where(FlashcardReview.operation_id == UUID(op_cross))
            )
            == 1
        )
        assert (check.scalar(select(func.count()).select_from(XpEntry)) or 0) == 0


def _lembrou(card_id: int, operation_id: UUID, *, versao: int = 0) -> ReviewEvent:
    return ReviewEvent(
        operation_id=operation_id,
        card_id=card_id,
        expected_content_version=1,
        expected_review_version=versao,
        result="remembered",
        reviewed_at=NOW,
    )


def test_operation_id_em_voo_noutro_cartao_desfaz_o_lote(
    banco_migrado: Engine, disputa: Disputa
) -> None:
    """O segundo lote so descobre a disputa no INSERT, depois de aplicar um evento.

    A espera e confirmada pelo PostgreSQL. Pela API, o passo 3 do teste acima pode
    rodar em sequencia, e ai a recusa vem da leitura previa, nao do INSERT.
    """
    disputado, anterior = uuid4(), uuid4()

    with Palco(banco_migrado) as palco, disputa.fabrica() as dona:
        sync_reviews(
            dona,
            user_id=disputa.user_id,
            events=[_lembrou(disputa.card_1, disputado)],
            clock=lambda: NOW,
        )
        perdedor = palco.entrar(
            lambda sessao: sync_reviews(
                sessao,
                user_id=disputa.user_id,
                events=[
                    _lembrou(disputa.card_2, anterior),
                    _lembrou(disputa.card_2, disputado, versao=1),
                ],
                clock=lambda: NOW,
            )
        )
        palco.esperar_bloqueio(perdedor, pid_de(dona))
        dona.commit()
        with pytest.raises(FlashcardOperacaoReutilizadaError):
            perdedor.resultado()

    with disputa.fabrica() as check:
        recibos = check.execute(
            select(FlashcardReview.operation_id, FlashcardReview.card_id).where(
                FlashcardReview.user_id == disputa.user_id
            )
        ).all()
        assert [tuple(r) for r in recibos] == [(disputado, disputa.card_1)]
        cartao = check.get(Flashcard, disputa.card_2)
        assert cartao is not None
        assert cartao.review_version == 0
