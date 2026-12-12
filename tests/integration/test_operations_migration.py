"""A migracao 0025: opinioes, avisos por e-mail e contagem de alertas.

Cada recusa e vista pelo NOME da restricao, por `INSERT` cru. O `downgrade` recusa
se houver opiniao ou aviso; contagem de alerta sozinha nao o impede.
"""

from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from alembic import command
from sqlalchemy import Connection, Engine, inspect, text
from sqlalchemy.exc import IntegrityError

from integration.palco_da_exclusao import esperar_bloqueio_por
from kairyaquest.modules.operations.domain import NotificationKind, Screen, Signal
from kairyaquest.modules.users.auth_domain import EmailIntentionState

from .conftest import alembic_config

REVISAO = "0025"
ANTERIOR = "0024"
AGORA = datetime(2026, 12, 12, 15, tzinfo=UTC)
TABELAS = ("user_feedback", "notification_emails", "alert_counters")


@pytest.fixture
def estudante(banco_migrado: Engine) -> Iterator[int]:
    """Conta commitada; o fim devolve o esquema a `head` e apaga o que sobrou."""
    with banco_migrado.begin() as conexao:
        user_id = conexao.scalar(
            text(
                "INSERT INTO users(display_name, state) "
                "VALUES ('Fase 11 migracao', 'active') RETURNING id"
            )
        )
    assert isinstance(user_id, int)
    try:
        yield user_id
    finally:
        command.upgrade(alembic_config(), "head")
        with banco_migrado.begin() as conexao:
            conexao.execute(text("DELETE FROM alert_counters"))
            conexao.execute(text("DELETE FROM notification_emails"))
            conexao.execute(text("DELETE FROM users WHERE id = :u"), {"u": user_id})


def _inserir(conexao: Connection, tabela: str, valores: dict[str, Any]) -> None:
    colunas = ", ".join(valores)
    marcas = ", ".join(f":{c}" for c in valores)
    conexao.execute(text(f"INSERT INTO {tabela}({colunas}) VALUES ({marcas})"), valores)


def _opiniao(conexao: Connection, dono: int, **troca: Any) -> UUID:
    valores = {
        "id": uuid4(),
        "user_id": dono,
        "operation_id": uuid4(),
        "body": "Gostei",
        "screen": "flashcards",
        "created_at": AGORA,
        **troca,
    }
    _inserir(conexao, "user_feedback", valores)
    return UUID(str(valores["id"]))


def _aviso(conexao: Connection, dono: int | None, **troca: Any) -> UUID:
    valores = {
        "id": uuid4(),
        "kind": "retention_first",
        "dedupe_key": uuid4().hex,
        "user_id": dono,
        "state": "pending",
        "attempts": 0,
        "created_at": AGORA,
        "available_at": AGORA,
        **troca,
    }
    _inserir(conexao, "notification_emails", valores)
    return UUID(str(valores["id"]))


def _contagem(conexao: Connection, **troca: Any) -> None:
    _inserir(
        conexao,
        "alert_counters",
        {"signal": "http_5xx", "hour_start": AGORA, "count": 1, **troca},
    )


INSERIR: dict[str, Callable[[Connection, int], object]] = {
    "user_feedback": _opiniao,
    "notification_emails": _aviso,
}


def _versao(conexao: Connection) -> str:
    return str(conexao.scalar(text("SELECT version_num FROM alembic_version")))


def _contar(conexao: Connection, tabela: str) -> int:
    return int(conexao.scalar(text(f"SELECT count(*) FROM {tabela}")) or 0)


def test_vazias_desce_a_0024_e_sobe_de_novo(
    banco_migrado: Engine, estudante: int
) -> None:
    command.downgrade(alembic_config(), ANTERIOR)
    with banco_migrado.connect() as conexao:
        assert _versao(conexao) == ANTERIOR
        assert not [t for t in TABELAS if inspect(conexao).has_table(t)]

    command.upgrade(alembic_config(), REVISAO)
    with banco_migrado.begin() as conexao:
        assert _versao(conexao) == REVISAO
        for tabela, inserir in INSERIR.items():
            inserir(conexao, estudante)
            assert _contar(conexao, tabela) == 1


def test_contagem_de_alerta_nao_impede_a_descida(
    banco_migrado: Engine, estudante: int
) -> None:
    with banco_migrado.begin() as conexao:
        _contagem(conexao)
    command.downgrade(alembic_config(), ANTERIOR)
    with banco_migrado.connect() as conexao:
        assert _versao(conexao) == ANTERIOR


