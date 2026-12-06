"""Transporte HTTP da progressao: uma rota, so leitura (D14)."""

from typing import Annotated

from fastapi import APIRouter, Depends, Response

from kairyaquest.core.clock import Clock, get_clock
from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.progression.schemas import ProgressRead, ProgressSummaryRead
from kairyaquest.modules.progression.service import ler_progresso
from kairyaquest.modules.progression.summary import ler_resumo_de_estudo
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


@router.get("/summary")
def resumo(
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
    response: Response,
) -> ProgressSummaryRead:
    """Resumo analitico de estudo, sequencia e retencao em flashcards."""
    response.headers["Cache-Control"] = "private, no-store"
    return ProgressSummaryRead.do_resumo(
        ler_resumo_de_estudo(session, account.user_id, clock=clock)
    )
