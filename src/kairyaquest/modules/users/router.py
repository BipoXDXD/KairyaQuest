"""Transporte HTTP de `/api/me`: ler e gravar o idioma do usuario."""

from collections.abc import Callable, Coroutine
from typing import Any

from fastapi import APIRouter, Depends, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute

from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.core.errors import CampoDesconhecidoError
from kairyaquest.modules.users.auth_dependencies import (
    Authenticated,
    get_authenticated_account,
    require_auth_csrf,
)
from kairyaquest.modules.users.auth_schemas import MeRead as AuthMeRead
from kairyaquest.modules.users.auth_sessions import read_me
from kairyaquest.modules.users.schemas import MeRead, MeUpdate
from kairyaquest.modules.users.service import atualizar_perfil

# O tipo de erro do Pydantic para campo fora do modelo com `extra="forbid"`.
EXTRA_PROIBIDO = "extra_forbidden"


class RotaQueRecusaCampoExtra(APIRoute):
    """Troca o 422 por `CampoDesconhecidoError` quando o corpo tem campo extra.

    O handler global de `RequestValidationError` continua devolvendo 422 para
    toda a API; so as rotas deste router distinguem o campo extra. A rota nao
    monta a resposta: levanta o erro de dominio e `main.py` o traduz em 400,
    como todo o resto da traducao HTTP. Com campo extra e valor invalido no
    mesmo corpo, vence o 400: o cliente tira o campo primeiro.
    """

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        original = super().get_route_handler()

        async def recusar_campo_extra(request: Request) -> Response:
            try:
                return await original(request)
            except RequestValidationError as erro:
                if any(e["type"] == EXTRA_PROIBIDO for e in erro.errors()):
                    raise CampoDesconhecidoError("campo desconhecido") from erro
                raise

        return recusar_campo_extra


router = APIRouter(
    prefix="/api/me",
    tags=["me"],
    route_class=RotaQueRecusaCampoExtra,
    dependencies=[Depends(get_authenticated_account)],
)


@router.get("")
def ler(
    account: Authenticated, session: SessaoDaRequisicao, response: Response
) -> AuthMeRead:
    """Retrato autenticado da conta e prazo de acesso local."""
    response.headers["Cache-Control"] = "no-store"
    return read_me(session, account)


@router.patch(
    "",
    dependencies=[Depends(require_auth_csrf)],
    responses={
        400: {"description": "Campo desconhecido no corpo (`campo_desconhecido`)."},
        422: {
            "description": (
                "Idioma/nome invalido, payload vazio, ou corpo que nao e objeto."
            )
        },
    },
)
def atualizar(
    corpo: MeUpdate, account: Authenticated, session: SessaoDaRequisicao
) -> MeRead:
    """Grava idioma e/ou nome de exibicao. Repetir o mesmo valor e idempotente."""
    me = atualizar_perfil(
        session,
        account.user_id,
        locale=corpo.locale,
        display_name=corpo.display_name,
    )
    session.commit()
    return me
