"""Opcoes, sorteio e criacao do simulado."""

from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, func, select, update
from sqlalchemy.orm import Session

from integration.conta_completa import conta_gravada
from integration.dados_de_estudo import (
    SEXTA,
    criar_aluno,
    criar_materia_com_cartoes,
    criar_simulado,
)
from integration.palco_da_exclusao import Operacao, Palco, comeca_com
from integration.quiz_http import agir, criar, ler, recusa
from integration.quiz_http import client as client
from integration.quiz_http import relogio as relogio
from integration.test_missions_listagem_consultas import contando_consultas
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.modules.flashcards.models import Flashcard, FlashcardDeck
from kairyaquest.modules.quizzes.domain import QuizState
from kairyaquest.modules.quizzes.errors import QuizAlreadyOpenError
from kairyaquest.modules.quizzes.models import QuizAttempt, QuizItem
from kairyaquest.modules.quizzes.schemas import QuizCreate
from kairyaquest.modules.quizzes.service import create_quiz, read_options
from kairyaquest.modules.subjects.models import Subject, SubjectLink

OPERACAO = UUID(int=7)


def _materia(session: Session, cartoes: int, titulo: str = "Banco de dados") -> int:
    return criar_materia_com_cartoes(
        session, USUARIO_UNICO, cartoes=cartoes, titulo=titulo
    ).id


def _baralho(session: Session, materia: int) -> int:
    baralho = session.scalars(
        select(SubjectLink.deck_id).where(SubjectLink.subject_id == materia)
    ).one()
    assert baralho is not None
    return baralho


def _sorteados(session: Session, quiz_id: int) -> set[int]:
    return set(
        session.scalars(select(QuizItem.card_id).where(QuizItem.attempt_id == quiz_id))
    )


def _opcoes(client: TestClient) -> dict[str, Any]:
    resposta = client.get("/api/quizzes/options")
    assert resposta.status_code == 200, resposta.text
    assert resposta.headers.get_list("cache-control") == ["private, no-store"]
    corpo: dict[str, Any] = resposta.json()
    return corpo


# --- Criar ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("cartoes", "pedido", "real"),
    [(5, 10, 5), (10, 10, 10), (14, 20, 14), (40, 30, 30)],
)
def test_tamanho_real(
    client: TestClient, session: Session, cartoes: int, pedido: int, real: int
) -> None:
    resposta = criar(client, _materia(session, cartoes), question_count=pedido)
    assert resposta.status_code == 201, resposta.text
    corpo = resposta.json()
    assert (corpo["state"], corpo["question_count"]) == ("answering", real)
    assert [i["position"] for i in corpo["items"]] == list(range(1, real + 1))
    assert len({i["question"] for i in corpo["items"]}) == real
    assert all(set(i) == {"position", "question", "response"} for i in corpo["items"])


def test_item_copia_a_pergunta_e_o_gabarito_do_proprio_cartao(
    client: TestClient, session: Session
) -> None:
    quiz = criar(client, _materia(session, 12)).json()["id"]
    pares = session.execute(
        select(QuizItem.question, QuizItem.answer, Flashcard.question, Flashcard.answer)
        .join(Flashcard, Flashcard.id == QuizItem.card_id)
        .where(QuizItem.attempt_id == quiz)
    ).all()
    assert len(pares) == 10
    assert all((p, g) == (cp, cg) for p, g, cp, cg in pares)


def test_quatro_cartoes_nao_bastam(client: TestClient, session: Session) -> None:
    resposta = criar(client, _materia(session, 4))
    assert recusa(resposta) == (422, "quiz_not_enough_cards")
    assert resposta.json()["available"] == 4


@pytest.mark.parametrize(("cartoes", "minutos"), [(12, 10), (7, 7)])
def test_com_tempo_o_fim_vem_do_servidor(
    client: TestClient,
    session: Session,
    relogio: list[datetime],
    cartoes: int,
    minutos: int,
) -> None:
    corpo = criar(client, _materia(session, cartoes), timed=True).json()
    inicio, fim, agora = (
        datetime.fromisoformat(corpo[c])
        for c in ("started_at", "deadline_at", "server_now")
    )
    assert inicio == agora == relogio[0]
    assert fim == relogio[0] + timedelta(minutes=minutos)


