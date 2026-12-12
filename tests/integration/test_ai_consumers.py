"""Integracao real de chat, avaliacao, handlers HTTP e recompensa com a guarda A7."""

from __future__ import annotations

import json
import threading
from collections.abc import Callable, Generator, Iterator
from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlsplit
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, delete, func, select, text
from sqlalchemy.exc import InternalError
from sqlalchemy.orm import Session, sessionmaker

from integration.conftest import apagar_conta, restos_da_conta
from integration.provedor_falso import (
    ChamadaDeFerramenta,
    Roteiro,
    ServidorGroqFalso,
    Texto,
)
from kairyaquest.core.clock import Clock, get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.configuracao_de_teste import ConfiguracaoDeTeste
from kairyaquest.core.database import get_engine
from kairyaquest.main import CodigoDeErro, app
from kairyaquest.modules.ai_usage.domain import (
    AIOutcome,
    AIPolicy,
    AIRequestKind,
    AIReservationState,
)
from kairyaquest.modules.ai_usage.models import AIReservationRecord, AIUsageBucket
from kairyaquest.modules.ai_usage.service import (
    finalize_ai_request,
    mark_ai_dispatched,
    reserve_ai_request,
)
from kairyaquest.modules.flashcards.dependencies import (
    get_ai_policy,
    get_flashcards_provider,
)
from kairyaquest.modules.flashcards.models import FlashcardSuggestion
from kairyaquest.modules.missions.domain import EstadoDaAvaliacao
from kairyaquest.modules.missions.models import Mission, MissionEvaluation
from kairyaquest.modules.progression.models import UserAchievement, XpEntry
from kairyaquest.modules.tutoring.dependencies import get_tutoria
from kairyaquest.modules.tutoring.domain import Papel, StatusDaMensagem
from kairyaquest.modules.tutoring.groq_provider import MODELO_GROQ, ProvedorGroq
from kairyaquest.modules.tutoring.models import TutorMessage
from kairyaquest.modules.tutoring.provider import (
    Delta,
    EventoDoProvedor,
    Ferramenta,
    Fim,
    Parada,
    ProvedorIndisponivelError,
    SaidaEstruturada,
    TempoEsgotadoError,
    Turno,
)
from kairyaquest.modules.tutoring.service import (
    ParaGerar,
    PerguntaGravada,
    Tutoria,
    preparar_turno,
    transmitir,
)
from kairyaquest.modules.users.auth_crypto import hash_password, token_digest
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE, issue_csrf
from kairyaquest.modules.users.auth_dependencies import get_auth_configuration
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import AuthSession, UserCredential
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.models import User

ORIGIN = "https://testserver"
PASSWORD = "ConsumidoresIaForte!1"
NOW = datetime(2031, 4, 15, 14, 0, tzinfo=UTC)

LIMITE = timedelta(seconds=54)
JANELA = timedelta(seconds=84)

POLITICA_ABERTA = AIPolicy(
    user_daily_requests=100,
    global_daily_requests=1000,
    user_daily_tokens=200_000,
    global_daily_tokens=2_000_000,
    global_requests_per_minute=100,
    global_tokens_per_minute=200_000,
    user_concurrency=2,
    global_concurrency=20,
    reserved_ttl_seconds=120,
)

POLITICA_DEFAULTS_FECHADOS = AIPolicy(
    user_daily_requests=60,
    global_daily_requests=0,
    user_daily_tokens=0,
    global_daily_tokens=0,
    global_requests_per_minute=0,
    global_tokens_per_minute=0,
    user_concurrency=1,
    global_concurrency=0,
    reserved_ttl_seconds=120,
)


def _auth_config() -> ConfiguracaoDeAuth:
    return ConfiguracaoDeAuth(
        _env_file=None,
        auth_public_origin=ORIGIN,
        auth_csrf_secret="c" * 32,
        auth_abuse_secret="a" * 32,
    )


class _ConsumerTestClient(TestClient):
    """TestClient com sessao real e prova CSRF vinculada ao relogio de teste."""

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
        self.headers["Origin"] = ORIGIN
        self.cookies.set(
            SESSION_COOKIE, session_cookie, domain="testserver.local", path="/"
        )
        self._session_cookie = session_cookie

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


class _Harness:
    """Usuario exclusivo de A8 + limpeza completa sem poluir outros testes."""

    def __init__(self, engine: Engine, falso: ServidorGroqFalso) -> None:
        self.engine = engine
        self.fabrica: sessionmaker[Session] = sessionmaker(
            bind=engine, expire_on_commit=False
        )
        self.falso = falso
        self.user_ids: list[int] = []
        self.mission_ids: list[int] = []
        self.clock_now = NOW

    def clock(self) -> datetime:
        return self.clock_now

    def create_user(self, label: str) -> tuple[int, str]:
        email = f"a8-{label}-{uuid4().hex[:10]}@example.org"
        with self.fabrica() as session:
            user = User(display_name=f"A8 {label}", state=AccountState.ACTIVE)
            session.add(user)
            session.flush()
            session.add(
                UserCredential(
                    user_id=user.id,
                    canonical_email=email,
                    delivery_email=email,
                    password_hash=hash_password(PASSWORD),
                    email_verified_at=self.clock_now,
                    security_generation=1,
                    created_at=self.clock_now,
                    updated_at=self.clock_now,
                )
            )
            session.commit()
            self.user_ids.append(user.id)
            return user.id, email

    @contextmanager
    def client_for(
        self,
        email: str,
        *,
        tutoria: Tutoria,
        clock: Clock | None = None,
    ) -> Iterator[_ConsumerTestClient]:
        config = _auth_config()
        effective_clock = self.clock if clock is None else clock
        with self.fabrica() as session:
            _, raw, _ = create_session(
                session,
                email=email,
                password=PASSWORD,
                config=config,
                clock=effective_clock,
            )
            session.commit()
        overrides: dict[Callable[..., Any], Callable[..., Any]] = {
            get_engine: lambda: self.engine,
            get_tutoria: lambda: tutoria,
            get_clock: lambda: effective_clock,
            get_auth_configuration: lambda: config,
        }
        previous = app.dependency_overrides.copy()
        app.dependency_overrides.update(overrides)
        try:
            with _ConsumerTestClient(
                auth_config=config, session_cookie=raw, clock_fn=effective_clock
            ) as client:
                yield client
        finally:
            app.dependency_overrides.clear()
            app.dependency_overrides.update(previous)

    def tutoria(
        self,
        policy: AIPolicy = POLITICA_ABERTA,
        *,
        turnos_por_dia: int = 60,
        max_tokens: int = 256,
        provedor: Any = None,
    ) -> Tutoria:
        return Tutoria(
            provedor=provedor
            or ProvedorGroq(
                chave="gsk-teste-a8",
                max_tokens=max_tokens,
                timeout_segundos=10.0,
                endpoint=self.falso.endpoint,
            ),
            historico=20,
            turnos_por_dia=turnos_por_dia,
            limite=LIMITE,
            modelo=MODELO_GROQ,
            politica_ia=policy,
            max_tokens=max_tokens,
        )

    def cleanup(self) -> None:
        with self.fabrica() as session:
            # Antes das reservas, que elas referenciam.
            session.execute(
                delete(FlashcardSuggestion).where(
                    FlashcardSuggestion.user_id.in_(self.user_ids)
                )
            )
            session.execute(text("DELETE FROM ai_reservations"))
            session.execute(text("DELETE FROM ai_usage_buckets"))
            if self.mission_ids:
                session.execute(delete(Mission).where(Mission.id.in_(self.mission_ids)))
            if self.user_ids:
                session.execute(
                    delete(TutorMessage).where(TutorMessage.user_id.in_(self.user_ids))
                )
                session.execute(
                    delete(Mission).where(Mission.user_id.in_(self.user_ids))
                )
                session.execute(
                    delete(UserAchievement).where(
                        UserAchievement.user_id.in_(self.user_ids)
                    )
                )
                session.execute(
                    delete(XpEntry).where(XpEntry.user_id.in_(self.user_ids))
                )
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
def harness(banco_migrado: Engine, falso: ServidorGroqFalso) -> Iterator[_Harness]:
    item = _Harness(banco_migrado, falso)
    try:
        yield item
    finally:
        item.cleanup()


