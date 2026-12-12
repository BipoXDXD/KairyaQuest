"""A migracao 0023: horario do lembrete e aparelhos que recebem o aviso.

Cada recusa e vista pelo NOME da restricao, por `INSERT` cru. O `downgrade` so
passa com as duas tabelas vazias: com uma linha ele recusa antes de qualquer DDL.
"""

from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from alembic import command
from sqlalchemy import Connection, Engine, inspect, text
from sqlalchemy.exc import IntegrityError

from integration.palco_da_exclusao import esperar_bloqueio_por

from .conftest import alembic_config

REVISAO = "0023"
ANTERIOR = "0022"
AGORA = datetime(2026, 12, 11, 15, tzinfo=UTC)
TABELAS = ("reminder_settings", "push_subscriptions")


@dataclass(frozen=True)
class Estudante:
    id: int
    sessao: UUID


@pytest.fixture
def estudante(banco_migrado: Engine) -> Iterator[Estudante]:
    """Conta e sessao commitadas; o fim devolve o esquema a `head` e as apaga."""
    sessao = uuid4()
    with banco_migrado.begin() as conexao:
        user_id = conexao.scalar(
            text(
                "INSERT INTO users(display_name, state) "
                "VALUES ('Fase 9 migracao', 'active') RETURNING id"
            )
        )
        assert isinstance(user_id, int)
        conexao.execute(
            text(
                "INSERT INTO auth_sessions(id, user_id, auth_secret_hash, "
                "revocation_secret_hash, credential_generation, created_at, "
                "last_seen_at, idle_expires_at, expires_at) "
                "VALUES (:id, :u, :a, :r, 1, :em, :em, :ate, :ate)"
            ),
            {
                "id": sessao,
                "u": user_id,
                "a": uuid4().hex,
                "r": uuid4().hex,
                "em": AGORA,
                "ate": AGORA + timedelta(hours=1),
            },
        )
    try:
        yield Estudante(user_id, sessao)
    finally:
        command.upgrade(alembic_config(), "head")
        with banco_migrado.begin() as conexao:
            # Os lembretes saem por cascata.
            conexao.execute(text("DELETE FROM users WHERE id = :u"), {"u": user_id})


def _inserir_horario(conexao: Connection, dono: Estudante, hora: int = 19) -> None:
    conexao.execute(
        text(
            "INSERT INTO reminder_settings(user_id, reminder_hour, updated_at) "
            "VALUES (:u, :h, :em)"
        ),
        {"u": dono.id, "h": hora, "em": AGORA},
    )


def _inserir_aparelho(conexao: Connection, dono: Estudante, **troca: Any) -> None:
    conexao.execute(
        text(
            "INSERT INTO push_subscriptions(id, user_id, session_id, endpoint, "
            "p256dh, auth_secret, platform, created_at, last_opened_at) "
            "VALUES (:id, :u, :s, :endpoint, :p256dh, :auth_secret, :platform, "
            ":em, :em)"
        ),
        {
            "id": uuid4(),
            "u": dono.id,
            "s": dono.sessao,
            "endpoint": f"https://push.example/{uuid4()}",
            "p256dh": b"p" * 65,
            "auth_secret": b"a" * 16,
            "platform": "ios",
            "em": AGORA,
            **troca,
        },
    )


INSERIR: dict[str, Callable[[Connection, Estudante], None]] = {
    "reminder_settings": _inserir_horario,
    "push_subscriptions": _inserir_aparelho,
}


def _versao(conexao: Connection) -> str:
    return str(conexao.scalar(text("SELECT version_num FROM alembic_version")))


def _contar(conexao: Connection, tabela: str) -> int:
    return int(conexao.scalar(text(f"SELECT count(*) FROM {tabela}")) or 0)


def test_vazias_desce_a_0022_e_sobe_de_novo(
    banco_migrado: Engine, estudante: Estudante
) -> None:
    command.downgrade(alembic_config(), ANTERIOR)
    with banco_migrado.connect() as conexao:
        assert _versao(conexao) == ANTERIOR
        assert not [t for t in TABELAS if inspect(conexao).has_table(t)]
        # As tabelas apontadas pelas FKs ficam como estavam.
        assert (
            conexao.scalar(
                text("SELECT user_id FROM auth_sessions WHERE id = :s"),
                {"s": estudante.sessao},
            )
            == estudante.id
        )

    command.upgrade(alembic_config(), REVISAO)
    with banco_migrado.begin() as conexao:
        assert _versao(conexao) == REVISAO
        for tabela, inserir in INSERIR.items():
            inserir(conexao, estudante)
            assert _contar(conexao, tabela) == 1


@pytest.mark.parametrize("tabela", TABELAS)
def test_downgrade_recusa_perder_dados_e_nao_muda_nada(
    banco_migrado: Engine, estudante: Estudante, tabela: str
) -> None:
    with banco_migrado.begin() as conexao:
        INSERIR[tabela](conexao, estudante)
        versao = _versao(conexao)

    with pytest.raises(RuntimeError, match=f"1 .*{tabela}.*0022"):
        command.downgrade(alembic_config(), ANTERIOR)

    with banco_migrado.connect() as conexao:
        assert _versao(conexao) == versao
        assert _contar(conexao, tabela) == 1
        assert all(inspect(conexao).has_table(t) for t in TABELAS)


