"""Transporte HTTP da progressao: uma rota, so leitura (D14)."""

from typing import Annotated, cast

from fastapi import APIRouter, Depends, Query, Response
from pydantic import AfterValidator

from kairyaquest.core.clock import Clock, get_clock
from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.progression.analytics import (
    JanelaDeAnalytics,
    ler_analytics_de_estudo,
)
from kairyaquest.modules.progression.schemas import (
    ProgressAnalyticsRead,
    ProgressRead,
    ProgressSummaryRead,
)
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


def _validar_janela(days: int) -> JanelaDeAnalytics:
    if days not in (30, 90):
        raise ValueError("days deve ser 30 ou 90")
    return cast(JanelaDeAnalytics, days)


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


@router.get("/analytics")
def analytics(
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
    response: Response,
    days: Annotated[int, AfterValidator(_validar_janela), Query()] = 30,
) -> ProgressAnalyticsRead:
    """Analytics de estudo: heatmap 30d/90d, previsao 7d e retencao por baralho."""
    response.headers["Cache-Control"] = "private, no-store"
    return ProgressAnalyticsRead.dos_analytics(
        ler_analytics_de_estudo(
            session,
            account.user_id,
            window_days=cast(JanelaDeAnalytics, days),
            clock=clock,
        )
    )
