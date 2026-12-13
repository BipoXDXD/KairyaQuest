"""Responder, entregar, marcar e descartar."""

from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from integration.dados_de_estudo import (
    SEXTA,
    criar_aluno,
    criar_materia_com_cartoes,
    criar_simulado,
)
from integration.quiz_http import agir, criar, ler, marcar, recusa, responder
from integration.quiz_http import client as client
from integration.quiz_http import relogio as relogio
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.modules.flashcards.models import Flashcard
from kairyaquest.modules.quizzes.domain import QuizState
from kairyaquest.modules.quizzes.models import QuizAttempt, QuizItem

SECRETO = "GABARITO-SECRETO"


@pytest.fixture
def materia(session: Session) -> int:
    """Dez cartoes, todos com o gabarito que nao pode vazar."""
    criada = criar_materia_com_cartoes(session, USUARIO_UNICO, cartoes=10).id
    session.execute(
        update(Flashcard)
        .where(Flashcard.user_id == USUARIO_UNICO)
        .values(answer=SECRETO)
    )
    return criada


@pytest.fixture
def simulado(client: TestClient, materia: int) -> int:
    return int(criar(client, materia).json()["id"])


@pytest.fixture
def com_tempo(client: TestClient, materia: int) -> int:
    """Termina em `SEXTA` + 10 minutos."""
    return int(criar(client, materia, timed=True).json()["id"])


@pytest.fixture
def em_correcao(client: TestClient, simulado: int) -> int:
    assert agir(client, simulado, "close").status_code == 200
    return simulado


def _gravado(session: Session, quiz_id: int) -> tuple[Any, ...]:
    return tuple(
        session.execute(
            select(
                QuizAttempt.state,
                QuizAttempt.answers_closed_at,
                QuizAttempt.abandoned_at,
            ).where(QuizAttempt.id == quiz_id)
        ).one()
    )


def _sem_hora(corpo: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in corpo.items() if k != "server_now"}


# --- Gabarito ----------------------------------------------------------------


def test_gabarito_so_depois_de_entregar(client: TestClient, simulado: int) -> None:
    antes = client.get(f"/api/quizzes/{simulado}").text
    assert SECRETO not in antes
    assert "card_id" not in antes
    assert SECRETO in agir(client, simulado, "close").text


def test_nada_em_resposta_devolve_o_gabarito(client: TestClient, simulado: int) -> None:
    recusas = [
        marcar(client, simulado, {1: "correct"}),
        agir(client, simulado, "requeue"),
    ]
    assert [r.status_code for r in recusas] == [409, 409]
    tudo = [
        *recusas,
        responder(client, simulado, 1, "x"),
        agir(client, simulado, "discard"),
    ]
    assert not [r.text for r in tudo if SECRETO in r.text or "card_id" in r.text]


# --- Responder -----------------------------------------------------------------


def test_resposta_salva_e_a_ultima_e_volta_na_leitura(
    client: TestClient, simulado: int
) -> None:
    responder(client, simulado, 3, "rascunho")
    resposta = responder(client, simulado, 3, "  final\n")
    assert resposta.status_code == 200
    assert resposta.json() == {"position": 3, "saved_at": "2026-12-11T13:30:00Z"}
    itens = ler(client, simulado)["items"]
    assert [i["response"] for i in itens] == [None, None, "  final\n", *[None] * 7]


@pytest.mark.parametrize("vazia", ["", "  \n", None])
def test_resposta_vazia_apaga_a_anterior(
    client: TestClient, simulado: int, vazia: str | None
) -> None:
    responder(client, simulado, 1, "algo")
    assert responder(client, simulado, 1, vazia).status_code == 200
    assert ler(client, simulado)["items"][0]["response"] is None


def test_resposta_no_limite_passa_e_acima_dele_nao(
    client: TestClient, simulado: int
) -> None:
    assert responder(client, simulado, 1, "é" * 2000).status_code == 200
    assert responder(client, simulado, 1, "é" * 2001).status_code == 422
    assert responder(client, simulado, 1, "a\x00b").status_code == 422
    assert ler(client, simulado)["items"][0]["response"] == "é" * 2000


def test_posicao_que_o_simulado_nao_tem(client: TestClient, simulado: int) -> None:
    resposta = responder(client, simulado, 11, "x")
    assert recusa(resposta) == (422, "quiz_position_not_found")


@pytest.mark.parametrize(("atraso", "status"), [(9, 200), (10, 409)])
def test_tolerancia_de_rede(
    client: TestClient,
    com_tempo: int,
    relogio: list[datetime],
    atraso: int,
    status: int,
) -> None:
    relogio[0] = SEXTA + timedelta(minutes=10, seconds=atraso)
    assert responder(client, com_tempo, 1, "fim").status_code == status


def test_o_fim_do_tempo_mostra_a_correcao_com_o_que_foi_salvo_sem_gravar(
    client: TestClient, session: Session, com_tempo: int, relogio: list[datetime]
) -> None:
    responder(client, com_tempo, 2, "a tempo")
    relogio[0] = SEXTA + timedelta(hours=3)
    corpo = ler(client, com_tempo)
    assert corpo["state"] == "grading"
    assert corpo["items"][1] == {
        "position": 2,
        "question": corpo["items"][1]["question"],
        "response": "a tempo",
        "answer": SECRETO,
        "mark": None,
    }
    assert _gravado(session, com_tempo) == (QuizState.ANSWERING, None, None)
    assert marcar(client, com_tempo, {1: "correct"}).status_code == 200
    prazo = SEXTA + timedelta(minutes=10)
    assert _gravado(session, com_tempo) == (QuizState.GRADING, prazo, None)


