"""O bloco `evolution`: o que a Kairya passa a ver do historico do aluno."""

import json
from datetime import date, datetime, timedelta

import pytest
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from integration.dados_de_estudo import (
    SEGUNDA,
    SEXTA,
    criar_aluno,
    criar_avaliada,
    criar_cartao,
    criar_concluida,
    criar_foco,
    criar_missao_direta,
    criar_revisao,
    criar_simulado,
)
from integration.provedor_falso import (
    Roteiro,
    ServidorGroqFalso,
    Texto,
    dados_do_contexto,
)
from kairyaquest.modules.missions.domain import (
    EstadoDaAvaliacao,
    MissionType,
    Veredito,
)
from kairyaquest.modules.missions.models import MissionEvaluation, MissionEvidence
from kairyaquest.modules.progression.evolution import (
    Evolucao,
    FeedbackRecente,
    MissaoRecente,
    SimuladoRecente,
    ler_evolucao,
)
from kairyaquest.modules.progression.weekly import (
    NumerosDaSemana,
    Semana,
    ler_semana,
)
from kairyaquest.modules.quizzes.domain import QuizMark, QuizState
from kairyaquest.modules.quizzes.models import QuizItem
from kairyaquest.modules.tutoring.service import ParaGerar, Tutoria, preparar_turno
from kairyaquest.modules.users.auth_models import UserCredential

ONTEM = SEXTA - timedelta(days=1)


def _agora() -> datetime:
    return SEXTA


@pytest.fixture
def ana(session: Session) -> int:
    return criar_aluno(session, "Ana")


def _ler(session: Session, user_id: int) -> Evolucao:
    evolucao = ler_evolucao(session, user_id, clock=_agora)
    assert evolucao is not None
    return evolucao


def test_painel_e_kairya_dizem_o_mesmo(session: Session, ana: int) -> None:
    cartao = criar_cartao(session, ana, vence=ONTEM)
    for quando, acertou in (
        (ONTEM, True),
        (ONTEM, False),
        (ONTEM - timedelta(days=7), True),
        (SEGUNDA - timedelta(hours=1), False),
    ):
        criar_concluida(session, ana, quando)
        criar_foco(session, ana, quando, quando + timedelta(minutes=10, seconds=59))
        criar_revisao(session, cartao, quando, acertou=acertou)

    atual = ler_semana(session, ana, semana=Semana.CURRENT, clock=_agora)
    passada = ler_semana(session, ana, semana=Semana.PREVIOUS, clock=_agora)
    kairya = _ler(session, ana)

    assert kairya.current == atual.totais == NumerosDaSemana(21, 2, 2, 50)
    assert kairya.previous_same_span == atual.comparacao
    assert kairya.previous == passada.totais
    assert kairya.previous != kairya.previous_same_span
    assert kairya.due_now == atual.atencao.cartoes_a_revisar == 1


def test_retencao_de_30_dias_tem_janela_propria(session: Session, ana: int) -> None:
    cartao = criar_cartao(session, ana, vence=SEXTA + timedelta(days=1))
    trinta = timedelta(days=30)
    criar_revisao(session, cartao, SEXTA - trinta, acertou=True)
    criar_revisao(session, cartao, SEXTA - timedelta(days=20), acertou=False)
    criar_revisao(session, cartao, SEXTA - timedelta(days=20), acertou=False)
    criar_revisao(session, cartao, SEXTA - trinta - timedelta(seconds=1), acertou=True)

    evolucao = _ler(session, ana)
    assert evolucao.retention_30d_percent == 33
    assert evolucao.current.retention_percent is None


def test_aluno_novo_nao_tem_evolucao(session: Session, ana: int) -> None:
    criar_missao_direta(session, ana)
    bia = criar_aluno(session, "Bia")
    criar_avaliada(session, bia, Veredito.PARCIAL, ONTEM)
    criar_cartao(session, bia, vence=ONTEM)

    assert ler_evolucao(session, ana, clock=_agora) is None


@pytest.mark.parametrize("sinal", ["cartao", "feedback-antigo", "missao"])
def test_um_unico_sinal_ja_e_historico(session: Session, ana: int, sinal: str) -> None:
    if sinal == "cartao":
        criar_cartao(session, ana, vence=ONTEM)
    elif sinal == "missao":
        criar_concluida(session, ana, SEXTA - timedelta(days=25))
    else:
        criar_avaliada(session, ana, Veredito.ATENDE, SEXTA - timedelta(days=60))

    assert ler_evolucao(session, ana, clock=_agora) is not None


def test_as_seis_missoes_mais_recentes_em_30_dias(session: Session, ana: int) -> None:
    for dias in range(8):
        criar_concluida(
            session,
            ana,
            SEXTA - timedelta(days=dias, hours=1),
            instructions=f"Missão {dias}",
        )

    missoes = _ler(session, ana).missions
    assert [missao.title for missao in missoes] == [f"Missão {d}" for d in range(6)]
    assert missoes[0] == MissaoRecente(
        title="Missão 0",
        type=MissionType.AVULSA,
        completed_on=date(2026, 12, 11),
        verdict=None,
    )