@pytest.mark.parametrize("tabela", INSERIR)
def test_downgrade_recusa_perder_dados_e_nao_muda_nada(
    banco_migrado: Engine, estudante: int, tabela: str
) -> None:
    with banco_migrado.begin() as conexao:
        INSERIR[tabela](conexao, estudante)
        versao = _versao(conexao)

    with pytest.raises(RuntimeError, match=f"1 .*{tabela}.*0024"):
        command.downgrade(alembic_config(), ANTERIOR)

    with banco_migrado.connect() as conexao:
        assert _versao(conexao) == versao
        assert _contar(conexao, tabela) == 1
        assert all(inspect(conexao).has_table(t) for t in TABELAS)


@pytest.mark.parametrize("tabela", INSERIR)
def test_downgrade_espera_uma_linha_nao_commitada_antes_de_contar(
    banco_migrado: Engine, estudante: int, tabela: str
) -> None:
    with ThreadPoolExecutor(max_workers=1) as executor:
        with banco_migrado.connect() as gravando:
            INSERIR[tabela](gravando, estudante)
            dono = gravando.scalar(text("SELECT pg_backend_pid()"))
            descida = executor.submit(command.downgrade, alembic_config(), ANTERIOR)
            esperar_bloqueio_por(banco_migrado, dono, descida)
            gravando.commit()
        with pytest.raises(RuntimeError, match=f"1 .*{tabela}.*0024"):
            descida.result(15)


@pytest.mark.parametrize(
    ("troca", "restricao"),
    [
        ({"body": ""}, "ck_user_feedback_body"),
        ({"body": "x" * 1001}, "ck_user_feedback_body"),
        ({"screen": "conversa"}, "ck_user_feedback_screen"),
    ],
)
def test_opiniao_invalida_e_recusada(
    banco_migrado: Engine, estudante: int, troca: dict[str, Any], restricao: str
) -> None:
    with (
        banco_migrado.connect() as conexao,
        pytest.raises(IntegrityError, match=restricao),
    ):
        _opiniao(conexao, estudante, **troca)


def test_opiniao_conta_caracteres_e_aceita_toda_tela(
    banco_migrado: Engine, estudante: int
) -> None:
    with banco_migrado.connect() as conexao:
        # 1.000 caracteres e 4.000 bytes.
        _opiniao(conexao, estudante, body="😀" * 1000)
        for tela in Screen:
            _opiniao(conexao, estudante, screen=tela.value)
        assert _contar(conexao, "user_feedback") == len(Screen) + 1


def test_uma_operacao_por_conta_grava_uma_opiniao(
    banco_migrado: Engine, estudante: int
) -> None:
    operacao = uuid4()
    with banco_migrado.connect() as conexao:
        _opiniao(conexao, estudante, operation_id=operacao)
        with pytest.raises(
            IntegrityError, match="uq_user_feedback_user_id_operation_id"
        ):
            _opiniao(conexao, estudante, operation_id=operacao)


@pytest.mark.parametrize(
    ("troca", "restricao"),
    [
        ({"kind": "outro"}, "ck_notification_emails_kind"),
        ({"state": "lido"}, "ck_notification_emails_state"),
        ({"user_id": None}, "ck_notification_emails_owner"),
        ({"kind": "alert_digest"}, "ck_notification_emails_owner"),
        ({"kind": "feedback"}, "ck_notification_emails_feedback"),
        ({"attempts": 4}, "ck_notification_emails_attempts"),
        ({"attempts": -1}, "ck_notification_emails_attempts"),
        ({"state": "sent"}, "ck_notification_emails_sent_at"),
        ({"sent_at": AGORA}, "ck_notification_emails_sent_at"),
        ({"state": "sending"}, "ck_notification_emails_lease"),
        ({"lease_id": uuid4()}, "ck_notification_emails_lease"),
        (
            {"available_at": AGORA - timedelta(seconds=1)},
            "ck_notification_emails_timestamps",
        ),
    ],
)
def test_aviso_invalido_e_recusado(
    banco_migrado: Engine, estudante: int, troca: dict[str, Any], restricao: str
) -> None:
    with (
        banco_migrado.connect() as conexao,
        pytest.raises(IntegrityError, match=restricao),
    ):
        _aviso(conexao, estudante, **troca)


