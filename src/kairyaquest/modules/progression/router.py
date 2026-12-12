"""Transporte HTTP da progressao: leitura, diario e cosmeticos do dojo."""

from typing import Annotated, cast

from fastapi import APIRouter, Depends, Query, Response
from pydantic import AfterValidator

from kairyaquest.core.clock import Clock, get_clock
from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.missions.domain import prazo_em_utc
from kairyaquest.modules.progression.analytics import (
    JanelaDeAnalytics,
    ler_analytics_de_estudo,
)
from kairyaquest.modules.progression.cosmetics_schemas import (
    CosmeticsRead,
    CosmeticsUpdate,
)
from kairyaquest.modules.progression.cosmetics_service import (
    atualizar_cosmeticos,
    ler_cosmeticos,
)
from kairyaquest.modules.progression.journal import (
    DEFAULT_JOURNAL_LIMIT,
    MAX_JOURNAL_CURSOR_LENGTH,
    MAX_JOURNAL_LIMIT,
    JournalFilterKind,
    JournalPageRead,
    JournalWindowDays,
    ler_diario_de_estudo,
    validar_janela_diario,
)
from kairyaquest.modules.progression.schemas import (
    ProgressAnalyticsRead,
    ProgressRead,
    ProgressSummaryRead,
    WeeklyProgressRead,
)
from kairyaquest.modules.progression.service import ler_progresso
from kairyaquest.modules.progression.summary import ler_resumo_de_estudo
from kairyaquest.modules.progression.weekly import Semana, ler_semana
from kairyaquest.modules.users.auth_dependencies import (
    Authenticated,
    get_authenticated_account,
    require_auth_csrf,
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


@router.get("/weekly")
def semanal(
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
    response: Response,
    week: Annotated[Semana | None, Query()] = None,
) -> WeeklyProgressRead:
    """A semana comparada com a anterior e o que pede atencao agora."""
    response.headers["Cache-Control"] = "private, no-store"
    return WeeklyProgressRead.da_semana(
        ler_semana(session, account.user_id, semana=week, clock=clock)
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


@router.get("/journal")
def diario(
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
    response: Response,
    kind: Annotated[JournalFilterKind, Query()] = "all",
    days: Annotated[int, AfterValidator(validar_janela_diario), Query()] = 30,
    limit: Annotated[int, Query(ge=1, le=MAX_JOURNAL_LIMIT)] = DEFAULT_JOURNAL_LIMIT,
    cursor: Annotated[str | None, Query(max_length=MAX_JOURNAL_CURSOR_LENGTH)] = None,
) -> JournalPageRead:
    """Diario de estudo unificado com filtros e paginacao por cursor opaco."""
    response.headers["Cache-Control"] = "private, no-store"
    return ler_diario_de_estudo(
        session,
        account.user_id,
        kind=kind,
        days=cast(JournalWindowDays, days),
        limit=limit,
        cursor=cursor,
        clock=clock,
    )


@router.get("/cosmetics")
def cosmeticos(
    account: Authenticated,
    session: SessaoDaRequisicao,
    response: Response,
) -> CosmeticsRead:
    """Catalogo de cosmeticos do dojo com desbloqueios e loadout equipado."""
    response.headers["Cache-Control"] = "private, no-store"
    return CosmeticsRead.do_catalogo(ler_cosmeticos(session, account.user_id))


@router.patch(
    "/cosmetics",
    dependencies=[Depends(require_auth_csrf)],
)
def atualizar_cosmeticos_rota(
    corpo: CosmeticsUpdate,
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
    response: Response,
) -> CosmeticsRead:
    """Equipa ou desequipa titulo e/ou emblema do dojo."""
    response.headers["Cache-Control"] = "private, no-store"
    catalogo = atualizar_cosmeticos(
        session,
        account.user_id,
        update_title="equipped_title_code" in corpo.model_fields_set,
        equipped_title_code=corpo.equipped_title_code,
        update_emblem="equipped_emblem_code" in corpo.model_fields_set,
        equipped_emblem_code=corpo.equipped_emblem_code,
        now=prazo_em_utc(clock()),
    )
    session.commit()
    return CosmeticsRead.do_catalogo(catalogo)
