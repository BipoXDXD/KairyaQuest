"""`POST /api/quizzes/{id}/complete`: a conclusao e o XP do primeiro do dia."""

from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import Engine, delete, func, select, update
from sqlalchemy.orm import Session

from integration.authenticated_client import authenticated_client
from integration.conta_completa import ContaDeTeste, conta_gravada
from integration.dados_de_estudo import (
    SEXTA,
    criar_aluno,
    criar_concluida,
    criar_missao_direta,
    criar_simulado,
)
from integration.palco_da_exclusao import AGORA, Palco, comeca_com, pid_de
from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_session
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.main import app
from kairyaquest.modules.missions.service import concluir_missao
from kairyaquest.modules.progression.domain import XP_DO_SIMULADO
from kairyaquest.modules.progression.models import XpEntry
from kairyaquest.modules.progression.quiz_rewards import (
    complete_quiz,
    creditar_simulado,
    recompensa_do_simulado,
)
from kairyaquest.modules.progression.service import (
    Recompensa,
    recompensa_da_missao,
    registrar_conclusao,
)
from kairyaquest.modules.quizzes.conclusion import read_completed
from kairyaquest.modules.quizzes.domain import ANSWER_GRACE, QuizMark, QuizState
from kairyaquest.modules.quizzes.models import QuizAttempt, QuizItem

CERTO, PARCIAL, ERRADO = QuizMark.CORRECT, QuizMark.PARTIAL, QuizMark.WRONG
MISTURADAS = (CERTO, CERTO, PARCIAL, ERRADO, ERRADO)


@pytest.fixture
def relogio() -> list[datetime]:
    """O "agora" da rota; o teste troca o unico item."""
    return [SEXTA]


@pytest.fixture
def client(
    legacy_account: None, session: Session, relogio: list[datetime]
) -> Iterator[TestClient]:
    anteriores = app.dependency_overrides.copy()
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: lambda: relogio[0]
    try:
        with authenticated_client(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)


def _pronto(
    session: Session,
    *,
    marcas: tuple[QuizMark, ...] = MISTURADAS,
    user_id: int = USUARIO_UNICO,
    quando: datetime = SEXTA,
) -> int:
    """Um simulado em correcao; com cinco marcas ou mais, pronto para concluir."""
    return criar_simulado(
        session,
        user_id,
        estado=QuizState.GRADING,
        concluido_em=quando,
        marcas=marcas,
    ).id


def _concluir(client: TestClient, quiz_id: int) -> Response:
    return client.post(f"/api/quizzes/{quiz_id}/complete", json={})


def _corpo(client: TestClient, quiz_id: int) -> dict[str, Any]:
    resposta = _concluir(client, quiz_id)
    assert resposta.status_code == 200, resposta.text
    corpo: dict[str, Any] = resposta.json()
    return corpo


def _lancamentos(session: Session, user_id: int = USUARIO_UNICO) -> list[XpEntry]:
    return list(
        session.scalars(
            select(XpEntry).where(XpEntry.user_id == user_id).order_by(XpEntry.id)
        )
    )


def _missao_com_xp(session: Session) -> int:
    missao = criar_concluida(session, USUARIO_UNICO, SEXTA)
    registrar_conclusao(session, missao, SEXTA)
    return recompensa_da_missao(session, missao).xp_awarded


# --- A recompensa ------------------------------------------------------------


@pytest.mark.parametrize("marca", list(QuizMark))
def test_primeiro_do_dia_vale_20_com_qualquer_resultado(
    client: TestClient, session: Session, marca: QuizMark
) -> None:
    recompensa = _corpo(client, _pronto(session, marcas=(marca,) * 5))["reward"]

    assert recompensa == {
        "xp_awarded": 20,
        "xp_total": 20,
        "level_before": 1,
        "level_after": 1,
        "achievements_unlocked": [],
    }


def test_a_resposta_traz_o_simulado_concluido(
    client: TestClient, session: Session
) -> None:
    quiz_id = _pronto(session)

    quiz = _corpo(client, quiz_id)["quiz"]

    assert (quiz["id"], quiz["state"]) == (quiz_id, "completed")
    assert quiz["completed_at"] == quiz["server_now"] == "2026-12-11T13:30:00Z"
    assert quiz["counts"] == {"correct": 2, "partial": 1, "wrong": 2}
    assert quiz["requeued_at"] is None
    assert [item["position"] for item in quiz["items"]] == [1, 2, 3, 4, 5]
    assert quiz["items"][2] == {
        "position": 3,
        "question": "Pergunta 3",
        "response": None,
        "answer": "Gabarito 3",
        "mark": "partial",
    }