# --- Entregar ------------------------------------------------------------------


def test_entregar_duas_vezes_devolve_o_mesmo(
    client: TestClient, session: Session, simulado: int, relogio: list[datetime]
) -> None:
    responder(client, simulado, 1, "feita")
    primeira = agir(client, simulado, "close")
    entregue = _gravado(session, simulado)
    relogio[0] += timedelta(minutes=5)
    segunda = agir(client, simulado, "close")
    assert segunda.status_code == 200
    assert _sem_hora(segunda.json()) == _sem_hora(primeira.json())
    assert primeira.json()["state"] == "grading"
    assert _gravado(session, simulado) == entregue == (QuizState.GRADING, SEXTA, None)
    assert recusa(responder(client, simulado, 1, "tarde")) == (
        409,
        "quiz_not_answering",
    )


def test_entrega_dentro_da_tolerancia_vale_pelo_prazo(
    client: TestClient, session: Session, com_tempo: int, relogio: list[datetime]
) -> None:
    prazo = SEXTA + timedelta(minutes=10)
    relogio[0] = prazo + timedelta(seconds=5)
    assert agir(client, com_tempo, "close").status_code == 200
    assert _gravado(session, com_tempo) == (QuizState.GRADING, prazo, None)


def test_editar_ou_arquivar_o_cartao_nao_muda_o_simulado(
    client: TestClient, session: Session, simulado: int
) -> None:
    perguntas = [i["question"] for i in ler(client, simulado)["items"]]
    session.execute(
        update(Flashcard).values(question="Outra", answer="Outro", archived_at=SEXTA)
    )
    itens = agir(client, simulado, "close").json()["items"]
    assert [i["question"] for i in itens] == perguntas
    assert {i["answer"] for i in itens} == {SECRETO}


# --- Marcar --------------------------------------------------------------------


def test_marca_pode_mudar(client: TestClient, em_correcao: int) -> None:
    marcar(client, em_correcao, {1: "wrong", 2: "partial"})
    resposta = marcar(client, em_correcao, {1: "correct"})
    assert resposta.status_code == 200
    marcas = [i["mark"] for i in resposta.json()["items"]]
    assert marcas == ["correct", "partial", *[None] * 8]


def test_marcar_e_tudo_ou_nada(client: TestClient, em_correcao: int) -> None:
    resposta = marcar(client, em_correcao, {1: "correct", 11: "correct"})
    assert recusa(resposta) == (422, "quiz_position_not_found")
    assert {i["mark"] for i in ler(client, em_correcao)["items"]} == {None}


def test_marcar_antes_de_entregar_e_recusado(client: TestClient, simulado: int) -> None:
    assert recusa(marcar(client, simulado, {1: "correct"})) == (409, "quiz_not_grading")


# --- Depois de concluido -----------------------------------------------------------


def test_a_aba_que_ficou_para_tras_recebe_conflito(
    client: TestClient, session: Session
) -> None:
    concluido = criar_simulado(session, USUARIO_UNICO, estado=QuizState.COMPLETED).id
    antes = ler(client, concluido)
    assert [
        recusa(r)
        for r in (
            responder(client, concluido, 1, "x"),
            marcar(client, concluido, {1: "wrong"}),
            agir(client, concluido, "close"),
            agir(client, concluido, "discard"),
        )
    ] == [
        (409, "quiz_not_answering"),
        (409, "quiz_not_grading"),
        (409, "quiz_already_completed"),
        (409, "quiz_already_completed"),
    ]
    assert ler(client, concluido) == antes


# --- Descartar -------------------------------------------------------------------


@pytest.mark.parametrize("entregue", [False, True])
def test_descartar_apaga_os_textos_e_libera_outro(
    client: TestClient, session: Session, materia: int, simulado: int, entregue: bool
) -> None:
    if entregue:
        agir(client, simulado, "close")
    for _ in range(2):
        resposta = agir(client, simulado, "discard")
        assert resposta.status_code == 200
        assert resposta.json() == {"id": simulado, "state": "abandoned"}
    assert _gravado(session, simulado) == (
        QuizState.ABANDONED,
        SEXTA if entregue else None,
        SEXTA,
    )
    assert session.scalar(select(func.count()).select_from(QuizItem)) == 0
    assert client.get(f"/api/quizzes/{simulado}").status_code == 404
    assert criar(client, materia).status_code == 201


# --- Quem pode -------------------------------------------------------------------

PEDIDOS: dict[str, Callable[[TestClient, int], Response]] = {
    "ler": lambda c, q: c.get(f"/api/quizzes/{q}"),
    "responder": lambda c, q: responder(c, q, 1, "x"),
    "marcar": lambda c, q: marcar(c, q, {1: "correct"}),
    "entregar": lambda c, q: agir(c, q, "close"),
    "descartar": lambda c, q: agir(c, q, "discard"),
    "trazer": lambda c, q: agir(c, q, "requeue"),
}


@pytest.mark.parametrize("pedido", list(PEDIDOS))
def test_alheio_e_inexistente_sao_o_mesmo_404(
    client: TestClient, session: Session, pedido: str
) -> None:
    bia = criar_aluno(session, "Bia")
    alheios = [
        criar_simulado(session, bia, estado=estado).id
        for estado in (QuizState.GRADING, QuizState.ABANDONED)
    ]
    respostas = [PEDIDOS[pedido](client, q) for q in (*alheios, 2**31 - 1)]
    assert {recusa(r) for r in respostas} == {(404, "quiz_not_found")}
    assert len({r.text for r in respostas}) == 1
