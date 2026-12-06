"""O contrato HTTP do ciclo: formas, recusas, codigos e a ocultacao por 404."""

from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from integration.authenticated_client import authenticated_client
from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_session
from kairyaquest.core.errors import PlanoNaoReplanejavelError
from kairyaquest.main import CodigoDeErro, app
from kairyaquest.modules.missions import cycle_router
from kairyaquest.modules.missions.cycle_schemas import TAMANHO_MAXIMO_DO_TEXTO_DO_PLANO
from kairyaquest.modules.missions.domain import (
    EstadoDaAvaliacao,
    FalhaDaAvaliacao,
    MissionType,
)
from kairyaquest.modules.missions.models import Mission, MissionEvaluation, WeeklyPlan
from kairyaquest.modules.tutoring.domain import (
    PLANO_NAO_REPLANEJAVEL,
    SEMANA_DISTANTE,
    SEMANA_ENCERRADA,
)

SEGUNDA = date(2026, 9, 21)
QUARTA = SEGUNDA + timedelta(days=2)


def ao_meio_dia(dia: date) -> datetime:
    return datetime(dia.year, dia.month, dia.day, 15, tzinfo=UTC)


@pytest.fixture
def client(legacy_account: None, session: Session) -> Iterator[TestClient]:
    """Como em `test_missions_api.py`: a requisicao usa a sessao do teste, e a
    fixture remove a PROPRIA chave no teardown."""
    app.dependency_overrides[get_session] = lambda: session
    with authenticated_client(app) as c:
        yield c
    app.dependency_overrides.pop(get_session, None)


@pytest.fixture
def relogio() -> Iterator[list[datetime]]:
    """Um relogio que o teste move: `relogio[0] = ...` muda o instante."""
    instante = [ao_meio_dia(QUARTA)]
    app.dependency_overrides[get_clock] = lambda: lambda: instante[0]
    yield instante
    app.dependency_overrides.pop(get_clock, None)


def _corpo(semana: date = SEGUNDA, **ajustes: Any) -> dict[str, Any]:
    corpo: dict[str, Any] = {
        "week_start": semana.isoformat(),
        "days": [
            {
                "instructions": f"Diaria {i}",
                "completion_criterion": f"Criterio {i}",
                "difficulty": 2,
                "estimated_minutes": 30,
            }
            for i in range(7)
        ],
        "bonus": {
            "instructions": "Prova simulada",
            "completion_criterion": "Nota registrada",
            "estimated_minutes": 120,
        },
    }
    corpo.update(ajustes)
    return corpo


def _id_da_diaria(session: Session, dia: date) -> int:
    return session.scalars(
        select(Mission.id).where(
            Mission.mission_type == MissionType.DIARIA, Mission.day == dia
        )
    ).one()


def _id_da_especial(session: Session) -> int:
    return session.scalars(
        select(Mission.id).where(Mission.mission_type == MissionType.ESPECIAL)
    ).one()


def _concluir(client: TestClient, mission_id: int, operacao: str = "op") -> Any:
    return client.post(
        f"/api/missions/{mission_id}/complete", json={"operation_id": operacao}
    )


def test_criar_o_plano_devolve_a_trilha_sem_revelar_o_futuro(
    client: TestClient, relogio: list[datetime]
) -> None:
    resposta = client.post("/api/plans", json=_corpo())

    assert resposta.status_code == 201
    plano = resposta.json()
    assert plano["week_start"] == "2026-09-21"
    assert [d["availability"] for d in plano["days"]] == [
        "fora_do_plano",
        "fora_do_plano",
        "disponivel",
        "bloqueada",
        "bloqueada",
        "bloqueada",
        "bloqueada",
    ]
    # Bau fechado: a chave `mission` e nula, e o dia e so a data.
    for dia in plano["days"][3:]:
        assert set(dia) == {"day", "availability", "mission"}
        assert dia["mission"] is None
    quarta = plano["days"][2]["mission"]
    assert quarta["mission_type"] == "diaria"
    assert quarta["day"] == "2026-09-23"
    assert quarta["availability"] == "disponivel"
    assert datetime.fromisoformat(quarta["deadline"]) == datetime(
        2026, 9, 24, 3, tzinfo=UTC
    )
    # A especial bloqueada: marcador sem id, sem conteudo e sem dificuldade.
    assert plano["special"] == {
        "availability": "bloqueada",
        "progress": 0,
        "mission": None,
    }


