"""Reservas reais de IA: orçamento compartilhado, transições e concorrência."""

import logging
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from alembic import command
from sqlalchemy import Engine, delete, inspect, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session, sessionmaker

from kairyaquest.modules.ai_usage import service
from kairyaquest.modules.ai_usage.domain import (
    AIObservedUsage,
    AIOutcome,
    AIPolicy,
    AIRequestKind,
    AIReservation,
    AIReservationState,
)
from kairyaquest.modules.ai_usage.errors import (
    AILimitExceededError,
    AIReservationConflictError,
    AIReservationNotFoundError,
    AIReservationStateError,
    AIUnavailableError,
)
from kairyaquest.modules.ai_usage.models import AIReservationRecord
from kairyaquest.modules.users.models import User

from .conftest import alembic_config

NOW = datetime(2026, 12, 5, 15, 0, 20, tzinfo=UTC)
JANELA = timedelta(seconds=84)
POLICY = AIPolicy(100, 1000, 10000, 100000, 100, 10000, 10, 100, 30)


@pytest.fixture
def ai_factory(fabrica: sessionmaker[Session]) -> Iterator[sessionmaker[Session]]:
    """Somente dados exclusivos da guarda e contas do harness A7."""
    try:
        yield fabrica
    finally:
        with fabrica() as session:
            if inspect(session.connection()).has_table("ai_reservations"):
                session.execute(text("DELETE FROM ai_reservations"))
                session.execute(text("DELETE FROM ai_usage_buckets"))
            session.execute(delete(User).where(User.display_name == "A7 reserva"))
            session.commit()


def account(factory: sessionmaker[Session]) -> int:
    with factory() as session:
        user = User(display_name="A7 reserva")
        session.add(user)
        session.commit()
        return user.id


def reserve(
    session: Session,
    user: int,
    *,
    operation: str = "attempt-1",
    fingerprint: str = "body-1",
    policy: AIPolicy = POLICY,
    now: datetime = NOW,
    kind: AIRequestKind = AIRequestKind.CHAT,
    input_tokens: int = 20,
    output_tokens: int = 30,
) -> AIReservation:
    return service.reserve_ai_request(
        session,
        user_id=user,
        kind=kind,
        operation_id=operation,
        fingerprint=fingerprint,
        estimated_input_tokens=input_tokens,
        max_output_tokens=output_tokens,
        policy=policy,
        clock=lambda: now,
    )


def finalize(
    session: Session,
    identifier: UUID,
    outcome: AIOutcome,
    usage: AIObservedUsage | None,
    now: datetime,
) -> None:
    service.finalize_ai_request(
        session,
        reservation_id=identifier,
        outcome=outcome,
        observed_usage=usage,
        clock=lambda: now,
    )


def stored(session: Session, identifier: UUID) -> Any:
    return session.execute(
        text("SELECT * FROM ai_reservations WHERE id=:id"), {"id": identifier}
    ).one()


def counters(session: Session) -> dict[str, tuple[int, int, int]]:
    return {
        row.key: (row.requests, row.tokens, row.active)
        for row in session.execute(
            text("SELECT key, requests, tokens, active FROM ai_usage_buckets")
        )
    }


