"""Recibos duraveis de criacao de baralhos e cartoes, sem validade de 24h."""

import hashlib
import json
from collections.abc import Callable, Mapping
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from kairyaquest.modules.flashcards.errors import FlashcardOperacaoReutilizadaError
from kairyaquest.modules.flashcards.models import FlashcardOperation
from kairyaquest.modules.users.account_limits import travar_conta


def operation_fingerprint(kind: str, payload: Mapping[str, object]) -> str:
    """SHA-256 hex canonico do tipo e corpo/alvo da operacao em UTF-8."""
    canonical = json.dumps(
        {"kind": kind, "payload": payload},
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _validate_existing_operation(
    existing: FlashcardOperation, *, kind: str, fingerprint: str
) -> list[int]:
    if existing.kind != kind or existing.fingerprint != fingerprint:
        raise FlashcardOperacaoReutilizadaError(
            "operation_id ja utilizado em outro pedido"
        )
    return list(existing.result_ids)


def record_operation_or_replay(
    session: Session,
    *,
    user_id: int,
    operation_id: UUID,
    kind: str,
    fingerprint: str,
    create_ids: Callable[[], list[int]],
) -> tuple[list[int], bool]:
    """Executa `create_ids` uma unica vez por `(user_id, operation_id)`.

    Em reenvio com mesmo tipo e fingerprint, devolve `(result_ids, True)`.

    Trava a conta antes de ler o recibo, e quem chama trava antes a missao ou o
    baralho. A trava serve a duas coisas: `create_ids` conta o teto sem outra aba
    no meio, e o reenvio que esperou a ultima vaga acha o recibo, e nao o teto.
    """
    travar_conta(session, user_id)
    existing = session.scalar(
        select(FlashcardOperation).where(
            FlashcardOperation.user_id == user_id,
            FlashcardOperation.operation_id == operation_id,
        )
    )
    if existing is not None:
        return (
            _validate_existing_operation(existing, kind=kind, fingerprint=fingerprint),
            True,
        )

    result_ids = create_ids()
    session.add(
        FlashcardOperation(
            user_id=user_id,
            operation_id=operation_id,
            kind=kind,
            fingerprint=fingerprint,
            result_ids=result_ids,
        )
    )
    session.flush()
    return result_ids, False
