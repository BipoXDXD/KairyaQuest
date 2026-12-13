"""Transporte HTTP do simulado, menos concluir, que credita XP e mora em
`progression/quiz_router.py`."""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, status

from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.quizzes import service
from kairyaquest.modules.quizzes.domain import MAX_QUESTIONS
from kairyaquest.modules.quizzes.requeue import requeue_wrong
from kairyaquest.modules.quizzes.schemas import (
    EmptyQuizRequest,
    QuizCreate,
    QuizDiscardRead,
    QuizGradingRead,
    QuizMarksWrite,
    QuizOptionsRead,
    QuizRead,
    QuizRequeueRead,
    QuizResponseSaved,
    QuizResponseWrite,
)
from kairyaquest.modules.users.auth_dependencies import (
    AuthClock,
    Authenticated,
    get_authenticated_account,
    require_auth_csrf,
)

QuizId = Annotated[int, Path(ge=1, le=2**31 - 1)]
QuizPosition = Annotated[int, Path(ge=1, le=MAX_QUESTIONS)]

router = APIRouter(
    prefix="/api/quizzes",
    tags=["quizzes"],
    # A sessao vem antes do CSRF: sem cookie, a resposta e `401`, e nao `403`.
    dependencies=[Depends(get_authenticated_account)],
    responses={401: {"description": "Sem sessao valida (`authentication_required`)."}},
)


@router.get("/options")
def options(
    account: Authenticated, session: SessaoDaRequisicao, clock: AuthClock
) -> QuizOptionsRead:
    """Materias, simulado aberto e ultimo concluido."""
    return service.read_options(session, user_id=account.user_id, clock=clock)


@router.post(
    "",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_auth_csrf)],
)
def create(
    body: QuizCreate,
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
) -> QuizRead:
    """Comeca um simulado. Repetir a operacao devolve o mesmo, como ele esta."""
    attempt = service.create_quiz(
        session, user_id=account.user_id, data=body, clock=clock
    )
    quiz = service.read_quiz(
        session, user_id=account.user_id, quiz_id=attempt.id, clock=clock
    )
    session.commit()
    return quiz


@router.get("/{quiz_id}")
def read(
    quiz_id: QuizId,
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
) -> QuizRead:
    """O simulado na fase em que esta agora."""
    return service.read_quiz(
        session, user_id=account.user_id, quiz_id=quiz_id, clock=clock
    )


@router.put(
    "/{quiz_id}/responses/{position}", dependencies=[Depends(require_auth_csrf)]
)
def save_response(
    quiz_id: QuizId,
    position: QuizPosition,
    body: QuizResponseWrite,
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
) -> QuizResponseSaved:
    """Salva uma resposta enquanto o simulado nao foi entregue."""
    saved = service.save_response(
        session,
        user_id=account.user_id,
        quiz_id=quiz_id,
        position=position,
        data=body,
        clock=clock,
    )
    session.commit()
    return saved


@router.post("/{quiz_id}/close", dependencies=[Depends(require_auth_csrf)])
def close(
    quiz_id: QuizId,
    _body: EmptyQuizRequest,
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
) -> QuizGradingRead:
    """Entrega as respostas e mostra o gabarito."""
    quiz = service.close_quiz(
        session, user_id=account.user_id, quiz_id=quiz_id, clock=clock
    )
    session.commit()
    return quiz


@router.put("/{quiz_id}/marks", dependencies=[Depends(require_auth_csrf)])
def set_marks(
    quiz_id: QuizId,
    body: QuizMarksWrite,
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
) -> QuizGradingRead:
    """Salva as marcas da correcao."""
    quiz = service.set_marks(
        session, user_id=account.user_id, quiz_id=quiz_id, data=body, clock=clock
    )
    session.commit()
    return quiz


@router.post("/{quiz_id}/requeue", dependencies=[Depends(require_auth_csrf)])
def requeue(
    quiz_id: QuizId,
    _body: EmptyQuizRequest,
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
) -> QuizRequeueRead:
    """Traz os cartoes errados para a revisao de hoje."""
    requeued = requeue_wrong(
        session, user_id=account.user_id, quiz_id=quiz_id, clock=clock
    )
    session.commit()
    return requeued


@router.post("/{quiz_id}/discard", dependencies=[Depends(require_auth_csrf)])
def discard(
    quiz_id: QuizId,
    _body: EmptyQuizRequest,
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
) -> QuizDiscardRead:
    """Descarta o simulado aberto e apaga os textos dele."""
    discarded = service.discard_quiz(
        session, user_id=account.user_id, quiz_id=quiz_id, clock=clock
    )
    session.commit()
    return discarded
