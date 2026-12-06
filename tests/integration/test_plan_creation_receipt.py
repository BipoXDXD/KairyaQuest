"""Recibo absoluto por dono: prova da criação, sem conteúdo das missões."""

import json
from datetime import date, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from alembic import command
from alembic.script import ScriptDirectory
from fastapi.testclient import TestClient
from sqlalchemy import Engine, inspect, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from integration.test_resource_authorization import NOW
from integration.test_resource_authorization import accounts as accounts
from kairyaquest.modules.missions.cycle_service import (
    NovaDiaria,
    NovaEspecial,
    criar_plano,
    replanejar_plano,
)
from kairyaquest.modules.missions.models import Mission, WeeklyPlan
from kairyaquest.modules.tutoring.domain import (
    EstadoDaAcao,
    Papel,
    StatusDaMensagem,
    TipoDeAcao,
)
from kairyaquest.modules.tutoring.models import TutorAction, TutorMessage
from kairyaquest.modules.users.auth_models import AuthSession

from .conftest import alembic_config

FIXTURES = Path(__file__).parents[1] / "fixtures/plan_creation_fingerprints.json"
SEMANA = date(2026, 11, 30)
Accounts = tuple[TestClient, TestClient, list[AuthSession]]


def _fixture(index: int = 0) -> dict[str, Any]:
    cases: list[dict[str, Any]] = json.loads(FIXTURES.read_text(encoding="utf-8"))
    return cases[index]


def _receipt(client: TestClient, semana: date = SEMANA) -> Any:
    return client.get("/api/plans/receipt", params={"week_start": semana.isoformat()})


def _criar_pelo_servico(
    session: Session, user_id: int, entrada: dict[str, Any]
) -> None:
    criar_plano(
        session,
        user_id=user_id,
        semana=date.fromisoformat(entrada["week_start"]),
        diarias=[NovaDiaria(**dia) for dia in entrada["days"]],
        especial=NovaEspecial(**entrada["bonus"]),
        clock=lambda: NOW - timedelta(days=7),
    )


def _proposta(session: Session, user_id: int, entrada: dict[str, Any]) -> int:
    pergunta = TutorMessage(
        user_id=user_id,
        role=Papel.USUARIO,
        content="Monte meu plano",
        status=StatusDaMensagem.COMPLETA,
        client_message_id=str(uuid4()),
        created_at=NOW,
    )
    session.add(pergunta)
    session.flush()
    resposta = TutorMessage(
        user_id=user_id,
        role=Papel.TUTORA,
        content="Preparei o plano",
        status=StatusDaMensagem.COMPLETA,
        reply_to_id=pergunta.id,
        created_at=NOW,
    )
    session.add(resposta)
    session.flush()
    acao = TutorAction(
        user_id=user_id,
        message_id=resposta.id,
        kind=TipoDeAcao.PROPOR_PLANO,
        payload=entrada,
        state=EstadoDaAcao.PROPOSTA,
        created_at=NOW,
    )
    session.add(acao)
    session.flush()
    return acao.id


@pytest.mark.parametrize("index", [0, 1, 2])
def test_post_grava_impressao_e_recibo_exato_sem_textos_futuros(
    accounts: Accounts, session: Session, index: int
) -> None:
    a, _, rows = accounts
    fixture = _fixture(index)
    response = a.post("/api/plans", json=fixture["input"])
    assert response.status_code == 201, response.text
    receipt = _receipt(a)
    assert receipt.status_code == 200, receipt.text
    plan = session.scalars(
        select(WeeklyPlan).where(WeeklyPlan.user_id == rows[0].user_id)
    ).one()
    assert receipt.json() == {
        "plan_id": plan.id,
        "week_start": "2026-11-30",
        "creation_fingerprint": fixture["sha256"],
    }
    session.expire_all()
    persisted = session.get(WeeklyPlan, plan.id)
    assert persisted is not None
    assert persisted.creation_fingerprint == fixture["sha256"]
    # O contrato de criação permanece sem operação fictícia e sem replay 200.
    repeat = a.post("/api/plans", json=fixture["input"])
    assert repeat.status_code == 409
    assert repeat.json()["code"] == "plano_existente"
    # O override compartilha a Session entre requests. Reproduz o rollback
    # que o get_session real faz ao fechar a requisição que falhou.
    session.rollback()
    assert _receipt(a).json() == receipt.json()


