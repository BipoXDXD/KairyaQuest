"""Contas reais não leem, alteram nem travam recursos de outra conta."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from integration.conftest import POLITICA_DE_TESTE, limpar_guarda_ia
from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_engine, get_session
from kairyaquest.main import app
from kairyaquest.modules.missions.models import Mission, MissionOperation, WeeklyPlan
from kairyaquest.modules.tutoring.dependencies import get_tutoria
from kairyaquest.modules.tutoring.domain import (
    EstadoDaAcao,
    Papel,
    StatusDaMensagem,
    TipoDeAcao,
)
from kairyaquest.modules.tutoring.models import TutorAction, TutorMessage
from kairyaquest.modules.users.auth_crypto import hash_password
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import AuthSession, UserCredential
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.models import User

NOW = datetime(2026, 12, 5, 12, tzinfo=UTC)
ORIGIN = "https://study.example.org"
PASSWORD = "AutorizacaoForte!1"
COOKIE = "__Host-kairyaquest-session"
OPERATION = "8919239c-e994-438c-923f-a7ad43c37426"
MISSION = {
    "instructions": "Somente desta conta",
    "completion_criterion": "Resumo",
    "difficulty": 2,
    "estimated_minutes": 30,
    "deadline": "2026-12-10T12:00:00Z",
}
ENDPOINTS: list[tuple[str, str, dict[str, Any] | None]] = [
    ("GET", "/api/me", None),
    ("GET", "/api/missions", None),
    ("GET", "/api/plans/current", None),
    ("GET", "/api/cycle", None),
    ("GET", "/api/progress", None),
    ("GET", "/api/tutoring/status", None),
    ("GET", "/api/tutoring/messages", None),
    ("PATCH", "/api/me", {"locale": "en"}),
    ("POST", "/api/me/feedback", {}),
    ("GET", "/api/me/reminders", None),
    ("PATCH", "/api/me/reminders", {"reminder_hour": 20}),
    ("POST", "/api/me/reminders/devices", {}),
    ("PATCH", f"/api/me/reminders/devices/{OPERATION}", {}),
    ("DELETE", f"/api/me/reminders/devices/{OPERATION}", {}),
    ("POST", f"/api/me/reminders/devices/{OPERATION}/test", {}),
    ("POST", "/api/missions", MISSION),
    ("POST", "/api/missions/999999/complete", {"operation_id": OPERATION}),
    ("POST", "/api/missions/999999/start", {"operation_id": OPERATION}),
    (
        "POST",
        "/api/missions/999999/reschedule",
        {
            "operation_id": OPERATION,
            "new_deadline": "2026-12-12T12:00:00Z",
            "reason": "falta_de_tempo",
        },
    ),
    ("POST", "/api/plans", {}),
    (
        "POST",
        "/api/tutoring/messages",
        {"client_message_id": OPERATION, "content": "Oi"},
    ),
    ("POST", "/api/tutoring/actions/999999/confirm", {"operation_id": OPERATION}),
    ("POST", "/api/tutoring/actions/999999/reject", {}),
    ("POST", "/api/missions/999999/evaluation", {}),
    ("GET", "/api/quizzes/options", None),
    ("GET", "/api/quizzes/999999", None),
    ("POST", "/api/quizzes", {}),
    ("PUT", "/api/quizzes/999999/responses/1", {"response": "x"}),
    ("PUT", "/api/quizzes/999999/marks", {}),
    ("POST", "/api/quizzes/999999/close", {}),
    ("POST", "/api/quizzes/999999/complete", {}),
    ("POST", "/api/quizzes/999999/requeue", {}),
    ("POST", "/api/quizzes/999999/discard", {}),
]


def snapshot(session: Session) -> list[int | None]:
    return [
        session.scalar(select(func.count()).select_from(model))
        for model in (Mission, MissionOperation, WeeklyPlan, TutorMessage, TutorAction)
    ]


@pytest.fixture
def accounts(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> Iterator[tuple[TestClient, TestClient, list[AuthSession]]]:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_engine] = lambda: session.get_bind()
    app.dependency_overrides[get_clock] = lambda: lambda: NOW

    # Nenhuma recusa pode chegar à construção/chamada do provedor.
    def forbidden_provider() -> None:
        pytest.fail("requisição recusada alcançou o provedor")

    app.dependency_overrides[get_tutoria] = forbidden_provider
    rows = []
    with TestClient(app, base_url=ORIGIN) as a, TestClient(app, base_url=ORIGIN) as b:
        for label, client in (("a", a), ("b", b)):
            user = User(display_name=label, state=AccountState.ACTIVE)
            session.add(user)
            session.flush()
            session.add(
                UserCredential(
                    user_id=user.id,
                    canonical_email=f"{label}@example.org",
                    delivery_email=f"{label}@example.org",
                    password_hash=hash_password(PASSWORD),
                    email_verified_at=NOW,
                    security_generation=1,
                    created_at=NOW,
                    updated_at=NOW,
                )
            )
            session.flush()
            row, raw, _ = create_session(
                session,
                email=f"{label}@example.org",
                password=PASSWORD,
                config=ConfiguracaoDeAuth(),
                clock=lambda: NOW,
            )
            rows.append(row)
            client.cookies.set(COOKIE, raw, domain="study.example.org", path="/")
            csrf = client.get("/api/auth/csrf")
            assert csrf.status_code == 200
            client.headers.update(
                {"Origin": ORIGIN, "X-CSRF-Token": csrf.json()["csrf_token"]}
            )
        try:
            yield a, b, rows
        finally:
            for dependency in (get_session, get_clock, get_engine, get_tutoria):
                app.dependency_overrides.pop(dependency, None)


@pytest.mark.parametrize("method,path,body", ENDPOINTS)
@pytest.mark.parametrize(
    "state",
    [
        "missing",
        "header_only",
        "unverified",
        "disabled",
        "revoked",
        "expired",
        "changed",
    ],
)
def test_toda_fronteira_privada_recusa_antes_de_dados_e_provedor(
    accounts: tuple[TestClient, TestClient, list[AuthSession]],
    session: Session,
    method: str,
    path: str,
    body: dict[str, Any] | None,
    state: str,
) -> None:
    a, _, rows = accounts
    row = rows[0]
    if state in {"missing", "header_only"}:
        a.cookies.clear()
        if state == "header_only":
            a.headers["X-Session-ID"] = str(rows[1].id)
    elif state == "unverified":
        credential = session.get(UserCredential, row.user_id)
        assert credential is not None
        credential.email_verified_at = None
    elif state == "disabled":
        user = session.get(User, row.user_id)
        assert user is not None
        user.state = AccountState.DISABLED
    elif state == "revoked":
        row.revoked_at = NOW
    elif state == "expired":
        row.created_at = NOW - timedelta(days=40)
        row.last_seen_at = row.created_at
        row.idle_expires_at = NOW - timedelta(days=2)
        row.expires_at = NOW - timedelta(days=1)
    else:
        a.headers["X-Session-ID"] = str(rows[1].id)
    session.flush()
    before = snapshot(session)
    response = a.request(method, path, json=body)
    assert response.status_code == (409 if state == "changed" else 401), response.text
    if state == "changed":
        assert response.json()["code"] == "session_changed"
    assert snapshot(session) == before


@pytest.mark.parametrize(
    "method,path,body", [item for item in ENDPOINTS if item[0] != "GET"]
)
def test_toda_mutacao_privada_exige_csrf(
    accounts: tuple[TestClient, TestClient, list[AuthSession]],
    session: Session,
    method: str,
    path: str,
    body: dict[str, Any],
) -> None:
    a, _, _ = accounts
    a.headers.pop("X-CSRF-Token")
    before = snapshot(session)
    response = a.request(method, path, json=body)
    assert response.status_code == 403, response.text
    assert snapshot(session) == before


def test_listas_e_contexto_sao_do_cookie_nunca_do_peer(
    accounts: tuple[TestClient, TestClient, list[AuthSession]], session: Session
) -> None:
    a, b, rows = accounts
    for client in (a, b):
        response = client.post(
            "/api/missions",
            json=MISSION,
            headers={"Idempotency-Key": OPERATION, "X-User-ID": str(rows[1].user_id)},
        )
        assert response.status_code == 201, response.text
    mine, other = a.get("/api/missions").json(), b.get("/api/missions").json()
    assert len(mine) == len(other) == 1
    assert mine[0]["id"] != other[0]["id"]
    assert a.get("/api/tutoring/messages").json() == []
    assert a.get("/api/progress").json()["xp_total"] == 0
    for client, mission in ((a, mine[0]), (b, other[0])):
        result = client.post(
            f"/api/missions/{mission['id']}/complete", json={"operation_id": OPERATION}
        )
        assert result.status_code == 200, result.text
    assert session.scalar(select(func.count()).select_from(MissionOperation)) == 2
    assert a.get("/api/progress").json()["xp_total"] > 0


@pytest.mark.parametrize(
    "suffix,body",
    [
        ("complete", {"operation_id": OPERATION}),
        ("start", {"operation_id": OPERATION}),
        (
            "reschedule",
            {
                "operation_id": OPERATION,
                "new_deadline": "2026-12-12T12:00:00Z",
                "reason": "falta_de_tempo",
            },
        ),
        ("evaluation", {}),
    ],
)
def test_missao_alheia_e_ausente_404_sem_escrita_ou_provedor(
    accounts: tuple[TestClient, TestClient, list[AuthSession]],
    session: Session,
    tutoria: Any,
    falso: Any,
    suffix: str,
    body: dict[str, Any],
) -> None:
    a, b, _ = accounts
    response = b.post("/api/missions", json=MISSION)
    assert response.status_code == 201
    mission = response.json()["id"]
    app.dependency_overrides[get_tutoria] = lambda: tutoria
    before = snapshot(session)
    foreign = a.post(f"/api/missions/{mission}/{suffix}", json=body)
    missing = a.post(f"/api/missions/999999/{suffix}", json=body)
    assert foreign.status_code == missing.status_code == 404
    assert foreign.json() == missing.json()
    assert snapshot(session) == before
    assert falso.recebidas == []


@pytest.mark.parametrize("verb", ["confirm", "reject"])
def test_acao_alheia_e_ausente_404_sem_escrita(
    accounts: tuple[TestClient, TestClient, list[AuthSession]],
    session: Session,
    verb: str,
) -> None:
    a, _, rows = accounts
    message = TutorMessage(
        user_id=rows[1].user_id,
        role=Papel.USUARIO,
        content="Privado de B",
        status=StatusDaMensagem.COMPLETA,
        client_message_id="b-private",
        created_at=NOW,
    )
    session.add(message)
    session.flush()
    action = TutorAction(
        user_id=rows[1].user_id,
        message_id=message.id,
        kind=TipoDeAcao.CRIAR_MISSAO,
        payload=MISSION,
        state=EstadoDaAcao.PROPOSTA,
        created_at=NOW,
    )
    session.add(action)
    session.flush()
    body = {"operation_id": OPERATION} if verb == "confirm" else {}
    before = snapshot(session)
    foreign = a.post(f"/api/tutoring/actions/{action.id}/{verb}", json=body)
    missing = a.post(f"/api/tutoring/actions/999999/{verb}", json=body)
    assert foreign.status_code == missing.status_code == 404
    assert foreign.json() == missing.json()
    session.refresh(action)
    assert action.state == EstadoDaAcao.PROPOSTA
    assert snapshot(session) == before


def test_servicos_recusam_sem_travar_linha_alheia(fabrica: Any) -> None:
    from sqlalchemy import delete

    from kairyaquest.core.errors import (
        AcaoNaoEncontradaError,
        NaoPertenceAoUsuarioError,
    )
    from kairyaquest.modules.missions.service import buscar_para_escrever, criar_missao
    from kairyaquest.modules.tutoring.service import rejeitar_acao

    with fabrica() as setup:
        owner = User(display_name="Dono B")
        setup.add(owner)
        setup.flush()
        mission = criar_missao(
            setup,
            user_id=owner.id,
            instructions="B",
            completion_criterion="B",
            difficulty=1,
            estimated_minutes=1,
            deadline=NOW + timedelta(days=1),
        )
        message = TutorMessage(
            user_id=owner.id,
            role=Papel.USUARIO,
            content="B",
            status=StatusDaMensagem.COMPLETA,
            client_message_id=str(uuid4()),
            created_at=NOW,
        )
        setup.add(message)
        setup.flush()
        action = TutorAction(
            user_id=owner.id,
            message_id=message.id,
            kind=TipoDeAcao.CRIAR_MISSAO,
            payload=MISSION,
            state=EstadoDaAcao.PROPOSTA,
            created_at=NOW,
        )
        setup.add(action)
        setup.commit()
        owner_id, mission_id, action_id = owner.id, mission.id, action.id
    try:
        with fabrica() as refused, fabrica() as observer:
            with pytest.raises(NaoPertenceAoUsuarioError):
                buscar_para_escrever(refused, 1, mission_id, travar=True)
            # A transação recusada continua ABERTA: NOWAIT distingue liberação
            # real de uma recusa que segurou a linha até o rollback HTTP.
            assert (
                observer.scalar(
                    select(Mission.id)
                    .where(Mission.id == mission_id)
                    .with_for_update(nowait=True)
                )
                == mission_id
            )
            observer.rollback()
            with pytest.raises(AcaoNaoEncontradaError):
                rejeitar_acao(refused, 1, action_id, clock=lambda: NOW)
            assert (
                observer.scalar(
                    select(TutorAction.id)
                    .where(TutorAction.id == action_id)
                    .with_for_update(nowait=True)
                )
                == action_id
            )
    finally:
        with fabrica() as cleanup:
            cleanup.execute(delete(User).where(User.id == owner_id))
            cleanup.commit()


def test_stream_e_uuid_da_mensagem_preservam_dono_apos_troca_de_cookie(
    fabrica: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    from collections.abc import Generator

    from sqlalchemy import delete

    from kairyaquest.modules.missions.service import criar_missao
    from kairyaquest.modules.tutoring.provider import (
        Delta,
        EventoDoProvedor,
        Ferramenta,
        Fim,
        SaidaEstruturada,
        Turno,
    )
    from kairyaquest.modules.tutoring.service import Tutoria

    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)
    sessions = []
    owners = []
    with fabrica() as setup:
        for label in ("a", "b"):
            user = User(display_name=label, state=AccountState.ACTIVE)
            setup.add(user)
            setup.flush()
            setup.add(
                UserCredential(
                    user_id=user.id,
                    canonical_email=f"stream-{label}@example.org",
                    delivery_email=f"stream-{label}@example.org",
                    password_hash=hash_password(PASSWORD),
                    email_verified_at=NOW,
                    security_generation=1,
                    created_at=NOW,
                    updated_at=NOW,
                )
            )
            setup.flush()
            sessions.append(
                create_session(
                    setup,
                    email=f"stream-{label}@example.org",
                    password=PASSWORD,
                    config=ConfiguracaoDeAuth(),
                    clock=lambda: NOW,
                )
            )
            owners.append(user.id)
            criar_missao(
                setup,
                user_id=user.id,
                instructions=f"Segredo da conta {label}",
                completion_criterion="Resumo",
                difficulty=1,
                estimated_minutes=1,
                deadline=NOW + timedelta(days=1),
            )
        setup.commit()
    contexts: list[str] = []

    class SwitchingProvider:
        def responder(self, turno: Turno) -> Generator[EventoDoProvedor]:
            contexts.append(turno.contexto)
            if len(contexts) == 1:
                # A resposta já abriu para A. Outra aba troca o cookie/contexto.
                a.cookies.set(
                    COOKIE, sessions[1][1], domain="study.example.org", path="/"
                )
                a.headers["X-Session-ID"] = str(sessions[1][0].id)
            yield Delta("Resposta privada do dono original")
            yield Fim()

        def avaliar(self, turno: Turno, ferramenta: Ferramenta) -> SaidaEstruturada:
            pytest.fail("stream não avalia missão")

    tutoring = Tutoria(
        provedor=SwitchingProvider(),
        historico=20,
        limite=timedelta(seconds=60),
        modelo="fake",
        turnos_por_dia=60,
        politica_ia=POLITICA_DE_TESTE,
    )
    app.dependency_overrides[get_engine] = lambda: fabrica.kw["bind"]
    app.dependency_overrides[get_clock] = lambda: lambda: NOW
    app.dependency_overrides[get_tutoria] = lambda: tutoring
    try:
        with TestClient(app, base_url=ORIGIN) as a:
            a.cookies.set(COOKIE, sessions[0][1], domain="study.example.org", path="/")
            a.headers.update(
                {
                    "Origin": ORIGIN,
                    "X-Session-ID": str(sessions[0][0].id),
                    "X-CSRF-Token": a.get("/api/auth/csrf").json()["csrf_token"],
                }
            )
            response = a.post(
                "/api/tutoring/messages",
                json={
                    "client_message_id": OPERATION,
                    "content": "Pergunta exclusiva de A",
                },
            )
            assert response.status_code == 200 and "event: done" in response.text
            assert "Resposta privada do dono original" in response.text
            assert a.get("/api/tutoring/messages").json() == []
            a.headers["X-CSRF-Token"] = a.get("/api/auth/csrf").json()["csrf_token"]
            repeated_uuid = a.post(
                "/api/tutoring/messages",
                json={
                    "client_message_id": OPERATION,
                    "content": "Pergunta exclusiva de B",
                },
            )
            assert (
                repeated_uuid.status_code == 200 and "event: done" in repeated_uuid.text
            )
        assert len(contexts) == 2
        assert (
            "Segredo da conta a" in contexts[0]
            and "Segredo da conta b" not in contexts[0]
        )
        assert (
            "Segredo da conta b" in contexts[1]
            and "Segredo da conta a" not in contexts[1]
        )
        with fabrica() as observer:
            for owner, content in zip(
                owners,
                ("Pergunta exclusiva de A", "Pergunta exclusiva de B"),
                strict=True,
            ):
                messages = list(
                    observer.scalars(
                        select(TutorMessage)
                        .where(TutorMessage.user_id == owner)
                        .order_by(TutorMessage.id)
                    )
                )
                assert len(messages) == 2
                assert messages[0].content == content
                assert messages[1].reply_to_id == messages[0].id
                assert messages[1].status == StatusDaMensagem.COMPLETA
    finally:
        for dependency in (get_engine, get_clock, get_tutoria):
            app.dependency_overrides.pop(dependency, None)
        limpar_guarda_ia(fabrica.kw["bind"])
        with fabrica() as cleanup:
            cleanup.execute(delete(User).where(User.id.in_(owners)))
            cleanup.commit()


def test_dono_e_relido_apos_espera_real_da_trava(fabrica: Any) -> None:
    import threading
    import time
    from concurrent.futures import ThreadPoolExecutor

    from sqlalchemy import delete, text

    from kairyaquest.core.errors import MissaoNaoEncontradaError
    from kairyaquest.modules.missions.service import buscar_para_escrever, criar_missao

    with fabrica() as setup:
        owners = [User(display_name="Antes"), User(display_name="Depois")]
        setup.add_all(owners)
        setup.flush()
        a_id, b_id = owners[0].id, owners[1].id
        mission = criar_missao(
            setup,
            user_id=a_id,
            instructions="Alvo",
            completion_criterion="Resumo",
            difficulty=1,
            estimated_minutes=1,
            deadline=NOW + timedelta(days=1),
        )
        setup.commit()
        mission_id = mission.id
    ready = threading.Event()
    pid: list[int] = []

    def wait_and_read() -> None:
        with fabrica() as waiting:
            pid.append(waiting.execute(text("SELECT pg_backend_pid()")).scalar_one())
            ready.set()
            buscar_para_escrever(waiting, a_id, mission_id, travar=True)

    try:
        with fabrica() as blocker, ThreadPoolExecutor(max_workers=1) as executor:
            locked = blocker.scalar(
                select(Mission).where(Mission.id == mission_id).with_for_update()
            )
            assert locked is not None
            blocker_pid = blocker.execute(text("SELECT pg_backend_pid()")).scalar_one()
            future = executor.submit(wait_and_read)
            try:
                assert ready.wait(5)
                limit = time.monotonic() + 5
                with fabrica() as observer:
                    while time.monotonic() < limit:
                        blockers = observer.execute(
                            text("SELECT pg_blocking_pids(:pid)"), {"pid": pid[0]}
                        ).scalar_one()
                        observer.commit()
                        if blocker_pid in blockers:
                            break
                        if future.done():
                            future.result()
                            pytest.fail("leitura terminou sem esperar pela trava")
                        time.sleep(0.01)
                    else:
                        pytest.fail("a leitura não esperou pela linha de missão")
                locked.user_id = b_id
                blocker.commit()
                with pytest.raises(MissaoNaoEncontradaError):
                    future.result(timeout=5)
            finally:
                blocker.rollback()
    finally:
        with fabrica() as cleanup:
            cleanup.execute(delete(User).where(User.id.in_([a_id, b_id])))
            cleanup.commit()


def test_planos_mensagens_e_confirmacoes_isolados_em_duas_contas(
    accounts: tuple[TestClient, TestClient, list[AuthSession]], session: Session
) -> None:
    a, b, rows = accounts
    app.dependency_overrides[get_tutoria] = lambda: None
    for label, client, auth in zip(("a", "b"), (a, b), rows, strict=True):
        daily = {
            "instructions": f"Plano privado {label}",
            "completion_criterion": "Resumo",
            "difficulty": 1,
            "estimated_minutes": 5,
        }
        plan = {
            "week_start": "2026-11-30",
            "days": [daily] * 7,
            "bonus": {
                key: value for key, value in daily.items() if key != "difficulty"
            },
        }
        created = client.post("/api/plans", json=plan)
        assert created.status_code == 201, created.text
        other = "b" if label == "a" else "a"
        for endpoint in ("/api/plans/current", "/api/cycle"):
            response = client.get(endpoint)
            assert response.status_code == 200, response.text
            assert f"Plano privado {label}" in response.text
            assert f"Plano privado {other}" not in response.text
        message = TutorMessage(
            user_id=auth.user_id,
            role=Papel.USUARIO,
            content=f"Mensagem privada {label}",
            status=StatusDaMensagem.COMPLETA,
            client_message_id=OPERATION,
            created_at=NOW,
        )
        session.add(message)
        session.flush()
        action = TutorAction(
            user_id=auth.user_id,
            message_id=message.id,
            kind=TipoDeAcao.CRIAR_MISSAO,
            payload=MISSION,
            state=EstadoDaAcao.PROPOSTA,
            created_at=NOW,
        )
        session.add(action)
        session.flush()
        confirmed = client.post(
            f"/api/tutoring/actions/{action.id}/confirm",
            json={"operation_id": OPERATION},
        )
        assert confirmed.status_code == 200, confirmed.text
        assert (
            session.scalar(
                select(Mission.user_id).where(
                    Mission.id == confirmed.json()["mission"]["id"]
                )
            )
            == auth.user_id
        )
    for label, client in (("a", a), ("b", b)):
        messages = client.get("/api/tutoring/messages")
        assert messages.status_code == 200
        assert len(messages.json()) == 1
        assert messages.json()[0]["content"] == f"Mensagem privada {label}"
        assert client.get("/api/tutoring/status").json() == {"available": False}
        assert client.get("/api/me").json()["email"] == f"{label}@example.org"


def test_leitura_do_dono_sem_trava_deixa_linha_disponivel(fabrica: Any) -> None:
    from sqlalchemy import delete

    from kairyaquest.modules.missions.service import buscar_para_escrever, criar_missao

    with fabrica() as setup:
        owner = User(display_name="Dono da leitura")
        setup.add(owner)
        setup.flush()
        mission = criar_missao(
            setup,
            user_id=owner.id,
            instructions="Missão de leitura",
            completion_criterion="Resumo",
            difficulty=1,
            estimated_minutes=1,
            deadline=NOW + timedelta(days=1),
        )
        setup.commit()
        owner_id, mission_id = owner.id, mission.id
    try:
        with fabrica() as reader, fabrica() as writer:
            read = buscar_para_escrever(reader, owner_id, mission_id)
            assert read.user_id == owner_id and read.instructions == "Missão de leitura"
            # A transação de leitura permanece aberta e a escrita pode travar.
            assert (
                writer.scalar(
                    select(Mission.id)
                    .where(Mission.id == mission_id)
                    .with_for_update(nowait=True)
                )
                == mission_id
            )
    finally:
        with fabrica() as cleanup:
            cleanup.execute(delete(User).where(User.id == owner_id))
            cleanup.commit()