@pytest.mark.parametrize(
    "ajuste",
    [
        {
            "days": [
                {
                    "instructions": "x",
                    "completion_criterion": "y",
                    "difficulty": 2,
                    "estimated_minutes": 30,
                }
            ]
            * 6
        },
        {"week_start": "2026-09-22"},
        {
            "bonus": {
                "instructions": "x",
                "completion_criterion": "y",
                "estimated_minutes": 30,
                "difficulty": 5,
            }
        },
        {
            "days": [
                {
                    "instructions": "x",
                    "completion_criterion": "y",
                    "difficulty": 2,
                    "estimated_minutes": 1441,
                }
            ]
            * 7
        },
        {
            "days": [
                {
                    "instructions": "x",
                    "completion_criterion": "y",
                    "difficulty": 6,
                    "estimated_minutes": 30,
                }
            ]
            * 7
        },
        {
            "bonus": {
                "instructions": "x",
                "completion_criterion": "y",
                "estimated_minutes": 1441,
            }
        },
        {
            "days": [
                {
                    "instructions": "",
                    "completion_criterion": "y",
                    "difficulty": 2,
                    "estimated_minutes": 30,
                }
            ]
            * 7
        },
        {
            "days": [
                {
                    "instructions": "x",
                    "completion_criterion": "y",
                    "difficulty": 2,
                    "estimated_minutes": 30,
                }
            ]
            * 8
        },
        {
            "days": [
                {
                    "instructions": "x",
                    "completion_criterion": "y",
                    "difficulty": 0,
                    "estimated_minutes": 30,
                }
            ]
            * 7
        },
        {
            "days": [
                {
                    "instructions": "x",
                    "completion_criterion": "y",
                    "difficulty": 2,
                    "estimated_minutes": 0,
                }
            ]
            * 7
        },
        {
            "bonus": {
                "instructions": "x",
                "completion_criterion": "y",
                "estimated_minutes": 0,
            }
        },
        {
            "days": [
                {
                    "instructions": "x",
                    "completion_criterion": "",
                    "difficulty": 2,
                    "estimated_minutes": 30,
                }
            ]
            * 7
        },
        {
            "bonus": {
                "instructions": "",
                "completion_criterion": "y",
                "estimated_minutes": 30,
            }
        },
        {
            "days": [
                {
                    "instructions": "x",
                    "completion_criterion": "y",
                    "difficulty": 2,
                    "estimated_minutes": 30,
                    "deadline": "2026-10-01T12:00:00Z",
                }
            ]
            * 7
        },
        {"campo_desconhecido": "x"},
    ],
    ids=[
        "seis-dias",
        "terca",
        "bonus-com-dificuldade",
        "diaria-de-1441",
        "dificuldade-6",
        "bonus-de-1441",
        "instrucao-vazia",
        "oito-dias",
        "dificuldade-0",
        "diaria-de-0-min",
        "bonus-de-0-min",
        "criterio-vazio",
        "bonus-instrucao-vazia",
        "diaria-com-deadline",
        "plano-com-campo-desconhecido",
    ],
)
def test_validacao_do_plano_responde_422(
    client: TestClient,
    session: Session,
    relogio: list[datetime],
    ajuste: dict[str, Any],
) -> None:
    assert client.post("/api/plans", json=_corpo(**ajuste)).status_code == 422
    _confere_que_nada_foi_gravado(session)