def test_reserva_contabiliza_uma_chamada_e_estimativa_sem_commit_escondido(
    ai_factory: sessionmaker[Session],
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        result = reserve(session, user)
        assert isinstance(result.id, UUID)
        assert result.state == AIReservationState.RESERVED
        assert result.replay is False and result.estimated_tokens == 50
        row = stored(session, result.id)
        assert row.user_id == user and row.kind == "chat"
        assert row.created_at == NOW and row.expires_at == NOW + timedelta(seconds=30)
        assert row.day_start == datetime(2026, 12, 5, 3, tzinfo=UTC)
        assert row.minute_start == datetime(2026, 12, 5, 15, tzinfo=UTC)
        counts = counters(session)
        assert counts["global:concurrency"] == (0, 0, 1)
        assert counts[f"user:{user}:concurrency"] == (0, 0, 1)
        assert counts["global:day:2026-12-05"] == (1, 50, 0)
        assert counts["global:minute:2026-12-05T15:00+00:00"] == (1, 50, 0)
        assert counts[f"user:{user}:day:2026-12-05"] == (1, 50, 0)
        with ai_factory() as other:
            assert other.scalar(text("SELECT count(*) FROM ai_reservations")) == 0
        session.rollback()
    with ai_factory() as session:
        assert counters(session) == {}
        assert session.scalar(text("SELECT count(*) FROM ai_reservations")) == 0


def test_replay_escopado_nao_reincrementa_nem_depende_de_policy_atual(
    ai_factory: sessionmaker[Session],
) -> None:
    a, b = account(ai_factory), account(ai_factory)
    with ai_factory() as session:
        first = reserve(session, a)
        before = counters(session)
        repeat = reserve(session, a, policy=replace(POLICY, global_daily_tokens=0))
        assert repeat.id == first.id and repeat.replay is True
        assert counters(session) == before
        other_account = reserve(session, b)
        other_kind = reserve(session, a, kind=AIRequestKind.EVALUATION)
        assert len({first.id, other_account.id, other_kind.id}) == 3
        assert counters(session)["global:day:2026-12-05"] == (3, 150, 0)
        session.commit()


@pytest.mark.parametrize(
    "changes",
    [
        {"fingerprint": "different"},
        {"input_tokens": 21},
        {"output_tokens": 31},
    ],
)
def test_replay_divergente_recusa_sem_incremento(
    ai_factory: sessionmaker[Session], changes: dict[str, Any]
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        first = reserve(session, user)
        before = counters(session)
        with pytest.raises(AIReservationConflictError):
            reserve(session, user, **changes)
        assert counters(session) == before
        assert stored(session, first.id).state == "reserved"


@pytest.mark.parametrize("field", list(AIPolicy.__dataclass_fields__))
def test_cada_configuracao_zero_desabilita_sem_escrita(
    ai_factory: sessionmaker[Session], field: str
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        with pytest.raises(AIUnavailableError):
            reserve(session, user, policy=replace(POLICY, **{field: 0}))
        assert counters(session) == {}
        assert session.scalar(text("SELECT count(*) FROM ai_reservations")) == 0


@pytest.mark.parametrize(
    ("field", "value", "retry"),
    [
        ("user_daily_requests", 1, 43180),
        ("global_daily_requests", 1, 43180),
        ("user_daily_tokens", 50, 43180),
        ("global_daily_tokens", 50, 43180),
        ("global_requests_per_minute", 1, 40),
        ("global_tokens_per_minute", 50, 40),
        ("user_concurrency", 1, 1),
        ("global_concurrency", 1, 1),
    ],
)
def test_todos_os_tetos_impedem_segunda_reserva_sem_efeito_parcial(
    ai_factory: sessionmaker[Session], field: str, value: int, retry: int
) -> None:
    user = account(ai_factory)
    policy = replace(POLICY, **{field: value})
    with ai_factory() as session:
        reserve(session, user, policy=policy)
        before = counters(session)
        with pytest.raises(AILimitExceededError) as error:
            reserve(session, user, operation="attempt-2", policy=policy)
        assert error.value.limit == field and error.value.retry_after == retry
        assert counters(session) == before
        assert session.scalar(text("SELECT count(*) FROM ai_reservations")) == 1


@pytest.mark.parametrize("outcome", [AIOutcome.SUCCEEDED, AIOutcome.FAILED])
@pytest.mark.parametrize(
    "usage", [None, AIObservedUsage(9, 6), AIObservedUsage(80, 20)]
)
def test_finalizacao_conhecida_ajusta_uma_vez_e_devolve_concorrencia(
    ai_factory: sessionmaker[Session], outcome: AIOutcome, usage: AIObservedUsage | None
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        service.mark_ai_dispatched(
            session,
            reservation_id=reservation.id,
            clock=lambda: NOW,
            response_window=JANELA,
        )
        session.commit()
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=outcome,
            observed_usage=usage,
            clock=lambda: NOW + timedelta(seconds=2),
        )
        expected = 50 if usage is None else usage.input_tokens + usage.output_tokens
        assert counters(session)["global:day:2026-12-05"] == (1, expected, 0)
        assert counters(session)[f"user:{user}:day:2026-12-05"] == (1, expected, 0)
        assert counters(session)["global:concurrency"] == (0, 0, 0)
        assert stored(session, reservation.id).state == outcome.value
        before = counters(session)
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=outcome,
            observed_usage=usage,
            clock=lambda: NOW + timedelta(seconds=3),
        )
        assert counters(session) == before
        assert stored(session, reservation.id).finished_at == NOW + timedelta(seconds=2)


def test_unknown_conserva_a_vaga_ate_o_prazo_e_a_estimativa_ate_a_reconciliacao(
    ai_factory: sessionmaker[Session],
) -> None:
    user = account(ai_factory)
    policy = replace(POLICY, user_concurrency=1)
    prazo = NOW + JANELA
    antes_do_prazo = prazo - timedelta(seconds=1)
    with ai_factory() as session:
        reservation = reserve(session, user)
        service.mark_ai_dispatched(
            session,
            reservation_id=reservation.id,
            clock=lambda: NOW,
            response_window=JANELA,
        )
        for instante in (NOW + timedelta(seconds=1), antes_do_prazo):
            finalize(session, reservation.id, AIOutcome.UNKNOWN, None, instante)
        before = counters(session)
        assert before["global:day:2026-12-05"] == (1, 50, 0)
        assert before["global:concurrency"] == (0, 0, 1)
        with pytest.raises(AILimitExceededError):
            reserve(session, user, operation="new", now=antes_do_prazo, policy=policy)
        assert counters(session) == before

        reserve(session, user, operation="new", now=prazo, policy=policy)
        assert counters(session)["global:day:2026-12-05"] == (2, 100, 0)
        assert counters(session)["global:concurrency"] == (0, 0, 1)

        finalize(
            session,
            reservation.id,
            AIOutcome.SUCCEEDED,
            AIObservedUsage(10, 5),
            NOW + timedelta(days=10),
        )
        assert counters(session)["global:concurrency"] == (0, 0, 1)
        assert counters(session)["global:day:2026-12-05"] == (2, 65, 0)
        assert counters(session)[f"user:{user}:day:2026-12-05"] == (2, 65, 0)
        assert stored(session, reservation.id).state == "succeeded"


def test_liberacao_pre_despacho_idempotente_e_sem_novo_dispatch(
    ai_factory: sessionmaker[Session],
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        for _ in range(2):
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=AIOutcome.NOT_DISPATCHED,
                observed_usage=None,
                clock=lambda: NOW,
            )
        assert all(value == (0, 0, 0) for value in counters(session).values())
        assert stored(session, reservation.id).state == "released"
        with pytest.raises(AIReservationStateError):
            service.mark_ai_dispatched(
                session,
                reservation_id=reservation.id,
                clock=lambda: NOW,
                response_window=JANELA,
            )
        replay = reserve(session, user)
        assert replay.replay and replay.state == AIReservationState.RELEASED


@pytest.mark.parametrize(
    ("first_usage", "second_usage"),
    [
        (None, None),
        (AIObservedUsage(0, 0), AIObservedUsage(0, 0)),
        (None, AIObservedUsage(0, 0)),
        (AIObservedUsage(0, 0), None),
    ],
)
def test_not_dispatched_normaliza_none_e_zero_sem_conflito_ou_estorno_duplicado(
    ai_factory: sessionmaker[Session],
    first_usage: AIObservedUsage | None,
    second_usage: AIObservedUsage | None,
) -> None:
    user = account(ai_factory)
    policy = replace(POLICY, global_daily_requests=1, global_daily_tokens=50)
    with ai_factory() as session:
        reservation = reserve(session, user, policy=policy)
        for index, usage in enumerate((first_usage, second_usage, first_usage)):

            def release_clock(current: int = index) -> datetime:
                return NOW + timedelta(seconds=current)

            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=AIOutcome.NOT_DISPATCHED,
                observed_usage=usage,
                clock=release_clock,
            )
            row = stored(session, reservation.id)
            assert row.state == "released" and row.accounted_tokens == 0
            assert (
                row.observed_input_tokens is None and row.observed_output_tokens is None
            )
            assert row.finished_at == NOW and row.dispatched_at is None
            assert all(value == (0, 0, 0) for value in counters(session).values())
        next_attempt = reserve(session, user, operation="fresh", policy=policy)
        assert next_attempt.id != reservation.id
        assert counters(session)["global:day:2026-12-05"] == (1, 50, 0)
        assert counters(session)["global:concurrency"] == (0, 0, 1)


@pytest.mark.parametrize("state", ["reserved", "released", "dispatching", "unknown"])
@pytest.mark.parametrize(
    "usage", [AIObservedUsage(1, 0), AIObservedUsage(0, 1), AIObservedUsage(20, 30)]
)
def test_not_dispatched_recusa_consumo_positivo_sem_alterar_reserva_ou_contadores(
    ai_factory: sessionmaker[Session], state: str, usage: AIObservedUsage
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        if state == "released":
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=AIOutcome.NOT_DISPATCHED,
                observed_usage=None,
                clock=lambda: NOW,
            )
        elif state in {"dispatching", "unknown"}:
            service.mark_ai_dispatched(
                session,
                reservation_id=reservation.id,
                clock=lambda: NOW,
                response_window=JANELA,
            )
            if state == "unknown":
                service.finalize_ai_request(
                    session,
                    reservation_id=reservation.id,
                    outcome=AIOutcome.UNKNOWN,
                    observed_usage=None,
                    clock=lambda: NOW,
                )
        before_row, before_counters = (
            tuple(stored(session, reservation.id)),
            counters(session),
        )
        with pytest.raises(AIReservationStateError):
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=AIOutcome.NOT_DISPATCHED,
                observed_usage=usage,
                clock=lambda: NOW + timedelta(seconds=1),
            )
        assert tuple(stored(session, reservation.id)) == before_row
        assert counters(session) == before_counters


@pytest.mark.parametrize("state", [AIOutcome.UNKNOWN, None])
@pytest.mark.parametrize("usage", [None, AIObservedUsage(0, 0)])
def test_not_dispatched_zero_ou_none_nunca_libera_dispatching_ou_unknown(
    ai_factory: sessionmaker[Session],
    state: AIOutcome | None,
    usage: AIObservedUsage | None,
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        service.mark_ai_dispatched(
            session,
            reservation_id=reservation.id,
            clock=lambda: NOW,
            response_window=JANELA,
        )
        if state is not None:
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=state,
                observed_usage=None,
                clock=lambda: NOW,
            )
        before_row, before_counters = (
            tuple(stored(session, reservation.id)),
            counters(session),
        )
        with pytest.raises(AIReservationStateError):
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=AIOutcome.NOT_DISPATCHED,
                observed_usage=usage,
                clock=lambda: NOW,
            )
        assert tuple(stored(session, reservation.id)) == before_row
        assert counters(session) == before_counters


