"""0017: sessoes de foco por missao, idempotencia, API e concorrencia real."""

import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from alembic import command
from alembic.script import ScriptDirectory
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, inspect, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from integration.authenticated_client import authenticated_client
from integration.conftest import alembic_config
from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_session
from kairyaquest.core.errors import MissaoExpiradaError, OperacaoReutilizadaError
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.main import app
from kairyaquest.modules.missions.domain import (
    FocusState,
    MissionState,
    TransicaoIlegalError,
)
from kairyaquest.modules.missions.focus_service import pausar_foco, retomar_foco
from kairyaquest.modules.missions.models import Mission, MissionFocusSession
from kairyaquest.modules.missions.service import (
    concluir_missao,
    criar_missao,
    iniciar_missao,
)
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.models import User

AGORA = datetime(2026, 12, 6, 12, 0, tzinfo=UTC)
SEGUNDOS_LIMITE = 30
LIMITE_DE_TRAVA = "2s"


class RelogioMutavel:
    def __init__(self, inicial: datetime) -> None:
        self.atual = inicial

    def __call__(self) -> datetime:
        return self.atual

    def avancar(self, delta: timedelta) -> None:
        self.atual += delta


@pytest.fixture
def relogio() -> RelogioMutavel:
    return RelogioMutavel(AGORA)


@pytest.fixture
def client(
    legacy_account: None, session: Session, relogio: RelogioMutavel
) -> Iterator[TestClient]:
    anteriores = app.dependency_overrides.copy()
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: relogio
    try:
        with authenticated_client(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)


def _criar_missao_api(client: TestClient, relogio: RelogioMutavel) -> dict[str, Any]:
    resp = client.post(
        "/api/missions",
        json={
            "instructions": "Estudar arquitetura",
            "completion_criterion": "Resumo pronto",
            "difficulty": 2,
            "estimated_minutes": 45,
            "deadline": (relogio() + timedelta(days=2)).isoformat(),
        },
    )
    assert resp.status_code == 201, resp.text
    return dict(resp.json())


# ---------------------------------------------------------------------------
# Migracao 0017 & restricoes do banco
# ---------------------------------------------------------------------------


def test_0017_encadeia_na_0016_e_upgrade_downgrade(banco_migrado: Engine) -> None:
    cfg = alembic_config()
    revisao = ScriptDirectory.from_config(cfg).get_revision("0017")
    assert revisao is not None
    assert revisao.down_revision == "0016"
    try:
        command.downgrade(cfg, "0016")
        assert "mission_focus_sessions" not in inspect(banco_migrado).get_table_names()
        command.upgrade(cfg, "0017")
        assert "mission_focus_sessions" in inspect(banco_migrado).get_table_names()
    finally:
        command.upgrade(cfg, "head")


def test_downgrade_0017_recusa_quando_ha_dados(banco_migrado: Engine) -> None:
    cfg = alembic_config()
    with Session(banco_migrado) as setup:
        missao = criar_missao(
            setup,
            user_id=USUARIO_UNICO,
            instructions="Missao temporaria",
            completion_criterion="Feita",
            difficulty=1,
            estimated_minutes=15,
            deadline=AGORA + timedelta(days=1),
        )
        setup.add(
            MissionFocusSession(
                mission_id=missao.id,
                user_id=USUARIO_UNICO,
                started_at=AGORA,
                ended_at=None,
            )
        )
        setup.commit()
        mission_id = missao.id
    try:
        with pytest.raises(RuntimeError, match="mission_focus_sessions"):
            command.downgrade(cfg, "0016")
    finally:
        with Session(banco_migrado) as cleanup:
            cleanup.execute(delete(Mission).where(Mission.id == mission_id))
            cleanup.commit()
        command.upgrade(cfg, "head")


def test_restricoes_da_tabela_mission_focus_sessions(session: Session) -> None:
    missao = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Foco DB",
        completion_criterion="Testar constraints",
        difficulty=2,
        estimated_minutes=30,
        deadline=AGORA + timedelta(days=1),
    )

    with pytest.raises(IntegrityError) as err_interval, session.begin_nested():
        session.add(
            MissionFocusSession(
                mission_id=missao.id,
                user_id=USUARIO_UNICO,
                started_at=AGORA,
                ended_at=AGORA - timedelta(seconds=1),
            )
        )
        session.flush()
    assert "ck_mission_focus_sessions_interval" in str(err_interval.value.orig)

    session.add(
        MissionFocusSession(
            mission_id=missao.id,
            user_id=USUARIO_UNICO,
            started_at=AGORA,
            ended_at=None,
        )
    )
    session.flush()

    with pytest.raises(IntegrityError) as err_unique, session.begin_nested():
        session.add(
            MissionFocusSession(
                mission_id=missao.id,
                user_id=USUARIO_UNICO,
                started_at=AGORA + timedelta(seconds=10),
                ended_at=None,
            )
        )
        session.flush()
    assert "uq_mission_focus_sessions_one_open" in str(err_unique.value.orig)

    session.delete(missao)
    session.flush()
    restantes = session.scalars(select(MissionFocusSession)).all()
    assert restantes == []