@pytest.mark.parametrize("tabela", TABELAS)
def test_downgrade_espera_uma_linha_nao_commitada_antes_de_contar(
    banco_migrado: Engine, estudante: Estudante, tabela: str
) -> None:
    """Contar antes de travar veria zero linhas e apagaria a que commita em
    seguida."""
    with ThreadPoolExecutor(max_workers=1) as executor:
        with banco_migrado.connect() as gravando:
            INSERIR[tabela](gravando, estudante)
            dono = gravando.scalar(text("SELECT pg_backend_pid()"))
            descida = executor.submit(command.downgrade, alembic_config(), ANTERIOR)
            esperar_bloqueio_por(banco_migrado, dono, descida)
            gravando.commit()
        with pytest.raises(RuntimeError, match=f"1 .*{tabela}.*0022"):
            descida.result(15)
    with banco_migrado.connect() as conexao:
        assert _contar(conexao, tabela) == 1


def test_horario_vale_19_quando_nao_informado(
    banco_migrado: Engine, estudante: Estudante
) -> None:
    with banco_migrado.begin() as conexao:
        linha = conexao.execute(
            text(
                "INSERT INTO reminder_settings(user_id, updated_at) VALUES (:u, :em) "
                "RETURNING reminder_hour, last_run_on, offer_dismissed_at"
            ),
            {"u": estudante.id, "em": AGORA},
        ).one()
    assert tuple(linha) == (19, None, None)


@pytest.mark.parametrize(
    ("hora", "aceita"), [(5, False), (6, True), (22, True), (23, False)]
)
def test_horario_vai_das_6_as_22(
    banco_migrado: Engine, estudante: Estudante, hora: int, aceita: bool
) -> None:
    with banco_migrado.connect() as conexao:
        if aceita:
            _inserir_horario(conexao, estudante, hora)
            return
        with pytest.raises(IntegrityError, match="ck_reminder_settings_hour"):
            _inserir_horario(conexao, estudante, hora)


@pytest.mark.parametrize(
    ("coluna", "valor", "restricao"),
    [
        ("endpoint", "", "ck_push_subscriptions_endpoint"),
        ("endpoint", "e" * 1025, "ck_push_subscriptions_endpoint"),
        # 1024 caracteres, mas 3072 bytes: nao caberia no indice do UNIQUE.
        ("endpoint", "\u20ac" * 1024, "ck_push_subscriptions_endpoint"),
        ("p256dh", b"p" * 64, "ck_push_subscriptions_p256dh"),
        ("p256dh", b"p" * 66, "ck_push_subscriptions_p256dh"),
        ("auth_secret", b"a" * 15, "ck_push_subscriptions_auth_secret"),
        ("auth_secret", b"a" * 17, "ck_push_subscriptions_auth_secret"),
        ("platform", "web", "ck_push_subscriptions_platform"),
    ],
    ids=[
        "endpoint-vazio",
        "endpoint-longo",
        "endpoint-longo-em-bytes",
        "p256dh-curta",
        "p256dh-longa",
        "auth-curta",
        "auth-longa",
        "plataforma",
    ],
)
def test_aparelho_fora_do_formato_e_recusado(
    banco_migrado: Engine,
    estudante: Estudante,
    coluna: str,
    valor: object,
    restricao: str,
) -> None:
    with (
        banco_migrado.connect() as conexao,
        pytest.raises(IntegrityError, match=restricao),
    ):
        _inserir_aparelho(conexao, estudante, **{coluna: valor})


def test_aceita_toda_plataforma_e_o_maior_endpoint(
    banco_migrado: Engine, estudante: Estudante
) -> None:
    plataformas = ("ios", "android", "macos", "windows", "linux", "other")
    with banco_migrado.connect() as conexao:
        for plataforma in plataformas:
            _inserir_aparelho(conexao, estudante, platform=plataforma)
        _inserir_aparelho(conexao, estudante, endpoint="e" * 1024)
        assert _contar(conexao, "push_subscriptions") == len(plataformas) + 1


def test_um_endpoint_tem_um_so_aparelho(
    banco_migrado: Engine, estudante: Estudante
) -> None:
    with banco_migrado.connect() as conexao:
        _inserir_aparelho(conexao, estudante, endpoint="https://push.example/1")
        with pytest.raises(IntegrityError, match="uq_push_subscriptions_endpoint"):
            _inserir_aparelho(conexao, estudante, endpoint="https://push.example/1")


def test_apagar_a_sessao_leva_o_aparelho_e_apagar_a_conta_leva_tudo(
    banco_migrado: Engine, estudante: Estudante
) -> None:
    with banco_migrado.connect() as conexao:
        _inserir_horario(conexao, estudante)
        _inserir_aparelho(conexao, estudante)
        conexao.execute(
            text("DELETE FROM auth_sessions WHERE id = :s"), {"s": estudante.sessao}
        )
        assert _contar(conexao, "push_subscriptions") == 0
        assert _contar(conexao, "reminder_settings") == 1
        conexao.execute(text("DELETE FROM users WHERE id = :u"), {"u": estudante.id})
        assert _contar(conexao, "reminder_settings") == 0


def test_so_as_duas_fks_tem_indice_proprio(banco_migrado: Engine) -> None:
    """A busca por horario usa a PK; o `endpoint` ja tem o indice do UNIQUE."""
    with banco_migrado.connect() as conexao:
        inspetor = inspect(conexao)
        indices = {
            tabela: {
                tuple(i["column_names"])
                for i in inspetor.get_indexes(tabela)
                if not i.get("duplicates_constraint")
            }
            for tabela in TABELAS
        }
    assert indices == {
        "reminder_settings": set(),
        "push_subscriptions": {("user_id",), ("session_id",)},
    }