def _confere_que_nada_foi_gravado(session: Session) -> None:
    """A recusa nao deixa plano nem missao para tras."""
    session.expire_all()
    assert session.scalars(select(WeeklyPlan)).all() == []
    assert session.scalars(select(Mission)).all() == []


@pytest.mark.parametrize(
    ("dificuldade", "minutos", "minutos_do_bonus"),
    [(1, 1, 1), (5, 1440, 1440)],
    ids=["minimos", "maximos"],
)
def test_plano_nas_bordas_e_aceito_e_gravado_como_veio(
    client: TestClient,
    session: Session,
    relogio: list[datetime],
    dificuldade: int,
    minutos: int,
    minutos_do_bonus: int,
) -> None:
    """On point das faixas do plano: dificuldade 1..5, diaria e bonus de 1 a
    1440 minutos. O off point de cada uma esta no 422 acima."""
    corpo = _corpo()
    for dia in corpo["days"]:
        dia["difficulty"] = dificuldade
        dia["estimated_minutes"] = minutos
    corpo["bonus"]["estimated_minutes"] = minutos_do_bonus

    assert client.post("/api/plans", json=corpo).status_code == 201

    session.expire_all()
    missoes = session.scalars(select(Mission)).all()
    diarias = [m for m in missoes if m.mission_type is MissionType.DIARIA]
    especiais = [m for m in missoes if m.mission_type is not MissionType.DIARIA]
    assert len(diarias) == 7
    assert {(m.difficulty, m.estimated_minutes) for m in diarias} == {
        (dificuldade, minutos)
    }
    assert [m.estimated_minutes for m in especiais] == [minutos_do_bonus]


def _corpo_com_texto(campo: str, texto: str) -> dict[str, Any]:
    """O corpo valido com UM campo de texto trocado: `days.<i>.<chave>` ou
    `bonus.<chave>`."""
    corpo = _corpo()
    secao, *resto = campo.split(".")
    alvo = corpo["days"][int(resto[0])] if secao == "days" else corpo["bonus"]
    alvo[resto[-1]] = texto
    return corpo


CAMPOS_DE_TEXTO_DO_PLANO = [
    "days.0.instructions",
    "days.6.completion_criterion",
    "bonus.instructions",
    "bonus.completion_criterion",
]


def test_o_teto_do_texto_do_plano_e_500() -> None:
    # Decisao de produto da #142, espelhada no front (`MAX_TEXT_LENGTH`).
    assert TAMANHO_MAXIMO_DO_TEXTO_DO_PLANO == 500


@pytest.mark.parametrize("campo", CAMPOS_DE_TEXTO_DO_PLANO)
def test_texto_do_plano_no_teto_e_aceito(
    client: TestClient, relogio: list[datetime], campo: str
) -> None:
    resposta = client.post("/api/plans", json=_corpo_com_texto(campo, "a" * 500))
    assert resposta.status_code == 201


@pytest.mark.parametrize("campo", CAMPOS_DE_TEXTO_DO_PLANO)
def test_texto_do_plano_acima_do_teto_responde_422_sem_gravar(
    client: TestClient, session: Session, relogio: list[datetime], campo: str
) -> None:
    resposta = client.post("/api/plans", json=_corpo_com_texto(campo, "a" * 501))

    assert resposta.status_code == 422
    assert session.scalars(select(WeeklyPlan)).all() == []
    assert session.scalars(select(Mission)).all() == []


@pytest.mark.parametrize(
    ("semana", "code"),
    [
        (SEGUNDA - timedelta(days=7), "semana_encerrada"),
        (SEGUNDA + timedelta(days=14), "semana_distante"),
    ],
)
def test_semana_fora_do_alcance_responde_409_com_code(
    client: TestClient,
    session: Session,
    relogio: list[datetime],
    semana: date,
    code: str,
) -> None:
    resposta = client.post("/api/plans", json=_corpo(semana))
    assert resposta.status_code == 409
    assert resposta.json()["code"] == code
    _confere_que_nada_foi_gravado(session)