# ---------------------------------------------------------------------------
# Fluxo HTTP: start -> pause -> resume -> pause -> complete + idempotencia
# ---------------------------------------------------------------------------


def test_ciclo_de_vida_completo_do_foco(
    client: TestClient, relogio: RelogioMutavel
) -> None:
    criada = _criar_missao_api(client, relogio)
    mission_id = criada["id"]
    assert criada["focus"] == {
        "state": FocusState.IDLE.value,
        "accumulated_seconds": 0,
        "active_started_at": None,
    }

    # Start abre foco automaticamente
    iniciada = client.post(
        f"/api/missions/{mission_id}/start",
        json={"operation_id": str(uuid4())},
    )
    assert iniciada.status_code == 200, iniciada.text
    assert iniciada.json()["focus"] == {
        "state": "running",
        "accumulated_seconds": 0,
        "active_started_at": AGORA.isoformat().replace("+00:00", "Z"),
    }

    # Avanca 90s e pausa (idempotente)
    relogio.avancar(timedelta(seconds=90))
    op_pause_1 = str(uuid4())
    pausada = client.post(
        f"/api/missions/{mission_id}/focus/pause",
        json={"operation_id": op_pause_1},
    )
    assert pausada.status_code == 200, pausada.text
    assert pausada.json()["focus"] == {
        "state": "paused",
        "accumulated_seconds": 90,
        "active_started_at": None,
    }
    reenvio_pause = client.post(
        f"/api/missions/{mission_id}/focus/pause",
        json={"operation_id": op_pause_1},
    )
    assert reenvio_pause.status_code == 200
    assert reenvio_pause.json() == pausada.json()

    # Pausa com nova chave quando ja pausada -> 409 transicao_ilegal
    pause_repetido = client.post(
        f"/api/missions/{mission_id}/focus/pause",
        json={"operation_id": str(uuid4())},
    )
    assert pause_repetido.status_code == 409
    assert pause_repetido.json()["code"] == "transicao_ilegal"

    # Avanca 300s pausado (nao acumula) e retoma
    relogio.avancar(timedelta(seconds=300))
    op_resume_1 = str(uuid4())
    retomada = client.post(
        f"/api/missions/{mission_id}/focus/resume",
        json={"operation_id": op_resume_1},
    )
    assert retomada.status_code == 200, retomada.text
    assert retomada.json()["focus"] == {
        "state": "running",
        "accumulated_seconds": 90,
        "active_started_at": relogio().isoformat().replace("+00:00", "Z"),
    }
    reenvio_resume = client.post(
        f"/api/missions/{mission_id}/focus/resume",
        json={"operation_id": op_resume_1},
    )
    assert reenvio_resume.status_code == 200
    assert reenvio_resume.json() == retomada.json()

    # Resume com nova chave quando ja rodando -> 409 transicao_ilegal
    resume_repetido = client.post(
        f"/api/missions/{mission_id}/focus/resume",
        json={"operation_id": str(uuid4())},
    )
    assert resume_repetido.status_code == 409
    assert resume_repetido.json()["code"] == "transicao_ilegal"

    # Avanca 45s e conclui: fecha segmento aberto e devolve accumulated_seconds=135
    relogio.avancar(timedelta(seconds=45))
    concluida = client.post(
        f"/api/missions/{mission_id}/complete",
        json={"operation_id": str(uuid4())},
    )
    assert concluida.status_code == 200, concluida.text
    assert concluida.json()["focus"] == {
        "state": "completed",
        "accumulated_seconds": 135,
        "active_started_at": None,
    }

    # Pausa/retoma em concluida -> 409 transicao_ilegal
    for acao in ("pause", "resume"):
        r = client.post(
            f"/api/missions/{mission_id}/focus/{acao}",
            json={"operation_id": str(uuid4())},
        )
        assert r.status_code == 409
        assert r.json()["code"] == "transicao_ilegal"


