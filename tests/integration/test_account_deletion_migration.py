"""A migracao 0022: o proposito `account_deletion` e o registro das exclusoes.

Cada recusa e vista pelo NOME da restricao, por `INSERT` cru. O `downgrade` so
passa com o banco limpo: com intencao, token ou registro de exclusao ele recusa
antes de qualquer DDL, e o teste confere que versao, linha e tabela ficaram.
"""

import threading
import time
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from alembic import command
from sqlalchemy import Connection, Engine, inspect, text
from sqlalchemy.exc import IntegrityError

from integration.conta_completa import conta_gravada
from integration.palco_da_exclusao import Palco, comeca_com, confirmar, emitir_link

from .conftest import alembic_config

REVISAO = "0022"
ANTERIOR = "0021"
AGORA = datetime(2026, 12, 11, 15, tzinfo=UTC)
NOME = "Fase 8 migracao"
PROPOSITO = "account_deletion"


@pytest.fixture
def estudante(banco_migrado: Engine) -> Iterator[int]:
    """Conta commitada; o fim devolve o esquema a `head` e apaga o que sobrou."""
    with banco_migrado.begin() as conexao:
        user_id = conexao.scalar(
            text(
                "INSERT INTO users(display_name, state) "
                "VALUES (:nome, 'active') RETURNING id"
            ),
            {"nome": NOME},
        )
    assert isinstance(user_id, int)
    try:
        yield user_id
    finally:
        command.upgrade(alembic_config(), "head")
        with banco_migrado.begin() as conexao:
            conexao.execute(text("DELETE FROM account_deletions"))
            conexao.execute(text("DELETE FROM users WHERE id = :u"), {"u": user_id})


def _versao(conexao: Connection) -> str:
    return str(conexao.scalar(text("SELECT version_num FROM alembic_version")))


def _inserir_token(conexao: Connection, user_id: int, proposito: str) -> None:
    conexao.execute(
        text(
            "INSERT INTO auth_tokens(id, user_id, purpose, token_hash, "
            "credential_generation, created_at, expires_at) "
            "VALUES (:id, :u, :p, :h, 1, :em, :ate)"
        ),
        {
            "id": uuid4(),
            "u": user_id,
            "p": proposito,
            "h": uuid4().hex,
            "em": AGORA,
            "ate": AGORA + timedelta(minutes=30),
        },
    )


def _inserir_intencao(conexao: Connection, user_id: int, proposito: str) -> None:
    conexao.execute(
        text(
            "INSERT INTO email_intentions(id, user_id, purpose, "
            "credential_generation, state, created_at, expires_at, available_at, "
            "attempts) VALUES (:id, :u, :p, 1, 'pending', :em, :ate, :em, 0)"
        ),
        {
            "id": uuid4(),
            "u": user_id,
            "p": proposito,
            "em": AGORA,
            "ate": AGORA + timedelta(minutes=30),
        },
    )


def _inserir_exclusao(
    conexao: Connection, conta: UUID | None = None, digest: str = "a" * 64
) -> None:
    conexao.execute(
        text(
            "INSERT INTO account_deletions(account_id, token_hash, deleted_at) "
            "VALUES (:c, :h, :em)"
        ),
        {"c": conta or uuid4(), "h": digest, "em": AGORA},
    )


INSERIR = {"auth_tokens": _inserir_token, "email_intentions": _inserir_intencao}


def test_downgrade_limpo_volta_a_0021_e_o_upgrade_preserva_as_linhas(
    banco_migrado: Engine, estudante: int
) -> None:
    antigos = ("email_verification", "password_reset")
    with banco_migrado.begin() as conexao:
        for inserir in INSERIR.values():
            for proposito in antigos:
                inserir(conexao, estudante, proposito)

    command.downgrade(alembic_config(), ANTERIOR)

    with banco_migrado.connect() as conexao:
        assert _versao(conexao) == ANTERIOR
        assert not inspect(conexao).has_table("account_deletions")
    for tabela, inserir in INSERIR.items():
        with (
            pytest.raises(IntegrityError, match=f"ck_{tabela}_purpose"),
            banco_migrado.begin() as conexao,
        ):
            inserir(conexao, estudante, PROPOSITO)

    command.upgrade(alembic_config(), REVISAO)

    with banco_migrado.begin() as conexao:
        assert _versao(conexao) == REVISAO
        for tabela, inserir in INSERIR.items():
            inserir(conexao, estudante, PROPOSITO)
            assert set(
                conexao.scalars(
                    text(f"SELECT purpose FROM {tabela} WHERE user_id = :u"),
                    {"u": estudante},
                )
            ) == {*antigos, PROPOSITO}


@pytest.mark.parametrize("tabela", list(INSERIR))
def test_0022_continua_recusando_proposito_desconhecido(
    banco_migrado: Engine, estudante: int, tabela: str
) -> None:
    with (
        pytest.raises(IntegrityError, match=f"ck_{tabela}_purpose"),
        banco_migrado.begin() as conexao,
    ):
        INSERIR[tabela](conexao, estudante, "outro")