def test_semana_alheia_e_ausente_tem_o_mesmo_404(
    accounts: Accounts, session: Session
) -> None:
    a, b, rows = accounts
    empty = _receipt(b)
    assert empty.status_code == 404
    assert a.post("/api/plans", json=_fixture()["input"]).status_code == 201
    hidden = _receipt(b)
    assert hidden.status_code == 404
    assert hidden.json() == empty.json()
    assert hidden.json() == {
        "detail": "missao nao encontrada",
        "code": "missao_nao_encontrada",
    }
    assert _receipt(a).status_code == 200
    assert (
        session.scalar(
            select(WeeklyPlan.id).where(WeeklyPlan.user_id == rows[1].user_id)
        )
        is None
    )


def test_duas_contas_recebem_somente_o_proprio_recibo(accounts: Accounts) -> None:
    a, b, _ = accounts
    body = _fixture()["input"]
    assert a.post("/api/plans", json=body).status_code == 201
    body["days"][0]["instructions"] = "Exclusivo da segunda conta"
    assert b.post("/api/plans", json=body).status_code == 201
    first, second = _receipt(a).json(), _receipt(b).json()
    assert first["plan_id"] != second["plan_id"]
    assert first["creation_fingerprint"] != second["creation_fingerprint"]


def test_recibo_da_criacao_permanece_disponivel_na_semana_encerrada(
    accounts: Accounts, session: Session
) -> None:
    a, _, rows = accounts
    body = _fixture()["normalized"]
    passada = SEMANA - timedelta(days=7)
    body["week_start"] = passada.isoformat()
    _criar_pelo_servico(session, rows[0].user_id, body)
    receipt = _receipt(a, passada)
    assert receipt.status_code == 200, receipt.text
    assert receipt.json()["week_start"] == "2026-11-23"
    assert len(receipt.json()["creation_fingerprint"]) == 64
    assert set(receipt.json()) == {"plan_id", "week_start", "creation_fingerprint"}


def test_legado_nulo_nao_reconstroi_prova_do_corpo_enviado(
    accounts: Accounts, session: Session
) -> None:
    a, _, rows = accounts
    plan = WeeklyPlan(user_id=rows[0].user_id, week_start=SEMANA, created_at=NOW)
    session.add(plan)
    session.flush()
    receipt = _receipt(a)
    assert receipt.status_code == 200, receipt.text
    assert receipt.json() == {
        "plan_id": plan.id,
        "week_start": "2026-11-30",
        "creation_fingerprint": None,
    }
    session.expire_all()
    persisted = session.get(WeeklyPlan, plan.id)
    assert persisted is not None and persisted.creation_fingerprint is None


def test_kairya_cria_recibo_e_replanejamento_nao_altera_a_prova_original(
    accounts: Accounts, session: Session
) -> None:
    a, _, rows = accounts
    fixture = _fixture()
    action_id = _proposta(session, rows[0].user_id, fixture["input"])
    response = a.post(
        f"/api/tutoring/actions/{action_id}/confirm",
        json={"operation_id": str(uuid4())},
    )
    assert response.status_code == 200, response.text
    receipt = _receipt(a)
    assert receipt.status_code == 200, receipt.text
    assert receipt.json()["creation_fingerprint"] == fixture["sha256"]
    assert receipt.json()["plan_id"] == response.json()["action"]["plan_id"]
    replanejar_plano(
        session,
        user_id=rows[0].user_id,
        semana=SEMANA,
        diarias=[NovaDiaria("Novo texto", "Novo critério", 5, 1440)] * 7,
        especial=NovaEspecial("Nova especial", "Novo resultado", 1),
        clock=lambda: NOW,
    )
    session.flush()
    session.expire_all()
    assert (
        session.scalar(
            select(Mission.instructions).where(
                Mission.user_id == rows[0].user_id,
                Mission.day == SEMANA + timedelta(days=6),
            )
        )
        == "Novo texto"
    )
    assert _receipt(a).json() == receipt.json()