def _criar_missao_concluida(
    client: _ConsumerTestClient,
    harness: _Harness,
    *,
    with_evidence: bool = True,
) -> int:
    created = client.post(
        "/api/missions",
        json={
            "instructions": "Resolver lista de algebra",
            "completion_criterion": "Todas as 5 questoes justificadas",
            "difficulty": 3,
            "estimated_minutes": 45,
            "deadline": (NOW + timedelta(days=2)).isoformat(),
        },
    )
    assert created.status_code == 201, created.text
    mission_id: int = created.json()["id"]
    harness.mission_ids.append(mission_id)
    body: dict[str, Any] = {"operation_id": f"op-complete-{mission_id}"}
    if with_evidence:
        body["evidence"] = {"text": "Resolvidas as 5 questoes com passos."}
    done = client.post(f"/api/missions/{mission_id}/complete", json=body)
    assert done.status_code == 200, done.text
    return mission_id


def _veredito_ok() -> Roteiro:
    return Roteiro(
        blocos=(
            ChamadaDeFerramenta(
                {"verdict": "atende", "feedback": "Entrega completa."},
                nome="record_evaluation",
            ),
        )
    )


def _eventos_sse(body: str) -> list[tuple[str, dict[str, Any]]]:
    items: list[tuple[str, dict[str, Any]]] = []
    for block in body.strip().split("\n\n"):
        if not block.strip():
            continue
        event_line, data_line = block.split("\n")
        items.append(
            (
                event_line.removeprefix("event: "),
                json.loads(data_line.removeprefix("data: ")),
            )
        )
    return items


class _ProvedorEspiao:
    """Verifica estado commitado no banco ANTES do primeiro byte externo."""

    def __init__(
        self,
        fabrica: sessionmaker[Session],
        *,
        on_chat: Callable[[AIReservationRecord], None] | None = None,
        on_eval: Callable[[AIReservationRecord], None] | None = None,
        crash_after_dispatch: bool = False,
        verdict: str = "atende",
    ) -> None:
        self._fabrica = fabrica
        self._on_chat = on_chat
        self._on_eval = on_eval
        self._crash = crash_after_dispatch
        self._verdict = verdict
        self.chat_calls = 0
        self.eval_calls = 0

    def _check(
        self, kind: AIRequestKind, cb: Callable[[AIReservationRecord], None] | None
    ) -> None:
        with self._fabrica() as s:
            rec = s.scalars(
                select(AIReservationRecord).where(
                    AIReservationRecord.kind == kind,
                    AIReservationRecord.state == AIReservationState.DISPATCHING,
                )
            ).one()
            if cb is not None:
                cb(rec)

    def responder(self, turno: Turno) -> Generator[EventoDoProvedor]:
        self.chat_calls += 1
        self._check(AIRequestKind.CHAT, self._on_chat)
        if self._crash:
            raise RuntimeError("falha subita pos-despacho no chat")
        yield Delta("Resposta espiao.")
        yield Fim(Parada.TERMINOU)

    def avaliar(self, turno: Turno, ferramenta: Ferramenta) -> SaidaEstruturada:
        self.eval_calls += 1
        self._check(AIRequestKind.EVALUATION, self._on_eval)
        if self._crash:
            raise RuntimeError("falha subita pos-despacho na avaliacao")
        return SaidaEstruturada(
            {"verdict": self._verdict, "feedback": "Veredito espiao."}, None
        )


def test_defaults_fechados_respondem_503_sem_orfao_para_chat_e_avaliacao(
    harness: _Harness,
) -> None:
    user_id, email = harness.create_user("fechado")
    tutoria = harness.tutoria(POLITICA_DEFAULTS_FECHADOS)

    with harness.client_for(email, tutoria=tutoria) as client:
        mission_id = _criar_missao_concluida(client, harness)

        chat_resp = client.post(
            "/api/tutoring/messages",
            json={"client_message_id": "msg-fechada-1", "content": "Oi"},
        )
        assert chat_resp.status_code == 503
        assert (
            chat_resp.json()["code"]
            == CodigoDeErro.AI_UNAVAILABLE.value
            == "ai_unavailable"
        )
        assert chat_resp.headers.get("cache-control") == "private, no-store"

        eval_resp = client.post(f"/api/missions/{mission_id}/evaluation", json={})
        assert eval_resp.status_code == 503
        assert eval_resp.json()["code"] == "ai_unavailable"
        assert eval_resp.headers.get("cache-control") == "private, no-store"

    assert harness.falso.recebidas == []
    with harness.fabrica() as s:
        assert (
            s.scalar(
                select(func.count())
                .select_from(TutorMessage)
                .where(TutorMessage.user_id == user_id)
            )
            == 0
        )
        assert (
            s.scalar(
                select(func.count())
                .select_from(MissionEvaluation)
                .where(MissionEvaluation.mission_id == mission_id)
            )
            == 0
        )
        assert (
            s.scalar(
                select(func.count())
                .select_from(AIReservationRecord)
                .where(AIReservationRecord.user_id == user_id)
            )
            == 0
        )


