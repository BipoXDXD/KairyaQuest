"""`GET /api/progress/weekly`: numeros da semana, comparacao e atencao."""

from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from integration.authenticated_client import authenticated_client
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
)
from integration.test_missions_listagem_consultas import contando_consultas
from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_session
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.main import app
from kairyaquest.modules.missions.cycle_domain import FUSO_DO_CICLO
from kairyaquest.modules.missions.domain import (
    MissionState,
    MissionType,
    Veredito,
)
from kairyaquest.modules.missions.models import (
    WeeklyPlan,
)
from kairyaquest.modules.progression.weekly import (
    Janela,
    NumerosDaSemana,
    Semana,
    janelas_da_semana,
    ler_numeros,
    ler_semana,
)
from kairyaquest.modules.tutoring.checkin_service import ler_checkin

ZERADOS = {
    "focus_minutes": 0,
    "missions_completed": 0,
    "flashcards_reviewed": 0,
    "retention_percent": None,
}


@pytest.fixture
def relogio() -> list[datetime]:
    """O "agora" da rota; o teste troca o unico item para mudar de dia."""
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


@pytest.fixture
def ana(session: Session) -> int:
    return criar_aluno(session, "Ana")


def _corpo(client: TestClient, **params: str) -> dict[str, Any]:
    resposta = client.get("/api/progress/weekly", params=params)
    assert resposta.status_code == 200, resposta.text
    corpo: dict[str, Any] = resposta.json()
    return corpo


# --- Numeros de uma janela ---------------------------------------------------


def test_foco_aberto_na_virada_fica_dividido(session: Session, ana: int) -> None:
    domingo = SEGUNDA - timedelta(minutes=30)
    agora = SEGUNDA + timedelta(minutes=20)
    criar_foco(session, ana, domingo, None)
    atual, _ = janelas_da_semana(Semana.CURRENT, agora)
    passada, _ = janelas_da_semana(Semana.PREVIOUS, agora)

    assert ler_numeros(session, ana, passada).focus_minutes == 30
    assert ler_numeros(session, ana, atual).focus_minutes == 20


def test_a_janela_inclui_o_inicio_e_exclui_o_fim(session: Session, ana: int) -> None:
    janela = Janela(SEGUNDA, SEGUNDA + timedelta(days=7))
    cartao = criar_cartao(session, ana, vence=SEXTA)
    um_instante = timedelta(microseconds=1)
    for quando in (
        janela.inicio - um_instante,
        janela.inicio,
        janela.fim - um_instante,
        janela.fim,
    ):
        criar_concluida(session, ana, quando)
    for quando in (janela.inicio - um_instante, janela.inicio):
        criar_revisao(session, cartao, quando, acertou=True)
    criar_foco(session, ana, janela.inicio - timedelta(hours=1), janela.inicio)
    criar_foco(session, ana, janela.fim, None)

    assert ler_numeros(session, ana, janela) == NumerosDaSemana(
        focus_minutes=0,
        missions_completed=2,
        flashcards_reviewed=1,
        retention_percent=100,
    )


def test_missao_de_qualquer_tipo_conta_pela_conclusao(
    session: Session, ana: int
) -> None:
    plano = WeeklyPlan(user_id=ana, week_start=SEGUNDA.date(), created_at=SEGUNDA)
    session.add(plano)
    session.flush()
    criar_concluida(
        session,
        ana,
        SEXTA - timedelta(hours=1),
        mission_type=MissionType.DIARIA,
        plan_id=plano.id,
        day=SEXTA.date(),
        deadline=None,
    )
    criar_concluida(session, ana, SEXTA - timedelta(hours=1))
    criar_missao_direta(session, ana)

    atual, _ = janelas_da_semana(Semana.CURRENT, SEXTA)
    assert ler_numeros(session, ana, atual).missions_completed == 2