def test_a_missao_de_31_dias_fica_fora_e_o_dia_e_o_de_sao_paulo(
    session: Session, ana: int
) -> None:
    quase_meia_noite = datetime(2026, 12, 9, 23, 30, tzinfo=SEXTA.tzinfo)
    criar_avaliada(
        session, ana, Veredito.PARCIAL, quase_meia_noite, "Ler  o\n" + "longo " * 30
    )
    criar_concluida(session, ana, SEXTA - timedelta(days=31))

    (missao,) = _ler(session, ana).missions
    assert missao.completed_on == date(2026, 12, 9)
    assert missao.verdict is Veredito.PARCIAL
    assert missao.title.startswith("Ler o longo")
    assert len(missao.title) <= 80


def test_os_dois_feedbacks_mais_novos_primeiro(session: Session, ana: int) -> None:
    for dias, veredito in ((3, Veredito.PARCIAL), (2, Veredito.ATENDE)):
        criar_avaliada(
            session,
            ana,
            veredito,
            SEXTA - timedelta(days=dias),
            f"Missão {dias}",
            feedback=f"Texto {dias}",
        )
    criar_avaliada(
        session,
        ana,
        Veredito.NAO_ATENDE,
        ONTEM,
        "Missão 1",
        feedback="muito longo " * 100,
    )

    feedback = _ler(session, ana).feedback
    assert feedback[1:] == (FeedbackRecente("Missão 2", Veredito.ATENDE, "Texto 2"),)
    assert feedback[0].title == "Missão 1"
    assert len(feedback[0].text) <= 350
    assert feedback[0].text.endswith("…")


def test_avaliacao_sem_veredito_nao_vira_feedback(session: Session, ana: int) -> None:
    missao = criar_concluida(session, ana, ONTEM)
    session.add(
        MissionEvaluation(
            mission_id=missao.id,
            state=EstadoDaAvaliacao.AVALIANDO,
            attempt=1,
            model="openai/gpt-oss-20b",
            requested_at=ONTEM,
        )
    )
    session.flush()

    evolucao = _ler(session, ana)
    assert evolucao.feedback == ()
    assert evolucao.missions[0].verdict is None


# --- O que chega a Groq ------------------------------------------------------


def _perguntar(
    session: Session, tutoria: Tutoria, user_id: int, falso: ServidorGroqFalso
) -> str:
    """Prepara o turno de verdade e o manda ao falso; devolve o corpo recebido."""
    preparo = preparar_turno(
        session,
        user_id=user_id,
        client_message_id="evolucao",
        conteudo="O que devo estudar agora?",
        tutoria=tutoria,
        clock=_agora,
    )
    assert isinstance(preparo, ParaGerar)
    falso.roteiro = Roteiro(blocos=(Texto(("ok",)),))
    list(tutoria.provedor.responder(preparo.turno))
    return json.dumps(falso.recebidas[-1].corpo, ensure_ascii=False)


def test_o_feedback_vai_e_a_evidencia_o_cartao_e_o_email_nunca(
    session: Session, ana: int, tutoria: Tutoria, falso: ServidorGroqFalso
) -> None:
    missao = criar_avaliada(
        session, ana, Veredito.PARCIAL, ONTEM, feedback="MARCA-FEEDBACK"
    )
    session.add(
        MissionEvidence(
            mission_id=missao.id, text="MARCA-EVIDENCIA", submitted_at=ONTEM
        )
    )
    cartao = criar_cartao(session, ana, vence=ONTEM)
    cartao.question, cartao.answer = "MARCA-PERGUNTA", "MARCA-RESPOSTA"
    cartao.subject = "MARCA-TEMA"
    session.add(
        UserCredential(
            user_id=ana,
            canonical_email="marca-email@example.com",
            delivery_email="marca-email@example.com",
            password_hash=None,
            security_generation=1,
            created_at=ONTEM,
            updated_at=ONTEM,
        )
    )
    session.flush()

    corpo = _perguntar(session, tutoria, ana, falso)

    evolucao = falso.recebidas[-1].dados_do_contexto["evolution"]
    assert evolucao["feedback"][0]["text"] == "MARCA-FEEDBACK"
    assert evolucao["flashcards"] == {"due_now": 1}
    for marca in (
        "MARCA-EVIDENCIA",
        "MARCA-PERGUNTA",
        "MARCA-RESPOSTA",
        "MARCA-TEMA",
        "marca-email",
    ):
        assert marca not in corpo


def test_aluno_novo_conversa_sem_a_chave_evolution(
    session: Session, ana: int, tutoria: Tutoria, falso: ServidorGroqFalso
) -> None:
    _perguntar(session, tutoria, ana, falso)
    assert "evolution" not in falso.recebidas[-1].dados_do_contexto


