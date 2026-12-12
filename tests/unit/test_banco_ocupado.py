"""Falha transitoria do banco vira 503 `banco_ocupado`; o resto continua 500.

Aqui sem banco: a excecao e montada a mao e entra pela dependencia de sessao.
O caminho real (trava presa, comando acima do teto, pool esgotado e um erro
operacional de verdade do PostgreSQL) esta em
`tests/integration/test_tetos_do_banco.py`.
"""

import logging
import socket
import time
from collections.abc import Callable, Iterator

import psycopg
import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy.exc import DBAPIError, InternalError, OperationalError
from sqlalchemy.exc import TimeoutError as PoolEsgotadoError

from kairyaquest.core.database import (
    create_engine_from_url,
    e_falha_transitoria_do_banco,
    get_engine,
    get_session,
    motivo_da_falha_transitoria,
)
from kairyaquest.main import app


def _erro_operacional(original: BaseException) -> OperationalError:
    return OperationalError("SELECT 1", None, original)


# O embrulho que o SQLAlchemy de fato produz para cada um: a classe 25 do
# SQLSTATE (estado de transacao) chega como `InternalError`, e nao como
# `OperationalError`.
@pytest.mark.parametrize(
    "erro",
    [
        _erro_operacional(psycopg.errors.LockNotAvailable()),
        _erro_operacional(psycopg.errors.QueryCanceled()),
        _erro_operacional(psycopg.errors.DeadlockDetected()),
        InternalError(
            "SELECT 1", None, psycopg.errors.IdleInTransactionSessionTimeout()
        ),
        _erro_operacional(psycopg.errors.TooManyConnections()),
        _erro_operacional(psycopg.errors.AdminShutdown()),
        _erro_operacional(psycopg.errors.CannotConnectNow()),
    ],
    ids=["55P03", "57014", "40P01", "25P03", "53300", "57P01", "57P03"],
)
def test_classifica_sqlstate_transitorio(erro: DBAPIError) -> None:
    assert e_falha_transitoria_do_banco(erro)


def test_o_motivo_de_um_sqlstate_e_so_o_codigo() -> None:
    erro = _erro_operacional(psycopg.errors.LockNotAvailable("SELECT segredo"))

    assert motivo_da_falha_transitoria(erro) == "sqlstate 55P03"


def test_pool_esgotado_e_falha_transitoria() -> None:
    """Nao e `DBAPIError`, mas e o mesmo "tente de novo" (#177: a tutoria o
    classifica pela mesma funcao, dentro do stream)."""
    erro = PoolEsgotadoError("QueuePool limit of size 1 overflow 0 reached")

    assert e_falha_transitoria_do_banco(erro)
    assert motivo_da_falha_transitoria(erro) == "pool esgotado"


def test_excecao_que_nao_e_do_banco_nao_e_transitoria() -> None:
    assert not e_falha_transitoria_do_banco(RuntimeError("55P03"))


@pytest.mark.parametrize(
    "original",
    [
        psycopg.errors.UniqueViolation(),
        psycopg.errors.UndefinedTable(),
        psycopg.OperationalError("conexao recusada"),
        RuntimeError("sem sqlstate"),
    ],
    ids=["23505", "42P01", "sem-sqlstate", "nao-e-do-psycopg"],
)
def test_nao_classifica_o_resto_como_transitorio(original: BaseException) -> None:
    assert not e_falha_transitoria_do_banco(_erro_operacional(original))


@pytest.fixture
def cliente_com_falha(
    authenticated_transport: None,
) -> Iterator[Callable[[BaseException], TestClient]]:
    """Cliente cuja sessao da requisicao levanta `erro` ao ser resolvida.

    `raise_server_exceptions=False`: o 500 e a resposta que se quer observar,
    e nao a excecao relancada no teste.
    """

    def _montar(erro: BaseException) -> TestClient:
        def falhar() -> None:
            raise erro

        app.dependency_overrides[get_session] = falhar
        return TestClient(app, raise_server_exceptions=False)

    yield _montar
    app.dependency_overrides.clear()


@pytest.mark.parametrize(
    "erro",
    [
        _erro_operacional(psycopg.errors.LockNotAvailable()),
        _erro_operacional(psycopg.errors.QueryCanceled()),
        InternalError(
            "SELECT 1", None, psycopg.errors.IdleInTransactionSessionTimeout()
        ),
        PoolEsgotadoError("QueuePool limit of size 1 overflow 0 reached"),
    ],
    ids=["trava", "teto-do-comando", "transacao-ociosa", "pool-esgotado"],
)
def test_falha_transitoria_responde_503_com_retry_after(
    cliente_com_falha: Callable[[BaseException], TestClient], erro: BaseException
) -> None:
    with cliente_com_falha(erro) as cliente:
        resposta = cliente.get("/api/missions")

    assert resposta.status_code == 503
    assert resposta.headers["Retry-After"] == "2"
    assert resposta.json() == {
        "detail": "banco de dados ocupado; tente de novo em instantes",
        "code": "banco_ocupado",
    }


@pytest.mark.parametrize(
    "erro",
    [
        _erro_operacional(psycopg.errors.DiskFull()),
        InternalError("SELECT 1", None, psycopg.errors.InFailedSqlTransaction()),
    ],
    ids=["53100", "25P02"],
)
def test_erro_do_banco_fora_da_lista_continua_500(
    cliente_com_falha: Callable[[BaseException], TestClient], erro: BaseException
) -> None:
    with cliente_com_falha(erro) as cliente:
        resposta = cliente.get("/api/missions")

    assert resposta.status_code == 500
    assert "Retry-After" not in resposta.headers
    assert "banco_ocupado" not in resposta.text


