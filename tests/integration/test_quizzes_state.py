"""`lock_attempt`: a trava, o fim do tempo e quem pode ver o simulado."""

from datetime import datetime, timedelta

import pytest
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from integration.conta_completa import conta_gravada
from integration.dados_de_estudo import (
    SEXTA,
    criar_aluno,
    criar_materia_com_cartoes,
    criar_simulado,
)
from integration.palco_da_exclusao import AGORA, Palco, pid_de
from kairyaquest.modules.quizzes.domain import ANSWER_GRACE, QuizMark, QuizState
from kairyaquest.modules.quizzes.errors import QuizNotFoundError
from kairyaquest.modules.quizzes.models import QuizAttempt, QuizItem
from kairyaquest.modules.quizzes.state import lock_attempt


@pytest.fixture
def ana(session: Session) -> int:
    return criar_aluno(session, "Ana")


def _com_prazo(session: Session, user_id: int) -> tuple[int, datetime]:
    simulado = criar_simulado(session, user_id, estado=QuizState.ANSWERING)
    prazo = simulado.started_at + timedelta(minutes=5)
    simulado.deadline_at = prazo
    session.flush()
    return simulado.id, prazo


def _travar(
    session: Session, user_id: int, quiz_id: int, agora: datetime = SEXTA
) -> tuple[QuizAttempt, datetime]:
    return lock_attempt(session, user_id=user_id, quiz_id=quiz_id, clock=lambda: agora)


def test_segundo_simulado_aberto_e_recusado_pelo_banco(
    session: Session, ana: int
) -> None:
    criar_simulado(session, ana, estado=QuizState.GRADING)
    with pytest.raises(IntegrityError, match="uq_quiz_attempts_open"):
        criar_simulado(session, ana, estado=QuizState.ANSWERING)


def test_dentro_da_tolerancia_continua_respondendo(session: Session, ana: int) -> None:
    quiz_id, prazo = _com_prazo(session, ana)
    agora = prazo + ANSWER_GRACE - timedelta(microseconds=1)

    simulado, lido = _travar(session, ana, quiz_id, agora)

    assert (simulado.id, lido) == (quiz_id, agora)
    assert simulado.state is QuizState.ANSWERING
    assert simulado.answers_closed_at is None


def test_fim_do_tempo_grava_a_entrega_no_prazo(session: Session, ana: int) -> None:
    quiz_id, prazo = _com_prazo(session, ana)

    _travar(session, ana, quiz_id, prazo + timedelta(hours=3))

    session.expire_all()
    gravado = session.execute(
        select(QuizAttempt.state, QuizAttempt.answers_closed_at).where(
            QuizAttempt.id == quiz_id
        )
    ).one()
    assert tuple(gravado) == (QuizState.GRADING, prazo)


def test_entrega_antes_do_prazo_nao_e_reescrita(session: Session, ana: int) -> None:
    simulado = criar_simulado(session, ana, estado=QuizState.GRADING)
    simulado.deadline_at = simulado.started_at + timedelta(minutes=10)
    session.flush()
    entregue_em = simulado.answers_closed_at

    travado, _ = _travar(session, ana, simulado.id, SEXTA + timedelta(days=1))

    assert travado.state is QuizState.GRADING
    assert travado.answers_closed_at == entregue_em


def test_sem_tempo_nao_se_entrega_sozinho(session: Session, ana: int) -> None:
    simulado = criar_simulado(session, ana, estado=QuizState.ANSWERING)
    travado, _ = _travar(session, ana, simulado.id, SEXTA + timedelta(days=6))
    assert travado.state is QuizState.ANSWERING


def test_concluido_pode_ser_travado(session: Session, ana: int) -> None:
    simulado = criar_simulado(
        session,
        ana,
        estado=QuizState.COMPLETED,
        marcas=(QuizMark.CORRECT,) * 3 + (QuizMark.PARTIAL, QuizMark.WRONG),
    )
    travado, _ = _travar(session, ana, simulado.id)
    assert travado.state is QuizState.COMPLETED
    assert (travado.correct_count, travado.partial_count, travado.wrong_count) == (
        3,
        1,
        1,
    )


def test_inexistente_alheio_e_abandonado_sao_a_mesma_recusa(
    session: Session, ana: int
) -> None:
    bia = criar_aluno(session, "Bia")
    da_bia = criar_simulado(session, bia, estado=QuizState.ANSWERING).id
    abandonado = criar_simulado(session, ana, estado=QuizState.ABANDONED).id
    recusas = set()
    for quiz_id in (2**31 - 1, da_bia, abandonado):
        with pytest.raises(QuizNotFoundError) as erro:
            _travar(session, ana, quiz_id)
        recusas.add(str(erro.value))
    assert len(recusas) == 1


def test_le_o_estado_e_a_hora_depois_de_esperar_a_trava(banco_migrado: Engine) -> None:
    """Quem esperou ve o que a outra aba gravou, e com a hora de depois."""
    with conta_gravada(
        banco_migrado, email="ana@example.org", agora=AGORA, completa=False
    ) as ana:
        with Session(banco_migrado) as s:
            quiz_id = criar_simulado(s, ana.id, estado=QuizState.ANSWERING).id
            s.commit()
        relogio = [AGORA]

        def ler_e_travar(s: Session) -> tuple[QuizState, datetime]:
            # Com a linha ja na memoria da sessao, a trava precisa reler o banco.
            s.get_one(QuizAttempt, quiz_id)
            simulado, agora = lock_attempt(
                s, user_id=ana.id, quiz_id=quiz_id, clock=lambda: relogio[0]
            )
            return simulado.state, agora

        with Palco(banco_migrado) as palco, Session(banco_migrado) as dona:
            lock_attempt(dona, user_id=ana.id, quiz_id=quiz_id, clock=lambda: AGORA)
            outra = palco.entrar(ler_e_travar)
            palco.esperar_bloqueio(outra, pid_de(dona))
            dona.execute(
                text(
                    "UPDATE quiz_attempts SET state = 'grading', "
                    "answers_closed_at = started_at WHERE id = :i"
                ),
                {"i": quiz_id},
            )
            relogio[0] = AGORA + timedelta(minutes=1)
            dona.commit()
            assert outra.resultado() == (QuizState.GRADING, relogio[0])


def test_materia_com_cartoes_alimenta_o_sorteio(session: Session, ana: int) -> None:
    """As ferramentas das outras frentes: cartoes ligados e itens na ordem."""
    materia = criar_materia_com_cartoes(session, ana, cartoes=3)
    assert materia.title == "Banco de dados"
    simulado = criar_simulado(
        session, ana, estado=QuizState.GRADING, marcas=(QuizMark.WRONG,)
    )
    itens = session.execute(
        select(QuizItem.position, QuizItem.mark)
        .where(QuizItem.attempt_id == simulado.id)
        .order_by(QuizItem.position)
    ).all()
    assert [tuple(i) for i in itens] == [
        (1, QuizMark.WRONG),
        (2, None),
        (3, None),
        (4, None),
        (5, None),
    ]