def test_sem_tempo_nao_ha_fim(client: TestClient, session: Session) -> None:
    assert criar(client, _materia(session, 5)).json()["deadline_at"] is None


# --- Repetir o pedido ------------------------------------------------------------


def test_reenvio_devolve_o_mesmo_simulado(
    client: TestClient, session: Session, relogio: list[datetime]
) -> None:
    materia = _materia(session, 12)
    primeiro = criar(client, materia, operation_id=OPERACAO)
    # O reenvio vale mesmo que a materia ja nao permita outro simulado.
    session.execute(update(Flashcard).values(archived_at=SEXTA))
    session.execute(
        update(Subject).where(Subject.id == materia).values(archived_at=SEXTA)
    )
    relogio[0] += timedelta(minutes=1)
    segundo = criar(client, materia, operation_id=OPERACAO)
    assert segundo.status_code == 201
    sem_hora = {"server_now": None}
    assert segundo.json() | sem_hora == primeiro.json() | sem_hora


@pytest.mark.parametrize("troca", [{"question_count": 20}, {"timed": True}], ids=str)
def test_mesma_chave_com_outro_pedido_e_recusada(
    client: TestClient, session: Session, troca: dict[str, Any]
) -> None:
    materia = _materia(session, 12)
    criar(client, materia, operation_id=OPERACAO)
    resposta = criar(client, materia, operation_id=OPERACAO, **troca)
    assert recusa(resposta) == (409, "quiz_operation_reused")


def test_mesma_chave_com_outra_materia_e_recusada(
    client: TestClient, session: Session
) -> None:
    criar(client, _materia(session, 5), operation_id=OPERACAO)
    resposta = criar(client, _materia(session, 5, "Redes"), operation_id=OPERACAO)
    assert recusa(resposta) == (409, "quiz_operation_reused")


def test_outra_chave_com_simulado_aberto_e_recusada(
    client: TestClient, session: Session
) -> None:
    materia = _materia(session, 12)
    criar(client, materia)
    assert recusa(criar(client, materia)) == (409, "quiz_already_open")
    assert session.scalar(select(func.count()).select_from(QuizAttempt)) == 1


def test_chave_de_um_simulado_descartado_nao_o_traz_de_volta(
    client: TestClient, session: Session
) -> None:
    materia = _materia(session, 5)
    simulado = criar(client, materia, operation_id=OPERACAO).json()["id"]
    assert agir(client, simulado, "discard").status_code == 200
    resposta = criar(client, materia, operation_id=OPERACAO)
    assert recusa(resposta) == (404, "quiz_not_found")


# --- O que entra no sorteio --------------------------------------------------------


def test_ficam_de_fora_arquivados_sem_vinculo_e_alheios(
    client: TestClient, session: Session
) -> None:
    materia = _materia(session, 7)
    ativo = _baralho(session, materia)
    arquivado = _baralho(session, _materia(session, 6, "Arquivado"))
    _materia(session, 6, "De outra materia")
    criar_materia_com_cartoes(session, criar_aluno(session, "Bia"), cartoes=6)
    session.add(
        SubjectLink(user_id=USUARIO_UNICO, subject_id=materia, deck_id=arquivado)
    )
    session.execute(
        update(FlashcardDeck)
        .where(FlashcardDeck.id == arquivado)
        .values(archived_at=SEXTA)
    )
    cartoes = list(
        session.scalars(select(Flashcard.id).where(Flashcard.deck_id == ativo))
    )
    session.execute(
        update(Flashcard).where(Flashcard.id == cartoes[0]).values(archived_at=SEXTA)
    )
    session.flush()

    opcao = next(s for s in _opcoes(client)["subjects"] if s["id"] == materia)
    assert opcao["available_cards"] == 6
    quiz = criar(client, materia).json()["id"]
    assert _sorteados(session, quiz) == set(cartoes[1:])