def test_cota_recusada_429_nao_deixa_geracao_ou_avaliacao_orfa(
    harness: _Harness,
) -> None:
    user_id, email = harness.create_user("cota-zero")
    politica_cheia = replace(POLITICA_ABERTA, user_daily_requests=1)
    tutoria = harness.tutoria(politica_cheia)

    # Consome 1 cota de card_generation para esgotar user_daily_requests=1.
    with harness.fabrica() as s:
        res = reserve_ai_request(
            s,
            user_id=user_id,
            kind=AIRequestKind.CARD_GENERATION,
            operation_id="cards:seed:1",
            fingerprint="seed-fp",
            estimated_input_tokens=10,
            max_output_tokens=10,
            policy=politica_cheia,
            clock=harness.clock,
        )
        s.commit()
    with harness.fabrica() as s:
        mark_ai_dispatched(
            s, reservation_id=res.id, clock=harness.clock, response_window=JANELA
        )
        s.commit()
    with harness.fabrica() as s:
        finalize_ai_request(
            s,
            reservation_id=res.id,
            outcome=AIOutcome.SUCCEEDED,
            observed_usage=None,
            clock=harness.clock,
        )
        s.commit()

    with harness.client_for(email, tutoria=tutoria) as client:
        mission_id = _criar_missao_concluida(client, harness)

        chat_resp = client.post(
            "/api/tutoring/messages",
            json={"client_message_id": "msg-sem-cota", "content": "Ola"},
        )
        assert chat_resp.status_code == 429
        assert (
            chat_resp.json()["code"]
            == CodigoDeErro.AI_LIMIT_EXCEEDED.value
            == "ai_limit_exceeded"
        )
        assert int(chat_resp.headers["Retry-After"]) >= 1

        eval_resp = client.post(f"/api/missions/{mission_id}/evaluation", json={})
        assert eval_resp.status_code == 429
        assert eval_resp.json()["code"] == "ai_limit_exceeded"
        assert int(eval_resp.headers["Retry-After"]) >= 1

    assert harness.falso.recebidas == []
    with harness.fabrica() as s:
        assert (
            s.scalar(
                select(func.count())
                .select_from(TutorMessage)
                .where(TutorMessage.user_id == user_id)
            )
            == 0
        )
        assert (
            s.scalar(
                select(func.count())
                .select_from(MissionEvaluation)
                .where(MissionEvaluation.mission_id == mission_id)
            )
            == 0
        )


def test_autoriza_recurso_antes_da_guarda_ia(harness: _Harness) -> None:
    user_a, email_a = harness.create_user("dono-a")
    user_b, email_b = harness.create_user("intruso-b")

    with harness.client_for(
        email_a, tutoria=harness.tutoria(POLITICA_ABERTA)
    ) as client_a:
        mission_a = _criar_missao_concluida(client_a, harness, with_evidence=True)
        mission_sem_evid = _criar_missao_concluida(
            client_a, harness, with_evidence=False
        )

    # Politica fechada (0): autorizacao e pre-condicoes respondem ANTES da guarda.
    with harness.client_for(
        email_a, tutoria=harness.tutoria(POLITICA_DEFAULTS_FECHADOS)
    ) as client_a:
        sem_evid = client_a.post(
            f"/api/missions/{mission_sem_evid}/evaluation", json={}
        )
        assert sem_evid.status_code == 409
        assert sem_evid.json()["code"] == "sem_evidencia"

    with harness.client_for(
        email_b, tutoria=harness.tutoria(POLITICA_DEFAULTS_FECHADOS)
    ) as client_b:
        alheia = client_b.post(f"/api/missions/{mission_a}/evaluation", json={})
        assert alheia.status_code == 404
        assert alheia.json()["code"] == "missao_nao_encontrada"

    with harness.fabrica() as s:
        assert (
            s.scalar(
                select(func.count())
                .select_from(AIReservationRecord)
                .where(AIReservationRecord.user_id.in_([user_a, user_b]))
            )
            == 0
        )


def test_chat_reserva_despacha_antes_do_primeiro_byte_e_replay_nao_gasta(
    harness: _Harness,
) -> None:
    user_id, email = harness.create_user("chat-happy")
    vistos: list[tuple[AIReservationState, str, datetime | None, datetime]] = []
    espiao = _ProvedorEspiao(
        harness.fabrica,
        on_chat=lambda rec: vistos.append(
            (rec.state, rec.operation_id, rec.dispatched_at, rec.expires_at)
        ),
    )

    with harness.client_for(
        email, tutoria=harness.tutoria(POLITICA_ABERTA, provedor=espiao)
    ) as client:
        resp = client.post(
            "/api/tutoring/messages",
            json={"client_message_id": "chat-ok-1", "content": "Me ajude a estudar"},
        )
        assert resp.status_code == 200
        eventos = _eventos_sse(resp.text)
        assert eventos[-1][0] == "done"

    with harness.fabrica() as s:
        tutor_msg = s.scalars(
            select(TutorMessage).where(
                TutorMessage.user_id == user_id,
                TutorMessage.role == Papel.TUTORA,
            )
        ).one()
        reservas = s.scalars(
            select(AIReservationRecord).where(AIReservationRecord.user_id == user_id)
        ).all()
        assert len(reservas) == 1
        reserva = reservas[0]
        assert reserva.kind == AIRequestKind.CHAT
        assert reserva.operation_id == f"chat:{tutor_msg.id}"
        assert reserva.state == AIReservationState.SUCCEEDED
        assert reserva.finished_at == NOW

    assert len(vistos) == 1
    assert vistos[0][0] == AIReservationState.DISPATCHING
    assert vistos[0][1] == f"chat:{tutor_msg.id}"
    assert vistos[0][2:] == (NOW, NOW + JANELA)

    # Replay com politica fechada NAO cria reserva nem chama o provedor.
    with harness.client_for(
        email, tutoria=harness.tutoria(POLITICA_DEFAULTS_FECHADOS, provedor=espiao)
    ) as client_fechado:
        replay = client_fechado.post(
            "/api/tutoring/messages",
            json={"client_message_id": "chat-ok-1", "content": "Me ajude a estudar"},
        )
        assert replay.status_code == 200
        assert _eventos_sse(replay.text)[-1][0] == "done"
        assert espiao.chat_calls == 1

    with harness.fabrica() as s:
        assert (
            s.scalar(
                select(func.count())
                .select_from(AIReservationRecord)
                .where(AIReservationRecord.user_id == user_id)
            )
            == 1
        )