def test_um_acerto_em_tres_e_33_e_a_recusada_nao_conta(
    session: Session, ana: int
) -> None:
    cartao = criar_cartao(session, ana, vence=SEXTA)
    for acertou in (True, False, False):
        criar_revisao(session, cartao, SEXTA - timedelta(hours=1), acertou=acertou)
    criar_revisao(session, cartao, None, acertou=True)

    atual, _ = janelas_da_semana(Semana.CURRENT, SEXTA)
    numeros = ler_numeros(session, ana, atual)
    assert (numeros.flashcards_reviewed, numeros.retention_percent) == (3, 33)


def test_dois_alunos_nao_se_misturam(session: Session, ana: int) -> None:
    bia = criar_aluno(session, "Bia")
    hoje = SEXTA - timedelta(hours=2)
    criar_concluida(session, ana, hoje)
    criar_foco(session, ana, hoje, hoje + timedelta(minutes=25))
    criar_revisao(session, criar_cartao(session, ana, vence=hoje), hoje, acertou=True)
    criar_missao_direta(session, ana, deadline=hoje)
    derivadas = criar_avaliada(session, ana, Veredito.PARCIAL, hoje)
    criar_foco(session, bia, hoje, hoje + timedelta(minutes=5))

    da_ana = ler_semana(session, ana, semana=Semana.CURRENT, clock=lambda: SEXTA)
    da_bia = ler_semana(session, bia, semana=Semana.CURRENT, clock=lambda: SEXTA)

    assert da_ana.totais == NumerosDaSemana(25, 2, 1, 100)
    assert (da_ana.atencao.atrasadas, da_ana.atencao.cartoes_a_revisar) == (1, 1)
    assert da_ana.atencao.avaliacao is not None
    assert da_ana.atencao.avaliacao.mission_id == derivadas.id
    assert da_bia.totais == NumerosDaSemana(5, 0, 0, None)
    assert (da_bia.atencao.atrasadas, da_bia.atencao.cartoes_a_revisar) == (0, 0)
    assert da_bia.atencao.avaliacao is None


# --- A rota ------------------------------------------------------------------


def test_aluno_vazio_tem_totais_zerados_e_nenhuma_atencao(client: TestClient) -> None:
    resposta = client.get("/api/progress/weekly", params={"week": "current"})

    assert resposta.status_code == 200, resposta.text
    assert resposta.headers.get_list("cache-control") == ["private, no-store"]
    assert resposta.json() == {
        "timezone": "America/Sao_Paulo",
        "week": "current",
        "period": {"start": "2026-12-07", "end": "2026-12-11"},
        "comparison_period": {"start": "2026-11-30", "end": "2026-12-04"},
        "totals": ZERADOS,
        "comparison": ZERADOS,
        "daily_focus": [
            {"date": f"2026-12-{dia:02d}", "focus_minutes": 0} for dia in range(7, 14)
        ],
        "attention": [],
    }


def test_a_semana_atual_compara_com_o_mesmo_trecho(
    client: TestClient, session: Session
) -> None:
    """O que aconteceu na semana anterior depois deste instante fica fora."""
    ha_uma_semana = SEXTA - timedelta(days=7)
    criar_concluida(session, USUARIO_UNICO, SEXTA - timedelta(hours=1))
    criar_concluida(session, USUARIO_UNICO, ha_uma_semana - timedelta(minutes=1))
    criar_concluida(session, USUARIO_UNICO, ha_uma_semana + timedelta(minutes=1))
    criar_foco(
        session,
        USUARIO_UNICO,
        ha_uma_semana - timedelta(minutes=10),
        ha_uma_semana + timedelta(minutes=50),
    )

    corpo = _corpo(client, week="current")

    assert corpo["totals"] == ZERADOS | {"missions_completed": 1}
    assert corpo["comparison"] == ZERADOS | {
        "missions_completed": 1,
        "focus_minutes": 10,
    }


