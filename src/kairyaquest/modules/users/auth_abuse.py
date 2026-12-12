"""Contadores duráveis por janela, sem identificadores em claro."""

import hashlib
import hmac
import math
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.users.auth_errors import AuthenticationRateLimitError
from kairyaquest.modules.users.auth_models import AuthRateBucket


def pseudonymize_identifier(value: str, *, secret: bytes) -> str:
    if len(secret) < 32:
        raise ValueError("chave de pseudonimizacao deve ter ao menos 32 bytes")
    return hmac.new(secret, value.encode("utf-8"), hashlib.sha256).hexdigest()


def consume_auth_limit(
    session: Session,
    *,
    scope: str,
    key_hash: str,
    limit: int,
    window: timedelta,
    clock: Clock,
) -> None:
    """Reserva uma tentativa atomicamente; chamador persiste antes do negócio.

    A recusa não aumenta o contador nem cria recursos de negócio. Não há commit
    interno: a fronteira confirma esta transação mesmo se o negócio for negado.
    """
    seconds = window.total_seconds()
    if limit < 1 or seconds <= 0:
        raise ValueError("limite e janela devem ser positivos")
    now = clock()
    start = datetime.fromtimestamp(math.floor(now.timestamp() / seconds) * seconds, UTC)
    expiry = start + window
    statement = insert(AuthRateBucket).values(
        scope=scope, key_hash=key_hash, window_start=start, count=1, expires_at=expiry
    )
    accepted = session.scalar(
        statement.on_conflict_do_update(
            index_elements=[
                AuthRateBucket.scope,
                AuthRateBucket.key_hash,
                AuthRateBucket.window_start,
            ],
            set_={"count": AuthRateBucket.count + 1},
            where=AuthRateBucket.count < limit,
        ).returning(AuthRateBucket.count)
    )
    if accepted is None:
        raise AuthenticationRateLimitError(
            max(1, math.ceil((expiry - now).total_seconds()))
        )


def delete_auth_limits(
    session: Session, *, identifiers: Iterable[str], secret: bytes
) -> None:
    """Apaga os contadores derivados de `identifiers`, em todos os escopos.

    O `casefold()` repete o de `enforce_auth_limits`: sem ele, a chave calculada
    aqui não seria a gravada. Os contadores por origem não são do aluno e ficam.
    """
    keys = {
        pseudonymize_identifier(value.casefold(), secret=secret)
        for value in identifiers
    }
    session.execute(delete(AuthRateBucket).where(AuthRateBucket.key_hash.in_(keys)))