def test_semana_no_ano_9999_e_distante_e_nao_500(
    client: TestClient, session: Session, relogio: list[datetime]
) -> None:
    """9999-12-27 e a ultima segunda representavel: o fim do domingo seguinte
    estouraria o `datetime`. A recusa `semana_distante` vem antes da conta."""
    resposta = client.post("/api/plans", json=_corpo(date(9999, 12, 27)))
    assert (resposta.status_code, resposta.json()["code"]) == (409, "semana_distante")
    _confere_que_nada_foi_gravado(session)


def test_plano_repetido_responde_409_plano_existente(
    client: TestClient, relogio: list[datetime]
) -> None:
    assert client.post("/api/plans", json=_corpo()).status_code == 201
    resposta = client.post("/api/plans", json=_corpo())
    assert (resposta.status_code, resposta.json()["code"]) == (409, "plano_existente")


def test_plano_atual_nulo_e_depois_na_mesma_forma_do_201(
    client: TestClient, relogio: list[datetime]
) -> None:
    assert client.get("/api/plans/current").json() == {
        "plan": None,
        "streak": 0,
        "days_to_milestone": 7,
    }
    criado = client.post("/api/plans", json=_corpo()).json()
    assert client.get("/api/plans/current").json() == {
        "plan": criado,
        "streak": 0,
        "days_to_milestone": 7,
    }


def test_ciclo_sem_plano(client: TestClient, relogio: list[datetime]) -> None:
    assert client.get("/api/cycle").json() == {
        "today": "2026-09-23",
        "mission": None,
        "streak": 0,
        "days_to_milestone": 7,
        "special": None,
        # F25: campo novo do contrato (aditivo), nulo sem diaria tardia.
        "late_daily": None,
    }


def test_concluir_a_diaria_de_hoje_pela_api(
    client: TestClient, relogio: list[datetime], session: Session
) -> None:
    client.post("/api/plans", json=_corpo())
    missao = client.get("/api/cycle").json()["mission"]
    assert missao["availability"] == "disponivel"

    resposta = _concluir(client, missao["id"])

    assert resposta.status_code == 200
    assert resposta.json()["availability"] == "concluida"
    ciclo = client.get("/api/cycle").json()
    assert (ciclo["streak"], ciclo["days_to_milestone"]) == (1, 6)


def test_progresso_da_especial_reflete_a_sequencia_de_diarias_concluidas(
    client: TestClient, relogio: list[datetime], session: Session
) -> None:
    """`special.progress` e a sequencia atual modulo 7 -- e nao um zero fixo,
    que o `plano["special"]` do primeiro teste (sem nenhuma diaria concluida)
    nao teria como distinguir de um valor de verdade calculado."""
    relogio[0] = ao_meio_dia(SEGUNDA)
    client.post("/api/plans", json=_corpo())
    for i in range(2):
        relogio[0] = ao_meio_dia(SEGUNDA + timedelta(days=i))
        missao = client.get("/api/cycle").json()["mission"]
        assert _concluir(client, missao["id"], f"op-prog-{i}").status_code == 200

    assert client.get("/api/cycle").json()["streak"] == 2
    plano = client.get("/api/plans/current").json()["plan"]
    assert plano["special"]["progress"] == 2