def test_aceita_todo_tipo_e_todo_estado_de_aviso(
    banco_migrado: Engine, estudante: int
) -> None:
    prazo = {"lease_id": uuid4(), "lease_expires_at": AGORA}
    extras: dict[str, dict[str, Any]] = {"sending": prazo, "sent": {"sent_at": AGORA}}
    with banco_migrado.connect() as conexao:
        opiniao = _opiniao(conexao, estudante)
        for tipo in NotificationKind:
            _aviso(
                conexao,
                None if tipo is NotificationKind.ALERT_DIGEST else estudante,
                kind=tipo.value,
                feedback_id=opiniao if tipo is NotificationKind.FEEDBACK else None,
            )
        for estado in EmailIntentionState:
            _aviso(
                conexao, estudante, state=estado.value, **extras.get(estado.value, {})
            )
        assert _contar(conexao, "notification_emails") == len(NotificationKind) + len(
            EmailIntentionState
        )


def test_a_chave_do_aviso_e_unica(banco_migrado: Engine, estudante: int) -> None:
    with banco_migrado.connect() as conexao:
        _aviso(conexao, estudante, dedupe_key="a")
        with pytest.raises(IntegrityError, match="uq_notification_emails_dedupe_key"):
            _aviso(conexao, estudante, dedupe_key="a")


@pytest.mark.parametrize(
    ("troca", "restricao"),
    [
        ({"signal": "outro"}, "ck_alert_counters_signal"),
        ({"count": 0}, "ck_alert_counters_count"),
    ],
)
def test_contagem_invalida_e_recusada(
    banco_migrado: Engine, estudante: int, troca: dict[str, Any], restricao: str
) -> None:
    with (
        banco_migrado.connect() as conexao,
        pytest.raises(IntegrityError, match=restricao),
    ):
        _contagem(conexao, **troca)


def test_uma_contagem_aberta_por_sinal_e_hora(
    banco_migrado: Engine, estudante: int
) -> None:
    """As ja avisadas podem repetir a hora; so a aberta e unica."""
    with banco_migrado.connect() as conexao:
        for sinal in Signal:
            _contagem(conexao, signal=sinal.value)
        resumo = _aviso(conexao, None, kind="alert_digest")
        _contagem(conexao, reported_in=resumo)
        _contagem(conexao, reported_in=resumo)
        with pytest.raises(IntegrityError, match="uq_alert_counters_open"):
            _contagem(conexao)


def test_apagar_a_conta_leva_opiniao_e_avisos_e_o_resumo_solta_a_contagem(
    banco_migrado: Engine, estudante: int
) -> None:
    with banco_migrado.connect() as conexao:
        opiniao = _opiniao(conexao, estudante)
        _aviso(conexao, estudante, kind="feedback", feedback_id=opiniao)
        _aviso(conexao, estudante)
        resumo = _aviso(conexao, None, kind="alert_digest")
        _contagem(conexao, reported_in=resumo)

        conexao.execute(text("DELETE FROM user_feedback WHERE id = :i"), {"i": opiniao})
        assert _contar(conexao, "notification_emails") == 2
        conexao.execute(text("DELETE FROM users WHERE id = :u"), {"u": estudante})
        assert _contar(conexao, "notification_emails") == 1
        conexao.execute(text("DELETE FROM notification_emails"))
        assert conexao.scalar(text("SELECT reported_in FROM alert_counters")) is None
        assert _contar(conexao, "alert_counters") == 1


def test_indices_das_fks_e_os_parciais(banco_migrado: Engine) -> None:
    with banco_migrado.connect() as conexao:
        indices = {
            str(nome): str(definicao)
            for nome, definicao in conexao.execute(
                text(
                    "SELECT indexname, indexdef FROM pg_indexes "
                    "WHERE tablename = ANY(:t)"
                ),
                {"t": list(TABELAS)},
            )
        }
    for nome, coluna in (
        ("ix_notification_emails_user_id", "(user_id)"),
        ("ix_notification_emails_feedback_id", "(feedback_id)"),
        ("ix_alert_counters_reported_in", "(reported_in)"),
        ("uq_user_feedback_user_id_operation_id", "(user_id, operation_id)"),
    ):
        assert coluna in indices[nome]
    despacho = indices["ix_notification_emails_dispatch"]
    assert "(available_at)" in despacho and "WHERE" in despacho
    assert "pending" in despacho and "sending" in despacho
    aberta = indices["uq_alert_counters_open"]
    assert "UNIQUE" in aberta and "WHERE (reported_in IS NULL)" in aberta
