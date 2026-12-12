"""Os tetos por conta: missoes avulsas abertas, baralhos e cartoes ativos.

PostgreSQL real. Os testes de uma aba so revertem tudo no fim (`session`); os de
duas abas commitam numa conta propria, apagada por `conta_gravada`.
"""

from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from integration.authenticated_client import authenticated_client
from integration.conta_completa import ContaDeTeste, conta_gravada
from integration.palco_da_exclusao import Operacao, Palco
from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_session
from kairyaquest.core.errors import LimiteAtingidoError
from kairyaquest.main import app
from kairyaquest.modules.flashcards.models import Flashcard, FlashcardDeck
from kairyaquest.modules.flashcards.schemas import DeckCreate
from kairyaquest.modules.flashcards.service import (
    MAX_BARALHOS_ATIVOS,
    MAX_CARTOES_ATIVOS,
    create_deck,
)
from kairyaquest.modules.missions.cycle_service import (
    NovaDiaria,
    NovaEspecial,
    criar_plano,
)
from kairyaquest.modules.missions.domain import (
    MAX_MISSOES_ABERTAS,
    MissionState,
    MissionType,
)
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.missions.service import concluir_missao, criar_missao
from kairyaquest.modules.users.models import User

ESTUDANTE = 1
AGORA = datetime(2031, 4, 14, 12, tzinfo=UTC)
PRAZO = AGORA + timedelta(days=2)
# As rotas que escrevem exigem o tipo, mesmo sem corpo.
JSON = {"Content-Type": "application/json"}


@pytest.fixture
def client(legacy_account: None, session: Session) -> Iterator[TestClient]:
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: lambda: AGORA
    with authenticated_client(app) as c:
        yield c
    app.dependency_overrides.pop(get_session, None)
    app.dependency_overrides.pop(get_clock, None)


@pytest.fixture
def conta(banco_migrado: Engine) -> Iterator[ContaDeTeste]:
    with conta_gravada(
        banco_migrado, email="tetos@example.org", agora=AGORA, completa=False
    ) as gravada:
        yield gravada


def _abrir_missoes(
    session: Session,
    quantidade: int,
    *,
    user_id: int = ESTUDANTE,
    estado: MissionState = MissionState.PENDENTE,
) -> list[int]:
    """Direto na tabela: assim uma conta pode estar acima do teto."""
    concluida = estado is MissionState.CONCLUIDA
    missoes = [
        Mission(
            user_id=user_id,
            mission_type=MissionType.AVULSA,
            instructions=f"Aberta {n}",
            completion_criterion="Feita",
            difficulty=1,
            estimated_minutes=10,
            deadline=PRAZO,
            state=estado,
            started_at=None if estado is MissionState.PENDENTE else AGORA,
            completed_at=AGORA if concluida else None,
        )
        for n in range(quantidade)
    ]
    session.add_all(missoes)
    session.flush()
    return [missao.id for missao in missoes]


def _gravar_baralhos(
    session: Session, quantidade: int, *, user_id: int = ESTUDANTE
) -> list[int]:
    baralhos = [
        FlashcardDeck(
            user_id=user_id,
            title=f"Baralho {n}",
            content_version=1,
            created_at=AGORA,
            updated_at=AGORA,
        )
        for n in range(quantidade)
    ]
    session.add_all(baralhos)
    session.flush()
    return [baralho.id for baralho in baralhos]


def _gravar_cartoes(session: Session, deck_id: int, quantidade: int) -> None:
    session.add_all(
        Flashcard(
            user_id=ESTUDANTE,
            deck_id=deck_id,
            question=f"P{n}",
            answer="R",
            subject="ED",
            content_version=1,
            review_version=0,
            step=0,
            due_at=AGORA,
            created_at=AGORA,
        )
        for n in range(quantidade)
    )
    session.flush()


def _corpo_da_missao() -> dict[str, Any]:
    return {
        "instructions": "Mais uma",
        "completion_criterion": "Feita",
        "difficulty": 1,
        "estimated_minutes": 10,
        "deadline": PRAZO.isoformat(),
    }