def test_baralho_em_duas_materias_conta_nas_duas_e_dois_baralhos_somam(
    client: TestClient, session: Session
) -> None:
    primeira = _materia(session, 5, "Primeira")
    segunda = _materia(session, 4, "Segunda")
    session.add(
        SubjectLink(
            user_id=USUARIO_UNICO,
            subject_id=segunda,
            deck_id=_baralho(session, primeira),
        )
    )
    session.flush()
    contagens = {s["id"]: s["available_cards"] for s in _opcoes(client)["subjects"]}
    assert contagens == {primeira: 5, segunda: 9}
    assert criar(client, segunda).json()["question_count"] == 9


def test_todo_cartao_pode_sair_e_a_ordem_muda(
    client: TestClient, session: Session
) -> None:
    """Chance de falhar por azar: menos de 1 em 10 bilhoes por pergunta."""
    materia = _materia(session, 20)
    sorteados: set[int] = set()
    ordens = set()
    for _ in range(40):
        corpo = criar(client, materia).json()
        sorteados |= _sorteados(session, corpo["id"])
        ordens.add(tuple(i["question"] for i in corpo["items"]))
        agir(client, corpo["id"], "discard")
    assert len(sorteados) == 20
    assert len(ordens) > 1


def test_materia_alheia_inexistente_e_arquivada_sao_o_mesmo_404(
    client: TestClient, session: Session
) -> None:
    arquivada = _materia(session, 5)
    session.execute(
        update(Subject).where(Subject.id == arquivada).values(archived_at=SEXTA)
    )
    alheia = criar_materia_com_cartoes(
        session, criar_aluno(session, "Bia"), cartoes=5
    ).id
    corpos = [criar(client, m) for m in (alheia, 2**31 - 1, arquivada)]
    assert {recusa(c) for c in corpos} == {(404, "quiz_not_found")}
    assert len({c.text for c in corpos}) == 1


# --- Opcoes --------------------------------------------------------------------------


def test_opcoes_sem_nada(client: TestClient) -> None:
    assert _opcoes(client) == {"subjects": [], "open": None, "latest": None}


def test_opcoes_mostram_materias_ativas_com_e_sem_baralho(
    client: TestClient, session: Session
) -> None:
    com_cartoes = _materia(session, 6, "Banco")
    vazia = _materia(session, 0, "Calculo")
    sem_baralho = Subject(user_id=USUARIO_UNICO, title="Algebra")
    so_arquivado = _materia(session, 3, "Dados")
    session.execute(
        update(FlashcardDeck)
        .where(FlashcardDeck.id == _baralho(session, so_arquivado))
        .values(archived_at=SEXTA)
    )
    session.add_all(
        [
            sem_baralho,
            Subject(user_id=USUARIO_UNICO, title="Arquivada", archived_at=SEXTA),
            Subject(user_id=criar_aluno(session, "Bia"), title="Alheia"),
        ]
    )
    session.flush()
    assert [tuple(s.values()) for s in _opcoes(client)["subjects"]] == [
        (sem_baralho.id, "Algebra", 0, False),
        (com_cartoes, "Banco", 6, True),
        (vazia, "Calculo", 0, True),
        (so_arquivado, "Dados", 0, False),
    ]


def test_opcoes_mostram_o_aberto_no_estado_de_agora(
    client: TestClient, session: Session, relogio: list[datetime]
) -> None:
    corpo = criar(client, _materia(session, 5), timed=True).json()
    esperado = {
        "id": corpo["id"],
        "subject_title": "Banco de dados",
        "state": "answering",
        "question_count": 5,
        "deadline_at": corpo["deadline_at"],
    }
    assert _opcoes(client)["open"] == esperado
    relogio[0] += timedelta(minutes=6)
    assert _opcoes(client)["open"] == esperado | {"state": "grading"}