@pytest.mark.parametrize("seconds", [30, 31])
def test_mark_na_fronteira_ttl_recusa_sem_transformar_em_despachada(
    ai_factory: sessionmaker[Session], seconds: int
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        with pytest.raises(AIReservationStateError):
            service.mark_ai_dispatched(
                session,
                reservation_id=reservation.id,
                clock=lambda: NOW + timedelta(seconds=seconds),
                response_window=JANELA,
            )
        assert stored(session, reservation.id).state == "reserved"
        assert counters(session)["global:day:2026-12-05"] == (1, 50, 0)


def test_ttl_recupera_reserva_nunca_despachada_de_outra_conta(
    ai_factory: sessionmaker[Session],
) -> None:
    a, b = account(ai_factory), account(ai_factory)
    with ai_factory() as session:
        old = reserve(session, a, policy=replace(POLICY, global_concurrency=1))
        session.commit()
        new = reserve(
            session,
            b,
            now=NOW + timedelta(seconds=30),
            policy=replace(POLICY, global_concurrency=1),
        )
        assert stored(session, old.id).state == "released"
        assert stored(session, new.id).state == "reserved"
        assert counters(session)["global:day:2026-12-05"] == (1, 50, 0)
        assert counters(session)[f"user:{a}:concurrency"] == (0, 0, 0)


def test_mark_commit_separado_e_dispatching_so_expira_no_prazo_da_resposta(
    ai_factory: sessionmaker[Session],
) -> None:
    a, b = account(ai_factory), account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, a)
        session.commit()
        service.mark_ai_dispatched(
            session,
            reservation_id=reservation.id,
            clock=lambda: NOW + timedelta(seconds=29),
            response_window=JANELA,
        )
        with ai_factory() as observer:
            assert stored(observer, reservation.id).state == "reserved"
        session.commit()
        with ai_factory() as observer:
            assert stored(observer, reservation.id).state == "dispatching"
        with pytest.raises(AIReservationStateError):
            service.mark_ai_dispatched(
                session,
                reservation_id=reservation.id,
                clock=lambda: NOW,
                response_window=JANELA,
            )
        with pytest.raises(AIReservationStateError):
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=AIOutcome.NOT_DISPATCHED,
                observed_usage=None,
                clock=lambda: NOW,
            )
        prazo = NOW + timedelta(seconds=29) + JANELA
        policy = replace(POLICY, global_concurrency=1)
        with pytest.raises(AILimitExceededError):
            reserve(session, b, now=prazo - timedelta(seconds=1), policy=policy)
        assert stored(session, reservation.id).state == "dispatching"
        reserve(session, b, now=prazo, policy=policy)
        assert stored(session, reservation.id).state == "expired"


def test_janela_diaria_e_civil_e_minuto_utc_sem_estornar_janela_nova(
    ai_factory: sessionmaker[Session],
) -> None:
    user = account(ai_factory)
    before = datetime(2026, 12, 6, 2, 59, 59, tzinfo=UTC)
    after = before + timedelta(seconds=1)
    with ai_factory() as session:
        old = reserve(session, user, now=before)
        service.mark_ai_dispatched(
            session, reservation_id=old.id, clock=lambda: before, response_window=JANELA
        )
        reserve(session, user, operation="new-day", now=after)
        service.finalize_ai_request(
            session,
            reservation_id=old.id,
            outcome=AIOutcome.FAILED,
            observed_usage=AIObservedUsage(1, 1),
            clock=lambda: after,
        )
        assert counters(session)["global:day:2026-12-05"] == (1, 2, 0)
        assert counters(session)["global:day:2026-12-06"] == (1, 50, 0)
        assert counters(session)["global:minute:2026-12-06T03:00+00:00"] == (1, 50, 0)


def wait_blocked(engine: Engine, waiter: int, holder: int) -> None:
    deadline = time.monotonic() + 10
    with engine.connect() as observer:
        while time.monotonic() < deadline:
            blockers = observer.scalar(
                text("SELECT pg_blocking_pids(:p)"), {"p": waiter}
            )
            if holder in blockers:
                return
            time.sleep(0.01)
    pytest.fail("a conexao concorrente nao esperou a trava esperada")


@pytest.mark.parametrize(
    "field",
    [
        "user_daily_requests",
        "global_daily_requests",
        "user_daily_tokens",
        "global_daily_tokens",
        "global_requests_per_minute",
        "global_tokens_per_minute",
        "user_concurrency",
        "global_concurrency",
    ],
)
@pytest.mark.parametrize("winner", [0, 1])
def test_disputa_real_tem_um_vencedor_e_recusa_sem_incremento(
    ai_factory: sessionmaker[Session],
    banco_migrado: Engine,
    field: str,
    winner: int,
) -> None:
    users = [account(ai_factory), account(ai_factory)]
    if not field.startswith("global"):
        users[1] = users[0]
    policy = replace(POLICY, **{field: 50 if "tokens" in field else 1})
    loser = 1 - winner
    connected = threading.Event()
    pid: list[int] = []

    def competing() -> AILimitExceededError:
        with ai_factory() as session:
            pid.append(session.scalar(text("SELECT pg_backend_pid()")))
            connected.set()
            with pytest.raises(AILimitExceededError) as error:
                reserve(session, users[loser], operation=f"op-{loser}", policy=policy)
            session.rollback()
            return error.value

    with ai_factory() as holder, ThreadPoolExecutor(max_workers=1) as executor:
        holder_pid = holder.scalar(text("SELECT pg_backend_pid()"))
        chosen = reserve(holder, users[winner], operation=f"op-{winner}", policy=policy)
        task = executor.submit(competing)
        try:
            assert connected.wait(10)
            wait_blocked(banco_migrado, pid[0], holder_pid)
        finally:
            holder.commit()
        error = task.result(10)
    assert error.limit == field
    with ai_factory() as session:
        assert session.scalar(text("SELECT count(*) FROM ai_reservations")) == 1
        assert stored(session, chosen.id).state == "reserved"
        assert counters(session)["global:day:2026-12-05"] == (1, 50, 0)


@pytest.mark.parametrize("divergent", [False, True])
def test_replay_concorrente_reconcilia_depois_da_espera_antes_dos_tetos(
    ai_factory: sessionmaker[Session], banco_migrado: Engine, divergent: bool
) -> None:
    user = account(ai_factory)
    policy = replace(POLICY, user_daily_requests=1)
    connected = threading.Event()
    pid: list[int] = []

    def competing() -> AIReservation | None:
        with ai_factory() as session:
            pid.append(session.scalar(text("SELECT pg_backend_pid()")))
            connected.set()
            if divergent:
                with pytest.raises(AIReservationConflictError):
                    reserve(session, user, fingerprint="other", policy=policy)
                session.rollback()
                return None
            result = reserve(session, user, policy=policy)
            session.commit()
            return result

    with ai_factory() as holder, ThreadPoolExecutor(max_workers=1) as executor:
        holder_pid = holder.scalar(text("SELECT pg_backend_pid()"))
        first = reserve(holder, user, policy=policy)
        task = executor.submit(competing)
        try:
            assert connected.wait(10)
            wait_blocked(banco_migrado, pid[0], holder_pid)
        finally:
            holder.commit()
        result = task.result(10)
    if not divergent:
        assert result is not None and result.id == first.id and result.replay
    with ai_factory() as session:
        assert counters(session)["global:day:2026-12-05"] == (1, 50, 0)
        assert session.scalar(text("SELECT count(*) FROM ai_reservations")) == 1


