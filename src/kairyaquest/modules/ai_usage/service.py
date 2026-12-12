"""Guarda síncrona: recursos/User → global → individual; commit pelo chamador.

O chamador autoriza o recurso antes daqui e não adquire novas travas de domínio
depois. A linha global serializa TODAS as mutações de reservas/buckets, inclusive
criação e recuperação pré-despacho. Não há HTTP, commit ou rollback escondido.
`mark_ai_dispatched` deve ser COMMITADO antes do primeiro byte externo.
"""

import logging
import math
import threading
from collections import Counter
from collections.abc import Iterator
from dataclasses import fields
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import ColumnElement, delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.ai_usage.dependencies import get_ai_queue
from kairyaquest.modules.ai_usage.domain import (
    FULL_MINUTE_TOKENS,
    MAX_DAILY_REFUNDS,
    TYPICAL_REQUEST_TOKENS,
    AIObservedUsage,
    AIOutcome,
    AIPolicy,
    AIRequestKind,
    AIReservation,
    AIReservationState,
    nonnegative_integer,
)
from kairyaquest.modules.ai_usage.errors import (
    AILimitExceededError,
    AIRequestTooLargeError,
    AIReservationConflictError,
    AIReservationNotFoundError,
    AIReservationStateError,
    AIUnavailableError,
)
from kairyaquest.modules.ai_usage.models import AIReservationRecord, AIUsageBucket
from kairyaquest.modules.ai_usage.queue import Capacity
from kairyaquest.modules.ai_usage.schemas import QuotaRead
from kairyaquest.modules.users.models import User

_SAO_PAULO = ZoneInfo("America/Sao_Paulo")
_GLOBAL = "global:concurrency"
_log = logging.getLogger(__name__)
_TERMINAL = frozenset(
    {
        AIReservationState.SUCCEEDED,
        AIReservationState.FAILED,
        AIReservationState.RELEASED,
    }
)
# Enviada ao provedor e ainda com a vaga: o custo fica, a vaga volta uma vez.
_DISPATCHED_HOLDING_SLOT = frozenset(
    {AIReservationState.DISPATCHING, AIReservationState.UNKNOWN}
)