def _corpo_do_baralho() -> dict[str, Any]:
    return {"operation_id": str(uuid4()), "title": "Mais um", "mission_id": None}


def _corpo_dos_cartoes(quantidade: int) -> dict[str, Any]:
    cartao = {"question": "P", "answer": "R", "subject": "ED"}
    return {"operation_id": str(uuid4()), "cards": [cartao] * quantidade}


def _corpo_da_importacao(quantidade: int) -> dict[str, Any]:
    return {
        "operation_id": str(uuid4()),
        "format": "tsv",
        "title": "Importado",
        "default_subject": "ED",
        "payload": "\n".join(f"P{n}\tR{n}" for n in range(quantidade)),
    }


def _resultado(resposta: Any) -> tuple[int, str | None]:
    return resposta.status_code, resposta.json().get("code")


def _contar(session: Session, modelo: type[Any]) -> int:
    return (
        session.scalar(
            select(func.count())
            .select_from(modelo)
            .where(modelo.user_id == ESTUDANTE, modelo.archived_at.is_(None))
        )
        or 0
    )


# --- Missoes -----------------------------------------------------------------


def test_quinquagesima_primeira_aberta_e_recusada(
    client: TestClient, session: Session
) -> None:
    ids = _abrir_missoes(session, 49)
    _abrir_missoes(session, 10, estado=MissionState.CONCLUIDA)
    assert _resultado(client.post("/api/missions", json=_corpo_da_missao())) == (
        201,
        None,
    )

    assert _resultado(client.post("/api/missions", json=_corpo_da_missao())) == (
        422,
        "limite_de_missoes",
    )

    concluida = client.post(
        f"/api/missions/{ids[0]}/complete", json={"operation_id": "op-teto"}
    )
    assert concluida.status_code == 200
    assert client.post("/api/missions", json=_corpo_da_missao()).status_code == 201


def test_missao_em_andamento_conta(client: TestClient, session: Session) -> None:
    _abrir_missoes(session, MAX_MISSOES_ABERTAS, estado=MissionState.EM_ANDAMENTO)

    assert _resultado(client.post("/api/missions", json=_corpo_da_missao())) == (
        422,
        "limite_de_missoes",
    )


def test_ciclo_e_outra_conta_nao_contam(client: TestClient, session: Session) -> None:
    criar_plano(
        session,
        user_id=ESTUDANTE,
        semana=date(2031, 4, 14),
        diarias=[NovaDiaria("Diaria", "Feita", 1, 10)] * 7,
        especial=NovaEspecial("Especial", "Feita", 30),
        clock=lambda: AGORA,
    )
    outra = User(display_name="Outra pessoa")
    session.add(outra)
    session.flush()
    _abrir_missoes(session, MAX_MISSOES_ABERTAS, user_id=outra.id)
    _abrir_missoes(session, MAX_MISSOES_ABERTAS - 1)

    assert client.post("/api/missions", json=_corpo_da_missao()).status_code == 201


def test_plano_semanal_cabe_numa_conta_no_teto(session: Session) -> None:
    _abrir_missoes(session, MAX_MISSOES_ABERTAS)

    plano = criar_plano(
        session,
        user_id=ESTUDANTE,
        semana=date(2031, 4, 14),
        diarias=[NovaDiaria("Diaria", "Feita", 1, 10)] * 7,
        especial=NovaEspecial("Especial", "Feita", 30),
        clock=lambda: AGORA,
    )

    assert plano is not None


def test_reenvio_com_a_mesma_chave_devolve_201_no_teto(
    client: TestClient, session: Session
) -> None:
    _abrir_missoes(session, MAX_MISSOES_ABERTAS - 1)
    corpo = _corpo_da_missao()
    chave = {"Idempotency-Key": str(uuid4())}

    primeira = client.post("/api/missions", json=corpo, headers=chave)
    reenvio = client.post("/api/missions", json=corpo, headers=chave)

    assert (primeira.status_code, reenvio.status_code) == (201, 201)
    assert reenvio.json() == primeira.json()