def test_avaliacao_reserva_despacha_antes_do_primeiro_byte_replay_e_retry(
    harness: _Harness,
) -> None:
    user_id, email = harness.create_user("eval-flow")
    vistos: list[tuple[AIReservationState, str, datetime | None, datetime]] = []
    espiao = _ProvedorEspiao(
        harness.fabrica,
        on_eval=lambda rec: vistos.append(
            (rec.state, rec.operation_id, rec.dispatched_at, rec.expires_at)
        ),
    )

    with harness.client_for(
        email, tutoria=harness.tutoria(POLITICA_ABERTA)
    ) as client_http:
        mission_ok = _criar_missao_concluida(client_http, harness)
        mission_retry = _criar_missao_concluida(client_http, harness)

    # 1. Falha na tentativa 1 seguida de retry explicito cria tentativa 2 fisica.
    harness.falso.roteiro = Roteiro(status_http=500)
    with harness.client_for(
        email, tutoria=harness.tutoria(POLITICA_ABERTA)
    ) as client_http:
        falha = client_http.post(f"/api/missions/{mission_retry}/evaluation", json={})
        assert falha.status_code == 502

        harness.falso.roteiro = _veredito_ok()
        retry = client_http.post(f"/api/missions/{mission_retry}/evaluation", json={})
        assert retry.status_code == 200
        assert retry.json()["evaluation"]["verdict"] == "atende"
        assert retry.json()["reward"] is not None

    with harness.fabrica() as s:
        evs = s.scalars(
            select(AIReservationRecord)
            .where(
                AIReservationRecord.user_id == user_id,
                AIReservationRecord.kind == AIRequestKind.EVALUATION,
            )
            # O relogio do teste e parado: `created_at` empata.
            .order_by(AIReservationRecord.operation_id.asc())
        ).all()
        assert [(r.operation_id, r.state) for r in evs] == [
            (f"evaluation:{mission_retry}:1", AIReservationState.FAILED),
            (f"evaluation:{mission_retry}:2", AIReservationState.SUCCEEDED),
        ]

    # 2. Espiao verifica DISPATCHING commitado ANTES de retornar veredito.
    with harness.client_for(
        email, tutoria=harness.tutoria(POLITICA_ABERTA, provedor=espiao)
    ) as client_espiao:
        resp = client_espiao.post(f"/api/missions/{mission_ok}/evaluation", json={})
        assert resp.status_code == 200
        assert espiao.eval_calls == 1
        assert vistos == [
            (
                AIReservationState.DISPATCHING,
                f"evaluation:{mission_ok}:1",
                NOW,
                NOW + JANELA,
            )
        ]

    # 3. Replay pronto com politica fechada NAO cria reserva nem chama provedor.
    with harness.client_for(
        email, tutoria=harness.tutoria(POLITICA_DEFAULTS_FECHADOS, provedor=espiao)
    ) as client_fechado:
        replay = client_fechado.post(f"/api/missions/{mission_ok}/evaluation", json={})
        assert replay.status_code == 200
        assert replay.json()["evaluation"]["state"] == "concluida"
        assert replay.json()["reward"] is not None
        assert espiao.eval_calls == 1


def test_avaliacao_que_termina_depois_de_a_reserva_vencer_fica_gravada(
    harness: _Harness,
) -> None:
    user_id, email = harness.create_user("eval-atrasada")
    outro_id, _ = harness.create_user("eval-atrasada-outro")
    estados: list[AIReservationState] = []

    def estado_da_reserva(s: Session) -> AIReservationState:
        return s.scalars(
            select(AIReservationRecord.state).where(
                AIReservationRecord.user_id == user_id
            )
        ).one()

    def vencer_a_reserva(_rec: AIReservationRecord) -> None:
        """Outro aluno reserva no prazo da resposta e recolhe a vaga."""
        with harness.fabrica() as s:
            reserve_ai_request(
                s,
                user_id=outro_id,
                kind=AIRequestKind.CHAT,
                operation_id="reserva-no-prazo",
                fingerprint="reserva-no-prazo",
                estimated_input_tokens=1,
                max_output_tokens=1,
                policy=POLITICA_ABERTA,
                clock=lambda: NOW + JANELA,
            )
            s.commit()
            estados.append(estado_da_reserva(s))

    espiao = _ProvedorEspiao(harness.fabrica, on_eval=vencer_a_reserva)
    with harness.client_for(email, tutoria=harness.tutoria(provedor=espiao)) as client:
        mission_id = _criar_missao_concluida(client, harness)
        resposta = client.post(f"/api/missions/{mission_id}/evaluation", json={})

    assert estados == [AIReservationState.EXPIRED]
    assert resposta.status_code == 200
    with harness.fabrica() as s:
        avaliacao = s.scalars(
            select(MissionEvaluation).where(MissionEvaluation.mission_id == mission_id)
        ).one()
        assert avaliacao.state == EstadoDaAvaliacao.CONCLUIDA
        assert avaliacao.feedback == "Veredito espiao."
        assert estado_da_reserva(s) is AIReservationState.SUCCEEDED
        assert s.get_one(AIUsageBucket, "global:concurrency").active == 1


