"""Transporte HTTP da opiniao do aluno."""

from typing import Annotated

from fastapi import APIRouter, Depends

from kairyaquest.core.config import ConfiguracaoDeOperacao
from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.operations.feedback import find_feedback, save_feedback
from kairyaquest.modules.operations.schemas import FeedbackCreate, FeedbackRead
from kairyaquest.modules.users.auth_dependencies import (
    AuthClock,
    AuthConfig,
    Authenticated,
    enforce_account_limit,
    get_authenticated_account,
    require_auth_csrf,
)

FEEDBACK_PER_HOUR = 5

router = APIRouter(
    prefix="/api/me/feedback",
    tags=["feedback"],
    # A sessao vem antes do CSRF: sem cookie, a resposta e `401`, e nao `403`.
    dependencies=[Depends(get_authenticated_account)],
    responses={401: {"description": "Sem sessao valida (`authentication_required`)."}},
)


def get_operations_config() -> ConfiguracaoDeOperacao:
    return ConfiguracaoDeOperacao()


@router.post(
    "",
    status_code=201,
    dependencies=[Depends(require_auth_csrf)],
    responses={
        403: {"description": "Origem ou prova CSRF invalida (`csrf_rejected`)."},
        409: {
            "description": "Mesmo `operation_id` com outro conteudo "
            "(`feedback_operation_reused`)."
        },
        429: {"description": "Limite por hora excedido (`auth_rate_limited`)."},
    },
)
def create(
    body: FeedbackCreate,
    account: Authenticated,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    operations: Annotated[ConfiguracaoDeOperacao, Depends(get_operations_config)],
    clock: AuthClock,
) -> FeedbackRead:
    """Grava a opiniao. Repetir a operacao devolve a mesma resposta."""
    # Antes do limite: reenviar depois de uma queda de rede nao gasta tentativa.
    saved = find_feedback(session, user_id=account.user_id, data=body)
    if saved is not None:
        return saved
    enforce_account_limit(
        session,
        config,
        clock,
        purpose="feedback",
        account_id=account.account_id,
        limit=FEEDBACK_PER_HOUR,
    )
    saved = save_feedback(
        session,
        user_id=account.user_id,
        data=body,
        notify=operations.contact_email is not None,
        clock=clock,
    )
    session.commit()
    return saved
