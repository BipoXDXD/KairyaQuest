"""Missoes, foco, cartoes e avaliacoes gravados direto, sem passar pelos servicos.

Para testar LEITURAS: cada funcao poe a linha no instante que o teste escolhe,
o que os servicos nao deixam (eles leem o relogio e validam a transicao). Nada
aqui commita.
"""

from datetime import datetime, timedelta
from uuid import uuid4

from sqlalchemy.orm import Session

from kairyaquest.modules.flashcards.domain import ReviewResult
from kairyaquest.modules.flashcards.models import (
    Flashcard,
    FlashcardDeck,
    FlashcardReview,
)
from kairyaquest.modules.missions.cycle_domain import FUSO_DO_CICLO
from kairyaquest.modules.missions.domain import (
    EstadoDaAvaliacao,
    MissionState,
    MissionType,
    Veredito,
)
from kairyaquest.modules.missions.models import (
    Mission,
    MissionEvaluation,
    MissionFocusSession,
)
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.models import User

SEXTA = datetime(2026, 12, 11, 10, 30, tzinfo=FUSO_DO_CICLO)
SEGUNDA = datetime(2026, 12, 7, tzinfo=FUSO_DO_CICLO)


def criar_aluno(session: Session, nome: str) -> int:
    aluno = User(display_name=nome, state=AccountState.ACTIVE)
    session.add(aluno)
    session.flush()
    return aluno.id


def criar_missao_direta(session: Session, user_id: int, **ajustes: object) -> Mission:
    """Uma avulsa pendente, com prazo depois de todos os instantes do arquivo."""
    campos: dict[str, object] = {
        "user_id": user_id,
        "instructions": "Estudar",
        "completion_criterion": "Resumo",
        "difficulty": 2,
        "estimated_minutes": 30,
        "deadline": SEXTA + timedelta(days=30),
        "mission_type": MissionType.AVULSA,
        "state": MissionState.PENDENTE,
    }
    missao = Mission(**(campos | ajustes))
    session.add(missao)
    session.flush()
    return missao


def criar_concluida(
    session: Session, user_id: int, quando: datetime, **ajustes: object
) -> Mission:
    return criar_missao_direta(
        session,
        user_id,
        state=MissionState.CONCLUIDA,
        started_at=quando,
        completed_at=quando,
        **ajustes,
    )


def criar_foco(
    session: Session, user_id: int, inicio: datetime, fim: datetime | None
) -> None:
    missao = criar_missao_direta(session, user_id)
    session.add(
        MissionFocusSession(
            mission_id=missao.id, user_id=user_id, started_at=inicio, ended_at=fim
        )
    )
    session.flush()


def criar_cartao(
    session: Session,
    user_id: int,
    *,
    vence: datetime,
    arquivado: datetime | None = None,
    baralho_arquivado: datetime | None = None,
) -> Flashcard:
    baralho = FlashcardDeck(
        user_id=user_id, title="Baralho", archived_at=baralho_arquivado
    )
    session.add(baralho)
    session.flush()
    cartao = Flashcard(
        user_id=user_id,
        deck_id=baralho.id,
        question="P",
        answer="R",
        subject="Tema",
        due_at=vence,
        created_at=SEXTA - timedelta(days=60),
        archived_at=arquivado,
    )
    session.add(cartao)
    session.flush()
    return cartao


def criar_revisao(
    session: Session, cartao: Flashcard, quando: datetime | None, *, acertou: bool
) -> None:
    """Sem `quando`, a revisao recusada (`conflict`), que nao tem efeito."""
    session.add(
        FlashcardReview(
            user_id=cartao.user_id,
            operation_id=uuid4(),
            card_id=cartao.id,
            fingerprint="a" * 64,
            expected_content_version=1,
            expected_review_version=0,
            result=ReviewResult.REMEMBERED if acertou else ReviewResult.AGAIN,
            reviewed_at=SEXTA,
            effective_at=quando,
            received_at=SEXTA,
            status="conflict" if quando is None else "applied",
            reason="review_changed" if quando is None else None,
        )
    )
    session.flush()


def criar_avaliada(
    session: Session,
    user_id: int,
    veredito: Veredito,
    quando: datetime,
    instrucao: str = "Derivadas",
    *,
    feedback: str = "Reveja a regra da cadeia.",
) -> Mission:
    missao = criar_concluida(session, user_id, quando, instructions=instrucao)
    session.add(
        MissionEvaluation(
            mission_id=missao.id,
            state=EstadoDaAvaliacao.CONCLUIDA,
            attempt=1,
            verdict=veredito,
            feedback=feedback,
            model="openai/gpt-oss-20b",
            requested_at=quando,
            finished_at=quando,
        )
    )
    session.flush()
    return missao