def test_chat_retry_apos_falha_cria_nova_tentativa_fisica(harness: _Harness) -> None:
    user_id, email = harness.create_user("chat-retry")
    tutoria = harness.tutoria(POLITICA_ABERTA)

    harness.falso.roteiro = Roteiro(status_http=500)
    with harness.client_for(email, tutoria=tutoria) as client:
        primeira = client.post(
            "/api/tutoring/messages",
            json={"client_message_id": "msg-retry-same", "content": "Tentar de novo"},
        )
        assert primeira.status_code == 200
        assert _eventos_sse(primeira.text)[-1][0] == "error"

        harness.falso.roteiro = Roteiro(blocos=(Texto(("Agora foi.",)),))
        segunda = client.post(
            "/api/tutoring/messages",
            json={"client_message_id": "msg-retry-same", "content": "Tentar de novo"},
        )
        assert segunda.status_code == 200
        assert _eventos_sse(segunda.text)[-1][0] == "done"

    with harness.fabrica() as s:
        respostas = s.scalars(
            select(TutorMessage)
            .where(TutorMessage.user_id == user_id, TutorMessage.role == Papel.TUTORA)
            .order_by(TutorMessage.id.asc())
        ).all()
        assert [(r.status) for r in respostas] == [
            StatusDaMensagem.FALHOU,
            StatusDaMensagem.COMPLETA,
        ]
        reservas = s.scalars(
            select(AIReservationRecord).where(AIReservationRecord.user_id == user_id)
        ).all()
        # Sem ordem: o relogio do teste e parado e `created_at` empata.
        assert len(reservas) == 2
        assert {r.operation_id: r.state for r in reservas} == {
            f"chat:{respostas[0].id}": AIReservationState.FAILED,
            f"chat:{respostas[1].id}": AIReservationState.SUCCEEDED,
        }


def test_orcamento_compartilhado_entre_card_generation_chat_e_avaliacao(
    harness: _Harness,
) -> None:
    user_id, email = harness.create_user("shared-budget")
    politica_3 = replace(POLITICA_ABERTA, user_daily_requests=3)

    # 1/3 consumida por card_generation
    with harness.fabrica() as s:
        res = reserve_ai_request(
            s,
            user_id=user_id,
            kind=AIRequestKind.CARD_GENERATION,
            operation_id="cards:batch:1",
            fingerprint="fp-cards-1",
            estimated_input_tokens=20,
            max_output_tokens=20,
            policy=politica_3,
            clock=harness.clock,
        )
        s.commit()
    with harness.fabrica() as s:
        mark_ai_dispatched(
            s, reservation_id=res.id, clock=harness.clock, response_window=JANELA
        )
        s.commit()
    with harness.fabrica() as s:
        finalize_ai_request(
            s,
            reservation_id=res.id,
            outcome=AIOutcome.SUCCEEDED,
            observed_usage=None,
            clock=harness.clock,
        )
        s.commit()

    harness.falso.roteiro = Roteiro(blocos=(Texto(("Ok.",)),))
    with harness.client_for(email, tutoria=harness.tutoria(politica_3)) as client:
        mission_id = _criar_missao_concluida(client, harness)

        # 2/3 consumida por chat
        chat_ok = client.post(
            "/api/tutoring/messages",
            json={"client_message_id": "shared-chat-1", "content": "Oi"},
        )
        assert chat_ok.status_code == 200
        assert _eventos_sse(chat_ok.text)[-1][0] == "done"

        # 3/3 consumida por evaluation
        harness.falso.roteiro = _veredito_ok()
        eval_ok = client.post(f"/api/missions/{mission_id}/evaluation", json={})
        assert eval_ok.status_code == 200

        # 4/3 bloqueado em chat E avaliacao
        chat_429 = client.post(
            "/api/tutoring/messages",
            json={"client_message_id": "shared-chat-2", "content": "Mais uma"},
        )
        assert chat_429.status_code == 429
        assert chat_429.json()["code"] == "ai_limit_exceeded"
        assert int(chat_429.headers["Retry-After"]) >= 1

        mission_2 = _criar_missao_concluida(client, harness)
        eval_429 = client.post(f"/api/missions/{mission_2}/evaluation", json={})
        assert eval_429.status_code == 429
        assert eval_429.json()["code"] == "ai_limit_exceeded"


def test_concorrencia_compartilhada_entre_chat_em_andamento_e_avaliacao(
    harness: _Harness,
) -> None:
    _user_id, email = harness.create_user("shared-conc")
    politica_conc_1 = replace(POLITICA_ABERTA, user_concurrency=1)
    em_stream = threading.Event()
    liberar_stream = threading.Event()

    class _ProvedorPausado:
        def responder(self, turno: Turno) -> Generator[EventoDoProvedor]:
            yield Delta("parte 1 ")
            em_stream.set()
            assert liberar_stream.wait(timeout=5.0)
            yield Delta("parte 2")
            yield Fim(Parada.TERMINOU)

        def avaliar(self, turno: Turno, ferramenta: Ferramenta) -> SaidaEstruturada:
            return SaidaEstruturada(
                {"verdict": "atende", "feedback": "Concluida."}, None
            )

    tutoria = harness.tutoria(politica_conc_1, provedor=_ProvedorPausado())
    chat_respostas: list[int] = []
    eval_durante: list[int] = []

    with harness.client_for(email, tutoria=tutoria) as client_eval:
        mission_id = _criar_missao_concluida(client_eval, harness)

        def _rodar_chat() -> None:
            with _ConsumerTestClient(
                auth_config=_auth_config(),
                session_cookie=client_eval._session_cookie,
                clock_fn=harness.clock,
            ) as client_chat:
                r = client_chat.post(
                    "/api/tutoring/messages",
                    json={
                        "client_message_id": "conc-chat-1",
                        "content": "Stream longo",
                    },
                )
                chat_respostas.append(r.status_code)

        thread = threading.Thread(target=_rodar_chat)
        thread.start()
        assert em_stream.wait(timeout=5.0)
        try:
            bloqueada = client_eval.post(
                f"/api/missions/{mission_id}/evaluation", json={}
            )
            eval_durante.append(bloqueada.status_code)
            assert bloqueada.status_code == 429
            assert bloqueada.json()["code"] == "ai_limit_exceeded"
        finally:
            liberar_stream.set()
            thread.join(timeout=5.0)

        assert chat_respostas == [200]
        assert eval_durante == [429]

        depois = client_eval.post(f"/api/missions/{mission_id}/evaluation", json={})
        assert depois.status_code == 200