@pytest.mark.parametrize("query", [{}, {"week_start": "invalida"}])
def test_recibo_exige_data_absoluta_valida(
    accounts: Accounts, query: dict[str, str]
) -> None:
    response = accounts[0].get("/api/plans/receipt", params=query)
    assert response.status_code == 422, response.text


def test_recibo_exige_sessao_do_cookie(accounts: Accounts) -> None:
    a, _, _ = accounts
    a.cookies.clear()
    assert _receipt(a).status_code == 401


def test_recibo_recusa_contexto_de_sessao_trocado(accounts: Accounts) -> None:
    a, _, rows = accounts
    assert a.post("/api/plans", json=_fixture()["input"]).status_code == 201
    a.headers["X-Session-ID"] = str(rows[1].id)
    receipt = _receipt(a)
    assert receipt.status_code == 409, receipt.text
    assert receipt.json()["code"] == "session_changed"
    assert "plan_id" not in receipt.json()
    assert "creation_fingerprint" not in receipt.json()


@pytest.mark.parametrize("invalid", ["", "A" * 64, "g" * 64, "a" * 63, "a" * 65])
def test_banco_recusa_impressao_que_nao_e_sha256_hex_minusculo(
    session: Session, invalid: str
) -> None:
    # Falha se a coluna deixar de recusar prova vazia, truncada ou não canônica.
    with pytest.raises(IntegrityError) as rejected:
        session.execute(
            text(
                "INSERT INTO weekly_plans "
                "(user_id, week_start, created_at, creation_fingerprint) "
                "VALUES (1, :week, :now, :fingerprint)"
            ),
            {"week": SEMANA, "now": NOW, "fingerprint": invalid},
        )
    assert "ck_weekly_plans_creation_fingerprint" in str(rejected.value.orig)


def test_0015_preserva_legado_e_fks_na_ida_e_volta(banco_migrado: Engine) -> None:
    engine = banco_migrado
    assert "creation_fingerprint" in {
        column["name"] for column in inspect(engine).get_columns("weekly_plans")
    }
    revision = ScriptDirectory.from_config(alembic_config()).get_revision("0015")
    assert revision is not None and revision.down_revision == "0014"
    before_fks = {
        table: inspect(engine).get_foreign_keys(table)
        for table in ("missions", "tutor_actions")
    }
    plan_id = None
    try:
        command.downgrade(alembic_config(), "0014")
        with engine.begin() as connection:
            plan_id = connection.execute(
                text(
                    "INSERT INTO weekly_plans (user_id, week_start, created_at) "
                    "VALUES (1, '2020-01-06', :now) RETURNING id"
                ),
                {"now": NOW},
            ).scalar_one()
        command.upgrade(alembic_config(), "0015")
        with engine.connect() as connection:
            row = connection.execute(
                text(
                    "SELECT id, user_id, week_start, created_at, creation_fingerprint "
                    "FROM weekly_plans WHERE id=:id"
                ),
                {"id": plan_id},
            ).one()
            assert tuple(row) == (plan_id, 1, date(2020, 1, 6), NOW, None)
        assert {
            table: inspect(engine).get_foreign_keys(table) for table in before_fks
        } == before_fks
        command.downgrade(alembic_config(), "0014")
        assert "creation_fingerprint" not in {
            column["name"] for column in inspect(engine).get_columns("weekly_plans")
        }
        command.upgrade(alembic_config(), "0015")
    finally:
        command.upgrade(alembic_config(), "head")
        if plan_id is not None:
            with engine.begin() as connection:
                connection.execute(
                    text("DELETE FROM weekly_plans WHERE id=:id"), {"id": plan_id}
                )
