"""A migracao 0012: `propose_plan` e `plan_id` em `tutor_actions`."""

from collections.abc import Iterator
from datetime import UTC, date, datetime

import pytest
from alembic import command
from alembic.script import ScriptDirectory
from sqlalchemy import Engine, delete, inspect, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from kairyaquest.modules.missions.models import WeeklyPlan
from kairyaquest.modules.tutoring.domain import EstadoDaAcao, TipoDeAcao
from kairyaquest.modules.tutoring.models import TutorAction

from .conftest import alembic_config

ESTUDANTE = 1
REVISAO = "0012"
AGORA = datetime(2026, 9, 29, 15, tzinfo=UTC)
SEMANA = date(2026, 9, 28)


def _anterior_a_0012() -> str:
    script = ScriptDirectory.from_config(alembic_config())
    atual = script.get_revision(REVISAO)
    assert atual is not None
    assert isinstance(atual.down_revision, str)
    return atual.down_revision


def _mensagem_da_tutora(session: Session, cid: str) -> int:
    pergunta = session.execute(
        text(
            "INSERT INTO tutor_messages (user_id, role, content, status, "
            "client_message_id, created_at) VALUES (:u, 'user', 'oi', 'completa', "
            ":cid, :em) RETURNING id"
        ),
        {"u": ESTUDANTE, "cid": cid, "em": AGORA},
    ).scalar_one()
    return int(
        session.execute(
            text(
                "INSERT INTO tutor_messages (user_id, role, content, status, "
                "reply_to_id, created_at) VALUES (:u, 'tutor', 'ok', 'completa', "
                ":p, :em) RETURNING id"
            ),
            {"u": ESTUDANTE, "p": pergunta, "em": AGORA},
        ).scalar_one()
    )


def _plano(session: Session, semana: date = SEMANA) -> WeeklyPlan:
    plano = WeeklyPlan(user_id=ESTUDANTE, week_start=semana, created_at=AGORA)
    session.add(plano)
    session.flush()
    return plano


def _missao_id(session: Session) -> int:
    return int(
        session.execute(
            text(
                "INSERT INTO missions (user_id, mission_type, instructions, "
                "completion_criterion, difficulty, estimated_minutes, deadline, state) "
                "VALUES (:u, 'avulsa', 'Ler', 'Resumo', 1, 15, :em, 'pendente') "
                "RETURNING id"
            ),
            {"u": ESTUDANTE, "em": AGORA},
        ).scalar_one()
    )


def test_0012_aceita_propor_plano_proposta_e_executada(session: Session) -> None:
    resposta = _mensagem_da_tutora(session, "cid-0012-ok")
    plano = _plano(session)

    proposta = TutorAction(
        user_id=ESTUDANTE,
        message_id=resposta,
        kind=TipoDeAcao.PROPOR_PLANO,
        payload={"week_start": "2026-09-28"},
        state=EstadoDaAcao.PROPOSTA,
        created_at=AGORA,
    )
    executada = TutorAction(
        user_id=ESTUDANTE,
        message_id=resposta,
        kind=TipoDeAcao.PROPOR_PLANO,
        payload={"week_start": "2026-10-05"},
        state=EstadoDaAcao.EXECUTADA,
        plan_id=plano.id,
        created_at=AGORA,
        decided_at=AGORA,
    )
    session.add_all([proposta, executada])
    session.flush()

    relida = session.scalar(select(TutorAction).where(TutorAction.id == executada.id))
    assert relida is not None
    assert relida.kind is TipoDeAcao.PROPOR_PLANO
    assert relida.plan_id == plano.id
    assert relida.mission_id is None