def test_pausa_e_retomada_em_pendente_ou_operacao_reutilizada_ou_csrf_ou_outro_dono(
    client: TestClient, session: Session, relogio: RelogioMutavel
) -> None:
    missao_a = _criar_missao_api(client, relogio)
    missao_b = _criar_missao_api(client, relogio)

    # Pendente -> 409 transicao_ilegal
    for acao in ("pause", "resume"):
        r = client.post(
            f"/api/missions/{missao_a['id']}/focus/{acao}",
            json={"operation_id": str(uuid4())},
        )
        assert r.status_code == 409
        assert r.json()["code"] == "transicao_ilegal"

    # Start com op_s -> reusar op_s em pause/resume -> 409 operacao_reutilizada
    op_start = str(uuid4())
    assert (
        client.post(
            f"/api/missions/{missao_a['id']}/start", json={"operation_id": op_start}
        ).status_code
        == 200
    )
    reuso_tipo = client.post(
        f"/api/missions/{missao_a['id']}/focus/pause",
        json={"operation_id": op_start},
    )
    assert reuso_tipo.status_code == 409
    assert reuso_tipo.json()["code"] == "operacao_reutilizada"

    op_pause = str(uuid4())
    assert (
        client.post(
            f"/api/missions/{missao_a['id']}/focus/pause",
            json={"operation_id": op_pause},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/missions/{missao_b['id']}/start",
            json={"operation_id": str(uuid4())},
        ).status_code
        == 200
    )
    reuso_missao = client.post(
        f"/api/missions/{missao_b['id']}/focus/pause",
        json={"operation_id": op_pause},
    )
    assert reuso_missao.status_code == 409
    assert reuso_missao.json()["code"] == "operacao_reutilizada"

    # Sem CSRF -> 403
    with TestClient(app, base_url="https://testserver") as sem_csrf:
        sem_csrf.cookies.update(client.cookies)
        r_csrf = sem_csrf.post(
            f"/api/missions/{missao_a['id']}/focus/resume",
            json={"operation_id": str(uuid4())},
            headers={"Origin": "https://testserver"},
        )
        assert r_csrf.status_code == 403

    # Outro usuario -> 404 missao_nao_encontrada
    outro = User(display_name="Outro", state=AccountState.ACTIVE)
    session.add(outro)
    session.flush()
    missao_outro = criar_missao(
        session,
        user_id=outro.id,
        instructions="Alheia",
        completion_criterion="Alheia",
        difficulty=1,
        estimated_minutes=15,
        deadline=relogio() + timedelta(days=1),
    )
    iniciar_missao(session, outro.id, missao_outro.id, str(uuid4()), clock=relogio)
    session.flush()
    r_alheia = client.post(
        f"/api/missions/{missao_outro.id}/focus/pause",
        json={"operation_id": str(uuid4())},
    )
    assert r_alheia.status_code == 404
    assert r_alheia.json()["code"] == "missao_nao_encontrada"


def test_diaria_expirada_recusa_pause_e_resume(
    session: Session, relogio: RelogioMutavel
) -> None:
    from kairyaquest.modules.missions.cycle_service import (
        NovaDiaria,
        NovaEspecial,
        criar_plano,
    )

    segunda = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)
    relogio.atual = segunda
    diaria = NovaDiaria("Estudar", "Resumo", 2, 30)
    plano = criar_plano(
        session,
        user_id=USUARIO_UNICO,
        semana=segunda.date(),
        diarias=[diaria] * 7,
        especial=NovaEspecial("Bonus", "Resumo", 60),
        clock=relogio,
    )
    dia_missao = plano.dias[0].missao
    assert dia_missao is not None
    missao_id = dia_missao.missao.id
    iniciar_missao(session, USUARIO_UNICO, missao_id, str(uuid4()), clock=relogio)
    # Avanca 2 dias -> diaria de segunda expirou
    relogio.avancar(timedelta(days=2))
    with pytest.raises(MissaoExpiradaError):
        pausar_foco(session, USUARIO_UNICO, missao_id, str(uuid4()), clock=relogio)
    with pytest.raises(MissaoExpiradaError):
        retomar_foco(session, USUARIO_UNICO, missao_id, str(uuid4()), clock=relogio)


# ---------------------------------------------------------------------------
# Concorrencia real: start x pause, resume x resume, pause x complete
# ---------------------------------------------------------------------------


@contextmanager
def _missao_commitada(engine: Engine) -> Iterator[int]:
    with Session(bind=engine) as sessao:
        missao = criar_missao(
            sessao,
            user_id=USUARIO_UNICO,
            instructions="Concorrencia foco",
            completion_criterion="Sem deadlock",
            difficulty=2,
            estimated_minutes=30,
            deadline=datetime.now(UTC) + timedelta(days=1),
        )
        sessao.commit()
        mission_id = missao.id
    try:
        yield mission_id
    finally:
        with Session(bind=engine) as sessao:
            sessao.execute(text(f"SET LOCAL lock_timeout = '{LIMITE_DE_TRAVA}'"))
            sessao.execute(delete(Mission).where(Mission.id == mission_id))
            sessao.commit()