def test_clock_depois_da_espera_e_releitura_de_estado(
    ai_factory: sessionmaker[Session], banco_migrado: Engine
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        session.commit()
    connected = threading.Event()
    pid: list[int] = []
    now = [NOW]

    def waiting_mark() -> None:
        with ai_factory() as session:
            pid.append(session.scalar(text("SELECT pg_backend_pid()")))
            connected.set()
            with pytest.raises(AIReservationStateError):
                service.mark_ai_dispatched(
                    session,
                    reservation_id=reservation.id,
                    clock=lambda: now[0],
                    response_window=JANELA,
                )
            assert stored(session, reservation.id).state == "reserved"
            session.rollback()

    with ai_factory() as holder, ThreadPoolExecutor(max_workers=1) as executor:
        holder_pid = holder.scalar(text("SELECT pg_backend_pid()"))
        holder.execute(select(User).where(User.id == user).with_for_update())
        task = executor.submit(waiting_mark)
        try:
            assert connected.wait(10)
            wait_blocked(banco_migrado, pid[0], holder_pid)
            now[0] = NOW + timedelta(seconds=30)
        finally:
            holder.rollback()
        task.result(10)


def test_identificador_inexistente_recusa_sem_criar_buckets(
    ai_factory: sessionmaker[Session],
) -> None:
    with ai_factory() as session:
        actions: tuple[Callable[[], None], ...] = (
            lambda: service.mark_ai_dispatched(
                session,
                reservation_id=uuid4(),
                clock=lambda: NOW,
                response_window=JANELA,
            ),
            lambda: service.finalize_ai_request(
                session,
                reservation_id=uuid4(),
                outcome=AIOutcome.UNKNOWN,
                observed_usage=None,
                clock=lambda: NOW,
            ),
        )
        for action in actions:
            with pytest.raises(AIReservationNotFoundError):
                action()
        assert counters(session) == {}


@pytest.mark.parametrize(
    "changes",
    [
        {"operation": ""},
        {"operation": "bad\x00id"},
        {"fingerprint": ""},
        {"fingerprint": "bad\x00body"},
        {"input_tokens": -1},
        {"output_tokens": -1},
        {"input_tokens": True},
        {"output_tokens": True},
    ],
)
def test_entrada_interna_invalida_recusa_antes_de_escrever(
    ai_factory: sessionmaker[Session], changes: dict[str, Any]
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        with pytest.raises(ValueError):
            reserve(session, user, **changes)
        assert counters(session) == {}


def test_usuario_inexistente_e_clock_sem_fuso_recusados(
    ai_factory: sessionmaker[Session],
) -> None:
    with ai_factory() as session:
        with pytest.raises(AIReservationNotFoundError):
            reserve(session, 2**31 - 1)
        assert counters(session) == {}
    user = account(ai_factory)
    with ai_factory() as session:
        with pytest.raises(ValueError):
            reserve(session, user, now=datetime(2026, 12, 5))
        session.rollback()
    with ai_factory() as session:
        assert counters(session) == {}


@pytest.mark.parametrize("state", ["reserved", "succeeded", "released", "unknown"])
def test_finalizacao_incompativel_nao_altera_consumo(
    ai_factory: sessionmaker[Session], state: str
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        if state in {"succeeded", "unknown"}:
            service.mark_ai_dispatched(
                session,
                reservation_id=reservation.id,
                clock=lambda: NOW,
                response_window=JANELA,
            )
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=AIOutcome(state),
                observed_usage=None,
                clock=lambda: NOW,
            )
        elif state == "released":
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=AIOutcome.NOT_DISPATCHED,
                observed_usage=None,
                clock=lambda: NOW,
            )
        before = counters(session)
        with pytest.raises(AIReservationStateError):
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=AIOutcome.NOT_DISPATCHED
                if state == "unknown"
                else AIOutcome.FAILED,
                observed_usage=None,
                clock=lambda: NOW,
            )
        assert stored(session, reservation.id).state == state
        assert counters(session) == before


def test_finalizacao_com_usage_divergente_nao_reescreve_medicao_pronta(
    ai_factory: sessionmaker[Session],
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        service.mark_ai_dispatched(
            session,
            reservation_id=reservation.id,
            clock=lambda: NOW,
            response_window=JANELA,
        )
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=AIOutcome.SUCCEEDED,
            observed_usage=AIObservedUsage(10, 5),
            clock=lambda: NOW,
        )
        before = counters(session)
        with pytest.raises(AIReservationStateError):
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=AIOutcome.SUCCEEDED,
                observed_usage=AIObservedUsage(1, 1),
                clock=lambda: NOW,
            )
        assert counters(session) == before
        assert stored(session, reservation.id).observed_input_tokens == 10


def test_unknown_com_usage_parcial_maior_nao_perde_custo_na_reconciliacao_sem_medicao(
    ai_factory: sessionmaker[Session],
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        service.mark_ai_dispatched(
            session,
            reservation_id=reservation.id,
            clock=lambda: NOW,
            response_window=JANELA,
        )
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=AIOutcome.UNKNOWN,
            observed_usage=AIObservedUsage(80, 20),
            clock=lambda: NOW,
        )
        assert counters(session)["global:day:2026-12-05"] == (1, 100, 0)
        assert counters(session)["global:concurrency"] == (0, 0, 1)
        for _ in range(2):
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=AIOutcome.FAILED,
                observed_usage=None,
                clock=lambda: NOW,
            )
        assert stored(session, reservation.id).state == "failed"
        assert counters(session)["global:day:2026-12-05"] == (1, 100, 0)
        assert counters(session)["global:concurrency"] == (0, 0, 0)


@pytest.mark.parametrize("outcome", [AIOutcome.SUCCEEDED, AIOutcome.FAILED])
@pytest.mark.parametrize("final_usage", [None, AIObservedUsage(15, 10)])
def test_unknown_repetido_incorpora_maior_custo_e_bloqueia_orcamento_global(
    ai_factory: sessionmaker[Session],
    outcome: AIOutcome,
    final_usage: AIObservedUsage | None,
) -> None:
    a, b = account(ai_factory), account(ai_factory)
    policy = replace(POLICY, global_daily_tokens=100, global_concurrency=10)
    with ai_factory() as session:
        reservation = reserve(session, a, policy=policy)
        service.mark_ai_dispatched(
            session,
            reservation_id=reservation.id,
            clock=lambda: NOW,
            response_window=JANELA,
        )
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=AIOutcome.UNKNOWN,
            observed_usage=None,
            clock=lambda: NOW + timedelta(seconds=1),
        )
        session.commit()
        for usage in (
            AIObservedUsage(80, 20),
            AIObservedUsage(80, 20),
            AIObservedUsage(2, 3),
            None,
        ):
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=AIOutcome.UNKNOWN,
                observed_usage=usage,
                clock=lambda: NOW + timedelta(seconds=2),
            )
            row = stored(session, reservation.id)
            assert row.state == "unknown" and row.accounted_tokens == 100
            assert (row.observed_input_tokens, row.observed_output_tokens) == (80, 20)
            assert row.finished_at == NOW + timedelta(seconds=1)
            counts = counters(session)
            assert counts["global:day:2026-12-05"] == (1, 100, 0)
            assert counts["global:minute:2026-12-05T15:00+00:00"] == (1, 100, 0)
            assert counts[f"user:{a}:day:2026-12-05"] == (1, 100, 0)
            assert counts["global:concurrency"] == (0, 0, 1)
            assert counts[f"user:{a}:concurrency"] == (0, 0, 1)
        before = counters(session)
        with pytest.raises(AILimitExceededError) as error:
            reserve(session, b, policy=policy)
        assert error.value.limit == "global_daily_tokens"
        assert counters(session) == before
        assert session.scalar(text("SELECT count(*) FROM ai_reservations")) == 1
        for _ in range(2):
            service.finalize_ai_request(
                session,
                reservation_id=reservation.id,
                outcome=outcome,
                observed_usage=final_usage,
                clock=lambda: NOW + timedelta(seconds=3),
            )
            expected = 100 if final_usage is None else 25
            assert counters(session)["global:day:2026-12-05"] == (1, expected, 0)
            assert counters(session)["global:concurrency"] == (0, 0, 0)
            assert stored(session, reservation.id).state == outcome.value


