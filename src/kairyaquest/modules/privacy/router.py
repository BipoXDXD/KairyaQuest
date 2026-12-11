"""Transporte HTTP dos direitos do aluno sobre os proprios dados."""

from fastapi import APIRouter, Request, Response

from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.privacy.export_service import export_account
from kairyaquest.modules.users.auth_dependencies import (
    AuthClock,
    AuthConfig,
    Authenticated,
    enforce_auth_limits,
)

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
    request: Request,
    session: SessaoDaRequisicao,
    config: AuthConfig,
    clock: AuthClock,
) -> Response:
    """Baixa tudo o que a conta gravou, em um arquivo so."""
    # O limite commita a tentativa, e por isso a sessao chega sem transacao a
    # `export_account`, que precisa escolher o isolamento.
    enforce_auth_limits(
        request,
        session,
        config,
        clock,
        purpose="data_export",
        email=str(account.account_id),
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
