"""Sugestoes revisaveis de flashcards protegidas pela guarda A7 de IA."""

import logging
from collections.abc import Callable, Mapping
from datetime import timedelta
from functools import cache
from importlib.resources import files
from typing import Any
from uuid import UUID

from pydantic import Field, ValidationError
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.core.errors import ProvedorNaoConfiguradoError
from kairyaquest.core.idioma import Idioma
from kairyaquest.core.prompts import carregar_prompts
from kairyaquest.modules.ai_usage.domain import (
    AIObservedUsage,
    AIOutcome,
    AIPolicy,
    AIRequestKind,
    AIReservationState,
)
from kairyaquest.modules.ai_usage.errors import AIReservationStateError
from kairyaquest.modules.ai_usage.models import AIReservationRecord
from kairyaquest.modules.ai_usage.service import (
    finalize_ai_request,
    mark_ai_dispatched,
    reserve_ai_request,
)
from kairyaquest.modules.flashcards.dependencies import MAX_TOKENS_SUGGESTIONS
from kairyaquest.modules.flashcards.errors import (
    FlashcardOperacaoReutilizadaError,
    FlashcardSugestaoIndisponivelError,
)
from kairyaquest.modules.flashcards.models import FlashcardSuggestion
from kairyaquest.modules.flashcards.operations import operation_fingerprint
from kairyaquest.modules.flashcards.schemas import (
    CardInput,
    FlashcardSchema,
    SuggestionCreate,
    SuggestionRead,
)
from kairyaquest.modules.tutoring.provider import (
    Ferramenta,
    MensagemDoTurno,
    ProvedorEstruturado,
    ProvedorIndisponivelError,
    TempoEsgotadoError,
    Turno,
    como_dado,
)
from kairyaquest.modules.users.models import User
from kairyaquest.modules.users.service import IDIOMA_PADRAO

_log = logging.getLogger(__name__)
ROTULO_DAS_SUGESTOES = "stream das sugestoes"
_STRICT_REMOVED_KEYS = ("minLength", "maxLength", "minItems", "maxItems")


class SuggestionOutput(FlashcardSchema):
    """Saida estrita da ferramenta `suggest_flashcards` validada antes de gravar."""

    candidates: list[CardInput] = Field(min_length=1, max_length=10)


def _strip_strict_unsupported(node: Any) -> None:
    if isinstance(node, dict):
        for key in _STRICT_REMOVED_KEYS:
            node.pop(key, None)
        for value in node.values():
            _strip_strict_unsupported(value)
    elif isinstance(node, list):
        for item in node:
            _strip_strict_unsupported(item)


def _suggestion_tool_schema() -> dict[str, Any]:
    schema = SuggestionOutput.model_json_schema()
    schema.pop("description", None)
    schema.pop("title", None)
    for definition in schema["$defs"].values():
        definition.pop("description", None)
    _strip_strict_unsupported(schema)
    return schema


SUGGEST_FLASHCARDS_TOOL = Ferramenta(
    nome="suggest_flashcards",
    descricao=(
        "Retorna os candidatos de flashcards revisaveis gerados a partir do "
        "material de estudo fornecido."
    ),
    esquema=_suggestion_tool_schema(),
)


@cache
def cards_prompts() -> Mapping[Idioma, str]:
    """Prompts versionados de sugestao de cartoes, validados uma vez por processo."""
    return carregar_prompts(files(__package__) / "prompts", "cards")


def cards_prompt(idioma: Idioma) -> str:
    return cards_prompts()[idioma]


def _build_turn(data: SuggestionCreate, idioma: Idioma) -> Turno:
    payload = {
        "subject": data.subject,
        "count": data.count,
        "source_text": data.source_text,
    }
    return Turno(
        sistema=cards_prompt(idioma),
        mensagens=(MensagemDoTurno("user", como_dado(payload)),),
    )