def test_conta_acima_do_teto_le_conclui_e_reagenda(
    client: TestClient, session: Session
) -> None:
    ids = _abrir_missoes(session, MAX_MISSOES_ABERTAS + 10)

    assert len(client.get("/api/missions", params={"limit": 100}).json()) == 60
    assert (
        client.post(
            f"/api/missions/{ids[0]}/complete", json={"operation_id": "op-60-a"}
        ).status_code
        == 200
    )
    reagendada = client.post(
        f"/api/missions/{ids[1]}/reschedule",
        json={
            "operation_id": "op-60-b",
            "new_deadline": (PRAZO + timedelta(days=1)).isoformat(),
            "reason": "falta_de_tempo",
        },
    )
    assert reagendada.status_code == 200
    assert _resultado(client.post("/api/missions", json=_corpo_da_missao())) == (
        422,
        "limite_de_missoes",
    )


# --- Baralhos e cartoes --------------------------------------------------------


def test_centesimo_primeiro_baralho_e_recusado_ate_arquivar_um(
    client: TestClient, session: Session
) -> None:
    ids = _gravar_baralhos(session, MAX_BARALHOS_ATIVOS - 1)
    ultimo = _corpo_do_baralho()
    criado = client.post("/api/flashcards/decks", json=ultimo)
    assert criado.status_code == 201

    for rota, corpo in (
        ("/api/flashcards/decks", _corpo_do_baralho()),
        ("/api/flashcards/decks/import", _corpo_da_importacao(1)),
    ):
        assert _resultado(client.post(rota, json=corpo)) == (422, "limite_de_baralhos")
    reenvio = client.post("/api/flashcards/decks", json=ultimo)
    assert (reenvio.status_code, reenvio.json()) == (201, criado.json())

    assert (
        client.delete(f"/api/flashcards/decks/{ids[0]}", headers=JSON).status_code
        == 200
    )
    novo = client.post("/api/flashcards/decks", json=_corpo_do_baralho())
    assert novo.status_code == 201


def test_cartoes_param_no_teto_e_arquivado_nao_conta(
    client: TestClient, session: Session
) -> None:
    cheio, vazio = _gravar_baralhos(session, 2)
    _gravar_cartoes(session, cheio, MAX_CARTOES_ATIVOS - 2)
    rota = f"/api/flashcards/decks/{vazio}/cards"

    assert _resultado(client.post(rota, json=_corpo_dos_cartoes(3))) == (
        422,
        "limite_de_cartoes",
    )
    assert _contar(session, Flashcard) == MAX_CARTOES_ATIVOS - 2
    ultimos = _corpo_dos_cartoes(2)
    criados = client.post(rota, json=ultimos)
    assert criados.status_code == 201
    reenvio = client.post(rota, json=ultimos)
    assert (reenvio.status_code, reenvio.json()) == (201, criados.json())

    cartao = criados.json()["card_ids"][0]
    assert (
        client.delete(f"/api/flashcards/cards/{cartao}", headers=JSON).status_code
        == 200
    )
    assert client.post(rota, json=_corpo_dos_cartoes(1)).status_code == 201


def test_importacao_que_passa_do_teto_e_recusada_inteira(
    client: TestClient, session: Session
) -> None:
    (baralho,) = _gravar_baralhos(session, 1)
    _gravar_cartoes(session, baralho, MAX_CARTOES_ATIVOS - 50)
    rota = "/api/flashcards/decks/import"

    assert _resultado(client.post(rota, json=_corpo_da_importacao(51))) == (
        422,
        "limite_de_cartoes",
    )
    assert _contar(session, FlashcardDeck) == 1
    assert _contar(session, Flashcard) == MAX_CARTOES_ATIVOS - 50

    assert client.post(rota, json=_corpo_da_importacao(50)).status_code == 201


# --- Duas abas -----------------------------------------------------------------