def test_o_nao_revelado_responde_o_mesmo_404_de_inexistente(
    client: TestClient, relogio: list[datetime], session: Session
) -> None:
    """Corpo INTEIRO igual, e nao so o status (C11)."""
    client.post("/api/plans", json=_corpo())
    resposta_seguinte = client.post(
        "/api/plans", json=_corpo(SEGUNDA + timedelta(days=7))
    )
    # O 201 da semana seguinte tambem esconde o futuro: os 7 dias vem
    # bloqueados, sem missao nenhuma -- o mesmo bau fechado que o 404 abaixo
    # prova para a conclusao por id.
    assert resposta_seguinte.status_code == 201
    plano_seguinte = resposta_seguinte.json()
    assert [d["availability"] for d in plano_seguinte["days"]] == ["bloqueada"] * 7
    assert all(d["mission"] is None for d in plano_seguinte["days"])
    inexistente = _concluir(client, 999_999)
    ocultas = [
        _id_da_diaria(session, QUARTA + timedelta(days=1)),  # dia futuro desta semana
        _id_da_diaria(session, SEGUNDA + timedelta(days=7)),  # semana seguinte
        session.scalars(  # especial bloqueada
            select(Mission.id)
            .where(Mission.mission_type == MissionType.ESPECIAL)
            .order_by(Mission.id)
        ).first(),
    ]
    assert inexistente.status_code == 404
    for mission_id in ocultas:
        assert mission_id is not None
        resposta = _concluir(client, mission_id)
        assert (resposta.status_code, resposta.json()) == (404, inexistente.json())


def test_diaria_perdida_responde_409_missao_expirada(
    client: TestClient, relogio: list[datetime], session: Session
) -> None:
    client.post("/api/plans", json=_corpo())
    relogio[0] = ao_meio_dia(QUARTA + timedelta(days=1))
    resposta = _concluir(client, _id_da_diaria(session, QUARTA))
    assert (resposta.status_code, resposta.json()["code"]) == (409, "missao_expirada")


def test_diaria_iniciada_a_tempo_conclui_depois_da_meia_noite_pela_api(
    client: TestClient, relogio: list[datetime], session: Session
) -> None:
    """F25 pela API: iniciada quarta 23:50, a diaria aparece em `late_daily`
    na quinta 00:10 (a `mission` e a de quinta), e concluir responde 200 com a
    duracao real e o XP normal da diaria -- e nao `409 missao_expirada`."""
    client.post("/api/plans", json=_corpo())
    mission_id = _id_da_diaria(session, QUARTA)
    relogio[0] = datetime(2026, 9, 24, 2, 50, tzinfo=UTC)
    iniciar = client.post(
        f"/api/missions/{mission_id}/start", json={"operation_id": "op-api-i"}
    )
    assert iniciar.status_code == 200

    relogio[0] = datetime(2026, 9, 24, 3, 10, tzinfo=UTC)
    ciclo = client.get("/api/cycle").json()
    assert ciclo["mission"]["day"] == "2026-09-24"
    assert ciclo["late_daily"]["id"] == mission_id
    assert ciclo["late_daily"]["availability"] == "disponivel"
    assert ciclo["streak"] == 0

    resposta = _concluir(client, mission_id, "op-api-c")
    assert resposta.status_code == 200
    corpo = resposta.json()
    assert corpo["state"] == "concluida"
    assert corpo["actual_duration_minutes"] == 20
    assert corpo["reward"]["xp_awarded"] == 40  # dificuldade 2, o XP de sempre
    depois = client.get("/api/cycle").json()
    assert depois["late_daily"]["availability"] == "concluida"
    assert depois["streak"] == 1


def test_reenvio_depois_da_meia_noite_pela_api(
    client: TestClient, relogio: list[datetime], session: Session
) -> None:
    client.post("/api/plans", json=_corpo())
    mission_id = _id_da_diaria(session, QUARTA)
    relogio[0] = datetime(2026, 9, 24, 2, 59, 59, tzinfo=UTC)
    primeira = _concluir(client, mission_id, "op-virada")
    relogio[0] = datetime(2026, 9, 24, 3, 0, 1, tzinfo=UTC)
    reenvio = _concluir(client, mission_id, "op-virada")
    assert (reenvio.status_code, reenvio.json()) == (200, primeira.json())