def test_segundo_do_dia_conclui_sem_xp(client: TestClient, session: Session) -> None:
    _corpo(client, _pronto(session))

    segundo = _corpo(client, _pronto(session))

    assert segundo["reward"] is None
    assert segundo["quiz"]["state"] == "completed"
    assert len(_lancamentos(session)) == 1


@pytest.mark.parametrize(
    ("primeiro", "segundo", "lancamentos"),
    [
        ("2026-12-11T23:40-03:00", "2026-12-12T00:05-03:00", 2),
        ("2026-12-11T00:05-03:00", "2026-12-11T23:40-03:00", 1),
    ],
    ids=["virada", "mesmo-dia"],
)
def test_o_dia_e_o_de_sao_paulo(
    client: TestClient,
    session: Session,
    relogio: list[datetime],
    primeiro: str,
    segundo: str,
    lancamentos: int,
) -> None:
    for instante in (primeiro, segundo):
        relogio[0] = datetime.fromisoformat(instante)
        _corpo(client, _pronto(session, quando=relogio[0]))

    assert len(_lancamentos(session)) == lancamentos


def test_comecado_antes_da_meia_noite_vale_no_dia_da_conclusao(
    client: TestClient, session: Session, relogio: list[datetime]
) -> None:
    relogio[0] = datetime.fromisoformat("2026-12-11T23:40-03:00")
    _corpo(client, _pronto(session, quando=relogio[0]))
    # Comeca cinco minutos antes do instante dado: 23:50.
    quiz_id = _pronto(session, quando=datetime.fromisoformat("2026-12-11T23:55-03:00"))
    relogio[0] = datetime.fromisoformat("2026-12-12T00:05-03:00")

    assert _corpo(client, quiz_id)["reward"]["xp_awarded"] == 20

    dias = [str(entrada.credited_on) for entrada in _lancamentos(session)]
    assert dias == ["2026-12-11", "2026-12-12"]


def test_o_xp_de_um_aluno_nao_gasta_o_dia_do_outro(
    client: TestClient, session: Session
) -> None:
    bia = criar_aluno(session, "Bia")
    da_bia = _pronto(session, user_id=bia)
    complete_quiz(session, user_id=bia, quiz_id=da_bia, clock=lambda: SEXTA)

    assert _corpo(client, _pronto(session))["reward"]["xp_total"] == 20


def test_o_reenvio_devolve_a_mesma_recompensa(
    client: TestClient, session: Session, relogio: list[datetime]
) -> None:
    """Mesmo com o saldo ja mudado por uma missao, e em outro dia."""
    quiz_id = _pronto(session)
    primeira = _corpo(client, quiz_id)
    assert _missao_com_xp(session) > 0
    relogio[0] = SEXTA + timedelta(days=1)

    segunda = _corpo(client, quiz_id)

    assert segunda["quiz"].pop("server_now") != primeira["quiz"].pop("server_now")
    assert segunda == primeira
    assert len(_lancamentos(session)) == 2


def test_o_reenvio_depois_dos_30_dias_vem_sem_itens(
    client: TestClient, session: Session
) -> None:
    quiz_id = _pronto(session)
    primeira = _corpo(client, quiz_id)
    session.execute(delete(QuizItem).where(QuizItem.attempt_id == quiz_id))

    segunda = _corpo(client, quiz_id)

    assert segunda["quiz"]["items"] == []
    assert segunda["quiz"]["counts"] == primeira["quiz"]["counts"]
    assert segunda["reward"] == primeira["reward"]


def test_o_xp_que_cruza_um_nivel_mostra_os_dois(
    client: TestClient, session: Session
) -> None:
    missao = criar_concluida(session, USUARIO_UNICO, SEXTA)
    session.add(
        XpEntry(
            user_id=USUARIO_UNICO,
            mission_id=missao.id,
            amount=90,
            source="mission_completed",
            credited_at=SEXTA,
        )
    )
    session.flush()

    recompensa = _corpo(client, _pronto(session))["reward"]

    assert (recompensa["level_before"], recompensa["level_after"]) == (1, 2)
    assert recompensa["xp_total"] == 110


def test_o_painel_soma_o_xp_e_conquistas_e_cosmeticos_continuam(
    client: TestClient, session: Session
) -> None:
    """Um lancamento sem missao nao atrapalha quem le o livro-razao."""
    _corpo(client, _pronto(session))
    da_missao = _missao_com_xp(session)

    progresso = client.get("/api/progress").json()

    assert progresso["xp_total"] == XP_DO_SIMULADO + da_missao
    ganhas = [c["code"] for c in progresso["achievements"] if c["unlocked_at"]]
    assert ganhas == ["first_steps"]
    assert client.get("/api/progress/cosmetics").status_code == 200
    diario = client.get("/api/progress/journal")
    assert diario.status_code == 200, diario.text