def _nova_missao(user_id: int) -> Operacao:
    return lambda sessao: (
        criar_missao(
            sessao,
            user_id=user_id,
            instructions="Duas abas",
            completion_criterion="Feita",
            difficulty=1,
            estimated_minutes=10,
            deadline=PRAZO,
        ).id
    )


def _novo_baralho(
    user_id: int, *, operacao: UUID | None = None, missao: int | None = None
) -> Operacao:
    dados = DeckCreate(
        operation_id=operacao or uuid4(), title="Duas abas", mission_id=missao
    )
    return lambda sessao: (
        create_deck(sessao, user_id=user_id, data=dados, clock=lambda: AGORA).id
    )


def _segurar_commit(operar: Operacao) -> Operacao:
    """Uma parada depois da gravacao e antes do commit, sobre SQL real."""

    def _operar(sessao: Session) -> Any:
        resultado = operar(sessao)
        sessao.scalar(select(func.txid_current()))
        return resultado

    return _operar


def _ja_gravou(sql: str) -> bool:
    return "txid_current" in sql


@pytest.mark.parametrize("tipo", ["missoes", "baralhos"])
def test_duas_abas_na_ultima_vaga(
    banco_migrado: Engine, conta: ContaDeTeste, tipo: str
) -> None:
    with Session(banco_migrado) as sessao:
        if tipo == "missoes":
            _abrir_missoes(sessao, MAX_MISSOES_ABERTAS - 1, user_id=conta.id)
        else:
            _gravar_baralhos(sessao, MAX_BARALHOS_ATIVOS - 1, user_id=conta.id)
        sessao.commit()
    nova = _nova_missao if tipo == "missoes" else _novo_baralho

    with Palco(banco_migrado) as palco:
        primeira = palco.entrar(_segurar_commit(nova(conta.id)), parar_em=_ja_gravou)
        segunda = palco.entrar(nova(conta.id))
        palco.esperar_bloqueio(segunda, primeira.pid)
        primeira.seguir.set()

        assert isinstance(primeira.resultado(), int)
        with pytest.raises(LimiteAtingidoError) as recusa:
            segunda.resultado()
    assert recusa.value.codigo == f"limite_de_{tipo}"


def test_reenvio_simultaneo_da_ultima_vaga_devolve_o_mesmo_baralho(
    banco_migrado: Engine, conta: ContaDeTeste
) -> None:
    """O reenvio que esperou a trava precisa achar o recibo, e nao o teto."""
    with Session(banco_migrado) as sessao:
        _gravar_baralhos(sessao, MAX_BARALHOS_ATIVOS - 1, user_id=conta.id)
        sessao.commit()
    criar = _novo_baralho(conta.id, operacao=uuid4())

    with Palco(banco_migrado) as palco:
        primeira = palco.entrar(_segurar_commit(criar), parar_em=_ja_gravou)
        reenvio = palco.entrar(criar)
        palco.esperar_bloqueio(reenvio, primeira.pid)
        primeira.seguir.set()

        assert reenvio.resultado() == primeira.resultado()


def test_baralho_da_missao_nao_trava_com_a_conclusao_dela(
    banco_migrado: Engine, conta: ContaDeTeste
) -> None:
    """Missao antes de usuario, como na conclusao: na ordem inversa, a FK do
    baralho esperaria a missao com a conta ja travada, e as duas se matariam."""
    with Session(banco_migrado) as sessao:
        (missao,) = _abrir_missoes(sessao, 1, user_id=conta.id)
        sessao.commit()

    def concluir(sessao: Session) -> int:
        return concluir_missao(
            sessao, conta.id, missao, "op-baralho", clock=lambda: AGORA
        ).id

    with Palco(banco_migrado) as palco:
        conclusao = palco.entrar(
            concluir, parar_em=lambda sql: "FROM users" in sql and "FOR NO KEY" in sql
        )
        baralho = palco.entrar(_novo_baralho(conta.id, missao=missao))
        palco.esperar_bloqueio(baralho, conclusao.pid)
        conclusao.seguir.set()

        assert conclusao.resultado() == missao
        assert isinstance(baralho.resultado(), int)