@pytest.mark.parametrize(
    ("kind", "state", "usa_missao", "usa_plano"),
    [
        pytest.param("propose_plan", "executada", False, False, id="propose-sem-alvo"),
        pytest.param("propose_plan", "executada", True, True, id="propose-com-os-dois"),
        pytest.param("propose_plan", "executada", True, False, id="propose-so-missao"),
        pytest.param("create_mission", "executada", False, True, id="create-so-plano"),
        pytest.param(
            "reschedule_mission", "executada", True, True, id="reschedule-os-dois"
        ),
        pytest.param("propose_plan", "proposta", False, True, id="proposta-com-plano"),
    ],
)
def test_0012_alvo_incompativel_com_kind_ou_estado_e_recusado(
    session: Session,
    kind: str,
    state: str,
    usa_missao: bool,
    usa_plano: bool,
) -> None:
    resposta = _mensagem_da_tutora(
        session, f"cid-{kind}-{state}-{usa_missao}-{usa_plano}"
    )
    mission_id = _missao_id(session) if usa_missao else None
    plan_id = _plano(session).id if usa_plano else None
    decided_at = AGORA if state == "executada" else None

    with pytest.raises(IntegrityError) as erro, session.begin_nested():
        session.execute(
            text(
                "INSERT INTO tutor_actions "
                "(user_id, message_id, kind, payload, state, "
                "mission_id, plan_id, created_at, decided_at) "
                "VALUES (1, :r, :k, '{}'::jsonb, :s, :m, :p, :c, :d)"
            ),
            {
                "r": resposta,
                "k": kind,
                "s": state,
                "m": mission_id,
                "p": plan_id,
                "c": AGORA,
                "d": decided_at,
            },
        )
    assert "ck_tutor_actions_alvo_quando_executada" in str(erro.value.orig)


def test_plano_executado_por_acao_nao_pode_ser_apagado_por_baixo(
    session: Session,
) -> None:
    resposta = _mensagem_da_tutora(session, "cid-0012-fk")
    plano = _plano(session)
    session.add(
        TutorAction(
            user_id=ESTUDANTE,
            message_id=resposta,
            kind=TipoDeAcao.PROPOR_PLANO,
            payload={},
            state=EstadoDaAcao.EXECUTADA,
            plan_id=plano.id,
            created_at=AGORA,
            decided_at=AGORA,
        )
    )
    session.flush()

    with pytest.raises(IntegrityError) as recusa:
        session.execute(delete(WeeklyPlan).where(WeeklyPlan.id == plano.id))
        session.flush()
    assert "fk_tutor_actions_plan_owner" in str(recusa.value.orig)


@pytest.fixture
def acao_propose_plan_commitada(banco_migrado: Engine) -> Iterator[int]:
    with Session(bind=banco_migrado) as sessao:
        resposta = _mensagem_da_tutora(sessao, "cid-0012-downgrade")
        sessao.execute(
            text(
                "INSERT INTO tutor_actions "
                "(user_id, message_id, kind, payload, state, "
                "created_at) VALUES (1, :r, 'propose_plan', '{}'::jsonb, "
                "'proposta', :c)"
            ),
            {"r": resposta, "c": AGORA},
        )
        sessao.commit()
    try:
        yield resposta
    finally:
        with Session(bind=banco_migrado) as sessao:
            sessao.execute(
                text(
                    "DELETE FROM tutor_messages WHERE client_message_id = "
                    "'cid-0012-downgrade'"
                )
            )
            sessao.commit()


def test_downgrade_0012_recusa_com_propose_plan_gravado(
    banco_migrado: Engine, acao_propose_plan_commitada: int
) -> None:
    cfg = alembic_config()
    try:
        with pytest.raises(RuntimeError, match="propose_plan"):
            command.downgrade(cfg, _anterior_a_0012())
        with banco_migrado.connect() as conexao:
            versao = conexao.execute(
                text("SELECT version_num FROM alembic_version")
            ).scalar_one()
        assert versao == ScriptDirectory.from_config(cfg).get_current_head()
    finally:
        command.upgrade(cfg, "head")


def test_downgrade_0012_sem_dados_restaura_esquema_anterior(
    banco_migrado: Engine,
) -> None:
    cfg = alembic_config()
    try:
        command.downgrade(cfg, _anterior_a_0012())
        with banco_migrado.connect() as conexao:
            colunas = {c["name"] for c in inspect(conexao).get_columns("tutor_actions")}
            indices = {i["name"] for i in inspect(conexao).get_indexes("tutor_actions")}
            restricoes = {
                c["name"]
                for c in inspect(conexao).get_check_constraints("tutor_actions")
            }
            definicao_kind = conexao.execute(
                text(
                    "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                    "WHERE conname = 'ck_tutor_actions_kind'"
                )
            ).scalar_one()
        assert "plan_id" not in colunas
        assert "ix_tutor_actions_plan_id" not in indices
        assert "ck_tutor_actions_missao_so_quando_executada" in restricoes
        assert "ck_tutor_actions_alvo_quando_executada" not in restricoes
        assert "propose_plan" not in definicao_kind
    finally:
        command.upgrade(cfg, "head")
