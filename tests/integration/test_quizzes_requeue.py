"""Trazer os cartoes errados para a revisao de hoje."""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, func, select, update
from sqlalchemy.orm import Session

from integration.conta_completa import conta_gravada
from integration.dados_de_estudo import SEXTA, criar_simulado
from integration.palco_da_exclusao import Operacao, Palco, comeca_com
from integration.quiz_http import agir, ler, recusa
from integration.quiz_http import client as client
from integration.quiz_http import relogio as relogio
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.modules.flashcards.models import (
    Flashcard,
    FlashcardDeck,
    FlashcardReview,
)
from kairyaquest.modules.flashcards.schemas import ReviewEvent
from kairyaquest.modules.flashcards.sync import sync_reviews
from kairyaquest.modules.quizzes.domain import QuizMark, QuizState
from kairyaquest.modules.quizzes.models import QuizAttempt, QuizItem
from kairyaquest.modules.quizzes.requeue import requeue_wrong

MARCAS = (
    QuizMark.WRONG,
    QuizMark.PARTIAL,
    QuizMark.CORRECT,
    QuizMark.WRONG,
    QuizMark.CORRECT,
)
DAQUI_A_POUCO = SEXTA + timedelta(hours=1)


@dataclass(frozen=True)
class Concluido:
    id: int
    # Na ordem de `MARCAS`.
    cartoes: list[int]

    @property
    def errados(self) -> list[int]:
        return [self.cartoes[0], self.cartoes[3]]


def _concluir(session: Session, user_id: int) -> Concluido:
    """Cartoes com vencimento em uma semana e tres revisoes feitas."""
    quiz = criar_simulado(
        session, user_id, estado=QuizState.COMPLETED, marcas=MARCAS
    ).id
    cartoes = list(
        session.scalars(
            select(QuizItem.card_id)
            .where(QuizItem.attempt_id == quiz)
            .order_by(QuizItem.position)
        )
    )
    session.execute(
        update(Flashcard)
        .where(Flashcard.id.in_(cartoes))
        .values(step=3, review_version=3, last_reviewed_at=SEXTA - timedelta(days=1))
    )
    session.flush()
    return Concluido(quiz, cartoes)


@pytest.fixture
def concluido(session: Session, client: TestClient) -> Concluido:
    return _concluir(session, USUARIO_UNICO)


def _cartoes(session: Session) -> dict[int, dict[str, Any]]:
    return {
        linha["id"]: dict(linha)
        for linha in session.execute(select(Flashcard.__table__)).mappings()
    }


def _revisao(cartao: int, versao: int) -> dict[str, Any]:
    return {
        "operation_id": str(uuid4()),
        "card_id": cartao,
        "expected_content_version": 1,
        "expected_review_version": versao,
        "result": "remembered",
        "reviewed_at": SEXTA.isoformat(),
    }


def _sincronizar(client: TestClient, evento: dict[str, Any]) -> dict[str, Any]:
    resposta = client.post("/api/flashcards/reviews/sync", json={"events": [evento]})
    assert resposta.status_code == 200, resposta.text
    corpo: dict[str, Any] = resposta.json()
    return corpo


def test_muda_so_o_vencimento_dos_errados(
    client: TestClient, session: Session, concluido: Concluido
) -> None:
    antes = _cartoes(session)
    resposta = agir(client, concluido.id, "requeue")
    assert resposta.status_code == 200, resposta.text
    corpo = resposta.json()
    assert (corpo["requeued"], corpo["skipped"]) == (2, 0)
    assert corpo["generated_at"] == "2026-12-11T13:30:00Z"
    assert [(c["id"], c["due_at"]) for c in corpo["cards"]] == [
        (cartao, "2026-12-11T13:30:00Z") for cartao in concluido.errados
    ]
    esperado = {
        id_: linha | ({"due_at": SEXTA} if id_ in concluido.errados else {})
        for id_, linha in antes.items()
    }
    assert _cartoes(session) == esperado
    assert ler(client, concluido.id)["requeued_at"] == "2026-12-11T13:30:00Z"


def test_ja_vencido_mantem_o_vencimento(
    client: TestClient, session: Session, concluido: Concluido
) -> None:
    ontem = SEXTA - timedelta(days=1)
    session.execute(
        update(Flashcard)
        .where(Flashcard.id == concluido.errados[0])
        .values(due_at=ontem)
    )
    assert agir(client, concluido.id, "requeue").json()["requeued"] == 2
    cartoes = _cartoes(session)
    assert [cartoes[c]["due_at"] for c in concluido.errados] == [ontem, SEXTA]


def test_revisao_offline_continua_valendo(
    client: TestClient, concluido: Concluido
) -> None:
    agir(client, concluido.id, "requeue")
    corpo = _sincronizar(client, _revisao(concluido.errados[0], versao=3))
    assert corpo["results"][0]["status"] == "applied"