def test_a_semana_passada_e_inteira_e_traz_os_sete_dias(
    client: TestClient, session: Session
) -> None:
    """Cada dia arredonda para baixo; o total arredonda a soma dos segundos."""
    quinta = datetime(2026, 12, 3, 23, 30, tzinfo=FUSO_DO_CICLO)
    criar_foco(
        session, USUARIO_UNICO, quinta, quinta + timedelta(minutes=50, seconds=30)
    )
    domingo = datetime(2026, 12, 6, 23, 59, tzinfo=FUSO_DO_CICLO)
    criar_foco(session, USUARIO_UNICO, domingo, domingo + timedelta(minutes=5))
    segundos = datetime(2026, 11, 30, 8, tzinfo=FUSO_DO_CICLO)
    criar_foco(session, USUARIO_UNICO, segundos, segundos + timedelta(seconds=45))

    corpo = _corpo(client, week="previous")

    assert corpo["week"] == "previous"
    assert corpo["period"] == {"start": "2026-11-30", "end": "2026-12-06"}
    assert corpo["comparison_period"] == {"start": "2026-11-23", "end": "2026-11-29"}
    assert corpo["totals"]["focus_minutes"] == 52
    assert [dia["focus_minutes"] for dia in corpo["daily_focus"]] == [
        0,
        0,
        0,
        30,
        20,
        0,
        1,
    ]
    assert corpo["daily_focus"][0]["date"] == "2026-11-30"


@pytest.mark.parametrize(
    ("agora", "semana", "inicio"),
    [
        (SEGUNDA + timedelta(hours=9), "previous", "2026-11-30"),
        (SEGUNDA + timedelta(days=1, hours=9), "current", "2026-12-07"),
    ],
    ids=["segunda", "terca"],
)
def test_sem_week_a_segunda_abre_na_semana_passada(
    client: TestClient,
    relogio: list[datetime],
    agora: datetime,
    semana: str,
    inicio: str,
) -> None:
    relogio[0] = agora

    corpo = _corpo(client)

    assert (corpo["week"], corpo["period"]["start"]) == (semana, inicio)


def test_segunda_a_meia_noite_em_ponto_e_um_periodo_de_um_dia(
    client: TestClient, relogio: list[datetime]
) -> None:
    relogio[0] = SEGUNDA

    corpo = _corpo(client, week="current")

    assert corpo["period"] == {"start": "2026-12-07", "end": "2026-12-07"}
    assert corpo["comparison_period"] == {"start": "2026-11-30", "end": "2026-11-30"}


def test_sem_sessao_responde_401(client: TestClient) -> None:
    client.cookies.clear()
    assert client.get("/api/progress/weekly").status_code == 401


def test_week_fora_do_contrato_responde_422(client: TestClient) -> None:
    resposta = client.get("/api/progress/weekly", params={"week": "outra"})
    assert resposta.status_code == 422


def test_o_numero_de_consultas_nao_cresce_com_as_missoes(
    client: TestClient, session: Session
) -> None:
    def popular(quantidade: int) -> None:
        for _ in range(quantidade):
            quando = SEXTA - timedelta(hours=2)
            criar_avaliada(session, USUARIO_UNICO, Veredito.PARCIAL, quando)
            criar_foco(session, USUARIO_UNICO, quando, quando + timedelta(minutes=1))
            criar_missao_direta(session, USUARIO_UNICO, deadline=quando)

    def custo() -> int:
        session.expire_all()
        with contando_consultas(session.connection()) as consultas:
            _corpo(client, week="current")
        return len(consultas)

    popular(1)
    com_uma = custo()
    popular(10)
    assert custo() == com_uma


# --- O que merece atencao ----------------------------------------------------


@pytest.mark.parametrize("semana", ["current", "previous"])
def test_a_atencao_vem_em_ordem_e_nao_depende_da_semana(
    client: TestClient, session: Session, semana: str
) -> None:
    ontem = SEXTA - timedelta(days=1)
    parcial = criar_avaliada(session, USUARIO_UNICO, Veredito.PARCIAL, ontem)
    for _ in range(3):
        criar_cartao(session, USUARIO_UNICO, vence=ontem)
    criar_missao_direta(session, USUARIO_UNICO, deadline=ontem)
    criar_missao_direta(
        session,
        USUARIO_UNICO,
        deadline=ontem,
        state=MissionState.EM_ANDAMENTO,
        started_at=ontem,
    )

    assert _corpo(client, week=semana)["attention"] == [
        {"code": "overdue_missions", "count": 2},
        {"code": "due_flashcards", "count": 3},
        {
            "code": "evaluation_needs_work",
            "mission_id": parcial.id,
            "title": "Derivadas",
            "verdict": "parcial",
        },
    ]