# --- As recusas --------------------------------------------------------------


def _estado(session: Session, quiz_id: int) -> QuizState:
    return session.scalars(
        select(QuizAttempt.state).where(QuizAttempt.id == quiz_id)
    ).one()


def test_faltando_marca_diz_quais_e_nao_grava_nada(
    client: TestClient, session: Session
) -> None:
    quiz_id = _pronto(session, marcas=(CERTO,) * 10)
    session.execute(
        update(QuizItem)
        .where(QuizItem.attempt_id == quiz_id, QuizItem.position.in_((7, 3)))
        .values(mark=None)
    )

    resposta = _concluir(client, quiz_id)

    assert resposta.status_code == 409
    corpo = resposta.json()
    assert (corpo["code"], corpo["missing"]) == ("quiz_marks_incomplete", [3, 7])
    assert _estado(session, quiz_id) is QuizState.GRADING
    assert _lancamentos(session) == []


def test_respondendo_nao_conclui_nem_mostra_o_gabarito(
    client: TestClient, session: Session
) -> None:
    quiz_id = criar_simulado(session, USUARIO_UNICO, estado=QuizState.ANSWERING).id

    resposta = _concluir(client, quiz_id)

    assert (resposta.status_code, resposta.json()["code"]) == (409, "quiz_not_grading")
    assert "Gabarito" not in resposta.text
    assert _estado(session, quiz_id) is QuizState.ANSWERING


def test_com_o_tempo_esgotado_a_conclusao_ja_ve_a_correcao(
    client: TestClient, session: Session
) -> None:
    simulado = criar_simulado(
        session, USUARIO_UNICO, estado=QuizState.ANSWERING, marcas=MISTURADAS
    )
    simulado.deadline_at = SEXTA - ANSWER_GRACE
    session.flush()

    assert _corpo(client, simulado.id)["quiz"]["state"] == "completed"
    assert simulado.answers_closed_at == simulado.deadline_at


@pytest.mark.parametrize("caso", ["de-outro", "abandonado", "inexistente"])
def test_quem_nao_pode_ver_recebe_404(
    client: TestClient, session: Session, caso: str
) -> None:
    if caso == "de-outro":
        quiz_id = _pronto(session, user_id=criar_aluno(session, "Bia"))
    elif caso == "abandonado":
        quiz_id = criar_simulado(session, USUARIO_UNICO, estado=QuizState.ABANDONED).id
    else:
        quiz_id = 2**31 - 1

    resposta = _concluir(client, quiz_id)

    assert (resposta.status_code, resposta.json()["code"]) == (404, "quiz_not_found")


def test_a_rota_exige_sessao_csrf_e_corpo_vazio(
    client: TestClient, session: Session
) -> None:
    quiz_id = _pronto(session)
    url = f"/api/quizzes/{quiz_id}/complete"

    assert client.post(url, json={"marks": []}).status_code == 422
    assert client.post("/api/quizzes/0/complete", json={}).status_code == 422
    assert client.post(url, json={}, headers={"X-CSRF-Token": "x"}).status_code == 403
    with TestClient(app) as anonimo:
        assert anonimo.post(url, json={}).status_code == 401
    assert _estado(session, quiz_id) is QuizState.GRADING


# --- Transacoes sobrepostas, no PostgreSQL de verdade ------------------------


@pytest.fixture
def ana(banco_migrado: Engine) -> Iterator[ContaDeTeste]:
    with conta_gravada(
        banco_migrado, email="ana@example.org", agora=AGORA, completa=False
    ) as conta:
        yield conta


def _concluir_na(session: Session, user_id: int, quiz_id: int) -> Recompensa | None:
    return complete_quiz(
        session, user_id=user_id, quiz_id=quiz_id, clock=lambda: AGORA
    )[1]