def test_a_semana_inteira_revela_a_especial_de_660_xp(
    client: TestClient, relogio: list[datetime], session: Session
) -> None:
    relogio[0] = ao_meio_dia(SEGUNDA)
    client.post("/api/plans", json=_corpo())
    for i in range(7):
        relogio[0] = ao_meio_dia(SEGUNDA + timedelta(days=i))
        missao = client.get("/api/cycle").json()["mission"]
        assert _concluir(client, missao["id"], f"op-{i}").status_code == 200

    especial = client.get("/api/cycle").json()["special"]
    assert (especial["mission_type"], especial["difficulty"], especial["xp"]) == (
        "especial",
        5,
        660,
    )
    assert especial["availability"] == "disponivel"
    assert especial["id"] == _id_da_especial(session)
    # C8: a janela da especial vai do marco (domingo 27/09) ate o fim do dia
    # SEGUINTE (segunda 28/09) em SP -- e o prazo derivado e essa meia-noite,
    # que em UTC cai as 03h de terca.
    assert datetime.fromisoformat(especial["deadline"]) == datetime(
        2026, 9, 29, 3, tzinfo=UTC
    )

    # A trilha (`GET /api/plans/current`) tambem publica a especial revelada,
    # e nao so o ciclo: o `special.mission` da trilha e a MESMA missao, com o
    # mesmo xp -- e nao o marcador `None` do plano ainda sem marco.
    plano_atual = client.get("/api/plans/current").json()["plan"]
    assert plano_atual["special"]["availability"] == "disponivel"
    assert plano_atual["special"]["mission"] is not None
    assert plano_atual["special"]["mission"]["id"] == especial["id"]
    assert plano_atual["special"]["mission"]["xp"] == 660

    concluida = _concluir(client, especial["id"], "op-especial").json()
    assert (concluida["availability"], concluida["xp"]) == ("concluida", 660)


def test_a_listagem_tem_so_avulsas_com_os_campos_novos(
    client: TestClient, relogio: list[datetime]
) -> None:
    client.post("/api/plans", json=_corpo())
    criada = client.post(
        "/api/missions",
        json={
            "instructions": "a",
            "completion_criterion": "c",
            "difficulty": 1,
            "estimated_minutes": 10,
            "deadline": "2026-10-01T12:00:00Z",
        },
    ).json()
    lista = client.get("/api/missions").json()
    assert [m["id"] for m in lista] == [criada["id"]]
    assert (criada["mission_type"], criada["day"], criada["availability"]) == (
        "avulsa",
        None,
        "disponivel",
    )


def test_o_ciclo_e_a_trilha_publicam_verificacao_evidencia_e_avaliacao(
    client: TestClient, relogio: list[datetime], session: Session
) -> None:
    """A diaria concluida com evidencia sai com os tres campos novos pelos
    DOIS caminhos que montam `MissionRead` para o ciclo: `GET /api/cycle` e a
    trilha `GET /api/plans/current`."""
    client.post("/api/plans", json=_corpo())
    missao = client.get("/api/cycle").json()["mission"]
    assert (missao["verification"], missao["evidence"], missao["evaluation"]) == (
        None,
        None,
        None,
    )
    resposta = client.post(
        f"/api/missions/{missao['id']}/complete",
        json={
            "operation_id": "op-ciclo-evidencia",
            "evidence": {"text": "Fiz tudo", "link": "https://exemplo.com/x"},
        },
    )
    assert resposta.status_code == 200, resposta.text
    session.add(
        MissionEvaluation(
            mission_id=missao["id"],
            state=EstadoDaAvaliacao.FALHOU,
            attempt=1,
            error_code=FalhaDaAvaliacao.TEMPO_ESGOTADO,
            model="modelo-x",
            requested_at=relogio[0],
            finished_at=relogio[0],
        )
    )
    session.flush()
    session.expire_all()

    esperado_evidencia = {"text": "Fiz tudo", "link": "https://exemplo.com/x"}
    esperado_avaliacao = {
        "state": "falhou",
        "verdict": None,
        "feedback": None,
        "error_code": "tempo_esgotado",
        "model": "modelo-x",
        "finished_at": "2026-09-23T15:00:00Z",
    }
    no_ciclo = client.get("/api/cycle").json()["mission"]
    na_trilha = next(
        d["mission"]
        for d in client.get("/api/plans/current").json()["plan"]["days"]
        if d["mission"] is not None and d["mission"]["id"] == missao["id"]
    )
    for lida in (no_ciclo, na_trilha):
        assert lida["verification"] == "com_evidencia"
        assert lida["evidence"] == esperado_evidencia
        assert lida["evaluation"] == esperado_avaliacao


