"""Transporte HTTP da conclusao do simulado.

Mora aqui porque a resposta leva a recompensa: `progression` importa `quizzes`, e
nunca o contrario.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Path

from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.progression.quiz_rewards import complete_quiz
from kairyaquest.modules.progression.schemas import QuizCompletionRead, RewardRead
from kairyaquest.modules.quizzes.conclusion import read_completed
from kairyaquest.modules.quizzes.schemas import EmptyQuizRequest
from kairyaquest.modules.users.auth_dependencies import (
    AuthClock,
    Authenticated,
    get_authenticated_account,
    require_auth_csrf,
)

QuizId = Annotated[int, Path(ge=1, le=2**31 - 1)]

router = APIRouter(
    prefix="/api/quizzes",
    tags=["quizzes"],
    dependencies=[Depends(get_authenticated_account)],
    responses={401: {"description": "Sem sessao valida (`authentication_required`)."}},
)


@router.post("/{quiz_id}/complete", dependencies=[Depends(require_auth_csrf)])
def complete(
    quiz_id: QuizId,
    _body: EmptyQuizRequest,
    account: Authenticated,
    session: SessaoDaRequisicao,
    clock: AuthClock,
) -> QuizCompletionRead:
    """Conclui o simulado, credita os 20 XP do dia e devolve resultado + recompensa."""
    attempt, recompensa = complete_quiz(
        session, user_id=account.user_id, quiz_id=quiz_id, clock=clock
    )
    quiz = read_completed(session, attempt, clock())
    session.commit()
    return QuizCompletionRead(
        quiz=quiz,
        reward=None if recompensa is None else RewardRead.da_recompensa(recompensa),
    )