def _registros_do_handler(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [
        r
        for r in caplog.records
        if r.name == "kairyaquest.main" and r.levelno >= logging.WARNING
    ]


def test_transacao_ociosa_numa_rota_loga_erro_sem_sql_nem_valores(
    cliente_com_falha: Callable[[BaseException], TestClient],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """ADR 0001: o 25P03 numa rota indica defeito (a requisicao deixou a
    transacao ociosa), e repetir nao resolve. Segue 503, mas o log e `error`."""
    erro = InternalError(
        "SELECT segredo FROM missions WHERE id = %(id)s",
        {"id": "CANARIO-25P03"},
        psycopg.errors.IdleInTransactionSessionTimeout(),
    )
    with caplog.at_level(logging.WARNING), cliente_com_falha(erro) as cliente:
        resposta = cliente.get("/api/missions")

    assert resposta.status_code == 503
    registros = _registros_do_handler(caplog)
    assert [r.levelno for r in registros] == [logging.ERROR]
    mensagem = registros[0].getMessage()
    assert "transacao ociosa" in mensagem
    assert "25P03" in mensagem
    for proibido in ("SELECT", "segredo", "CANARIO-25P03"):
        assert proibido not in caplog.text


def test_trava_numa_rota_continua_em_warning(
    cliente_com_falha: Callable[[BaseException], TestClient],
    caplog: pytest.LogCaptureFixture,
) -> None:
    with (
        caplog.at_level(logging.WARNING),
        cliente_com_falha(
            _erro_operacional(psycopg.errors.LockNotAvailable())
        ) as cliente,
    ):
        cliente.get("/api/missions")

    assert [r.levelno for r in _registros_do_handler(caplog)] == [logging.WARNING]


@pytest.mark.parametrize(
    "original",
    [
        psycopg.OperationalError("server closed the connection unexpectedly"),
        psycopg.errors.AdminShutdown(),
    ],
    ids=["sem-sqlstate", "57P01"],
)
def test_conexao_perdida_no_commit_continua_500(
    cliente_com_falha: Callable[[BaseException], TestClient], original: Exception
) -> None:
    """Nao se sabe se gravou: dizer "tente de novo" poderia duplicar. O COMMIT
    chega do SQLAlchemy sem instrucao."""
    erro = OperationalError(None, None, original, connection_invalidated=True)
    with cliente_com_falha(erro) as cliente:
        resposta = cliente.get("/api/missions")

    assert resposta.status_code == 500
    assert "banco_ocupado" not in resposta.text


SEGREDO_DA_URL = "senha-canario"


@pytest.fixture
def cliente_com_banco_em(
    authenticated_transport: None,
) -> Iterator[Callable[[int], TestClient]]:
    """Cliente cuja engine real aponta para `porta`, onde nao ha PostgreSQL."""
    engines = []

    def _montar(porta: int) -> TestClient:
        engine = create_engine_from_url(
            f"postgresql+psycopg://usuario:{SEGREDO_DA_URL}@127.0.0.1:{porta}/banco",
            connect_timeout=1,
        )
        engines.append(engine)
        app.dependency_overrides[get_engine] = lambda: engine
        return TestClient(app, raise_server_exceptions=False)

    yield _montar
    app.dependency_overrides.clear()
    for engine in engines:
        engine.dispose()


def _exigir_503_sem_vazamento(resposta: Response, log: str) -> None:
    assert (resposta.status_code, resposta.json()["code"]) == (503, "banco_ocupado")
    for texto in (resposta.text, log):
        for proibido in (SEGREDO_DA_URL, "usuario", "127.0.0.1", "postgresql"):
            assert proibido not in texto


def test_banco_fora_do_ar_vira_503(
    cliente_com_banco_em: Callable[[int], TestClient], caplog: pytest.LogCaptureFixture
) -> None:
    with socket.socket() as reservada:
        # Presa sem `listen`: ninguem mais a usa, e conectar nela e recusado.
        reservada.bind(("127.0.0.1", 0))
        with cliente_com_banco_em(reservada.getsockname()[1]) as cliente:
            resposta = cliente.get("/api/missions")

    _exigir_503_sem_vazamento(resposta, caplog.text)
    assert "banco ocupado (sem conexao com o banco) em GET" in caplog.text
    assert "None" not in caplog.text


def test_banco_que_nao_responde_desiste_no_prazo(
    cliente_com_banco_em: Callable[[int], TestClient], caplog: pytest.LogCaptureFixture
) -> None:
    with (
        socket.create_server(("127.0.0.1", 0)) as mudo,
        cliente_com_banco_em(mudo.getsockname()[1]) as cliente,
    ):
        inicio = time.monotonic()
        resposta = cliente.get("/api/missions")
        espera = time.monotonic() - inicio

    _exigir_503_sem_vazamento(resposta, caplog.text)
    assert espera < 5


def test_o_motivo_da_falha_ao_conectar_nao_diz_pool() -> None:
    engine = create_engine_from_url("postgresql+psycopg://u:p@127.0.0.1:1/d")
    with pytest.raises(OperationalError) as capturado:
        engine.connect()

    assert e_falha_transitoria_do_banco(capturado.value)
    assert motivo_da_falha_transitoria(capturado.value) == "sem conexao com o banco"