def test_a_especial_concluida_com_evidencia_sai_com_os_campos_novos(
    client: TestClient, relogio: list[datetime]
) -> None:
    relogio[0] = ao_meio_dia(SEGUNDA)
    client.post("/api/plans", json=_corpo())
    for i in range(7):
        relogio[0] = ao_meio_dia(SEGUNDA + timedelta(days=i))
        missao = client.get("/api/cycle").json()["mission"]
        assert _concluir(client, missao["id"], f"op-{i}").status_code == 200
    especial = client.get("/api/cycle").json()["special"]
    assert (especial["verification"], especial["evidence"]) == (None, None)
    resposta = client.post(
        f"/api/missions/{especial['id']}/complete",
        json={"operation_id": "op-esp-ev", "evidence": {"text": "Prova feita"}},
    )
    assert resposta.status_code == 200, resposta.text
    no_ciclo = client.get("/api/cycle").json()["special"]
    na_trilha = client.get("/api/plans/current").json()["plan"]["special"]["mission"]
    for lida in (no_ciclo, na_trilha):
        assert lida["verification"] == "com_evidencia"
        assert lida["evidence"] == {"text": "Prova feita", "link": None}
        assert lida["evaluation"] is None


def test_plano_atual_inclui_sequencia_com_e_sem_plano_vigente(
    client: TestClient, relogio: list[datetime]
) -> None:
    relogio[0] = ao_meio_dia(SEGUNDA + timedelta(days=4))
    client.post("/api/plans", json=_corpo())
    for indice in range(4, 7):
        dia = SEGUNDA + timedelta(days=indice)
        relogio[0] = ao_meio_dia(dia)
        missao = client.get("/api/cycle").json()["mission"]
        assert _concluir(client, missao["id"], f"op-seq-{indice}").status_code == 200

    com_plano = client.get("/api/plans/current").json()
    assert com_plano["plan"] is not None
    assert com_plano["streak"] == 3
    assert com_plano["days_to_milestone"] == 4

    proxima_segunda = SEGUNDA + timedelta(days=7)
    relogio[0] = ao_meio_dia(proxima_segunda)
    sem_plano = client.get("/api/plans/current").json()
    assert sem_plano == {"plan": None, "streak": 3, "days_to_milestone": 4}


def test_plano_nao_replanejavel_responde_409_com_code_alinhado(
    client: TestClient,
    relogio: list[datetime],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _recusar(*_args: object, **_kwargs: object) -> None:
        raise PlanoNaoReplanejavelError("sem itens editaveis")

    monkeypatch.setattr(cycle_router, "criar_plano", _recusar)
    resposta = client.post("/api/plans", json=_corpo())

    assert resposta.status_code == 409
    assert resposta.json() == {
        "detail": "sem itens editaveis",
        "code": CodigoDeErro.PLANO_NAO_REPLANEJAVEL.value,
    }
    assert CodigoDeErro.SEMANA_ENCERRADA.value == SEMANA_ENCERRADA
    assert CodigoDeErro.SEMANA_DISTANTE.value == SEMANA_DISTANTE
    assert CodigoDeErro.PLANO_NAO_REPLANEJAVEL.value == PLANO_NAO_REPLANEJAVEL