def test_historico_e_retencao_da_semana_ficam_iguais(
    client: TestClient, session: Session, concluido: Concluido
) -> None:
    _sincronizar(client, _revisao(concluido.cartoes[1], versao=3))

    def retrato() -> tuple[int | None, Any]:
        semana = client.get("/api/progress/weekly")
        assert semana.status_code == 200, semana.text
        return (
            session.scalar(select(func.count()).select_from(FlashcardReview)),
            semana.json()["totals"],
        )

    antes = retrato()
    assert antes[0] == 1
    agir(client, concluido.id, "requeue")
    assert retrato() == antes


@pytest.mark.parametrize("arquivar", ["cartao", "baralho"])
def test_arquivado_e_pulado(
    client: TestClient, session: Session, concluido: Concluido, arquivar: str
) -> None:
    if arquivar == "cartao":
        session.execute(
            update(Flashcard)
            .where(Flashcard.id == concluido.errados[0])
            .values(archived_at=SEXTA)
        )
        esperado = (1, 1, [concluido.errados[1]])
    else:
        session.execute(update(FlashcardDeck).values(archived_at=SEXTA))
        esperado = (0, 2, [])
    antes = _cartoes(session)
    corpo = agir(client, concluido.id, "requeue").json()
    trazidos = [c["id"] for c in corpo["cards"]]
    assert (corpo["requeued"], corpo["skipped"], trazidos) == esperado
    depois = _cartoes(session)
    assert {c for c in antes if antes[c] != depois[c]} == set(esperado[2])


def test_segunda_vez_nao_grava_nada_nem_depois_de_revisar(
    client: TestClient,
    session: Session,
    concluido: Concluido,
    relogio: list[datetime],
) -> None:
    agir(client, concluido.id, "requeue")
    _sincronizar(client, _revisao(concluido.errados[0], versao=3))
    antes = _cartoes(session)
    relogio[0] = DAQUI_A_POUCO
    resposta = agir(client, concluido.id, "requeue")
    assert resposta.status_code == 200
    assert (resposta.json()["requeued"], resposta.json()["skipped"]) == (2, 0)
    assert _cartoes(session) == antes
    assert ler(client, concluido.id)["requeued_at"] == "2026-12-11T13:30:00Z"


def test_sem_errados_nao_ha_o_que_trazer(client: TestClient, session: Session) -> None:
    quiz = criar_simulado(session, USUARIO_UNICO, estado=QuizState.COMPLETED).id
    corpo = agir(client, quiz, "requeue").json()
    assert (corpo["requeued"], corpo["skipped"], corpo["cards"]) == (0, 0, [])


@pytest.mark.parametrize("estado", [QuizState.ANSWERING, QuizState.GRADING])
def test_antes_de_concluir_e_recusado(
    client: TestClient, session: Session, estado: QuizState
) -> None:
    quiz = criar_simulado(session, USUARIO_UNICO, estado=estado).id
    assert recusa(agir(client, quiz, "requeue")) == (409, "quiz_not_completed")


def test_sem_os_textos_nao_se_sabe_quais_errou(
    client: TestClient, session: Session, concluido: Concluido
) -> None:
    session.execute(delete(QuizItem).where(QuizItem.attempt_id == concluido.id))
    resposta = agir(client, concluido.id, "requeue")
    assert recusa(resposta) == (409, "quiz_texts_expired")


# --- Ao mesmo tempo ------------------------------------------------------------------


@pytest.fixture
def ana(banco_migrado: Engine) -> Iterator[tuple[int, Concluido]]:
    with conta_gravada(
        banco_migrado, email="ana@example.org", agora=SEXTA, completa=False
    ) as conta:
        with Session(banco_migrado) as s:
            concluido = _concluir(s, conta.id)
            s.commit()
        yield conta.id, concluido


@pytest.mark.parametrize("primeiro", ["trazer", "sincronizar"])
def test_trazer_e_sincronizar_o_mesmo_cartao_ao_mesmo_tempo(
    banco_migrado: Engine, ana: tuple[int, Concluido], primeiro: str
) -> None:
    aluno, concluido = ana
    evento = ReviewEvent.model_validate(_revisao(concluido.errados[0], versao=3))
    operacoes: dict[str, Operacao] = {
        "trazer": lambda s: (
            requeue_wrong(
                s, user_id=aluno, quiz_id=concluido.id, clock=lambda: SEXTA
            ).requeued
        ),
        "sincronizar": lambda s: (
            sync_reviews(s, user_id=aluno, events=[evento], clock=lambda: SEXTA)
            .results[0]
            .status
        ),
    }
    segundo = next(nome for nome in operacoes if nome != primeiro)
    with Palco(banco_migrado) as palco:
        # Com os cartoes ja travados.
        um = palco.entrar(operacoes[primeiro], parar_em=comeca_com("UPDATE flashcards"))
        outro = palco.entrar(operacoes[segundo])
        palco.esperar_bloqueio(outro, um.pid)
        um.seguir.set()
        resultados = {primeiro: um.resultado(), segundo: outro.resultado()}
    assert resultados == {"trazer": 2, "sincronizar": "applied"}
    with Session(banco_migrado) as s:
        assert s.get_one(Flashcard, concluido.errados[0]).review_version == 4
        assert s.get_one(QuizAttempt, concluido.id).requeued_at == SEXTA