class _OncePerDay:
    """Deixa passar a primeira chamada de cada dia, neste processo."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._day: datetime | None = None

    def first(self, day: datetime) -> bool:
        with self._lock:
            if self._day == day:
                return False
            self._day = day
            return True


_exhausted_warning = _OncePerDay()


def _bucket(
    session: Session, key: str, *, create: bool = False
) -> AIUsageBucket | None:
    if create:
        session.execute(
            insert(AIUsageBucket)
            .values(key=key, requests=0, tokens=0, active=0)
            .on_conflict_do_nothing(index_elements=[AIUsageBucket.key])
        )
    return session.scalar(
        select(AIUsageBucket)
        .where(AIUsageBucket.key == key)
        .execution_options(populate_existing=True)
    )


def _lock(session: Session, user_id: int) -> None:
    if (
        session.scalar(select(User.id).where(User.id == user_id).with_for_update())
        is None
    ):
        raise AIReservationNotFoundError()
    _bucket(session, _GLOBAL, create=True)
    session.execute(
        select(AIUsageBucket)
        .where(AIUsageBucket.key == _GLOBAL)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one()


def _now(clock: Clock) -> datetime:
    now = clock()
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("relogio de IA deve conter fuso")
    return now.astimezone(UTC)


def _windows(now: datetime) -> tuple[datetime, datetime, datetime]:
    """O comeco e o fim do dia de Sao Paulo, e o comeco do minuto, em UTC."""
    day = now.astimezone(_SAO_PAULO).replace(hour=0, minute=0, second=0, microsecond=0)
    day_end = day + timedelta(days=1)
    return (
        day.astimezone(UTC),
        day_end.astimezone(UTC),
        now.replace(second=0, microsecond=0),
    )


def _enabled(policy: AIPolicy) -> bool:
    """Um limite zerado desliga a IA inteira."""
    return all(getattr(policy, field.name) > 0 for field in fields(policy))


def _keys(user_id: int, day: datetime, minute: datetime) -> tuple[str, ...]:
    civil = day.astimezone(_SAO_PAULO).date().isoformat()
    return (
        _GLOBAL,
        f"global:day:{civil}",
        f"global:minute:{minute.isoformat(timespec='minutes')}",
        f"user:{user_id}:concurrency",
        f"user:{user_id}:day:{civil}",
    )


def _adjust(
    session: Session,
    record: AIReservationRecord,
    *,
    requests: int,
    tokens: int,
    active: int,
) -> None:
    for key in _keys(record.user_id, record.day_start, record.minute_start):
        bucket = _bucket(session, key, create=True)
        assert bucket is not None
        if key.endswith(":concurrency"):
            bucket.active += active
        else:
            bucket.requests += requests
            bucket.tokens += tokens
    session.flush()


def _release(session: Session, record: AIReservationRecord, now: datetime) -> None:
    _adjust(session, record, requests=-1, tokens=-record.accounted_tokens, active=-1)
    record.accounted_tokens = 0
    record.state = AIReservationState.RELEASED
    record.finished_at = now
    session.flush()


def _log_finalized(record: AIReservationRecord, outcome: str) -> None:
    _log.info(
        "ai_request_finalized",
        extra={
            "event": "ai_request_finalized",
            "kind": record.kind.value,
            "reservation_id": record.id,
            "outcome": outcome,
            "state": record.state.value,
            "accounted_tokens": record.accounted_tokens,
            "input_tokens": record.observed_input_tokens,
            "output_tokens": record.observed_output_tokens,
        },
    )


def _expired_holding_slot(now: datetime) -> tuple[ColumnElement[bool], ...]:
    return (
        AIReservationRecord.state.in_(
            {AIReservationState.RESERVED, *_DISPATCHED_HOLDING_SLOT}
        ),
        AIReservationRecord.expires_at <= now,
    )


def _expire(session: Session, now: datetime) -> list[AIReservationRecord]:
    """Recolhe as vagas vencidas de todos os alunos, sob a trava global.

    `RESERVED` devolve tudo: nada foi enviado. A despachada devolve so a vaga,
    porque o provedor pode ter cobrado; a resposta atrasada ainda acerta o custo.

    Devolve as despachadas que venceram, para quem chama registrar no log so
    depois dos tetos: a recusa reverte a expiracao junto com a transacao.
    """
    expired = session.scalars(
        select(AIReservationRecord)
        .where(*_expired_holding_slot(now))
        .order_by(AIReservationRecord.id)
        .execution_options(populate_existing=True)
    ).all()
    dispatched = []
    for record in expired:
        if record.state == AIReservationState.RESERVED:
            _release(session, record, now)
            continue
        _adjust(session, record, requests=0, tokens=0, active=-1)
        record.state = AIReservationState.EXPIRED
        record.finished_at = record.finished_at or now
        dispatched.append(record)
    session.flush()
    return dispatched


def _scoped(
    session: Session, user_id: int, kind: AIRequestKind, operation_id: str
) -> AIReservationRecord | None:
    return session.scalar(
        select(AIReservationRecord)
        .where(
            AIReservationRecord.user_id == user_id,
            AIReservationRecord.kind == kind,
            AIReservationRecord.operation_id == operation_id,
        )
        .execution_options(populate_existing=True)
    )


def _dto(record: AIReservationRecord, *, replay: bool) -> AIReservation:
    return AIReservation(
        record.id,
        record.state,
        replay,
        record.estimated_input_tokens + record.max_output_tokens,
    )


def _replay(
    record: AIReservationRecord, fingerprint: str, input_tokens: int, output_tokens: int
) -> AIReservation:
    if (
        record.fingerprint,
        record.estimated_input_tokens,
        record.max_output_tokens,
    ) != (fingerprint, input_tokens, output_tokens):
        _log.warning(
            "ai_reservation_conflict",
            extra={
                "event": "ai_reservation_conflict",
                "kind": record.kind.value,
                "reservation_id": record.id,
                "outcome": "conflict",
            },
        )
        raise AIReservationConflictError()
    dto = _dto(record, replay=True)
    _log.info(
        "ai_request_reserved",
        extra={
            "event": "ai_request_reserved",
            "kind": record.kind.value,
            "reservation_id": record.id,
            "replay": True,
            "state": record.state.value,
            "estimated_tokens": dto.estimated_tokens,
        },
    )
    return dto


def _used(
    session: Session, keys: tuple[str, ...], now: datetime
) -> Counter[tuple[str, str]]:
    """O uso de cada bucket, por contador, sem trava.

    Desconta o que `_expire` devolveria agora: ele so roda quando alguem reserva.
    """
    used: Counter[tuple[str, str]] = Counter()
    for bucket in session.execute(
        select(
            AIUsageBucket.key,
            AIUsageBucket.requests,
            AIUsageBucket.tokens,
            AIUsageBucket.active,
        ).where(AIUsageBucket.key.in_(keys))
    ):
        used[bucket.key, "requests"] = bucket.requests
        used[bucket.key, "tokens"] = bucket.tokens
        used[bucket.key, "active"] = bucket.active
    for record in session.execute(
        select(
            AIReservationRecord.user_id,
            AIReservationRecord.state,
            AIReservationRecord.accounted_tokens,
            AIReservationRecord.day_start,
            AIReservationRecord.minute_start,
        ).where(*_expired_holding_slot(now))
    ):
        for key in _keys(record.user_id, record.day_start, record.minute_start):
            if key.endswith(":concurrency"):
                used[key, "active"] -= 1
            elif record.state == AIReservationState.RESERVED:
                used[key, "requests"] -= 1
                used[key, "tokens"] -= record.accounted_tokens
    return used


def _is_daily(limit: str) -> bool:
    return "_daily_" in limit


def _exceeded_limits(
    session: Session,
    user_id: int,
    policy: AIPolicy,
    now: datetime,
    *,
    day_tokens: int,
    minute_tokens: int,
) -> Iterator[str]:
    """Os limites que um pedido estoura; os do dia, antes."""
    day, _, minute = _windows(now)
    keys = _keys(user_id, day, minute)
    used = _used(session, keys, now)
    checks = (
        ("user_daily_requests", keys[4], "requests", 1),
        ("global_daily_requests", keys[1], "requests", 1),
        ("user_daily_tokens", keys[4], "tokens", day_tokens),
        ("global_daily_tokens", keys[1], "tokens", day_tokens),
        ("global_requests_per_minute", keys[2], "requests", 1),
        ("global_tokens_per_minute", keys[2], "tokens", minute_tokens),
        ("user_concurrency", keys[3], "active", 1),
        ("global_concurrency", keys[0], "active", 1),
    )
    for limit, key, counter, cost in checks:
        if used[key, counter] + cost > getattr(policy, limit):
            yield limit


def _check_limits(
    session: Session, user_id: int, policy: AIPolicy, estimate: int, now: datetime
) -> None:
    """Recusa pelos limites e, cabendo neles, por falta da vez na fila.

    A recusa curta, que a fila resolve, deixa nela quanto este pedido precisa. O
    pedido maior que o minuto inteiro nunca caberia: sai da fila, sem espera.
    """
    queue = get_ai_queue()
    if estimate > policy.global_tokens_per_minute:
        queue.never_fits(user_id)
        _log.warning(
            "ai_request_too_large",
            extra={
                "event": "ai_request_too_large",
                "estimated_tokens": estimate,
                "outcome": "too_large",
            },
        )
        raise AIRequestTooLargeError()
    limit = next(
        _exceeded_limits(
            session,
            user_id,
            policy,
            now,
            day_tokens=estimate,
            minute_tokens=estimate,
        ),
        None,
    )
    if limit is None:
        if queue.may_start(user_id):
            return
        limit = "queue"
    _, day_end, minute = _windows(now)
    if _is_daily(limit):
        queue.refused(user_id)
        seconds = (day_end - now).total_seconds()
    else:
        queue.remember_need(user_id, estimate)
        seconds = (
            1.0
            if limit.endswith("_concurrency")
            else (minute + timedelta(minutes=1) - now).total_seconds()
        )
        # Quem desperdicou a vez nao entra na fila antes disto.
        seconds = max(seconds, queue.benched_for(user_id))
    retry = max(1, math.ceil(seconds))
    _log.warning(
        "ai_limit_exceeded",
        extra={
            "event": "ai_limit_exceeded",
            "limit": limit,
            "retry_after": retry,
            "outcome": "limit_exceeded",
        },
    )
    raise AILimitExceededError(limit=limit, retry_after=retry)


def reserve_ai_request(
    session: Session,
    *,
    user_id: int,
    kind: AIRequestKind,
    operation_id: str,
    fingerprint: str,
    estimated_input_tokens: int,
    max_output_tokens: int,
    policy: AIPolicy,
    clock: Clock,
) -> AIReservation:
    """Reserva um envio físico novo, ou devolve o replay escopado sem novo custo."""
    nonnegative_integer(estimated_input_tokens)
    nonnegative_integer(max_output_tokens)
    for value in (operation_id, fingerprint):
        if not value or "\x00" in value:
            raise ValueError("identificador de IA invalido")
        value.encode("utf-8")
    kind = AIRequestKind(kind)
    # Uma leitura sem trava apenas evita criar buckets na configuração ausente.
    # Qualquer decisão de replay é refeita dentro da seção serializada.
    existing = _scoped(session, user_id, kind, operation_id)
    if existing is None and not _enabled(policy):
        _log.warning(
            "ai_reservation_unavailable",
            extra={
                "event": "ai_reservation_unavailable",
                "kind": kind.value,
                "outcome": "unavailable",
            },
        )
        raise AIUnavailableError()
    _lock(session, user_id)
    existing = _scoped(session, user_id, kind, operation_id)
    if existing is not None:
        return _replay(existing, fingerprint, estimated_input_tokens, max_output_tokens)
    now = _now(clock)
    expired = _expire(session, now)
    day, _, minute = _windows(now)
    estimate = estimated_input_tokens + max_output_tokens
    _check_limits(session, user_id, policy, estimate, now)
    record = AIReservationRecord(
        id=uuid4(),
        user_id=user_id,
        kind=kind,
        operation_id=operation_id,
        fingerprint=fingerprint,
        state=AIReservationState.RESERVED,
        estimated_input_tokens=estimated_input_tokens,
        max_output_tokens=max_output_tokens,
        accounted_tokens=estimate,
        day_start=day,
        minute_start=minute,
        created_at=now,
        expires_at=now + timedelta(seconds=policy.reserved_ttl_seconds),
    )
    session.add(record)
    _adjust(session, record, requests=1, tokens=estimate, active=1)
    get_ai_queue().started(user_id)
    for old in expired:
        _log_finalized(old, AIReservationState.EXPIRED.value)
    _log.info(
        "ai_request_reserved",
        extra={
            "event": "ai_request_reserved",
            "kind": kind.value,
            "reservation_id": record.id,
            "replay": False,
            "state": record.state.value,
            "estimated_tokens": estimate,
        },
    )
    return _dto(record, replay=False)


def _locked_record(session: Session, reservation_id: UUID) -> AIReservationRecord:
    user_id = session.scalar(
        select(AIReservationRecord.user_id).where(
            AIReservationRecord.id == reservation_id
        )
    )
    if user_id is None:
        raise AIReservationNotFoundError()
    _lock(session, user_id)
    return session.execute(
        select(AIReservationRecord)
        .where(AIReservationRecord.id == reservation_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one()


def mark_ai_dispatched(
    session: Session,
    *,
    reservation_id: UUID,
    clock: Clock,
    response_window: timedelta,
) -> None:
    """Faz um único handoff; o commit deste estado deve anteceder o HTTP externo.

    O prazo passa a ser o da resposta: vencida a `response_window`, a próxima
    reserva de qualquer aluno recolhe a vaga, sem devolver o custo.
    """
    record = _locked_record(session, reservation_id)
    now = _now(clock)
    if record.state != AIReservationState.RESERVED or now >= record.expires_at:
        raise AIReservationStateError()
    record.state = AIReservationState.DISPATCHING
    record.dispatched_at = now
    record.expires_at = now + response_window
    session.flush()
    _log.info(
        "ai_request_dispatched",
        extra={
            "event": "ai_request_dispatched",
            "kind": record.kind.value,
            "reservation_id": record.id,
            "state": record.state.value,
        },
    )


def _refunds_of_the_day(
    session: Session, record: AIReservationRecord, user_day: AIUsageBucket
) -> int:
    """Quantos pedidos ja voltaram ao aluno no dia desta reserva.

    Toda reserva soma um pedido ao balde do dia, e so a liberada ou a devolucao
    o tiram: a diferenca entre as nao liberadas e o balde sao as devolucoes.
    """
    charged = session.scalar(
        select(func.count())
        .select_from(AIReservationRecord)
        .where(
            AIReservationRecord.user_id == record.user_id,
            AIReservationRecord.day_start == record.day_start,
            AIReservationRecord.state != AIReservationState.RELEASED,
        )
    )
    assert charged is not None
    return charged - user_day.requests


def finalize_ai_request(
    session: Session,
    *,
    reservation_id: UUID,
    outcome: AIOutcome,
    observed_usage: AIObservedUsage | None,
    clock: Clock,
    refund_user_request: bool = False,
) -> None:
    """Liquida uma vez.

    UNKNOWN retém o custo até a reconciliação e a vaga até o prazo da resposta.
    Sobre EXPIRED, cuja vaga já voltou, só o custo e o estado final mudam.

    `refund_user_request` devolve o pedido ao dia do aluno, quando o provedor
    falhou sem entregar nada, ate `MAX_DAILY_REFUNDS` por dia. O total global
    fica: a Groq pode ter contado.
    """
    outcome = AIOutcome(outcome)
    if refund_user_request and (
        outcome != AIOutcome.FAILED
        or (
            observed_usage is not None
            and observed_usage.input_tokens + observed_usage.output_tokens > 0
        )
    ):
        raise ValueError("devolucao do pedido exige falha sem consumo")
    if outcome == AIOutcome.NOT_DISPATCHED and observed_usage is not None:
        if observed_usage.input_tokens + observed_usage.output_tokens > 0:
            raise AIReservationStateError()
        observed_usage = None
    record = _locked_record(session, reservation_id)
    now = _now(clock)
    target = (
        AIReservationState.RELEASED
        if outcome == AIOutcome.NOT_DISPATCHED
        else AIReservationState(outcome.value)
    )
    if record.state in _TERMINAL:
        usage_pair = (
            (None, None)
            if observed_usage is None
            else (observed_usage.input_tokens, observed_usage.output_tokens)
        )
        if record.state != target or usage_pair != (
            record.observed_input_tokens,
            record.observed_output_tokens,
        ):
            raise AIReservationStateError()
        return
    if outcome == AIOutcome.NOT_DISPATCHED:
        if record.state != AIReservationState.RESERVED:
            raise AIReservationStateError()
        _release(session, record, now)
        _log_finalized(record, outcome.value)
        return
    expired = record.state == AIReservationState.EXPIRED
    if not expired and record.state not in _DISPATCHED_HOLDING_SLOT:
        raise AIReservationStateError()
    unknown = outcome == AIOutcome.UNKNOWN
    if unknown and expired:
        target = AIReservationState.EXPIRED
    if unknown and record.state == target:
        known_tokens = (record.observed_input_tokens or 0) + (
            record.observed_output_tokens or 0
        )
        if observed_usage is None or (
            observed_usage.input_tokens + observed_usage.output_tokens <= known_tokens
        ):
            return
    accounted = record.accounted_tokens
    if observed_usage is not None:
        accounted = observed_usage.input_tokens + observed_usage.output_tokens
        record.observed_input_tokens = observed_usage.input_tokens
        record.observed_output_tokens = observed_usage.output_tokens
    else:
        record.observed_input_tokens = None
        record.observed_output_tokens = None
    if unknown:
        accounted = max(accounted, record.accounted_tokens)
    _adjust(
        session,
        record,
        requests=0,
        tokens=accounted - record.accounted_tokens,
        active=0 if unknown or expired else -1,
    )
    record.accounted_tokens = accounted
    if refund_user_request:
        key = _keys(record.user_id, record.day_start, record.minute_start)[4]
        user_day = _bucket(session, key)
        assert user_day is not None
        if _refunds_of_the_day(session, record, user_day) < MAX_DAILY_REFUNDS:
            user_day.requests -= 1
            user_day.tokens -= accounted
    if record.state != target:
        record.finished_at = now
    record.state = target
    session.flush()
    _log_finalized(record, outcome.value)


def read_quota(
    session: Session, *, user_id: int, policy: AIPolicy, clock: Clock
) -> QuotaRead:
    """Os pedidos do aluno hoje e se uma pergunta típica ainda cabe no global."""
    now = _now(clock)
    day, day_end, minute = _windows(now)
    keys = _keys(user_id, day, minute)
    global_day, user_day = keys[1], keys[4]
    counts = _used(session, (global_day, user_day), now)
    enabled = _enabled(policy)
    limit = policy.user_daily_requests if enabled else 0
    used = counts[user_day, "requests"]
    exhausted = (
        counts[global_day, "requests"] >= policy.global_daily_requests
        or counts[global_day, "tokens"] + TYPICAL_REQUEST_TOKENS
        > policy.global_daily_tokens
    )
    # Esgotada, a tela nem envia o pedido: sem este aviso ninguem saberia.
    if enabled and exhausted and _exhausted_warning.first(day):
        _log.warning(
            "ai_service_exhausted",
            extra={"event": "ai_service_exhausted", "outcome": "limit_exceeded"},
        )
    return QuotaRead(
        limit=limit,
        used=used,
        remaining=max(0, limit - used),
        resets_at=day_end,
        service_exhausted=not enabled or exhausted,
    )


def read_capacity(
    session: Session,
    *,
    user_id: int,
    tokens: int | None,
    policy: AIPolicy,
    clock: Clock,
) -> Capacity:
    """Se um pedido de `tokens` caberia agora. Não trava, não grava, não registra.

    Com `None`, quanto o pedido precisa é desconhecido: o dia é medido com uma
    pergunta típica, para não recusar à toa, e o minuto precisa estar livre.
    """
    if not _enabled(policy):
        return Capacity.DAILY_LIMIT
    full_minute = min(FULL_MINUTE_TOKENS, policy.global_tokens_per_minute)
    limits = set(
        _exceeded_limits(
            session,
            user_id,
            policy,
            _now(clock),
            day_tokens=TYPICAL_REQUEST_TOKENS if tokens is None else tokens,
            minute_tokens=full_minute if tokens is None else tokens,
        )
    )
    if any(_is_daily(limit) for limit in limits):
        return Capacity.DAILY_LIMIT
    if "user_concurrency" in limits:
        return Capacity.OWN_REQUEST
    return Capacity.BUSY if limits else Capacity.AVAILABLE


def settle_and_delete_account_usage(
    session: Session, *, user_id: int, clock: Clock
) -> None:
    """Acerta e apaga o uso de IA de uma conta que sera excluida. Nao commita.

    `RESERVED` devolve vaga, requisicao e tokens: nada foi enviado.
    `DISPATCHING` e `UNKNOWN` devolvem so a vaga, porque o provedor ja recebeu o
    pedido, e o custo fica nos totais globais. `EXPIRED` e as terminais ja
    devolveram a delas.

    Precondicoes de quem chama: apagar antes as `flashcard_suggestions` da conta,
    que referenciam as reservas; e deixar esta por ultimo entre as travas, porque
    o bucket global segura as chamadas de IA de todos os alunos ate o commit.
    Quem chama apaga `users` depois, na mesma transacao: a trava dessa linha,
    tomada aqui, impede que uma chamada em andamento reserve de novo ate la.
    """
    _lock(session, user_id)
    now = _now(clock)
    records = session.scalars(
        select(AIReservationRecord)
        .where(AIReservationRecord.user_id == user_id)
        .order_by(AIReservationRecord.id)
        .execution_options(populate_existing=True)
    ).all()
    for record in records:
        if record.state == AIReservationState.RESERVED:
            _release(session, record, now)
        elif record.state in _DISPATCHED_HOLDING_SLOT:
            _adjust(session, record, requests=0, tokens=0, active=-1)
    session.execute(
        delete(AIReservationRecord).where(AIReservationRecord.user_id == user_id)
    )
    # O `:` final separa o aluno 1 do 11.
    session.execute(
        delete(AIUsageBucket).where(AIUsageBucket.key.startswith(f"user:{user_id}:"))
    )