def test_unknown_repetido_atualiza_janelas_originais_sem_alterar_as_novas(
    ai_factory: sessionmaker[Session],
) -> None:
    a, b = account(ai_factory), account(ai_factory)
    later = NOW + timedelta(days=1)
    with ai_factory() as session:
        reservation = reserve(session, a)
        service.mark_ai_dispatched(
            session,
            reservation_id=reservation.id,
            clock=lambda: NOW,
            response_window=JANELA,
        )
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=AIOutcome.UNKNOWN,
            observed_usage=None,
            clock=lambda: NOW,
        )
        fresh = reserve(session, b, now=later)
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=AIOutcome.UNKNOWN,
            observed_usage=AIObservedUsage(80, 20),
            clock=lambda: later,
        )
        counts = counters(session)
        assert counts["global:day:2026-12-05"] == (1, 100, 0)
        assert counts["global:minute:2026-12-05T15:00+00:00"] == (1, 100, 0)
        assert counts[f"user:{a}:day:2026-12-05"] == (1, 100, 0)
        assert counts["global:day:2026-12-06"] == (1, 50, 0)
        assert counts["global:minute:2026-12-06T15:00+00:00"] == (1, 50, 0)
        assert counts[f"user:{b}:day:2026-12-06"] == (1, 50, 0)
        # A reserva do dia seguinte recolheu a vaga da antiga, ja vencida.
        assert counts["global:concurrency"] == (0, 0, 1)
        assert stored(session, reservation.id).state == "expired"
        assert stored(session, fresh.id).state == "reserved"


def test_unknown_repetido_reverte_observacao_e_contadores_juntos_no_rollback(
    ai_factory: sessionmaker[Session],
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        service.mark_ai_dispatched(
            session,
            reservation_id=reservation.id,
            clock=lambda: NOW,
            response_window=JANELA,
        )
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=AIOutcome.UNKNOWN,
            observed_usage=None,
            clock=lambda: NOW,
        )
        session.commit()
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=AIOutcome.UNKNOWN,
            observed_usage=AIObservedUsage(80, 20),
            clock=lambda: NOW,
        )
        assert counters(session)["global:day:2026-12-05"] == (1, 100, 0)
        with ai_factory() as observer:
            assert counters(observer)["global:day:2026-12-05"] == (1, 50, 0)
            assert stored(observer, reservation.id).observed_input_tokens is None
        session.rollback()
    with ai_factory() as session:
        row = stored(session, reservation.id)
        assert row.state == "unknown" and row.accounted_tokens == 50
        assert row.observed_input_tokens is None and row.observed_output_tokens is None
        assert counters(session)["global:day:2026-12-05"] == (1, 50, 0)
        assert counters(session)["global:concurrency"] == (0, 0, 1)


@pytest.mark.parametrize("mark_first", [False, True])
def test_corrida_mark_e_liberacao_tem_um_so_efeito(
    ai_factory: sessionmaker[Session], banco_migrado: Engine, mark_first: bool
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        session.commit()
    connected = threading.Event()
    pid: list[int] = []

    def mark(session: Session) -> None:
        service.mark_ai_dispatched(
            session,
            reservation_id=reservation.id,
            clock=lambda: NOW,
            response_window=JANELA,
        )

    def release(session: Session) -> None:
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=AIOutcome.NOT_DISPATCHED,
            observed_usage=None,
            clock=lambda: NOW,
        )

    first, second = (mark, release) if mark_first else (release, mark)

    def competing() -> None:
        with ai_factory() as session:
            snapshot = session.get(AIReservationRecord, reservation.id)
            assert (
                snapshot is not None and snapshot.state == AIReservationState.RESERVED
            )
            pid.append(session.scalar(text("SELECT pg_backend_pid()")))
            connected.set()
            with pytest.raises(AIReservationStateError):
                second(session)
            assert snapshot.state == (
                AIReservationState.DISPATCHING
                if mark_first
                else AIReservationState.RELEASED
            )
            session.rollback()

    with ai_factory() as holder, ThreadPoolExecutor(max_workers=1) as executor:
        holder_pid = holder.scalar(text("SELECT pg_backend_pid()"))
        first(holder)
        task = executor.submit(competing)
        try:
            assert connected.wait(10)
            wait_blocked(banco_migrado, pid[0], holder_pid)
        finally:
            holder.commit()
        task.result(10)
    with ai_factory() as session:
        assert stored(session, reservation.id).state == (
            "dispatching" if mark_first else "released"
        )
        assert counters(session)["global:concurrency"] == (0, 0, 1 if mark_first else 0)
        assert counters(session)["global:day:2026-12-05"] == (
            (1, 50, 0) if mark_first else (0, 0, 0)
        )


@pytest.mark.parametrize("mark_first", [False, True])
def test_corrida_ttl_e_mark_nao_libera_tentativa_despachada(
    ai_factory: sessionmaker[Session], banco_migrado: Engine, mark_first: bool
) -> None:
    a, b = account(ai_factory), account(ai_factory)
    policy = replace(POLICY, global_concurrency=1)
    with ai_factory() as session:
        old = reserve(session, a, policy=policy)
        session.commit()
    connected = threading.Event()
    pid: list[int] = []

    def mark(session: Session) -> None:
        service.mark_ai_dispatched(
            session,
            reservation_id=old.id,
            clock=lambda: NOW + timedelta(seconds=29),
            response_window=JANELA,
        )

    def cleanup_and_reserve(session: Session) -> None:
        reserve(session, b, now=NOW + timedelta(seconds=30), policy=policy)

    def competing() -> None:
        with ai_factory() as session:
            pid.append(session.scalar(text("SELECT pg_backend_pid()")))
            connected.set()
            if mark_first:
                with pytest.raises(AILimitExceededError):
                    cleanup_and_reserve(session)
            else:
                with pytest.raises(AIReservationStateError):
                    mark(session)
            session.rollback()

    with ai_factory() as holder, ThreadPoolExecutor(max_workers=1) as executor:
        holder_pid = holder.scalar(text("SELECT pg_backend_pid()"))
        (mark if mark_first else cleanup_and_reserve)(holder)
        task = executor.submit(competing)
        try:
            assert connected.wait(10)
            wait_blocked(banco_migrado, pid[0], holder_pid)
        finally:
            holder.commit()
        task.result(10)
    with ai_factory() as session:
        assert stored(session, old.id).state == (
            "dispatching" if mark_first else "released"
        )
        assert counters(session)["global:concurrency"] == (0, 0, 1)
        assert counters(session)["global:day:2026-12-05"] == (1, 50, 0)


UMA_VAGA = replace(POLICY, global_concurrency=1)
DESPACHO = NOW + timedelta(seconds=1)
PRAZO = DESPACHO + JANELA