def test_opcoes_mostram_o_ultimo_concluido_que_ainda_tem_textos(
    client: TestClient, session: Session
) -> None:
    antigo = criar_simulado(
        session,
        USUARIO_UNICO,
        estado=QuizState.COMPLETED,
        concluido_em=SEXTA - timedelta(days=2),
    )
    recente = criar_simulado(session, USUARIO_UNICO, estado=QuizState.COMPLETED)
    criar_simulado(session, USUARIO_UNICO, estado=QuizState.ABANDONED)
    criar_simulado(session, criar_aluno(session, "Bia"), estado=QuizState.COMPLETED)
    ultimo = _opcoes(client)["latest"]
    assert ultimo == {
        "id": recente.id,
        "subject_title": "Banco de dados",
        "completed_at": "2026-12-11T13:30:00Z",
        "counts": {"correct": 5, "partial": 0, "wrong": 0},
    }
    session.execute(delete(QuizItem).where(QuizItem.attempt_id == recente.id))
    assert _opcoes(client)["latest"]["id"] == antigo.id


def test_opcoes_custam_o_mesmo_com_uma_e_com_vinte_materias(session: Session) -> None:
    def consultas() -> int:
        with contando_consultas(session.connection()) as feitas:
            read_options(session, user_id=USUARIO_UNICO, clock=lambda: SEXTA)
        return len(feitas)

    _materia(session, 1)
    com_uma = consultas()
    for n in range(19):
        _materia(session, 1, f"Materia {n}")
    assert consultas() == com_uma == 3


# --- Ler ---------------------------------------------------------------------------


def test_concluido_le_marcas_contagens_e_fica_sem_itens_depois_da_limpeza(
    client: TestClient, session: Session
) -> None:
    simulado = criar_simulado(session, USUARIO_UNICO, estado=QuizState.COMPLETED).id
    corpo = ler(client, simulado)
    assert (corpo["state"], corpo["requeued_at"]) == ("completed", None)
    assert corpo["counts"] == {"correct": 5, "partial": 0, "wrong": 0}
    assert {i["mark"] for i in corpo["items"]} == {"correct"}
    session.execute(delete(QuizItem).where(QuizItem.attempt_id == simulado))
    assert ler(client, simulado) == corpo | {"items": []}


# --- Ao mesmo tempo ------------------------------------------------------------------


@pytest.fixture
def aluno_e_materia(banco_migrado: Engine) -> Iterator[tuple[int, int]]:
    with conta_gravada(
        banco_migrado, email="ana@example.org", agora=SEXTA, completa=False
    ) as ana:
        with Session(banco_migrado) as s:
            materia = criar_materia_com_cartoes(s, ana.id, cartoes=12).id
            s.commit()
        yield ana.id, materia


def _pedir(aluno: int, materia: int, operacao: UUID) -> Operacao:
    dados = QuizCreate(
        operation_id=operacao, subject_id=materia, question_count=10, timed=False
    )
    return lambda s: create_quiz(s, user_id=aluno, data=dados, clock=lambda: SEXTA).id


@pytest.mark.parametrize("mesma_chave", [True, False])
def test_dois_pedidos_ao_mesmo_tempo_criam_um_simulado(
    banco_migrado: Engine, aluno_e_materia: tuple[int, int], mesma_chave: bool
) -> None:
    primeira = uuid4()
    segunda = primeira if mesma_chave else uuid4()
    with Palco(banco_migrado) as palco:
        # Para com o simulado inserido e ainda sem os itens.
        uma = palco.entrar(
            _pedir(*aluno_e_materia, primeira),
            parar_em=comeca_com("INSERT INTO quiz_items"),
        )
        outra = palco.entrar(_pedir(*aluno_e_materia, segunda))
        palco.esperar_bloqueio(outra, uma.pid)
        uma.seguir.set()
        criado = uma.resultado()
        if mesma_chave:
            assert outra.resultado() == criado
        else:
            with pytest.raises(QuizAlreadyOpenError):
                outra.resultado()
    with Session(banco_migrado) as s:
        itens = select(func.count()).select_from(QuizItem)
        assert s.scalar(itens.where(QuizItem.user_id == aluno_e_materia[0])) == 10
