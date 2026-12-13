"""Os prazos do simulado: textos, simulado parado e simulado descartado."""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import Engine, func, select, text
from sqlalchemy.orm import Session, sessionmaker

from integration.conta_completa import conta_gravada
from integration.dados_de_estudo import criar_simulado
from integration.palco_da_exclusao import antes_de
from kairyaquest.modules.privacy.cleanup import (
    abandon_stale_quizzes,
    purge_abandoned_quizzes,
    purge_quiz_texts,
)
from kairyaquest.modules.quizzes.domain import QuizMark, QuizState
from kairyaquest.modules.quizzes.models import QuizAttempt, QuizItem
from kairyaquest.modules.quizzes.schemas import QuizCreate
from kairyaquest.modules.quizzes.service import create_quiz

Fabrica = sessionmaker[Session]
Limpeza = Callable[..., int]

# Bem no passado: nada que outro teste deixe no banco esta vencido nesta data.
AGORA = datetime(2001, 12, 11, 12, tzinfo=UTC)
SEGUNDO = timedelta(seconds=1)
SEMANA, MES = timedelta(days=7), timedelta(days=30)
MUITO_TEMPO = timedelta(days=4000)
MARCAS = (
    *(QuizMark.CORRECT,) * 6,
    *(QuizMark.PARTIAL,) * 2,
    *(QuizMark.WRONG,) * 2,
)


@pytest.fixture
def aluno(banco_migrado: Engine) -> Iterator[int]:
    with conta_gravada(
        banco_migrado, email="ana@example.org", agora=AGORA, completa=False
    ) as conta:
        yield conta.id


@pytest.fixture
def outro_aluno(banco_migrado: Engine) -> Iterator[int]:
    with conta_gravada(
        banco_migrado, email="bia@example.org", agora=AGORA, completa=False
    ) as conta:
        yield conta.id


def _concluido_ha(fabrica: Fabrica, aluno: int, idade: timedelta) -> int:
    with fabrica() as s:
        simulado = criar_simulado(
            s,
            aluno,
            estado=QuizState.COMPLETED,
            concluido_em=AGORA - idade,
            marcas=MARCAS,
        ).id
        s.commit()
        return simulado


def _aberto_ha(
    fabrica: Fabrica,
    aluno: int,
    idade: timedelta,
    estado: QuizState = QuizState.ANSWERING,
) -> int:
    with fabrica() as s:
        simulado = criar_simulado(s, aluno, estado=estado, concluido_em=AGORA - idade)
        simulado.started_at = AGORA - idade
        s.commit()
        return simulado.id


def _abandonado_ha(fabrica: Fabrica, aluno: int, idade: timedelta) -> int:
    with fabrica() as s:
        simulado = criar_simulado(
            s, aluno, estado=QuizState.ABANDONED, concluido_em=AGORA - idade
        ).id
        s.commit()
        return simulado


def _limpar(fabrica: Fabrica, limpeza: Limpeza, batch_size: int = 1000) -> int:
    return limpeza(fabrica, clock=lambda: AGORA, batch_size=batch_size)


def _itens(fabrica: Fabrica, simulado: int) -> int:
    with fabrica() as s:
        return (
            s.scalar(
                select(func.count())
                .select_from(QuizItem)
                .where(QuizItem.attempt_id == simulado)
            )
            or 0
        )


def _simulado(fabrica: Fabrica, simulado: int) -> QuizAttempt | None:
    with fabrica() as s:
        return s.get(QuizAttempt, simulado)


# --- Textos ----------------------------------------------------------------------


@pytest.mark.parametrize(("idade", "itens"), [(MES, 10), (MES + SEGUNDO, 0)])
def test_textos_somem_depois_de_30_dias_e_as_contagens_ficam(
    fabrica: Fabrica, aluno: int, idade: timedelta, itens: int
) -> None:
    simulado = _concluido_ha(fabrica, aluno, idade)
    assert _limpar(fabrica, purge_quiz_texts) == 10 - itens
    assert _itens(fabrica, simulado) == itens
    gravado = _simulado(fabrica, simulado)
    assert gravado is not None
    assert (gravado.correct_count, gravado.partial_count, gravado.wrong_count) == (
        6,
        2,
        2,
    )


def test_textos_somem_em_lotes(fabrica: Fabrica, aluno: int) -> None:
    simulado = _concluido_ha(fabrica, aluno, MES + SEGUNDO)
    assert _limpar(fabrica, purge_quiz_texts, batch_size=3) == 10
    assert _itens(fabrica, simulado) == 0


# --- Parado ----------------------------------------------------------------------


