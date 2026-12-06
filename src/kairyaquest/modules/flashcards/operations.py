"""Recibos duraveis de criacao de baralhos e cartoes, sem validade de 24h."""

import hashlib
import json
from collections.abc import Callable, Mapping
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from kairyaquest.modules.flashcards.errors import FlashcardOperacaoReutilizadaError
from kairyaquest.modules.flashcards.models import FlashcardOperation

OPERATIONS_UNIQUE_CONSTRAINT = "uq_flashcard_operations_owner_operation"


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
    Sob concorrencia real, `ON CONFLICT DO NOTHING` serializa no indice unico
    e o perdedor reverte seu savepoint antes de ler o recibo vencedor.
    """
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

    with session.begin_nested() as savepoint:
        result_ids = create_ids()
        inserted_id = session.execute(
            insert(FlashcardOperation)
            .values(
                user_id=user_id,
                operation_id=operation_id,
                kind=kind,
                fingerprint=fingerprint,
                result_ids=result_ids,
            )
            .on_conflict_do_nothing(constraint=OPERATIONS_UNIQUE_CONSTRAINT)
            .returning(FlashcardOperation.id)
        ).scalar_one_or_none()
        if inserted_id is None:
            savepoint.rollback()

    if inserted_id is None:
        winner = session.execute(
            select(FlashcardOperation).where(
                FlashcardOperation.user_id == user_id,
                FlashcardOperation.operation_id == operation_id,
            )
        ).scalar_one()
        return (
            _validate_existing_operation(winner, kind=kind, fingerprint=fingerprint),
            True,
        )

    return result_ids, False