def test_duas_abas_no_mesmo_simulado_recebem_o_mesmo_corpo(
    banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    with Session(banco_migrado) as s:
        quiz_id = _pronto(s, user_id=ana.id, quando=AGORA)
        s.commit()

    def concluir(s: Session) -> tuple[object, Recompensa | None]:
        simulado, recompensa = complete_quiz(
            s, user_id=ana.id, quiz_id=quiz_id, clock=lambda: AGORA
        )
        return read_completed(s, simulado, AGORA).model_dump(), recompensa

    with Palco(banco_migrado) as palco, Session(banco_migrado) as dona:
        primeira = concluir(dona)
        outra = palco.entrar(concluir)
        palco.esperar_bloqueio(outra, pid_de(dona))
        dona.commit()
        assert outra.resultado() == primeira

    assert primeira[1] is not None
    with Session(banco_migrado) as s:
        assert len(_lancamentos(s, ana.id)) == 1


@pytest.mark.parametrize("parada", ["antes-do-credito", "antes-do-commit"])
def test_o_segundo_simulado_do_dia_espera_o_primeiro_e_sai_sem_xp(
    banco_migrado: Engine, ana: ContaDeTeste, parada: str
) -> None:
    """Outra aba cria, corrige e conclui o segundo com o primeiro ainda aberto na
    transacao dele: o indice do simulado aberto a faz esperar, sem deadlock."""
    with Session(banco_migrado) as s:
        quiz_id = _pronto(s, user_id=ana.id, quando=AGORA)
        s.commit()

    def segundo(s: Session) -> Recompensa | None:
        novo = _pronto(s, user_id=ana.id, quando=AGORA)
        return _concluir_na(s, ana.id, novo)

    with Palco(banco_migrado) as palco:
        antes_do_credito = parada == "antes-do-credito"
        um = palco.entrar(
            lambda s: (_concluir_na(s, ana.id, quiz_id), s.scalar(select(1)))[0],
            parar_em=comeca_com("SELECT users.id" if antes_do_credito else "SELECT 1"),
        )
        dois = palco.entrar(segundo)
        palco.esperar_bloqueio(dois, um.pid)
        um.seguir.set()
        assert um.resultado() == Recompensa(20, 20, 1, 1, ())
        assert dois.resultado() is None

    with Session(banco_migrado) as s:
        assert len(_lancamentos(s, ana.id)) == 1
        assert (
            s.scalar(
                select(func.count())
                .select_from(QuizAttempt)
                .where(
                    QuizAttempt.user_id == ana.id,
                    QuizAttempt.state == QuizState.COMPLETED,
                )
            )
            == 2
        )


def test_dois_creditos_sobrepostos_no_mesmo_dia_dao_um_lancamento(
    banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    """Sem a ajuda do indice do simulado aberto: o banco decide pelo dia."""
    with Session(banco_migrado) as s:
        ids = [
            criar_simulado(s, ana.id, estado=QuizState.COMPLETED, concluido_em=AGORA).id
            for _ in range(2)
        ]
        s.commit()

    def creditar(s: Session, quiz_id: int) -> Recompensa | None:
        simulado = s.get_one(QuizAttempt, quiz_id)
        creditar_simulado(s, simulado)
        return recompensa_do_simulado(s, simulado)

    with Palco(banco_migrado) as palco, Session(banco_migrado) as dona:
        assert creditar(dona, ids[0]) is not None
        outra = palco.entrar(lambda s: creditar(s, ids[1]))
        palco.esperar_bloqueio(outra, pid_de(dona))
        dona.commit()
        assert outra.resultado() is None

    with Session(banco_migrado) as s:
        assert [e.quiz_attempt_id for e in _lancamentos(s, ana.id)] == [ids[0]]


@pytest.mark.parametrize("primeiro", ["simulado", "missao"])
def test_simulado_e_missao_ao_mesmo_tempo_somam_os_dois(
    banco_migrado: Engine, ana: ContaDeTeste, primeiro: str
) -> None:
    with Session(banco_migrado) as s:
        quiz_id = _pronto(s, user_id=ana.id, quando=AGORA)
        missao_id = criar_missao_direta(
            s, ana.id, deadline=AGORA + timedelta(days=1)
        ).id
        s.commit()

    def simulado(s: Session) -> Recompensa | None:
        return _concluir_na(s, ana.id, quiz_id)

    def missao(s: Session) -> Recompensa | None:
        concluida = concluir_missao(
            s, ana.id, missao_id, "op-com-simulado", clock=lambda: AGORA
        )
        return recompensa_da_missao(s, concluida)

    antes, depois = (simulado, missao) if primeiro == "simulado" else (missao, simulado)
    with Palco(banco_migrado) as palco, Session(banco_migrado) as dona:
        um = antes(dona)
        ator = palco.entrar(depois)
        palco.esperar_bloqueio(ator, pid_de(dona))
        dona.commit()
        dois = ator.resultado()

    assert um is not None
    assert um.xp_total == um.xp_awarded
    assert dois.xp_total == um.xp_awarded + dois.xp_awarded
    assert XP_DO_SIMULADO in (um.xp_awarded, dois.xp_awarded)