def test_a_janela_do_dia_usa_o_relogio_do_turno(
    session: Session, ana: int, tutoria: Tutoria
) -> None:
    """Na virada da semana, um segundo relogio daria numeros de outra semana."""
    instantes = iter([SEGUNDA - timedelta(seconds=1), SEGUNDA + timedelta(hours=1)])
    criar_concluida(session, ana, SEGUNDA - timedelta(hours=1))

    preparo = preparar_turno(
        session,
        user_id=ana,
        client_message_id="virada",
        conteudo="Oi",
        tutoria=tutoria,
        clock=lambda: next(instantes),
    )

    assert isinstance(preparo, ParaGerar)
    contexto = dados_do_contexto(preparo.turno.contexto)
    assert contexto["evolution"]["weeks"]["current"]["missions_completed"] == 1


# --- Simulados no contexto da Kairya (Task 9) --------------------------------


def test_aluno_so_com_simulado_recebe_evolucao(session: Session, ana: int) -> None:
    simulado = criar_simulado(
        session,
        ana,
        estado=QuizState.COMPLETED,
        concluido_em=ONTEM,
        marcas=(
            QuizMark.CORRECT,
            QuizMark.PARTIAL,
            QuizMark.WRONG,
            QuizMark.WRONG,
            QuizMark.CORRECT,
        ),
    )
    simulado.subject_title = "Banco de dados"
    session.flush()

    evolucao = _ler(session, ana)

    assert evolucao.quizzes == (
        SimuladoRecente(
            subject="Banco de dados",
            completed_on=date(2026, 12, 10),
            correct=2,
            partial=1,
            wrong=2,
        ),
    )


def test_os_tres_simulados_mais_recentes_e_exclusoes(
    session: Session, ana: int
) -> None:
    bia = criar_aluno(session, "Bia")
    for dias in range(4):
        s = criar_simulado(
            session,
            ana,
            estado=QuizState.COMPLETED,
            concluido_em=SEXTA - timedelta(days=dias, hours=1),
        )
        s.subject_title = f"Matéria {dias}"
    noite = criar_simulado(
        session,
        ana,
        estado=QuizState.COMPLETED,
        concluido_em=datetime(2026, 12, 9, 23, 30, tzinfo=SEXTA.tzinfo),
    )
    noite.subject_title = "Redes " + "🔥" * 114
    antigo = criar_simulado(
        session,
        ana,
        estado=QuizState.COMPLETED,
        concluido_em=SEXTA - timedelta(days=31),
    )
    antigo.subject_title = "Antigo"
    criar_simulado(session, ana, estado=QuizState.GRADING, concluido_em=ONTEM)
    criar_simulado(session, ana, estado=QuizState.ABANDONED, concluido_em=ONTEM)
    outro = criar_simulado(session, bia, estado=QuizState.COMPLETED, concluido_em=ONTEM)
    outro.subject_title = "Alheio"
    session.flush()

    # Garante que `noite` (dia 09) e os dois mais novos (`dias=0` e `dias=1`)
    # formam os 3 mais recentes, testando o corte de emoji e o dia em SP.
    quizzes = _ler(session, ana).quizzes
    assert len(quizzes) == 3
    assert [q.subject for q in quizzes[:2]] == ["Matéria 0", "Matéria 1"]
    assert quizzes[2].completed_on == date(2026, 12, 9)
    assert quizzes[2].subject.startswith("Redes 🔥")
    assert quizzes[2].subject.endswith("…")
    assert len(quizzes[2].subject) <= 80


def test_contexto_leva_recent_quizzes_e_nunca_textos_do_simulado(
    session: Session, ana: int, tutoria: Tutoria, falso: ServidorGroqFalso
) -> None:
    simulado = criar_simulado(
        session,
        ana,
        estado=QuizState.COMPLETED,
        concluido_em=ONTEM,
        marcas=(
            QuizMark.CORRECT,
            QuizMark.CORRECT,
            QuizMark.PARTIAL,
            QuizMark.WRONG,
            QuizMark.WRONG,
        ),
    )
    primeiro = session.scalars(
        select(QuizItem)
        .where(QuizItem.attempt_id == simulado.id)
        .order_by(QuizItem.position)
        .limit(1)
    ).one()
    primeiro.question = "P-SECRETA-SIMULADO"
    primeiro.answer = "G-SECRETO-SIMULADO"
    primeiro.response = "R-SECRETA-SIMULADO"
    session.flush()

    corpo = _perguntar(session, tutoria, ana, falso)

    evolucao = falso.recebidas[-1].dados_do_contexto["evolution"]
    assert evolucao["recent_quizzes"] == [
        {
            "subject": "Banco de dados",
            "completed_on": "2026-12-10",
            "correct": 2,
            "partial": 1,
            "wrong": 2,
        }
    ]
    assert "quizzes_completed" not in evolucao["weeks"]["current"]
    for marca in ("P-SECRETA-SIMULADO", "G-SECRETO-SIMULADO", "R-SECRETA-SIMULADO"):
        assert marca not in corpo


def test_simulado_sem_itens_continua_em_recent_quizzes(
    session: Session, ana: int
) -> None:
    simulado = criar_simulado(
        session, ana, estado=QuizState.COMPLETED, concluido_em=ONTEM
    )
    session.execute(delete(QuizItem).where(QuizItem.attempt_id == simulado.id))
    session.flush()

    assert len(_ler(session, ana).quizzes) == 1