def _estimate_input_tokens(turno: Turno) -> int:
    total_chars = len(turno.sistema) + len(turno.mensagens[0].texto)
    return max(1, (total_chars + 3) // 4)


def _parse_candidates(
    raw_output: dict[str, object] | None, *, expected_count: int
) -> tuple[list[CardInput] | None, str | None, Exception | None]:
    if raw_output is None:
        return None, "provedor nao retornou sugestoes validas", None
    try:
        parsed = SuggestionOutput.model_validate(raw_output)
    except ValidationError as erro:
        return None, "sugestoes fora do formato esperado", erro
    if len(parsed.candidates) != expected_count:
        return None, "quantidade de sugestoes divergente da solicitada", None
    return parsed.candidates, None, None


def _handle_non_reserved_state(
    sug: FlashcardSuggestion, *, operation_id: UUID, cause: Exception | None = None
) -> SuggestionRead:
    if sug.state == "ready":
        assert sug.candidates is not None
        return SuggestionRead(
            operation_id=operation_id,
            status="ready",
            candidates=[CardInput.model_validate(item) for item in sug.candidates],
        )
    raise FlashcardSugestaoIndisponivelError(
        "sugestao indisponivel para esta operacao; use um novo operation_id"
    ) from cause


def suggest_flashcards(
    fabrica: Callable[[], Session],
    *,
    user_id: int,
    data: SuggestionCreate,
    policy: AIPolicy,
    provider: ProvedorEstruturado | None,
    clock: Clock,
    response_window: timedelta,
) -> SuggestionRead:
    """Reserva cota A7, despacha fora de transacao e persiste proposta revisavel."""
    fingerprint = operation_fingerprint(
        "suggest_flashcards",
        {
            "subject": data.subject,
            "source_text": data.source_text,
            "count": data.count,
        },
    )

    reservation_id: UUID
    suggestion_id: int
    idioma: Idioma

    with fabrica() as session:
        user = session.execute(
            select(User).where(User.id == user_id).with_for_update()
        ).scalar_one()
        idioma = IDIOMA_PADRAO if user.locale is None else Idioma(user.locale)

        existing = session.scalar(
            select(FlashcardSuggestion).where(
                FlashcardSuggestion.user_id == user_id,
                FlashcardSuggestion.operation_id == data.operation_id,
            )
        )
        if existing is not None:
            if existing.fingerprint != fingerprint:
                raise FlashcardOperacaoReutilizadaError(
                    "operation_id ja utilizado em outro pedido"
                )
            if existing.state != "reserved":
                return _handle_non_reserved_state(
                    existing, operation_id=data.operation_id
                )
            assert existing.reservation_id is not None
            reservation_id = existing.reservation_id
            suggestion_id = existing.id
            turno = _build_turn(data, idioma)
        else:
            turno = _build_turn(data, idioma)
            reservation = reserve_ai_request(
                session,
                user_id=user_id,
                kind=AIRequestKind.CARD_GENERATION,
                operation_id=str(data.operation_id),
                fingerprint=fingerprint,
                estimated_input_tokens=_estimate_input_tokens(turno),
                max_output_tokens=MAX_TOKENS_SUGGESTIONS,
                policy=policy,
                clock=clock,
            )
            suggestion = FlashcardSuggestion(
                user_id=user_id,
                operation_id=data.operation_id,
                fingerprint=fingerprint,
                candidates=None,
                state="reserved",
                reservation_id=reservation.id,
            )
            session.add(suggestion)
            session.flush()
            reservation_id = reservation.id
            suggestion_id = suggestion.id
        session.commit()

    if provider is None:
        with fabrica() as session:
            session.execute(
                select(User.id).where(User.id == user_id).with_for_update()
            ).scalar_one()
            sug = session.execute(
                select(FlashcardSuggestion).where(
                    FlashcardSuggestion.id == suggestion_id
                )
            ).scalar_one()
            if sug.state != "reserved":
                session.rollback()
                return _handle_non_reserved_state(sug, operation_id=data.operation_id)
            finalize_ai_request(
                session,
                reservation_id=reservation_id,
                outcome=AIOutcome.NOT_DISPATCHED,
                observed_usage=None,
                clock=clock,
            )
            session.execute(
                update(FlashcardSuggestion)
                .where(
                    FlashcardSuggestion.id == suggestion_id,
                    FlashcardSuggestion.state == "reserved",
                )
                .values(state="failed")
            )
            session.commit()
        raise ProvedorNaoConfiguradoError("a Kairya esta sem provedor configurado")

    with fabrica() as session:
        try:
            mark_ai_dispatched(
                session,
                reservation_id=reservation_id,
                clock=clock,
                response_window=response_window,
            )
        except AIReservationStateError as erro:
            sug = session.execute(
                select(FlashcardSuggestion).where(
                    FlashcardSuggestion.id == suggestion_id
                )
            ).scalar_one()
            if sug.state != "reserved":
                session.rollback()
                return _handle_non_reserved_state(
                    sug, operation_id=data.operation_id, cause=erro
                )
            rec = session.execute(
                select(AIReservationRecord).where(
                    AIReservationRecord.id == reservation_id
                )
            ).scalar_one()
            if rec.state == AIReservationState.RESERVED:
                finalize_ai_request(
                    session,
                    reservation_id=reservation_id,
                    outcome=AIOutcome.NOT_DISPATCHED,
                    observed_usage=None,
                    clock=clock,
                )
            session.execute(
                update(FlashcardSuggestion)
                .where(
                    FlashcardSuggestion.id == suggestion_id,
                    FlashcardSuggestion.state == "reserved",
                )
                .values(state="failed")
            )
            session.commit()
            raise FlashcardSugestaoIndisponivelError(
                "reserva expirada antes do envio"
            ) from erro
        session.execute(
            update(FlashcardSuggestion)
            .where(FlashcardSuggestion.id == suggestion_id)
            .values(state="generating")
        )
        session.commit()

    candidates: list[CardInput] | None = None
    outcome = AIOutcome.FAILED
    next_state = "failed"
    error_message: str | None = None
    cause: Exception | None = None
    observado: AIObservedUsage | None = None
    # So a falha declarada do provedor, sem resposta, devolve o pedido ao aluno.
    devolver = False

    try:
        chamada = provider.generate_structured(
            turno,
            SUGGEST_FLASHCARDS_TOOL,
            max_tokens=MAX_TOKENS_SUGGESTIONS,
            label=ROTULO_DAS_SUGESTOES,
        )
    except TempoEsgotadoError as erro:
        devolver = erro.devolve_o_pedido
        if not devolver:
            outcome = AIOutcome.UNKNOWN
            next_state = "unknown"
        error_message = "tempo esgotado ao gerar sugestoes"
        cause = erro
    except ProvedorIndisponivelError as erro:
        outcome = AIOutcome.FAILED
        devolver = erro.devolve_o_pedido
        next_state = "failed"
        error_message = "provedor indisponivel ao gerar sugestoes"
        cause = erro
    except Exception as erro:
        _log.error(
            "excecao inesperada do provedor ao sugerir flashcards: %s",
            type(erro).__name__,
        )
        outcome = AIOutcome.UNKNOWN
        next_state = "unknown"
        error_message = "resultado desconhecido ao gerar sugestoes"
        cause = erro
    else:
        # Antes da validacao: a resposta cortada ou invalida tambem gastou a cota.
        if chamada.consumo is not None:
            observado = chamada.consumo.para_a_cota()
        candidates, error_message, cause = _parse_candidates(
            chamada.entrada, expected_count=data.count
        )
        if candidates is not None:
            outcome = AIOutcome.SUCCEEDED
            next_state = "ready"

    with fabrica() as session:
        finalize_ai_request(
            session,
            reservation_id=reservation_id,
            outcome=outcome,
            observed_usage=observado,
            clock=clock,
            refund_user_request=devolver,
        )
        payload_candidates = (
            None
            if candidates is None
            else [item.model_dump(mode="json") for item in candidates]
        )
        session.execute(
            update(FlashcardSuggestion)
            .where(FlashcardSuggestion.id == suggestion_id)
            .values(state=next_state, candidates=payload_candidates)
        )
        session.commit()

    if candidates is None:
        assert error_message is not None
        raise FlashcardSugestaoIndisponivelError(error_message) from cause

    return SuggestionRead(
        operation_id=data.operation_id,
        status="ready",
        candidates=candidates,
    )