def _rodar_em_paralelo(
    engine: Engine, tarefas: list[Callable[[Session], Any]]
) -> list[tuple[str, Any]]:
    barreira = threading.Barrier(len(tarefas), timeout=SEGUNDOS_LIMITE)
    resultados: list[tuple[str, Any] | None] = [None] * len(tarefas)

    def executar(indice: int, tarefa: Callable[[Session], Any]) -> None:
        with Session(bind=engine, expire_on_commit=False) as sessao:
            sessao.connection()
            barreira.wait()
            try:
                valor = tarefa(sessao)
                sessao.commit()
                resultados[indice] = ("ok", valor)
            except TransicaoIlegalError:
                sessao.rollback()
                resultados[indice] = ("transicao_ilegal", None)
            except OperacaoReutilizadaError:
                sessao.rollback()
                resultados[indice] = ("chave_gasta", None)

    threads = [
        threading.Thread(target=executar, args=(i, t)) for i, t in enumerate(tarefas)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=SEGUNDOS_LIMITE)
        assert not t.is_alive(), "thread travada: possivel deadlock"
    assert None not in resultados
    return [r for r in resultados if r is not None]


def test_concorrencia_dois_resumes_simultaneos_produzem_um_so_segmento_aberto(
    banco_migrado: Engine,
) -> None:
    with _missao_commitada(banco_migrado) as mission_id:
        t0 = datetime.now(UTC)
        with Session(bind=banco_migrado) as s:
            iniciar_missao(s, USUARIO_UNICO, mission_id, str(uuid4()), clock=lambda: t0)
            pausar_foco(
                s,
                USUARIO_UNICO,
                mission_id,
                str(uuid4()),
                clock=lambda: t0 + timedelta(seconds=10),
            )
            s.commit()

        t1 = t0 + timedelta(seconds=20)
        resultados = _rodar_em_paralelo(
            banco_migrado,
            [
                lambda s: (
                    retomar_foco(
                        s, USUARIO_UNICO, mission_id, str(uuid4()), clock=lambda: t1
                    ).id
                ),
                lambda s: (
                    retomar_foco(
                        s, USUARIO_UNICO, mission_id, str(uuid4()), clock=lambda: t1
                    ).id
                ),
            ],
        )
        assert sorted(r[0] for r in resultados) == ["ok", "transicao_ilegal"]
        with Session(bind=banco_migrado) as s:
            abertas = s.scalars(
                select(MissionFocusSession).where(
                    MissionFocusSession.mission_id == mission_id,
                    MissionFocusSession.ended_at.is_(None),
                )
            ).all()
            assert len(abertas) == 1


def test_concorrencia_reenvio_simultaneo_de_pause_nao_falha(
    banco_migrado: Engine,
) -> None:
    with _missao_commitada(banco_migrado) as mission_id:
        t0 = datetime.now(UTC)
        with Session(bind=banco_migrado) as s:
            iniciar_missao(s, USUARIO_UNICO, mission_id, str(uuid4()), clock=lambda: t0)
            s.commit()

        op = str(uuid4())
        t1 = t0 + timedelta(seconds=30)
        resultados = _rodar_em_paralelo(
            banco_migrado,
            [
                lambda s: (
                    pausar_foco(s, USUARIO_UNICO, mission_id, op, clock=lambda: t1).id
                ),
                lambda s: (
                    pausar_foco(s, USUARIO_UNICO, mission_id, op, clock=lambda: t1).id
                ),
            ],
        )
        assert [r[0] for r in resultados] == ["ok", "ok"]


def test_concorrencia_pause_vs_complete_sem_deadlock(banco_migrado: Engine) -> None:
    with _missao_commitada(banco_migrado) as mission_id:
        t0 = datetime.now(UTC)
        with Session(bind=banco_migrado) as s:
            iniciar_missao(s, USUARIO_UNICO, mission_id, str(uuid4()), clock=lambda: t0)
            s.commit()

        t1 = t0 + timedelta(seconds=45)
        resultados = _rodar_em_paralelo(
            banco_migrado,
            [
                lambda s: (
                    pausar_foco(
                        s, USUARIO_UNICO, mission_id, str(uuid4()), clock=lambda: t1
                    ).state
                ),
                lambda s: (
                    concluir_missao(
                        s, USUARIO_UNICO, mission_id, str(uuid4()), clock=lambda: t1
                    ).state
                ),
            ],
        )
        rotulos = sorted(r[0] for r in resultados)
        # Se complete entrou primeiro -> pause recebe transicao_ilegal;
        # se pause entrou primeiro -> ambos ok.
        assert rotulos in (["ok", "ok"], ["ok", "transicao_ilegal"])
        with Session(bind=banco_migrado) as s:
            missao = s.get(Mission, mission_id)
            assert missao is not None and missao.state is MissionState.CONCLUIDA
            abertas = s.scalars(
                select(MissionFocusSession).where(
                    MissionFocusSession.mission_id == mission_id,
                    MissionFocusSession.ended_at.is_(None),
                )
            ).all()
            assert abertas == []