def test_crash_pos_despacho_segura_a_vaga_so_ate_o_prazo_sem_redispatch(
    harness: _Harness,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import kairyaquest.modules.evaluation.service as eval_service

    user_chat, email_chat = harness.create_user("crash-chat")
    politica_conc_1 = replace(POLITICA_ABERTA, user_concurrency=1)
    espiao_crash_chat = _ProvedorEspiao(harness.fabrica, crash_after_dispatch=True)

    with harness.client_for(
        email_chat, tutoria=harness.tutoria(politica_conc_1, provedor=espiao_crash_chat)
    ) as client_chat:
        with pytest.raises(RuntimeError, match="pos-despacho"):
            client_chat.post(
                "/api/tutoring/messages",
                json={"client_message_id": "crash-1", "content": "Vai cair"},
            )
        bloqueada = client_chat.post(
            "/api/tutoring/messages",
            json={"client_message_id": "crash-2", "content": "Tenta de novo"},
        )
        assert bloqueada.status_code == 429
        assert bloqueada.json()["code"] == "ai_limit_exceeded"
        assert espiao_crash_chat.chat_calls == 1

    with harness.fabrica() as s:
        rec = s.scalars(
            select(AIReservationRecord).where(AIReservationRecord.user_id == user_chat)
        ).one()
        assert rec.state == AIReservationState.UNKNOWN

    # A mesma conta volta a ser atendida no prazo da resposta, e nao antes.
    _conversa_so_passa_no_prazo(harness, email_chat, politica_conc_1)
    harness.clock_now = NOW

    # Mesmo comportamento para avaliacao apos despacho (falha inesperada pos-despacho)
    user_eval, email_eval = harness.create_user("crash-eval")
    espiao_eval = _ProvedorEspiao(harness.fabrica)

    def _bonus_crash(*_: object, **__: object) -> None:
        raise RuntimeError("falha subita pos-despacho na avaliacao")

    monkeypatch.setattr(eval_service, "registrar_bonus", _bonus_crash)
    with harness.client_for(
        email_eval, tutoria=harness.tutoria(politica_conc_1, provedor=espiao_eval)
    ) as client_eval:
        mission_id = _criar_missao_concluida(client_eval, harness)
        mission_2 = _criar_missao_concluida(client_eval, harness)
        with pytest.raises(RuntimeError, match="pos-despacho"):
            client_eval.post(f"/api/missions/{mission_id}/evaluation", json={})
        bloqueada_eval = client_eval.post(
            f"/api/missions/{mission_2}/evaluation", json={}
        )
        assert bloqueada_eval.status_code == 429
        assert bloqueada_eval.json()["code"] == "ai_limit_exceeded"
        assert espiao_eval.eval_calls == 1

    with harness.fabrica() as s:
        rec_eval = s.scalars(
            select(AIReservationRecord).where(AIReservationRecord.user_id == user_eval)
        ).one()
        assert rec_eval.state == AIReservationState.UNKNOWN


def _conversa_so_passa_no_prazo(
    harness: _Harness, email: str, politica: AIPolicy
) -> None:
    """Um segundo antes de despacho + 84 s a vaga ainda falta; no prazo, ha vaga."""
    espiao = _ProvedorEspiao(harness.fabrica)
    tutoria = harness.tutoria(politica, provedor=espiao)
    with harness.client_for(email, tutoria=tutoria) as client:
        pergunta = {"client_message_id": "apos-a-falha", "content": "E agora?"}
        harness.clock_now = NOW + JANELA - timedelta(seconds=1)
        cedo = client.post("/api/tutoring/messages", json=pergunta)
        assert cedo.status_code == 429
        assert cedo.json()["code"] == "ai_limit_exceeded"
        harness.clock_now = NOW + JANELA
        no_prazo = client.post("/api/tutoring/messages", json=pergunta)
        assert no_prazo.status_code == 200
        assert _eventos_sse(no_prazo.text)[-1][0] == "done"


def test_sugestao_interrompida_no_meio_devolve_a_vaga_no_prazo(
    harness: _Harness,
) -> None:
    _user_id, email = harness.create_user("sugestao-timeout")
    politica = replace(POLITICA_ABERTA, user_concurrency=1)

    class _ProvedorLento:
        def generate_structured(
            self, turno: Turno, ferramenta: Ferramenta, *, max_tokens: int, label: str
        ) -> SaidaEstruturada:
            erro = TempoEsgotadoError("parou no meio")
            erro.recebeu = True
            raise erro

    with harness.client_for(email, tutoria=harness.tutoria()) as client:
        app.dependency_overrides[get_ai_policy] = lambda: politica
        app.dependency_overrides[get_flashcards_provider] = _ProvedorLento
        sugestao = client.post(
            "/api/flashcards/suggestions", json=_pedido_de_sugestao()
        )
    assert sugestao.status_code == 503

    _conversa_so_passa_no_prazo(harness, email, politica)


def test_fechamento_antes_do_despacho_libera_sem_consumir_cota(
    harness: _Harness,
) -> None:
    user_id, email = harness.create_user("not-dispatched")
    _ = email
    espiao = _ProvedorEspiao(harness.fabrica)
    tutoria = harness.tutoria(
        replace(POLITICA_ABERTA, user_daily_requests=1), provedor=espiao
    )

    with harness.fabrica() as s:
        preparo = preparar_turno(
            s,
            user_id=user_id,
            client_message_id="cancel-antes-byte",
            conteudo="Desistiu antes de enviar",
            tutoria=tutoria,
            clock=harness.clock,
        )
        s.commit()

    assert not isinstance(preparo, type(None))
    assert isinstance(preparo, ParaGerar)
    gen = transmitir(harness.fabrica, preparo, tutoria, clock=harness.clock)
    primeiro = next(gen)
    assert isinstance(primeiro, PerguntaGravada)
    gen.close()

    assert espiao.chat_calls == 0
    with harness.fabrica() as s:
        rec = s.scalars(
            select(AIReservationRecord).where(AIReservationRecord.user_id == user_id)
        ).one()
        assert rec.state == AIReservationState.RELEASED
        msg = s.get(TutorMessage, preparo.resposta_id)
        assert msg is not None and msg.status == StatusDaMensagem.INTERROMPIDA


def test_teto_diario_do_chat_e_recompensa_sem_guarda_preservados(
    harness: _Harness,
) -> None:
    user_id, email = harness.create_user("limits-and-reward")

    # 1. Teto 60/dia (simulado com turnos_por_dia=1, AIPolicy maior) preservado.
    tutoria_teto = harness.tutoria(POLITICA_ABERTA, turnos_por_dia=1)
    harness.falso.roteiro = Roteiro(blocos=(Texto(("Primeira.",)),))
    with harness.client_for(email, tutoria=tutoria_teto) as client:
        ok = client.post(
            "/api/tutoring/messages",
            json={"client_message_id": "teto-1", "content": "Primeira"},
        )
        assert ok.status_code == 200
        assert _eventos_sse(ok.text)[-1][0] == "done"

        bloqueada = client.post(
            "/api/tutoring/messages",
            json={"client_message_id": "teto-2", "content": "Segunda"},
        )
        assert bloqueada.status_code == 429
        assert bloqueada.json()["code"] == "limite_diario_da_tutoria"

    with harness.fabrica() as s:
        assert (
            s.scalar(
                select(func.count())
                .select_from(AIReservationRecord)
                .where(AIReservationRecord.user_id == user_id)
            )
            == 1
        )

    # 2. Conclusao de missao / recompensa XP NAO passa pela guarda (IA fechada).
    with harness.client_for(
        email, tutoria=harness.tutoria(POLITICA_DEFAULTS_FECHADOS)
    ) as client_fechado:
        saldo_antes = client_fechado.get("/api/progress").json()["xp_total"]
        _criar_missao_concluida(client_fechado, harness)
        saldo_depois = client_fechado.get("/api/progress").json()["xp_total"]
        assert saldo_depois > saldo_antes


def test_handlers_409_e_404_da_guarda_na_avaliacao(
    harness: _Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    import kairyaquest.modules.evaluation.service as eval_service

    user_id, email = harness.create_user("handlers-409-404")

    with harness.client_for(email, tutoria=harness.tutoria(POLITICA_ABERTA)) as client:
        m_conflict = _criar_missao_concluida(client, harness)
        m_state = _criar_missao_concluida(client, harness)
        m_not_found = _criar_missao_concluida(client, harness)

    # 1. AIReservationConflictError -> 409 ai_operation_reused
    with harness.fabrica() as s:
        reserve_ai_request(
            s,
            user_id=user_id,
            kind=AIRequestKind.EVALUATION,
            operation_id=f"evaluation:{m_conflict}:1",
            fingerprint="fp-divergente-preexistente",
            estimated_input_tokens=1,
            max_output_tokens=1,
            policy=POLITICA_ABERTA,
            clock=harness.clock,
        )
        s.commit()

    with harness.client_for(email, tutoria=harness.tutoria(POLITICA_ABERTA)) as client:
        r_conflict = client.post(f"/api/missions/{m_conflict}/evaluation", json={})
        assert r_conflict.status_code == 409
        assert (
            r_conflict.json()["code"]
            == CodigoDeErro.AI_OPERATION_REUSED.value
            == "ai_operation_reused"
        )

    # Limpa reserva de conflito para liberar concurrency
    with harness.fabrica() as s:
        s.execute(text("DELETE FROM ai_reservations"))
        s.execute(text("DELETE FROM ai_usage_buckets"))
        s.commit()

    # 2. AIReservationStateError -> 409 ai_reservation_state_conflict (TTL vence)
    def _ttl_clock() -> datetime:
        with harness.fabrica() as tmp:
            exists = tmp.scalar(
                select(AIReservationRecord.id).where(
                    AIReservationRecord.operation_id == f"evaluation:{m_state}:1"
                )
            )
        if exists is not None:
            return NOW + timedelta(seconds=121)
        return NOW

    harness.falso.roteiro = _veredito_ok()
    with harness.client_for(
        email,
        tutoria=harness.tutoria(POLITICA_ABERTA),
        clock=_ttl_clock,
    ) as client:
        r_state = client.post(f"/api/missions/{m_state}/evaluation", json={})
        assert r_state.status_code == 409
        assert (
            r_state.json()["code"]
            == CodigoDeErro.AI_RESERVATION_STATE_CONFLICT.value
            == "ai_reservation_state_conflict"
        )

    with harness.fabrica() as s:
        ev = s.scalars(
            select(MissionEvaluation).where(MissionEvaluation.mission_id == m_state)
        ).one()
        assert ev.state == EstadoDaAvaliacao.FALHOU
        s.execute(text("DELETE FROM ai_reservations"))
        s.execute(text("DELETE FROM ai_usage_buckets"))
        s.commit()

    # 3. AIReservationNotFoundError -> 404 ai_reservation_not_found
    def _delete_then_mark(
        session: Session,
        *,
        reservation_id: Any,
        clock: Clock,
        response_window: timedelta,
    ) -> None:
        with harness.fabrica() as tmp:
            tmp.execute(
                delete(AIReservationRecord).where(
                    AIReservationRecord.id == reservation_id
                )
            )
            tmp.commit()
        mark_ai_dispatched(
            session,
            reservation_id=reservation_id,
            clock=clock,
            response_window=response_window,
        )

    monkeypatch.setattr(eval_service, "mark_ai_dispatched", _delete_then_mark)
    with harness.client_for(
        email,
        tutoria=harness.tutoria(POLITICA_ABERTA),
    ) as client:
        r_nf = client.post(f"/api/missions/{m_not_found}/evaluation", json={})
        assert r_nf.status_code == 404
        assert (
            r_nf.json()["code"]
            == CodigoDeErro.AI_RESERVATION_NOT_FOUND.value
            == "ai_reservation_not_found"
        )

    with harness.fabrica() as s:
        ev_nf = s.scalars(
            select(MissionEvaluation).where(MissionEvaluation.mission_id == m_not_found)
        ).one()
        assert ev_nf.state == EstadoDaAvaliacao.FALHOU


class _ProvedorQueExcluiAConta:
    """A conta some enquanto o modelo trabalha; so entao ele responde."""

    def __init__(
        self, excluir: Callable[[], None], saida: dict[str, Any] | Exception
    ) -> None:
        self._excluir = excluir
        self._saida = saida

    def _responder(self) -> SaidaEstruturada:
        self._excluir()
        if isinstance(self._saida, Exception):
            raise self._saida
        return SaidaEstruturada(self._saida, None)

    def responder(self, turno: Turno) -> Generator[EventoDoProvedor]:
        raise AssertionError("este provedor nao conversa")

    def avaliar(self, turno: Turno, ferramenta: Ferramenta) -> SaidaEstruturada:
        return self._responder()

    def generate_structured(
        self, turno: Turno, ferramenta: Ferramenta, *, max_tokens: int, label: str
    ) -> SaidaEstruturada:
        return self._responder()


def _ocupar_vaga_de_outro_aluno(harness: _Harness) -> None:
    """A vaga alheia denuncia uma devolucao dupla: ela levaria `active` a zero."""
    outro_id, _ = harness.create_user("vaga-alheia")
    with harness.fabrica() as s:
        reserve_ai_request(
            s,
            user_id=outro_id,
            kind=AIRequestKind.CHAT,
            operation_id="vaga-alheia",
            fingerprint="vaga-alheia",
            estimated_input_tokens=1,
            max_output_tokens=1,
            policy=POLITICA_ABERTA,
            clock=harness.clock,
        )
        s.commit()


@pytest.mark.parametrize(
    "saida",
    [
        {"verdict": "atende", "feedback": "Entrega completa."},
        ProvedorIndisponivelError("o provedor caiu"),
    ],
    ids=["veredito", "falha"],
)
def test_avaliacao_com_conta_excluida_durante_a_chamada_responde_404(
    harness: _Harness, saida: dict[str, Any] | Exception
) -> None:
    user_id, email = harness.create_user("excluida-avaliacao")
    _ocupar_vaga_de_outro_aluno(harness)
    provedor = _ProvedorQueExcluiAConta(
        lambda: apagar_conta(harness.fabrica, user_id, clock=harness.clock), saida
    )

    with harness.client_for(email, tutoria=harness.tutoria(provedor=provedor)) as c:
        mission_id = _criar_missao_concluida(c, harness)
        resposta = c.post(f"/api/missions/{mission_id}/evaluation", json={})

    assert resposta.status_code == 404
    assert resposta.json()["code"] == CodigoDeErro.AI_RESERVATION_NOT_FOUND
    assert restos_da_conta(harness.fabrica, user_id) == ({}, 1)


@pytest.mark.parametrize(
    "saida",
    [
        {"candidates": [{"question": "Q", "answer": "A", "subject": "Grafos"}]},
        ProvedorIndisponivelError("o provedor caiu"),
    ],
    ids=["candidatos", "falha"],
)
def test_sugestoes_com_conta_excluida_durante_a_chamada_respondem_404(
    harness: _Harness, saida: dict[str, Any] | Exception
) -> None:
    user_id, email = harness.create_user("excluida-sugestoes")
    _ocupar_vaga_de_outro_aluno(harness)
    provedor = _ProvedorQueExcluiAConta(
        lambda: apagar_conta(harness.fabrica, user_id, clock=harness.clock), saida
    )

    with harness.client_for(email, tutoria=harness.tutoria()) as client:
        app.dependency_overrides[get_ai_policy] = lambda: POLITICA_ABERTA
        app.dependency_overrides[get_flashcards_provider] = lambda: provedor
        resposta = client.post(
            "/api/flashcards/suggestions", json=_pedido_de_sugestao()
        )

    assert resposta.status_code == 404
    assert resposta.json()["code"] == CodigoDeErro.AI_RESERVATION_NOT_FOUND
    assert restos_da_conta(harness.fabrica, user_id) == ({}, 1)


def _pedido_de_sugestao() -> dict[str, Any]:
    return {
        "operation_id": str(uuid4()),
        "subject": "Grafos",
        "source_text": "BFS usa fila.",
        "count": 1,
    }


def test_conta_excluida_antes_do_despacho_responde_404_sem_chamar_o_modelo(
    harness: _Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Entre a reserva commitada e o despacho: o modelo nunca e chamado."""
    import kairyaquest.modules.evaluation.service as eval_service
    import kairyaquest.modules.flashcards.suggestions as sug_service

    _ocupar_vaga_de_outro_aluno(harness)
    conta: list[int] = []

    def _excluir_e_despachar(
        session: Session,
        *,
        reservation_id: Any,
        clock: Clock,
        response_window: timedelta,
    ) -> None:
        apagar_conta(harness.fabrica, conta[-1], clock=clock)
        mark_ai_dispatched(
            session,
            reservation_id=reservation_id,
            clock=clock,
            response_window=response_window,
        )

    def _nao_chamar() -> None:
        raise AssertionError("o modelo nao pode ser chamado")

    monkeypatch.setattr(eval_service, "mark_ai_dispatched", _excluir_e_despachar)
    monkeypatch.setattr(sug_service, "mark_ai_dispatched", _excluir_e_despachar)
    provedor = _ProvedorQueExcluiAConta(_nao_chamar, {})

    user_id, email = harness.create_user("excluida-antes-avaliacao")
    conta.append(user_id)
    with harness.client_for(email, tutoria=harness.tutoria(provedor=provedor)) as c:
        mission_id = _criar_missao_concluida(c, harness)
        avaliacao = c.post(f"/api/missions/{mission_id}/evaluation", json={})
    assert avaliacao.status_code == 404
    assert avaliacao.json()["code"] == CodigoDeErro.MISSAO_NAO_ENCONTRADA
    assert restos_da_conta(harness.fabrica, user_id) == ({}, 1)

    user_id, email = harness.create_user("excluida-antes-sugestoes")
    conta.append(user_id)
    with harness.client_for(email, tutoria=harness.tutoria()) as client:
        app.dependency_overrides[get_ai_policy] = lambda: POLITICA_ABERTA
        app.dependency_overrides[get_flashcards_provider] = lambda: provedor
        sugestao = client.post(
            "/api/flashcards/suggestions", json=_pedido_de_sugestao()
        )
    assert sugestao.status_code == 404
    assert sugestao.json()["code"] == CodigoDeErro.AI_RESERVATION_NOT_FOUND
    assert restos_da_conta(harness.fabrica, user_id) == ({}, 1)


def test_erro_nao_transitorio_na_gravacao_final_do_stream_propaga(
    harness: _Harness, configuracao_de_teste: ConfiguracaoDeTeste
) -> None:
    user_id, _email = harness.create_user("readonly-final")
    espiao = _ProvedorEspiao(harness.fabrica)
    tutoria = harness.tutoria(POLITICA_ABERTA, provedor=espiao)

    with harness.fabrica() as s:
        preparo = preparar_turno(
            s,
            user_id=user_id,
            client_message_id="ro-final-1",
            conteudo="Teste de erro nao transitorio",
            tutoria=tutoria,
            clock=harness.clock,
        )
        s.commit()

    assert isinstance(preparo, ParaGerar)
    somente_leitura = create_engine(
        configuracao_de_teste.test_database_url,
        connect_args={"options": "-c default_transaction_read_only=on"},
    )
    fabricas = iter(
        [
            harness.fabrica,
            sessionmaker(bind=somente_leitura, expire_on_commit=False),
        ]
    )
    try:
        gen = transmitir(
            lambda: next(fabricas)(),
            preparo,
            tutoria,
            clock=harness.clock,
        )
        with pytest.raises(InternalError) as erro:
            list(gen)
        assert getattr(erro.value.orig, "sqlstate", None) == "25006"
    finally:
        somente_leitura.dispose()
