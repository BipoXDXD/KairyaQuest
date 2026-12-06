"""Transporte HTTP do plano semanal e do ciclo. Mesmas regras de router.py:
contrato validado, caso de uso, commit, contrato de saida -- e nenhum erro
tratado aqui (main.py os traduz)."""

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, status

from kairyaquest.core.clock import Clock, get_clock
from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.missions.cycle_schemas import (
    CurrentPlanRead,
    CycleRead,
    PlanCreate,
    PlanCreationReceipt,
    PlanRead,
)
from kairyaquest.modules.missions.cycle_service import (
    NovaDiaria,
    NovaEspecial,
    criar_plano,
    ler_ciclo,
    ler_plano_atual_com_sequencia,
    read_plan_receipt,
)
from kairyaquest.modules.users.auth_dependencies import (
    Authenticated,
    get_authenticated_account,
    require_auth_csrf,
)

router = APIRouter(
    prefix="/api", tags=["cycle"], dependencies=[Depends(get_authenticated_account)]
)

Relogio = Annotated[Clock, Depends(get_clock)]


@router.post(
    "/plans",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_auth_csrf)],
)
def criar(
    account: Authenticated,
    dados: PlanCreate,
    session: SessaoDaRequisicao,
    clock: Relogio,
) -> PlanRead:
    """Cria o plano da semana. O reenvio responde 409 `plano_existente`, e nao
    um plano duplicado (README s6: falhas nao duplicam missoes)."""
    plano = criar_plano(
        session,
        user_id=account.user_id,
        semana=dados.week_start,
        diarias=[
            NovaDiaria(
                instructions=dia.instructions,
                completion_criterion=dia.completion_criterion,
                difficulty=dia.difficulty,
                estimated_minutes=dia.estimated_minutes,
            )
            for dia in dados.days
        ],
        especial=NovaEspecial(
            instructions=dados.bonus.instructions,
            completion_criterion=dados.bonus.completion_criterion,
            estimated_minutes=dados.bonus.estimated_minutes,
        ),
        clock=clock,
    )
    session.commit()
    return PlanRead.da_leitura(plano)


@router.get("/plans/receipt")
def receipt(
    account: Authenticated, week_start: date, session: SessaoDaRequisicao
) -> PlanCreationReceipt:
    return read_plan_receipt(session, user_id=account.user_id, week_start=week_start)


@router.get("/plans/current")
def atual(
    account: Authenticated, session: SessaoDaRequisicao, clock: Relogio
) -> CurrentPlanRead:
    return CurrentPlanRead.da_leitura(
        ler_plano_atual_com_sequencia(session, account.user_id, clock=clock)
    )


@router.get("/cycle")
def ciclo(
    account: Authenticated, session: SessaoDaRequisicao, clock: Relogio
) -> CycleRead:
    return CycleRead.da_leitura(ler_ciclo(session, account.user_id, clock=clock))
