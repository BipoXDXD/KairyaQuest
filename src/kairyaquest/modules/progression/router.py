"""Transporte HTTP da progressao: uma rota, so leitura (D14)."""

from fastapi import APIRouter, Depends

from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.progression.schemas import ProgressRead
from kairyaquest.modules.progression.service import ler_progresso
from kairyaquest.modules.users.auth_dependencies import (
    Authenticated,
    get_authenticated_account,
)

router = APIRouter(
    prefix="/api/progress",
    tags=["progress"],
    dependencies=[Depends(get_authenticated_account)],
)


@router.get("")
def progresso(account: Authenticated, session: SessaoDaRequisicao) -> ProgressRead:
    """Saldo, nivel e o catalogo de conquistas. Sem `commit`: e leitura."""
    return ProgressRead.do_progresso(ler_progresso(session, account.user_id))