def reserve_and_dispatch(session: Session, user: int) -> AIReservation:
    """Reserva em `NOW` e despacha um segundo depois: vence em `PRAZO`."""
    reservation = reserve(session, user, policy=UMA_VAGA)
    service.mark_ai_dispatched(
        session,
        reservation_id=reservation.id,
        clock=lambda: DESPACHO,
        response_window=JANELA,
    )
    return reservation


@pytest.mark.parametrize("com_unknown", [False, True])
def test_despachada_vencida_devolve_so_a_vaga(
    ai_factory: sessionmaker[Session],
    caplog: pytest.LogCaptureFixture,
    com_unknown: bool,
) -> None:
    a, b = account(ai_factory), account(ai_factory)
    fim_desconhecido = NOW + timedelta(seconds=55)
    with ai_factory() as session:
        old = reserve_and_dispatch(session, a)
        if com_unknown:
            finalize(session, old.id, AIOutcome.UNKNOWN, None, fim_desconhecido)
        session.commit()
        with pytest.raises(AILimitExceededError):
            reserve(session, b, now=PRAZO - timedelta(seconds=1), policy=UMA_VAGA)
        session.rollback()

        caplog.clear()
        with caplog.at_level(logging.INFO, logger=service.__name__):
            reserve(session, b, now=PRAZO, policy=UMA_VAGA)
        row = stored(session, old.id)
        assert row.state == "expired"
        assert row.accounted_tokens == 50
        assert row.finished_at == (fim_desconhecido if com_unknown else PRAZO)
        assert counters(session)["global:concurrency"] == (0, 0, 1)
        assert counters(session)["global:day:2026-12-05"] == (2, 100, 0)
        assert counters(session)[f"user:{a}:concurrency"] == (0, 0, 0)
    (log,) = [
        vars(r) for r in caplog.records if r.getMessage() == "ai_request_finalized"
    ]
    assert log["reservation_id"] == old.id
    assert (log["outcome"], log["state"]) == ("expired", "expired")
    assert log["accounted_tokens"] == 50


@pytest.mark.parametrize("state", ["dispatching", "unknown"])
def test_presa_com_prazo_antigo_e_liberada_por_outro_aluno(
    ai_factory: sessionmaker[Session], state: str
) -> None:
    a, b = account(ai_factory), account(ai_factory)
    prazo_antigo = NOW + timedelta(seconds=30)
    with ai_factory() as session:
        old = reserve_and_dispatch(session, a)
        if state == "unknown":
            finalize(session, old.id, AIOutcome.UNKNOWN, None, DESPACHO)
        # O codigo anterior nao renovava o prazo da reserva no despacho.
        session.execute(
            text("UPDATE ai_reservations SET expires_at=:e WHERE id=:id"),
            {"e": prazo_antigo, "id": old.id},
        )
        session.commit()
        assert stored(session, old.id).state == state

        reserve(session, b, now=prazo_antigo, policy=UMA_VAGA)
        assert stored(session, old.id).state == "expired"
        assert counters(session)["global:concurrency"] == (0, 0, 1)


@pytest.mark.parametrize(
    ("outcome", "usage", "state", "tokens"),
    [
        (AIOutcome.SUCCEEDED, AIObservedUsage(100, 50), "succeeded", 150),
        (AIOutcome.SUCCEEDED, None, "succeeded", 50),
        (AIOutcome.FAILED, None, "failed", 50),
        (AIOutcome.UNKNOWN, None, "expired", 50),
        (AIOutcome.UNKNOWN, AIObservedUsage(100, 50), "expired", 150),
    ],
)
def test_resposta_atrasada_acerta_o_custo_sem_devolver_a_vaga_de_novo(
    ai_factory: sessionmaker[Session],
    outcome: AIOutcome,
    usage: AIObservedUsage | None,
    state: str,
    tokens: int,
) -> None:
    a, b = account(ai_factory), account(ai_factory)
    chegada = PRAZO + timedelta(seconds=1)
    with ai_factory() as session:
        old = reserve_and_dispatch(session, a)
        reserve(session, b, now=PRAZO, policy=UMA_VAGA)
        # A segunda chegada igual nao muda nada.
        for atraso in range(2):
            finalize(
                session, old.id, outcome, usage, chegada + timedelta(seconds=atraso)
            )
            row = stored(session, old.id)
            assert (row.state, row.accounted_tokens) == (state, tokens)
            assert row.finished_at == (PRAZO if state == "expired" else chegada)
            counts = counters(session)
            assert counts[f"user:{a}:day:2026-12-05"] == (1, tokens, 0)
            assert counts[f"user:{a}:concurrency"] == (0, 0, 0)
            assert counts["global:day:2026-12-05"] == (2, 50 + tokens, 0)
            assert counts["global:concurrency"] == (0, 0, 1)


def test_unknown_menor_sobre_expirada_conserva_o_maior_consumo(
    ai_factory: sessionmaker[Session],
) -> None:
    a, b = account(ai_factory), account(ai_factory)
    with ai_factory() as session:
        old = reserve_and_dispatch(session, a)
        reserve(session, b, now=PRAZO, policy=UMA_VAGA)
        for usage in (AIObservedUsage(100, 50), AIObservedUsage(1, 1), None):
            finalize(session, old.id, AIOutcome.UNKNOWN, usage, PRAZO)
            row = stored(session, old.id)
            assert (row.state, row.accounted_tokens) == ("expired", 150)
            assert (row.observed_input_tokens, row.observed_output_tokens) == (100, 50)


def test_nao_despachada_sobre_expirada_recusa_sem_alterar_nada(
    ai_factory: sessionmaker[Session],
) -> None:
    a, b = account(ai_factory), account(ai_factory)
    with ai_factory() as session:
        old = reserve_and_dispatch(session, a)
        reserve(session, b, now=PRAZO, policy=UMA_VAGA)
        before_row, before = tuple(stored(session, old.id)), counters(session)
        with pytest.raises(AIReservationStateError):
            finalize(session, old.id, AIOutcome.NOT_DISPATCHED, None, PRAZO)
        assert tuple(stored(session, old.id)) == before_row
        assert counters(session) == before


def test_reserva_recusada_nao_registra_a_expiracao_desfeita(
    ai_factory: sessionmaker[Session], caplog: pytest.LogCaptureFixture
) -> None:
    """O rollback da recusa desfaz a expiracao: o log so pode sair na que vale."""
    a, b = account(ai_factory), account(ai_factory)

    def expiracoes() -> list[UUID]:
        return [
            vars(r)["reservation_id"]
            for r in caplog.records
            if vars(r).get("outcome") == "expired"
        ]

    with ai_factory() as session:
        old = reserve_and_dispatch(session, a)
        session.commit()
        with caplog.at_level(logging.INFO, logger=service.__name__):
            for _ in range(2):
                with pytest.raises(AILimitExceededError):
                    reserve(
                        session,
                        b,
                        now=PRAZO,
                        policy=replace(UMA_VAGA, global_daily_requests=1),
                    )
                session.rollback()
            assert stored(session, old.id).state == "dispatching"
            assert expiracoes() == []

            reserve(session, b, now=PRAZO, policy=UMA_VAGA)
        assert expiracoes() == [old.id]


