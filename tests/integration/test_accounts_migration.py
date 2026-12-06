"""Fundacao multiusuario: preservacao do legado e chaves por proprietario."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from alembic import command
from sqlalchemy import Connection, Engine, func, inspect, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Session

from kairyaquest.core.errors import OperacaoReutilizadaError
from kairyaquest.modules.missions.domain import (
    MotivoDoReagendamento,
    OrigemDoReagendamento,
)
from kairyaquest.modules.missions.models import MissionOperation, MissionReschedule
from kairyaquest.modules.missions.service import criar_missao, reagendar_missao
from kairyaquest.modules.tutoring.models import TutorAction, TutorMessage
from kairyaquest.modules.tutoring.service import (
    Executada,
    ParaGerar,
    Tutoria,
    confirmar_acao,
    preparar_turno,
)
from kairyaquest.modules.users.auth_domain import AuthTokenPurpose, EmailIntentionState
from kairyaquest.modules.users.auth_models import (
    AuthRateBucket,
    AuthSession,
    AuthToken,
    EmailIntention,
    UserCredential,
)

from .conftest import alembic_config

AGORA = datetime(2026, 12, 4, 15, tzinfo=UTC)
CHAVE = "0d250672-d258-42f5-b551-46c69c6c8d60"


def _usuario(session: Session) -> int:
    return int(
        session.execute(
            text("INSERT INTO users(display_name) VALUES ('Conta A1') RETURNING id")
        ).scalar_one()
    )


def _snapshot(
    conexao: Connection, colunas: dict[str, list[str]]
) -> dict[str, list[tuple[Any, ...]]]:
    return {
        tabela: [
            tuple(linha)
            for linha in conexao.execute(
                text(f"SELECT {', '.join(campos)} FROM {tabela} ORDER BY 1")
            )
        ]
        for tabela, campos in colunas.items()
    }


@pytest.fixture
def legado_0012(banco_migrado: Engine) -> Iterator[dict[str, list[str]]]:
    cfg = alembic_config()
    command.downgrade(cfg, "0012")
    with banco_migrado.begin() as conexao:
        missao = conexao.execute(
            text(
                "INSERT INTO missions (user_id, instructions, completion_criterion, "
                "difficulty, estimated_minutes, deadline, mission_type, state, "
                "completed_at) VALUES (1, 'Legado A1', 'Resumo', 2, 30, :em, "
                "'avulsa', 'concluida', :em) RETURNING id"
            ),
            {"em": AGORA},
        ).scalar_one()
        conexao.execute(
            text(
                "INSERT INTO mission_operations(operation_id, mission_id, kind) "
                "VALUES ('a1-legacy-op', :m, 'reschedule')"
            ),
            {"m": missao},
        )
        conexao.execute(
            text(
                "INSERT INTO mission_reschedules(mission_id, operation_id, "
                "previous_deadline, new_deadline, reason, origin, rescheduled_at) "
                "VALUES (:m, 'a1-legacy-op', :antes, :em, 'falta_de_tempo', "
                "'kairya', :em)"
            ),
            {"m": missao, "antes": AGORA - timedelta(days=1), "em": AGORA},
        )
        entrada = conexao.execute(
            text(
                "INSERT INTO xp_entries(user_id, mission_id, amount, source, "
                "credited_at) VALUES (1, :m, 40, 'mission_completed', :em) RETURNING id"
            ),
            {"m": missao, "em": AGORA},
        ).scalar_one()
        conexao.execute(
            text(
                "INSERT INTO user_achievements"
                "(user_id, code, unlocked_at, xp_entry_id) "
                "VALUES (1, 'first_steps', :em, :xp)"
            ),
            {"xp": entrada, "em": AGORA},
        )
        pergunta = conexao.execute(
            text(
                "INSERT INTO tutor_messages(user_id, role, content, status, "
                "client_message_id, created_at) VALUES (1, 'user', 'oi', 'completa', "
                "'a1-legacy-message', :em) RETURNING id"
            ),
            {"em": AGORA},
        ).scalar_one()
        resposta = conexao.execute(
            text(
                "INSERT INTO tutor_messages(user_id, role, content, status, "
                "reply_to_id, created_at) VALUES (1, 'tutor', 'ola', 'completa', "
                ":p, :em) RETURNING id"
            ),
            {"p": pergunta, "em": AGORA},
        ).scalar_one()
        conexao.execute(
            text(
                "INSERT INTO tutor_actions(message_id, kind, payload, state, "
                "mission_id, operation_id, created_at, decided_at) VALUES "
                "(:r, 'create_mission', '{}', 'executada', :m, 'a1-legacy-action', "
                ":em, :em)"
            ),
            {"r": resposta, "m": missao, "em": AGORA},
        )
        tabelas = (
            "users",
            "missions",
            "mission_operations",
            "mission_reschedules",
            "tutor_messages",
            "tutor_actions",
            "xp_entries",
            "user_achievements",
        )
        colunas = {
            tabela: [c["name"] for c in inspect(conexao).get_columns(tabela)]
            for tabela in tabelas
        }
    try:
        yield colunas
    finally:
        command.upgrade(cfg, "head")
        with banco_migrado.begin() as conexao:
            conexao.execute(
                text("DELETE FROM tutor_messages WHERE id = :p"), {"p": pergunta}
            )
            conexao.execute(text("DELETE FROM missions WHERE id = :m"), {"m": missao})


def test_upgrade_populado_preserva_legado_xp_ids_e_fks(
    banco_migrado: Engine, legado_0012: dict[str, list[str]]
) -> None:
    with banco_migrado.connect() as conexao:
        antes = _snapshot(conexao, legado_0012)
    assert all(antes.values())

    command.upgrade(alembic_config(), "head")

    with banco_migrado.connect() as conexao:
        assert _snapshot(conexao, legado_0012) == antes
        legado = conexao.execute(
            text("SELECT id, account_id, state FROM users WHERE id = 1")
        ).one()
        assert legado.id == 1 and isinstance(legado.account_id, UUID)
        assert legado.state == "legacy"
        assert (
            conexao.execute(text("SELECT count(*) FROM user_credentials")).scalar_one()
            == 0
        )
        for tabela in ("mission_operations", "mission_reschedules", "tutor_actions"):
            assert conexao.execute(
                text(f"SELECT DISTINCT user_id FROM {tabela}")
            ).scalars().all() == [1]
        elo = next(
            fk
            for fk in inspect(conexao).get_foreign_keys("mission_reschedules")
            if fk["name"] == "fk_mission_reschedules_operacao"
        )
        assert elo["constrained_columns"] == [
            "user_id",
            "operation_id",
            "mission_id",
            "operation_kind",
        ]
        assert elo["referred_columns"] == [
            "user_id",
            "operation_id",
            "mission_id",
            "kind",
        ]


def test_primeiro_cadastro_nao_recebe_usuario_legado(session: Session) -> None:
    """Prova da fundacao; cadastro HTTP pertence a A2/A4."""
    novo = _usuario(session)
    contas = session.execute(
        text("SELECT id, account_id, state FROM users WHERE id IN (1, :u) ORDER BY id"),
        {"u": novo},
    ).all()
    assert novo > 1
    assert len(contas) == 2 and contas[0].account_id != contas[1].account_id
    assert [c.state for c in contas] == ["legacy", "pending_verification"]
    assert (
        session.execute(
            text("SELECT count(*) FROM missions WHERE user_id = :u"), {"u": novo}
        ).scalar_one()
        == 0
    )


def test_mesmo_uuid_e_independente_em_duas_contas(
    session: Session, tutoria: Tutoria
) -> None:
    outro = _usuario(session)
    for user_id in (1, outro):
        missao = criar_missao(
            session,
            user_id=user_id,
            instructions=f"Missao {user_id}",
            completion_criterion="Resumo",
            difficulty=1,
            estimated_minutes=10,
            deadline=AGORA + timedelta(days=1),
        )
        reagendar_missao(
            session,
            user_id,
            missao.id,
            CHAVE,
            novo_prazo=AGORA + timedelta(days=2),
            motivo=MotivoDoReagendamento.FALTA_DE_TEMPO,
            origem=OrigemDoReagendamento.USUARIO,
            clock=lambda: AGORA,
        )
        preparo = preparar_turno(
            session,
            user_id=user_id,
            client_message_id=CHAVE,
            conteudo="Oi",
            tutoria=tutoria,
            clock=lambda: AGORA,
        )
        assert isinstance(preparo, ParaGerar)
    session.flush()
    for modelo, coluna in (
        (MissionOperation, MissionOperation.operation_id),
        (MissionReschedule, MissionReschedule.operation_id),
        (TutorMessage, TutorMessage.client_message_id),
    ):
        assert (
            session.scalar(
                select(func.count()).select_from(modelo).where(coluna == CHAVE)
            )
            == 2
        )


def _proposta(session: Session, user_id: int, chave: str) -> TutorAction:
    pergunta = TutorMessage(
        user_id=user_id,
        role="user",
        content="Oi",
        status="completa",
        client_message_id=chave,
        created_at=AGORA,
    )
    session.add(pergunta)
    session.flush()
    resposta = TutorMessage(
        user_id=user_id,
        role="tutor",
        content="Uma missao",
        status="completa",
        reply_to_id=pergunta.id,
        created_at=AGORA,
    )
    session.add(resposta)
    session.flush()
    acao = TutorAction(
        user_id=user_id,
        message_id=resposta.id,
        kind="create_mission",
        state="proposta",
        created_at=AGORA,
        payload={
            "instructions": "Ler",
            "completion_criterion": "Resumo",
            "difficulty": 1,
            "estimated_minutes": 10,
            "deadline": "2026-12-05T15:00:00Z",
        },
    )
    session.add(acao)
    session.flush()
    return acao


def test_confirmacoes_com_mesmo_uuid_preservam_resultado_de_cada_conta(
    session: Session,
) -> None:
    outro = _usuario(session)
    primeira = _proposta(session, 1, "a1-action-a")
    segunda = _proposta(session, outro, "a1-action-b")
    resultado_a = confirmar_acao(session, 1, primeira.id, CHAVE, clock=lambda: AGORA)
    resultado_b = confirmar_acao(session, outro, segunda.id, CHAVE, clock=lambda: AGORA)
    assert isinstance(resultado_a, Executada) and isinstance(resultado_b, Executada)
    assert resultado_a.missao.id != resultado_b.missao.id
    assert (resultado_a.missao.user_id, resultado_b.missao.user_id) == (1, outro)
    reenvio = confirmar_acao(session, outro, segunda.id, CHAVE, clock=lambda: AGORA)
    assert isinstance(reenvio, Executada) and reenvio.missao.id == resultado_b.missao.id
    terceira = _proposta(session, outro, "a1-action-c")
    with pytest.raises(OperacaoReutilizadaError):
        confirmar_acao(session, outro, terceira.id, CHAVE, clock=lambda: AGORA)
    assert terceira.state == "proposta" and terceira.mission_id is None


@pytest.mark.parametrize(
    "vinculo",
    ["operation", "history", "reply", "action", "action_mission", "action_plan"],
)
def test_fk_recusa_vinculo_entre_contas(session: Session, vinculo: str) -> None:
    outro = _usuario(session)
    acao = _proposta(session, 1, "a1-fk-message")
    missao = criar_missao(
        session,
        user_id=1,
        instructions="Ler",
        completion_criterion="Resumo",
        difficulty=1,
        estimated_minutes=10,
        deadline=AGORA + timedelta(days=1),
    )
    if vinculo == "operation":
        sql = (
            "INSERT INTO mission_operations(user_id,operation_id,mission_id,kind) "
            "VALUES (:u,'a1-cross',:m,'start')"
        )
        restricao = "fk_mission_operations_mission_owner"
    elif vinculo == "history":
        reagendar_missao(
            session,
            1,
            missao.id,
            "a1-cross",
            novo_prazo=AGORA + timedelta(days=2),
            motivo=MotivoDoReagendamento.FALTA_DE_TEMPO,
            origem=OrigemDoReagendamento.USUARIO,
            clock=lambda: AGORA,
        )
        sql = "UPDATE mission_reschedules SET user_id = :u WHERE mission_id = :m"
        restricao = "fk_mission_reschedules_"
    elif vinculo == "reply":
        sql = "UPDATE tutor_messages SET user_id = :u WHERE id = :r"
        restricao = "fk_tutor_"
    elif vinculo == "action":
        sql = "UPDATE tutor_actions SET user_id = :u WHERE id = :a"
        restricao = "fk_tutor_actions_message_owner"
    elif vinculo == "action_mission":
        sql = (
            "UPDATE tutor_actions SET state='executada', decided_at=:em, "
            "mission_id=:m WHERE id=:a"
        )
        # Uma acao de B apontando para a missao de A.
        acao = _proposta(session, outro, "a1-fk-other-action")
        restricao = "fk_tutor_actions_mission_owner"
    else:
        plano = session.execute(
            text(
                "INSERT INTO weekly_plans(user_id,week_start,created_at) "
                "VALUES (:u,'2026-11-30',:em) RETURNING id"
            ),
            {"u": 1, "em": AGORA},
        ).scalar_one()
        acao = _proposta(session, outro, "a1-fk-other-plan")
        sql = (
            "UPDATE tutor_actions SET kind='propose_plan', state='executada', "
            "decided_at=:em, plan_id=:p WHERE id=:a"
        )
        restricao = "fk_tutor_actions_plan_owner"
    with pytest.raises(IntegrityError, match=restricao), session.begin_nested():
        session.execute(
            text(sql),
            {
                "u": outro,
                "m": missao.id,
                "r": acao.message_id,
                "a": acao.id,
                "em": AGORA,
                "p": plano if vinculo == "action_plan" else None,
            },
        )


def test_downgrade_recusa_dados_multiusuario_incompativeis(
    banco_migrado: Engine,
) -> None:
    with banco_migrado.begin() as conexao:
        revisao_antes = conexao.execute(
            text("SELECT version_num FROM alembic_version")
        ).scalar_one()
        novo = conexao.execute(
            text("INSERT INTO users(display_name) VALUES ('Publica A1') RETURNING id")
        ).scalar_one()
    try:
        with pytest.raises(DBAPIError, match="0013.*dados"):
            command.downgrade(alembic_config(), "0012")
        with banco_migrado.connect() as conexao:
            assert (
                conexao.execute(
                    text("SELECT version_num FROM alembic_version")
                ).scalar_one()
                == revisao_antes
            )
            assert (
                conexao.execute(
                    text("SELECT state FROM users WHERE id = :u"), {"u": novo}
                ).scalar_one()
                == "pending_verification"
            )
    finally:
        with banco_migrado.begin() as conexao:
            conexao.execute(text("DELETE FROM users WHERE id = :u"), {"u": novo})


def test_modelos_de_autenticacao_persistem_geracao_digests_e_timestamps(
    session: Session,
) -> None:
    credencial = UserCredential(
        user_id=1,
        canonical_email="test@example.invalid",
        delivery_email="Test@example.invalid",
        password_hash="hash-de-teste",
        security_generation=1,
        created_at=AGORA,
        updated_at=AGORA,
    )
    sessao = AuthSession(
        user_id=1,
        auth_secret_hash="a" * 64,
        revocation_secret_hash="b" * 64,
        credential_generation=1,
        created_at=AGORA,
        last_seen_at=AGORA,
        idle_expires_at=AGORA + timedelta(days=7),
        expires_at=AGORA + timedelta(days=30),
    )
    token = AuthToken(
        user_id=1,
        purpose=AuthTokenPurpose.EMAIL_VERIFICATION,
        token_hash="c" * 64,
        credential_generation=1,
        created_at=AGORA,
        expires_at=AGORA + timedelta(hours=24),
    )
    intencao = EmailIntention(
        user_id=1,
        purpose=AuthTokenPurpose.EMAIL_VERIFICATION,
        credential_generation=1,
        state=EmailIntentionState.PENDING,
        attempts=0,
        created_at=AGORA,
        available_at=AGORA,
        expires_at=AGORA + timedelta(hours=24),
    )
    bucket = AuthRateBucket(
        scope="register_origin",
        key_hash="d" * 64,
        window_start=AGORA,
        count=1,
        expires_at=AGORA + timedelta(hours=1),
    )
    session.add_all([credencial, sessao, token, intencao, bucket])
    session.flush()
    session.expire_all()
    assert credencial.security_generation == token.credential_generation == 1
    assert intencao.credential_generation == sessao.credential_generation == 1
    assert sessao.auth_secret_hash == "a" * 64
    assert sessao.revocation_secret_hash == "b" * 64
    assert token.token_hash == "c" * 64
    assert token.purpose is AuthTokenPurpose.EMAIL_VERIFICATION
    assert intencao.state is EmailIntentionState.PENDING
    assert sessao.created_at == token.created_at == AGORA
    assert sessao.expires_at.tzinfo is not None
    assert (
        credencial.email_verified_at is sessao.revoked_at is token.consumed_at is None
    )
    assert intencao.lease_id is None
    assert intencao.lease_expires_at is None
    assert intencao.sent_at is None
    assert bucket.count == 1


@pytest.mark.parametrize(
    "tabela", ["mission_operations", "tutor_messages", "tutor_actions"]
)
def test_downgrade_recusa_chaves_que_colidiriam_globalmente(
    banco_migrado: Engine,
    tabela: str,
) -> None:
    usuarios: list[int] = []
    try:
        with Session(banco_migrado) as session:
            for indice in range(2):
                user_id = _usuario(session)
                usuarios.append(user_id)
                session.execute(
                    text("UPDATE users SET state='legacy' WHERE id=:u"), {"u": user_id}
                )
                acao = _proposta(session, user_id, CHAVE)
                if tabela == "tutor_actions":
                    confirmar_acao(
                        session, user_id, acao.id, CHAVE, clock=lambda: AGORA
                    )
                elif tabela == "mission_operations":
                    missao = criar_missao(
                        session,
                        user_id=user_id,
                        instructions=f"Legado {indice}",
                        completion_criterion="Resumo",
                        difficulty=1,
                        estimated_minutes=10,
                        deadline=AGORA + timedelta(days=1),
                    )
                    reagendar_missao(
                        session,
                        user_id,
                        missao.id,
                        CHAVE,
                        novo_prazo=AGORA + timedelta(days=2),
                        motivo=MotivoDoReagendamento.FALTA_DE_TEMPO,
                        origem=OrigemDoReagendamento.USUARIO,
                        clock=lambda: AGORA,
                    )
            # Isola cada guarda: remove a colisao das mensagens quando o alvo e outro.
            if tabela != "tutor_messages":
                session.execute(
                    text(
                        "UPDATE tutor_messages SET client_message_id="
                        "client_message_id || '-' || user_id "
                        "WHERE user_id=:u AND role='user'"
                    ),
                    {"u": usuarios[-1]},
                )
            session.commit()
        with pytest.raises(DBAPIError, match="0013.*dados"):
            command.downgrade(alembic_config(), "0012")
        with banco_migrado.connect() as conexao:
            assert (
                conexao.execute(
                    text(f"SELECT count(*) FROM {tabela} WHERE user_id IN (:a,:b)"),
                    {"a": usuarios[0], "b": usuarios[1]},
                ).scalar_one()
                >= 2
            )
    finally:
        with banco_migrado.begin() as conexao:
            for user_id in usuarios:
                # A FK da acao protege a missao; apagar a conversa primeiro.
                conexao.execute(
                    text("DELETE FROM tutor_messages WHERE user_id=:u"),
                    {"u": user_id},
                )
                conexao.execute(text("DELETE FROM users WHERE id=:u"), {"u": user_id})