@pytest.mark.parametrize("estado", [QuizState.ANSWERING, QuizState.GRADING])
def test_parado_ha_mais_de_7_dias_e_descartado_e_libera_outro(
    fabrica: Fabrica, aluno: int, estado: QuizState
) -> None:
    simulado = _aberto_ha(fabrica, aluno, SEMANA + SEGUNDO, estado)
    assert _limpar(fabrica, abandon_stale_quizzes) == 1
    gravado = _simulado(fabrica, simulado)
    assert gravado is not None
    assert (gravado.state, gravado.abandoned_at) == (QuizState.ABANDONED, AGORA)
    assert _itens(fabrica, simulado) == 0
    assert _limpar(fabrica, abandon_stale_quizzes) == 0
    with fabrica() as s:
        novo = create_quiz(
            s,
            user_id=aluno,
            data=QuizCreate(
                operation_id=uuid4(),
                subject_id=gravado.subject_id,
                question_count=10,
                timed=False,
            ),
            clock=lambda: AGORA,
        )
        assert novo.id != simulado


def test_com_7_dias_exatos_ainda_esta_aberto(fabrica: Fabrica, aluno: int) -> None:
    simulado = _aberto_ha(fabrica, aluno, SEMANA)
    assert _limpar(fabrica, abandon_stale_quizzes) == 0
    assert _itens(fabrica, simulado) == 5


def test_lote_menor_que_o_total_descarta_todos(
    fabrica: Fabrica, aluno: int, outro_aluno: int
) -> None:
    for dono in (aluno, outro_aluno):
        _aberto_ha(fabrica, dono, SEMANA + SEGUNDO)
    assert _limpar(fabrica, abandon_stale_quizzes, batch_size=1) == 2


def test_falha_ao_apagar_os_textos_desfaz_o_descarte(
    fabrica: Fabrica, aluno: int
) -> None:
    """Os dois comandos valem juntos: um descartado nunca guarda textos."""
    simulado = _aberto_ha(fabrica, aluno, SEMANA + SEGUNDO)

    def falhar() -> None:
        raise RuntimeError("banco caiu")

    def falhando() -> Session:
        sessao = fabrica()
        antes_de(sessao, lambda sql: "DELETE FROM quiz_items" in sql, falhar)
        return sessao

    with pytest.raises(RuntimeError, match="banco caiu"):
        abandon_stale_quizzes(falhando, clock=lambda: AGORA)
    gravado = _simulado(fabrica, simulado)
    assert gravado is not None
    assert (gravado.state, _itens(fabrica, simulado)) == (QuizState.ANSWERING, 5)


# --- Descartado --------------------------------------------------------------------


@pytest.mark.parametrize(("idade", "some"), [(MES, False), (MES + SEGUNDO, True)])
def test_descartado_some_depois_de_30_dias(
    fabrica: Fabrica, aluno: int, idade: timedelta, some: bool
) -> None:
    simulado = _abandonado_ha(fabrica, aluno, idade)
    assert _limpar(fabrica, purge_abandoned_quizzes) == int(some)
    assert (_simulado(fabrica, simulado) is None) is some


def test_lote_menor_que_o_total_apaga_todos(fabrica: Fabrica, aluno: int) -> None:
    for _ in range(3):
        _abandonado_ha(fabrica, aluno, MES + SEGUNDO)
    assert _limpar(fabrica, purge_abandoned_quizzes, batch_size=2) == 3


# --- Todas -------------------------------------------------------------------------


def test_concluido_nunca_some(fabrica: Fabrica, aluno: int) -> None:
    simulado = _concluido_ha(fabrica, aluno, MUITO_TEMPO)
    for limpeza in (purge_quiz_texts, abandon_stale_quizzes, purge_abandoned_quizzes):
        _limpar(fabrica, limpeza)
    gravado = _simulado(fabrica, simulado)
    assert gravado is not None
    assert gravado.state is QuizState.COMPLETED


@pytest.mark.parametrize(
    ("limpeza", "montar", "tabela", "apagadas"),
    [
        (purge_quiz_texts, _concluido_ha, "quiz_items", 10),
        (abandon_stale_quizzes, _aberto_ha, "quiz_attempts", 1),
        (purge_abandoned_quizzes, _abandonado_ha, "quiz_attempts", 1),
    ],
    ids=["textos", "parado", "descartado"],
)
def test_linha_presa_por_outra_conexao_e_pulada_sem_esperar(
    fabrica: Fabrica,
    banco_migrado: Engine,
    aluno: int,
    limpeza: Limpeza,
    montar: Callable[[Fabrica, int, timedelta], int],
    tabela: str,
    apagadas: int,
) -> None:
    montar(fabrica, aluno, MES + SEGUNDO)

    def com_prazo() -> Session:
        sessao = fabrica()
        sessao.execute(text("SET LOCAL lock_timeout = '200ms'"))
        return sessao

    with banco_migrado.connect() as dona:
        dona.execute(
            text(f"SELECT id FROM {tabela} WHERE user_id = :u FOR UPDATE"),
            {"u": aluno},
        )
        assert limpeza(com_prazo, clock=lambda: AGORA) == 0
        dona.rollback()
    assert limpeza(com_prazo, clock=lambda: AGORA) == apagadas