@pytest.mark.parametrize(
    ("rival", "rival_first", "state", "tokens", "vagas"),
    [
        ("finish", True, "succeeded", 150, 1),
        ("finish", False, "succeeded", 150, 1),
        # As duas reservas sao equivalentes: uma ordem basta.
        ("reserve", False, "expired", 50, 2),
        ("settle", True, None, 50, 1),
        ("settle", False, None, 50, 1),
    ],
)
def test_corrida_com_a_expiracao_devolve_a_vaga_uma_vez(
    ai_factory: sessionmaker[Session],
    banco_migrado: Engine,
    rival: str,
    rival_first: bool,
    state: str | None,
    tokens: int,
    vagas: int,
) -> None:
    """A reserva de `b` recolhe a vaga de `a` contra quem mexe na mesma linha.

    As vagas novas ficam em uso: uma devolucao dupla apareceria na contagem."""
    a, b, c = (account(ai_factory) for _ in range(3))
    policy = replace(POLICY, global_concurrency=vagas)
    with ai_factory() as session:
        old = reserve_and_dispatch(session, a)
        session.commit()
    connected = threading.Event()
    pid: list[int] = []

    def finish(session: Session) -> None:
        finalize(session, old.id, AIOutcome.SUCCEEDED, AIObservedUsage(100, 50), PRAZO)

    def reserve_other(session: Session) -> None:
        reserve(session, c, now=PRAZO, policy=policy)

    def settle(session: Session) -> None:
        service.settle_and_delete_account_usage(session, user_id=a, clock=lambda: PRAZO)
        session.execute(delete(User).where(User.id == a))

    def expire_and_reserve(session: Session) -> None:
        reserve(session, b, now=PRAZO, policy=policy)
        assert rival_first or stored(session, old.id).state == "expired"

    act = {"finish": finish, "reserve": reserve_other, "settle": settle}[rival]
    first, second = (
        (act, expire_and_reserve) if rival_first else (expire_and_reserve, act)
    )

    def competing() -> None:
        with ai_factory() as session:
            pid.append(session.scalar(text("SELECT pg_backend_pid()")))
            connected.set()
            second(session)
            session.commit()

    with ai_factory() as holder, ThreadPoolExecutor(max_workers=1) as executor:
        holder_pid = holder.scalar(text("SELECT pg_backend_pid()"))
        first(holder)
        task = executor.submit(competing)
        try:
            assert connected.wait(10)
            wait_blocked(banco_migrado, pid[0], holder_pid)
        finally:
            holder.commit()
        task.result(10)
    with ai_factory() as session:
        counts = counters(session)
        assert counts["global:concurrency"] == (0, 0, vagas)
        assert counts["global:day:2026-12-05"] == (1 + vagas, tokens + 50 * vagas, 0)
        if state is None:
            assert not [key for key in counts if key.startswith(f"user:{a}:")]
        else:
            assert stored(session, old.id).state == state
            assert counts[f"user:{a}:day:2026-12-05"] == (1, tokens, 0)
            assert counts[f"user:{a}:concurrency"] == (0, 0, 0)


def test_finalizacao_reverte_estado_e_contadores_juntos_no_rollback(
    ai_factory: sessionmaker[Session],
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        service.mark_ai_dispatched(
            session,
            reservation_id=reservation.id,
            clock=lambda: NOW,
            response_window=JANELA,
        )
        session.commit()
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=AIOutcome.SUCCEEDED,
            observed_usage=AIObservedUsage(1, 1),
            clock=lambda: NOW,
        )
        assert counters(session)["global:day:2026-12-05"] == (1, 2, 0)
        with ai_factory() as observer:
            assert stored(observer, reservation.id).state == "dispatching"
            assert counters(observer)["global:day:2026-12-05"] == (1, 50, 0)
        session.rollback()
    with ai_factory() as session:
        assert stored(session, reservation.id).state == "dispatching"
        assert counters(session)["global:day:2026-12-05"] == (1, 50, 0)
        assert counters(session)["global:concurrency"] == (0, 0, 1)


def reserve_in_state(
    session: Session, user: int, state: AIReservationState, *, operation: str = "op"
) -> AIReservation:
    """Uma reserva de 150 tokens levada ao estado pelas transicoes reais."""
    reservation = reserve(
        session, user, operation=operation, input_tokens=50, output_tokens=100
    )
    if state == AIReservationState.RESERVED:
        return reservation
    if state != AIReservationState.RELEASED:
        service.mark_ai_dispatched(
            session,
            reservation_id=reservation.id,
            clock=lambda: NOW,
            response_window=JANELA,
        )
    if state == AIReservationState.EXPIRED:
        # Direto na varredura: uma reserva nova deixaria outros contadores.
        service._expire(session, NOW + JANELA)
    elif state != AIReservationState.DISPATCHING:
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=(
                AIOutcome.NOT_DISPATCHED
                if state == AIReservationState.RELEASED
                else AIOutcome(state.value)
            ),
            observed_usage=None,
            clock=lambda: NOW,
        )
    assert stored(session, reservation.id).state == state.value
    return reservation


