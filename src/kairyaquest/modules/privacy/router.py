"""Transporte HTTP dos direitos do aluno sobre os proprios dados."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.privacy.deletion_service import (
    confirm_account_deletion,
    log_account_deleted,
)
from kairyaquest.modules.privacy.export_service import export_account
from kairyaquest.modules.privacy.schemas import (
    AccountDeleted,
    AccountDeletionConfirm,
    AccountDeletionRequest,
    AccountDeletionRequested,
)
from kairyaquest.modules.users.auth_crypto import token_digest
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE
from kairyaquest.modules.users.auth_dependencies import (
    AuthClock,
    AuthConfig,
    Authenticated,
    clear_secure_cookie,
    email_available,
    enforce_account_limit,
    enforce_auth_limits,
    get_authenticated_account,
    require_auth_csrf,
)
from kairyaquest.modules.users.auth_errors import EmailUnavailableError
from kairyaquest.modules.users.auth_models import AuthSession
from kairyaquest.modules.users.auth_service import request_account_deletion

router = APIRouter(tags=["privacy"])


@router.get(
    "/api/me/export",
    response_class=Response,
    responses={
        200: {
            "description": "Arquivo JSON com os dados da conta, como anexo.",
            "content": {"application/json": {}},
        },
        401: {"description": "Sem sessao valida (`authentication_required`)."},
        429: {"description": "Limite por hora excedido (`auth_rate_limited`)."},
    },
)
def export_my_data(
    account: Authenticated,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> Response:
    """Baixa tudo o que a conta gravou, em um arquivo so."""
    # O limite commita a tentativa, e por isso a sessao chega sem transacao a
    # `export_account`, que precisa escolher o isolamento.
    enforce_account_limit(
        session, config, clock, purpose="data_export", account_id=account.account_id
    )
    arquivo = export_account(session, user_id=account.user_id, clock=clock)
    # Solta a conexao antes do envio: um cliente lento nao segura a transacao.
    session.commit()
    return Response(
        content=arquivo.content,
        media_type="application/json",
        headers={
            "Content-Disposition": f'attachment; filename="{arquivo.filename}"',
            "Cache-Control": "private, no-store",
        },
    )


@router.post(
    "/api/me/deletion-request",
    status_code=202,
    # A sessao vem antes do CSRF: sem cookie, a resposta e `401`, e nao `403`.
    dependencies=[Depends(get_authenticated_account), Depends(require_auth_csrf)],
    responses={
        401: {"description": "Sem sessao valida (`authentication_required`)."},
        403: {"description": "Origem ou prova CSRF invalida (`csrf_rejected`)."},
        429: {"description": "Limite por hora excedido (`auth_rate_limited`)."},
        503: {"description": "Envio de e-mail desligado (`email_unavailable`)."},
    },
)
def request_my_deletion(
    _body: AccountDeletionRequest,
    account: Authenticated,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
    can_email: Annotated[bool, Depends(email_available)],
) -> AccountDeletionRequested:
    """Pede o link de exclusao para o e-mail da propria conta; nada e apagado."""
    # Antes do limite: um pedido que nao pode ser atendido nao gasta tentativa.
    if not can_email:
        raise EmailUnavailableError
    enforce_account_limit(
        session,
        config,
        clock,
        purpose="account_deletion_request",
        account_id=account.account_id,
    )
    request_account_deletion(session, user_id=account.user_id, clock=clock)
    session.commit()
    return AccountDeletionRequested()


@router.post(
    "/api/account-deletion/confirm",
    # Publica: o link abre em qualquer navegador, sem sessao ou com a de outra
    # conta. Por isso nao confere `X-Session-ID`. A origem vem junto do CSRF.
    dependencies=[Depends(require_auth_csrf)],
    responses={
        400: {"description": "Link vencido ou invalido (`invalid_auth_token`)."},
        403: {"description": "Origem ou prova CSRF invalida (`csrf_rejected`)."},
        429: {"description": "Limite por hora excedido (`auth_rate_limited`)."},
    },
)
def confirm_deletion(
    body: AccountDeletionConfirm,
    request: Request,
    response: Response,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> AccountDeleted:
    """Exclui a conta do link. Repetir o link ja usado da o mesmo sucesso."""
    enforce_auth_limits(
        request, session, config, clock, purpose="account_deletion_confirmation"
    )
    assert config.auth_abuse_secret is not None
    account_id = confirm_account_deletion(
        session,
        token=body.token,
        abuse_secret=config.auth_abuse_secret.get_secret_value().encode(),
        clock=clock,
    )
    # Na mesma transacao que apagou as sessoes da conta: se a do cookie ainda
    # existe, e de outra conta e continua valendo.
    cookie = request.cookies.get(SESSION_COOKIE)
    if cookie and not _session_exists(session, cookie):
        clear_secure_cookie(response, SESSION_COOKIE)
    session.commit()
    log_account_deleted(account_id)
    return AccountDeleted(account_id=account_id)


def _session_exists(session: Session, cookie: str) -> bool:
    found = session.scalar(
        select(AuthSession.id).where(
            AuthSession.auth_secret_hash == token_digest(cookie)
        )
    )
    return found is not None
