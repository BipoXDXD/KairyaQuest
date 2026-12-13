"""Missoes, foco, cartoes, avaliacoes e simulados gravados direto no banco.

Para testar LEITURAS: cada funcao poe a linha no instante que o teste escolhe,
o que os servicos nao deixam (eles leem o relogio e validam a transicao). Nada
aqui commita.
"""

from datetime import datetime, timedelta
from uuid import uuid4

from sqlalchemy import select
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
from kairyaquest.modules.quizzes.domain import MIN_CARDS, QuizMark, QuizState
from kairyaquest.modules.quizzes.models import QuizAttempt, QuizItem
from kairyaquest.modules.subjects.models import Subject, SubjectLink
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


def criar_materia_com_cartoes(
    session: Session, user_id: int, *, cartoes: int, titulo: str = "Banco de dados"
) -> Subject:
    """Uma materia ligada a um baralho com `cartoes` cartoes ativos."""
    materia = Subject(user_id=user_id, title=titulo)
    baralho = FlashcardDeck(user_id=user_id, title=f"Baralho de {titulo}"[:120])
    session.add_all([materia, baralho])
    session.flush()
    session.add(SubjectLink(user_id=user_id, subject_id=materia.id, deck_id=baralho.id))
    session.add_all(
        Flashcard(
            user_id=user_id,
            deck_id=baralho.id,
            question=f"Pergunta {n}",
            answer=f"Gabarito {n}",
            subject="Tema",
            due_at=SEXTA + timedelta(days=7),
            created_at=SEXTA - timedelta(days=60),
        )
        for n in range(1, cartoes + 1)
    )
    session.flush()
    return materia


def criar_simulado(
    session: Session,
    user_id: int,
    *,
    estado: QuizState,
    concluido_em: datetime | None = None,
    marcas: tuple[QuizMark, ...] = (),
) -> QuizAttempt:
    """Um simulado sem tempo, com materia e cartoes proprios.

    Tem uma pergunta por marca, e no minimo 5; as que sobram ficam sem marca. O
    concluido sem `marcas` sai todo certo e, sem `concluido_em`, termina em
    `SEXTA`. O abandonado nao tem itens, como no app.
    """
    if estado is QuizState.COMPLETED:
        marcas = marcas or (QuizMark.CORRECT,) * MIN_CARDS
    fim = concluido_em or SEXTA
    total = max(MIN_CARDS, len(marcas))
    materia = criar_materia_com_cartoes(session, user_id, cartoes=total)
    simulado = QuizAttempt(
        user_id=user_id,
        subject_id=materia.id,
        subject_title=materia.title,
        operation_id=uuid4(),
        fingerprint="a" * 64,
        requested_count=next(n for n in (10, 20, 30) if n >= total),
        question_count=total,
        state=estado,
        started_at=fim - timedelta(minutes=5),
    )
    if estado in (QuizState.GRADING, QuizState.COMPLETED):
        simulado.answers_closed_at = fim
    if estado is QuizState.ABANDONED:
        simulado.abandoned_at = fim
    if estado is QuizState.COMPLETED:
        simulado.completed_at = fim
        simulado.correct_count = marcas.count(QuizMark.CORRECT)
        simulado.partial_count = marcas.count(QuizMark.PARTIAL)
        simulado.wrong_count = marcas.count(QuizMark.WRONG)
    session.add(simulado)
    session.flush()
    if estado is QuizState.ABANDONED:
        return simulado
    cartoes = session.scalars(
        select(Flashcard)
        .join(SubjectLink, SubjectLink.deck_id == Flashcard.deck_id)
        .where(SubjectLink.subject_id == materia.id)
        .order_by(Flashcard.id)
    ).all()
    session.add_all(
        QuizItem(
            user_id=user_id,
            attempt_id=simulado.id,
            position=posicao,
            card_id=cartao.id,
            question=cartao.question,
            answer=cartao.answer,
            mark=marcas[posicao - 1] if posicao <= len(marcas) else None,
        )
        for posicao, cartao in enumerate(cartoes, start=1)
    )
    session.flush()
    return simulado