def test_registro_de_exclusao_nao_depende_da_conta_e_e_unico(
    banco_migrado: Engine, estudante: int
) -> None:
    conta = uuid4()
    with banco_migrado.begin() as conexao:
        # Nenhuma linha de `users` tem esse UUID: o registro sobrevive a conta.
        _inserir_exclusao(conexao, conta)
        assert inspect(conexao).get_foreign_keys("account_deletions") == []
    with (
        pytest.raises(IntegrityError, match="account_deletions_pkey"),
        banco_migrado.begin() as conexao,
    ):
        _inserir_exclusao(conexao, conta, "b" * 64)
    with (
        pytest.raises(IntegrityError, match="uq_account_deletions_token_hash"),
        banco_migrado.begin() as conexao,
    ):
        _inserir_exclusao(conexao)


@pytest.mark.parametrize(
    "tabela", ["email_intentions", "auth_tokens", "account_deletions"]
)
def test_downgrade_recusa_perder_dados_e_nao_muda_nada(
    banco_migrado: Engine, estudante: int, tabela: str
) -> None:
    with banco_migrado.begin() as conexao:
        if tabela == "account_deletions":
            _inserir_exclusao(conexao)
        else:
            INSERIR[tabela](conexao, estudante, PROPOSITO)
        versao = _versao(conexao)

    with pytest.raises(RuntimeError, match=f"1 .*{tabela}.*0021"):
        command.downgrade(alembic_config(), ANTERIOR)

    with banco_migrado.begin() as conexao:
        assert _versao(conexao) == versao
        assert conexao.scalar(text(f"SELECT count(*) FROM {tabela}")) == 1
        assert inspect(conexao).has_table("account_deletions")
        # O CHECK ampliado tambem ficou: o proposito novo continua aceito.
        for inserir in INSERIR.values():
            inserir(conexao, estudante, PROPOSITO)


def test_downgrade_espera_um_registro_nao_commitado_antes_de_contar(
    banco_migrado: Engine, estudante: int
) -> None:
    """Contar antes de travar veria zero registros e apagaria o que commita em
    seguida."""
    with ThreadPoolExecutor(max_workers=1) as executor:
        with banco_migrado.connect() as gravando:
            _inserir_exclusao(gravando)
            dono = gravando.scalar(text("SELECT pg_backend_pid()"))
            descida = executor.submit(command.downgrade, alembic_config(), ANTERIOR)
            _esperar_bloqueio_por(banco_migrado, dono, descida)
            gravando.commit()
        with pytest.raises(RuntimeError, match=r"1 .*account_deletions.*0021"):
            descida.result(15)
    _registro_ficou(banco_migrado)


@pytest.mark.usefixtures("fabrica")
def test_downgrade_espera_uma_exclusao_real_sem_travar_o_que_ela_precisa(
    banco_migrado: Engine, estudante: int
) -> None:
    """A exclusao para depois de usar o token e antes de tocar nas intencoes de
    e-mail. O downgrade nao pode segurar `email_intentions` enquanto a espera."""
    with conta_gravada(banco_migrado, email="ana@example.org", agora=AGORA) as ana:
        token = emitir_link(banco_migrado, ana)
        with (
            ThreadPoolExecutor(max_workers=1) as executor,
            Palco(banco_migrado) as palco,
        ):
            exclusao = palco.entrar(
                lambda s: confirmar(s, token),
                parar_em=comeca_com("DELETE FROM flashcard_suggestions"),
            )
            descida = executor.submit(command.downgrade, alembic_config(), ANTERIOR)
            _esperar_bloqueio_por(banco_migrado, exclusao.pid, descida)
            exclusao.seguir.set()
            assert exclusao.resultado() == ana.account_id
            with pytest.raises(RuntimeError, match=r"1 .*account_deletions.*0021"):
                descida.result(15)
        _registro_ficou(banco_migrado)


def _esperar_bloqueio_por(engine: Engine, dono: int, descida: Future[None]) -> None:
    """Alguem espera uma trava de `dono`, segundo o PostgreSQL."""
    fim = time.monotonic() + 15
    with engine.connect() as observador:
        while not observador.scalar(
            text(
                "SELECT count(*) FROM pg_stat_activity "
                "WHERE datname = current_database() "
                "AND :dono = ANY(pg_blocking_pids(pid))"
            ),
            {"dono": dono},
        ):
            assert not descida.done(), "o downgrade nao esperou"
            assert time.monotonic() < fim, "o downgrade nao chegou a trava"
            observador.rollback()
            threading.Event().wait(0.01)


def _registro_ficou(engine: Engine) -> None:
    with engine.connect() as conexao:
        assert conexao.scalar(text("SELECT count(*) FROM account_deletions")) == 1