def test_so_a_avulsa_aberta_com_prazo_vencido_esta_atrasada(
    session: Session, ana: int
) -> None:
    """A mesma regra do lembrete: o prazo deste instante ainda nao venceu, e a
    diaria perdida nao e atraso (ela nao tem prazo proprio)."""
    plano = WeeklyPlan(user_id=ana, week_start=SEGUNDA.date(), created_at=SEGUNDA)
    session.add(plano)
    session.flush()
    ontem = SEXTA - timedelta(days=1)
    criar_missao_direta(
        session,
        ana,
        mission_type=MissionType.DIARIA,
        plan_id=plano.id,
        day=ontem.date(),
        deadline=None,
    )
    criar_concluida(session, ana, SEXTA, deadline=ontem)
    criar_missao_direta(session, ana, deadline=SEXTA)

    lida = ler_semana(session, ana, semana=None, clock=lambda: SEXTA)
    assert lida.atencao.atrasadas == 0


def test_a_semana_e_o_checkin_contam_as_mesmas_pendencias(
    session: Session, ana: int
) -> None:
    """Duas implementacoes da mesma regra: o painel e o lembrete aparecem na
    mesma tela e nao podem dizer numeros diferentes."""
    um_instante = timedelta(microseconds=1)
    for prazo in (SEXTA - timedelta(days=40), SEXTA - um_instante):
        criar_missao_direta(session, ana, deadline=prazo)
        criar_missao_direta(
            session,
            ana,
            deadline=prazo,
            state=MissionState.EM_ANDAMENTO,
            started_at=prazo,
        )
        criar_concluida(session, ana, prazo, deadline=prazo)
    for prazo in (SEXTA, SEXTA + um_instante):
        criar_missao_direta(session, ana, deadline=prazo)
    for vence in (SEXTA - um_instante, SEXTA, SEXTA + um_instante):
        criar_cartao(session, ana, vence=vence)

    atencao = ler_semana(session, ana, semana=None, clock=lambda: SEXTA).atencao
    checkin = ler_checkin(session, ana, clock=lambda: SEXTA)

    assert atencao.atrasadas == checkin.overdue_missions_count == 4
    assert atencao.cartoes_a_revisar == checkin.due_flashcards_count == 2


def test_cartao_ou_baralho_arquivado_nao_pede_revisao(
    session: Session, ana: int
) -> None:
    ontem = SEXTA - timedelta(days=1)
    criar_cartao(session, ana, vence=ontem, arquivado=ontem)
    criar_cartao(session, ana, vence=ontem, baralho_arquivado=ontem)
    criar_cartao(session, ana, vence=SEXTA + timedelta(minutes=1))

    lida = ler_semana(session, ana, semana=None, clock=lambda: SEXTA)
    assert lida.atencao.cartoes_a_revisar == 0


def test_a_avaliacao_que_atendeu_ou_passou_de_30_dias_nao_aparece(
    client: TestClient, session: Session
) -> None:
    criar_avaliada(session, USUARIO_UNICO, Veredito.ATENDE, SEXTA - timedelta(days=1))
    criar_avaliada(session, USUARIO_UNICO, Veredito.PARCIAL, SEXTA - timedelta(days=31))

    assert _corpo(client)["attention"] == []


def test_vale_a_avaliacao_mais_recente_e_o_titulo_cabe_em_80(
    client: TestClient, session: Session
) -> None:
    criar_avaliada(session, USUARIO_UNICO, Veredito.PARCIAL, SEXTA - timedelta(days=3))
    recente = criar_avaliada(
        session,
        USUARIO_UNICO,
        Veredito.NAO_ATENDE,
        SEXTA - timedelta(days=2),
        "Ler  o\ncapítulo " + "muito longo " * 20,
    )

    (item,) = _corpo(client)["attention"]
    assert item["mission_id"] == recente.id
    assert item["verdict"] == "nao_atende"
    assert item["title"].startswith("Ler o capítulo muito longo")
    assert item["title"].endswith("…")
    assert len(item["title"]) <= 80
