"""Contrato HTTP de `/api/me/feedback`. Chaves em ingles: contrato externo."""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints

from kairyaquest.core.validation import rejeitar_nul
from kairyaquest.modules.operations.domain import MAX_FEEDBACK_LENGTH, Screen


class FeedbackCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation_id: UUID
    body: Annotated[
        str,
        # Antes do validador: depois de uma funcao, o Pydantic mediria o texto ainda
        # sem aparar.
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=MAX_FEEDBACK_LENGTH
        ),
        AfterValidator(rejeitar_nul),
    ]
    screen: Screen


class FeedbackRead(BaseModel):
    id: UUID
    created_at: datetime