@pytest.mark.parametrize(
    ("state", "requests", "tokens"),
    [
        (AIReservationState.RESERVED, 0, 0),
        (AIReservationState.DISPATCHING, 1, 150),
        (AIReservationState.UNKNOWN, 1, 150),
        (AIReservationState.SUCCEEDED, 1, 150),
        (AIReservationState.FAILED, 1, 150),
        (AIReservationState.RELEASED, 0, 0),
        (AIReservationState.EXPIRED, 1, 150),
    ],
)
def test_acerto_devolve_a_vaga_e_so_o_custo_nao_enviado(
    ai_factory: sessionmaker[Session],
    state: AIReservationState,
    requests: int,
    tokens: int,
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reserve_in_state(session, user, state)
        session.commit()
    with ai_factory() as session:
        service.settle_and_delete_account_usage(
            session, user_id=user, clock=lambda: NOW
        )
        session.commit()
    with ai_factory() as session:
        # So restam os contadores globais: nenhum `user:{id}:` sobrevive.
        assert counters(session) == {
            "global:concurrency": (0, 0, 0),
            "global:day:2026-12-05": (requests, tokens, 0),
            "global:minute:2026-12-05T15:00+00:00": (requests, tokens, 0),
        }
        assert session.scalar(text("SELECT count(*) FROM ai_reservations")) == 0


def test_acerto_preserva_reserva_e_bucket_de_outro_aluno(
    ai_factory: sessionmaker[Session],
) -> None:
    """Ids `1` e `11`: um prefixo sem o `:` final apagaria os dois alunos.

    Tudo em uma transacao revertida, porque os ids sao fixos."""
    with ai_factory() as session:
        session.execute(
            insert(User)
            .values([{"id": i, "display_name": "A7 reserva"} for i in (1, 11)])
            .on_conflict_do_nothing()
        )
        reserve_in_state(session, 1, AIReservationState.RESERVED, operation="a")
        reserve_in_state(session, 1, AIReservationState.UNKNOWN, operation="b")
        other = reserve_in_state(session, 11, AIReservationState.DISPATCHING)
        service.settle_and_delete_account_usage(session, user_id=1, clock=lambda: NOW)
        assert counters(session) == {
            "global:concurrency": (0, 0, 1),
            "global:day:2026-12-05": (2, 300, 0),
            "global:minute:2026-12-05T15:00+00:00": (2, 300, 0),
            "user:11:concurrency": (0, 0, 1),
            "user:11:day:2026-12-05": (1, 150, 0),
        }
        assert session.scalars(text("SELECT id FROM ai_reservations")).all() == [
            other.id
        ]
        session.rollback()


def test_acerto_de_conta_inexistente_recusa_sem_criar_buckets(
    ai_factory: sessionmaker[Session],
) -> None:
    with ai_factory() as session:
        with pytest.raises(AIReservationNotFoundError):
            service.settle_and_delete_account_usage(
                session, user_id=2**31 - 1, clock=lambda: NOW
            )
        assert counters(session) == {}


@pytest.mark.parametrize(
    ("call", "settlement_first", "requests", "tokens"),
    [
        ("finish", True, 1, 150),
        ("finish", False, 1, 150),
        # O acerto chega antes do envio: nada foi enviado, e o custo volta.
        ("dispatch", True, 0, 0),
        # O envio ja foi marcado: o acerto rele `dispatching` e mantem o custo.
        ("dispatch", False, 1, 150),
    ],
)
def test_corrida_acerto_e_chamada_devolve_a_vaga_uma_vez(
    ai_factory: sessionmaker[Session],
    banco_migrado: Engine,
    call: str,
    settlement_first: bool,
    requests: int,
    tokens: int,
) -> None:
    """Quem chega depois espera a trava do usuario e rele o estado.

    A vaga de outro aluno fica em uso: uma devolucao dupla a levaria a zero."""
    user, other = account(ai_factory), account(ai_factory)
    with ai_factory() as session:
        reservation = reserve_in_state(
            session,
            user,
            AIReservationState.RESERVED
            if call == "dispatch"
            else AIReservationState.DISPATCHING,
        )
        reserve_in_state(session, other, AIReservationState.DISPATCHING)
        session.commit()
    connected = threading.Event()
    pid: list[int] = []

    def settle(session: Session) -> None:
        service.settle_and_delete_account_usage(
            session, user_id=user, clock=lambda: NOW
        )
        session.execute(delete(User).where(User.id == user))

    def advance(session: Session) -> None:
        if call == "dispatch":
            service.mark_ai_dispatched(
                session,
                reservation_id=reservation.id,
                clock=lambda: NOW,
                response_window=JANELA,
            )
            return
        service.finalize_ai_request(
            session,
            reservation_id=reservation.id,
            outcome=AIOutcome.SUCCEEDED,
            observed_usage=None,
            clock=lambda: NOW,
        )

    def waiting() -> None:
        with ai_factory() as session:
            pid.append(session.scalar(text("SELECT pg_backend_pid()")))
            connected.set()
            if settlement_first:
                with pytest.raises(AIReservationNotFoundError):
                    advance(session)
            else:
                settle(session)
            session.commit()

    with ai_factory() as holder, ThreadPoolExecutor(max_workers=1) as executor:
        holder_pid = holder.scalar(text("SELECT pg_backend_pid()"))
        (settle if settlement_first else advance)(holder)
        task = executor.submit(waiting)
        try:
            assert connected.wait(10)
            wait_blocked(banco_migrado, pid[0], holder_pid)
        finally:
            holder.commit()
        task.result(10)
    with ai_factory() as session:
        assert counters(session) == {
            "global:concurrency": (0, 0, 1),
            "global:day:2026-12-05": (1 + requests, 150 + tokens, 0),
            "global:minute:2026-12-05T15:00+00:00": (1 + requests, 150 + tokens, 0),
            f"user:{other}:concurrency": (0, 0, 1),
            f"user:{other}:day:2026-12-05": (1, 150, 0),
        }
        assert session.scalar(text("SELECT count(*) FROM ai_reservations")) == 1


def test_migracao_aditiva_preserva_legado_e_contrato_f1(
    banco_migrado: Engine,
) -> None:
    cfg = alembic_config()
    command.downgrade(cfg, "0013")
    tables = (
        "users",
        "missions",
        "mission_operations",
        "mission_evidence",
        "xp_entries",
        "user_achievements",
    )
    try:
        with banco_migrado.begin() as connection:
            user = connection.scalar(
                text(
                    "INSERT INTO users(display_name,state) "
                    "VALUES ('A7 migração','legacy') RETURNING id"
                )
            )
            mission = connection.scalar(
                text(
                    "INSERT INTO missions(user_id,instructions,completion_criterion,"
                    "difficulty,estimated_minutes,deadline,mission_type,state,"
                    "completed_at) VALUES (:u,'A7 legado','Resumo',2,20,:now,"
                    "'avulsa','concluida',:now) RETURNING id"
                ),
                {"u": user, "now": NOW},
            )
            connection.execute(
                text(
                    "INSERT INTO mission_operations"
                    "(user_id,mission_id,operation_id,kind) "
                    "VALUES (:u,:m,'a7-legacy','complete')"
                ),
                {"u": user, "m": mission},
            )
            connection.execute(
                text(
                    "INSERT INTO mission_evidence(mission_id,text,submitted_at) "
                    "VALUES (:m,'Evidência preservada',:now)"
                ),
                {"m": mission, "now": NOW},
            )
            xp = connection.scalar(
                text(
                    "INSERT INTO xp_entries"
                    "(user_id,mission_id,amount,source,credited_at) "
                    "VALUES (:u,:m,40,'mission_completed',:now) RETURNING id"
                ),
                {"u": user, "m": mission, "now": NOW},
            )
            connection.execute(
                text(
                    "INSERT INTO user_achievements"
                    "(user_id,code,unlocked_at,xp_entry_id) "
                    "VALUES (:u,'first_steps',:now,:xp)"
                ),
                {"u": user, "now": NOW, "xp": xp},
            )
            # As colunas de antes: as que uma migracao posterior acrescenta nao sao
            # perda do legado.
            columns = {
                table: ", ".join(
                    c["name"] for c in inspect(connection).get_columns(table)
                )
                for table in tables
            }
            before = {
                table: connection.execute(
                    text(f"SELECT {columns[table]} FROM {table} ORDER BY 1,2")
                ).all()
                for table in tables
            }
            assert all(before.values())
        command.upgrade(cfg, "head")
        with banco_migrado.connect() as connection:
            after = {
                table: connection.execute(
                    text(f"SELECT {columns[table]} FROM {table} ORDER BY 1,2")
                ).all()
                for table in tables
            }
            assert after == before
            constraints = inspect(connection).get_unique_constraints("ai_reservations")
            assert next(
                c for c in constraints if c["name"] == "uq_ai_reservations_user_id_id"
            )["column_names"] == ["user_id", "id"]
            assert inspect(connection).get_pk_constraint("ai_reservations")[
                "constrained_columns"
            ] == ["id"]
            fk = inspect(connection).get_foreign_keys("ai_reservations")
            assert fk[0]["constrained_columns"] == ["user_id"]
            assert fk[0]["referred_table"] == "users"
            assert fk[0]["referred_columns"] == ["id"]
    finally:
        command.upgrade(cfg, "head")
        with banco_migrado.begin() as connection:
            connection.execute(
                text("DELETE FROM users WHERE display_name='A7 migração'")
            )


def test_downgrade_recusa_perder_reserva_persistida(
    ai_factory: sessionmaker[Session], banco_migrado: Engine
) -> None:
    user = account(ai_factory)
    with ai_factory() as session:
        reservation = reserve(session, user)
        revision_before = session.scalar(
            text("SELECT version_num FROM alembic_version")
        )
        session.commit()
    with pytest.raises(DBAPIError, match="0014"):
        command.downgrade(alembic_config(), "0013")
    with banco_migrado.connect() as connection:
        assert (
            connection.scalar(text("SELECT version_num FROM alembic_version"))
            == revision_before
        )
        assert (
            connection.scalar(
                text("SELECT count(*) FROM ai_reservations WHERE id=:id"),
                {"id": reservation.id},
            )
            == 1
        )
