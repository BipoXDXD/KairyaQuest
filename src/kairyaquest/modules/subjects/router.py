"""Transporte HTTP de materias, pre-requisitos (DAG) e vinculos."""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Response, status
from fastapi.exceptions import RequestValidationError

from kairyaquest.core.clock import Clock, get_clock
from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.subjects.schemas import (
    MAIOR_INTEIRO_DA_COLUNA,
    PrerequisitesUpdate,
    SubjectArchiveRead,
    SubjectCreate,
    SubjectLinkCreate,
    SubjectLinkDeleteRead,
    SubjectLinkRead,
    SubjectPatch,
    SubjectRead,
)
from kairyaquest.modules.subjects.service import (
    adicionar_vinculo,
    arquivar_materia,
    atualizar_materia,
    criar_materia,
    definir_prerequisitos,
    listar_materias,
    remover_vinculo,
)
from kairyaquest.modules.users.auth_dependencies import (
    Authenticated,
    get_authenticated_account,
    require_auth_csrf,
)

SubjectIdPath = Annotated[int, Path(ge=1, le=MAIOR_INTEIRO_DA_COLUNA)]
LinkIdPath = Annotated[int, Path(ge=1, le=MAIOR_INTEIRO_DA_COLUNA)]

router = APIRouter(
    prefix="/api/subjects",
    tags=["subjects"],
    dependencies=[Depends(get_authenticated_account)],
)


@router.get("")
def listar(
    account: Authenticated,
    session: SessaoDaRequisicao,
    response: Response,
) -> list[SubjectRead]:
    """Lista materias ativas do estudante ordenadas pelo DAG."""
    response.headers["Cache-Control"] = "private, no-store"
    return listar_materias(session, user_id=account.user_id)


@router.post(
    "",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_auth_csrf)],
)
def criar(
    account: Authenticated,
    dados: SubjectCreate,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> SubjectRead:
    """Cria uma materia para o estudante autenticado."""
    criada = criar_materia(
        session,
        user_id=account.user_id,
        dados=dados,
        clock=clock,
    )
    session.commit()
    return criada


@router.patch(
    "/{subject_id}",
    dependencies=[Depends(require_auth_csrf)],
)
def atualizar(
    account: Authenticated,
    subject_id: SubjectIdPath,
    dados: SubjectPatch,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> SubjectRead:
    """Atualiza titulo, descricao ou estado de dominio de uma materia."""
    atualizada = atualizar_materia(
        session,
        user_id=account.user_id,
        subject_id=subject_id,
        dados=dados,
        clock=clock,
    )
    session.commit()
    return atualizada


@router.delete(
    "/{subject_id}",
    dependencies=[Depends(require_auth_csrf)],
)
def arquivar(
    account: Authenticated,
    subject_id: SubjectIdPath,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> SubjectArchiveRead:
    """Arquiva logicamente uma materia e remove bloqueios de dependentes ativos."""
    arquivada = arquivar_materia(
        session,
        user_id=account.user_id,
        subject_id=subject_id,
        clock=clock,
    )
    session.commit()
    return arquivada


@router.put(
    "/{subject_id}/prerequisites",
    dependencies=[Depends(require_auth_csrf)],
)
def atualizar_prerequisitos(
    account: Authenticated,
    subject_id: SubjectIdPath,
    dados: PrerequisitesUpdate,
    session: SessaoDaRequisicao,
    clock: Annotated[Clock, Depends(get_clock)],
) -> SubjectRead:
    """Substitui os pre-requisitos de uma materia garantindo DAG sem ciclos."""
    try:
        atualizada = definir_prerequisitos(
            session,
            user_id=account.user_id,
            subject_id=subject_id,
            dados=dados,
            clock=clock,
        )
    except ValueError as exc:
        raise RequestValidationError(
            [
                {
                    "type": "value_error",
                    "loc": ("body", "prerequisite_ids"),
                    "msg": str(exc),
                    "input": dados.prerequisite_ids,
                }
            ]
        ) from exc
    session.commit()
    return atualizada


@router.post(
    "/{subject_id}/links",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_auth_csrf)],
)
def criar_vinculo(
    account: Authenticated,
    subject_id: SubjectIdPath,
    dados: SubjectLinkCreate,
    session: SessaoDaRequisicao,
) -> SubjectLinkRead:
    """Vincula uma missao ou baralho ativo a uma materia."""
    vinculo = adicionar_vinculo(
        session,
        user_id=account.user_id,
        subject_id=subject_id,
        dados=dados,
    )
    session.commit()
    return vinculo


@router.delete(
    "/{subject_id}/links/{link_id}",
    dependencies=[Depends(require_auth_csrf)],
)
def excluir_vinculo(
    account: Authenticated,
    subject_id: SubjectIdPath,
    link_id: LinkIdPath,
    session: SessaoDaRequisicao,
) -> SubjectLinkDeleteRead:
    """Remove o vinculo entre uma materia e uma missao ou baralho."""
    removido = remover_vinculo(
        session,
        user_id=account.user_id,
        subject_id=subject_id,
        link_id=link_id,
    )
    session.commit()
    return removido
