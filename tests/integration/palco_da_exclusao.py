"""Ferramentas dos testes da exclusao: o link, e duas transacoes em cena.

As paradas acontecem em comandos SQL reais do codigo de producao, escolhidos pelo
texto. O teste so avanca quando o proprio PostgreSQL confirma quem espera quem.
"""

import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from types import TracebackType
from typing import Any, Self
from uuid import UUID

import pytest
from sqlalchemy import Engine, event, text
from sqlalchemy.orm import Session

from integration.conta_completa import SEGREDO_DE_ABUSO, ContaDeTeste
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.missions.service import criar_missao
from kairyaquest.modules.privacy.deletion_service import confirm_account_deletion
from kairyaquest.modules.users.auth_domain import AuthTokenPurpose
from kairyaquest.modules.users.auth_service import issue_token

AGORA = datetime(2026, 12, 11, 12, tzinfo=UTC)
SEGUNDOS_LIMITE = 15

Comando = Callable[[str], bool]
Operacao = Callable[[Session], Any]


def emitir_link(engine: Engine, conta: ContaDeTeste) -> str:
    with Session(engine) as sessao:
        token = issue_token(
            sessao,
            user_id=conta.id,
            purpose=AuthTokenPurpose.ACCOUNT_DELETION,
            credential_generation=1,
            clock=lambda: AGORA,
        )
        sessao.commit()
    assert token is not None
    return token


def confirmar(
    sessao: Session, token: str, *, clock: Callable[[], datetime] = lambda: AGORA
) -> UUID:
    return confirm_account_deletion(
        sessao, token=token, abuse_secret=SEGREDO_DE_ABUSO.encode(), clock=clock
    )


def nova_missao(sessao: Session, user_id: int) -> Mission:
    return criar_missao(
        sessao,
        user_id=user_id,
        instructions="Criada em outra aba",
        completion_criterion="Feita",
        difficulty=1,
        estimated_minutes=10,
        deadline=AGORA + timedelta(days=7),
    )


@contextmanager
def outra_aba(engine: Engine) -> Iterator[Session]:
    """Uma transacao inteira dentro de uma parada da exclusao, commitada no fim.

    Com prazo: se a exclusao ja segurasse `users`, as duas esperariam para sempre,
    porque quem a destravaria e a propria thread parada aqui.
    """
    with Session(engine) as sessao:
        sessao.execute(text("SET LOCAL lock_timeout = '5s'"))
        yield sessao
        sessao.commit()


def trava_do_usuario(sql: str) -> bool:
    return "FROM users" in sql and "FOR UPDATE" in sql


def primeira_trava(sql: str) -> bool:
    """O primeiro comando de cada volta, depois da credencial e do token."""
    return sql.startswith("SELECT tutor_actions.id") and "FOR UPDATE" in sql


def releitura(sql: str) -> bool:
    """O primeiro comando depois de `users` ser travado."""
    return sql.startswith("SELECT tutor_actions.id") and "FOR UPDATE" not in sql


def comeca_com(prefixo: str) -> Comando:
    return lambda sql: sql.startswith(prefixo)


def antes_de(sessao: Session, comando: Comando, agir: Callable[[], None]) -> None:
    """Roda `agir` antes de cada comando que casa, na transacao de `sessao`."""

    def _antes(_conexao: Any, _cursor: Any, sql: str, *_resto: Any) -> None:
        if comando(sql):
            agir()

    event.listen(sessao.connection(), "before_cursor_execute", _antes)


@dataclass
class Ator:
    """Uma transacao em outra thread, com ate uma parada."""

    pid: int = 0
    conectou: threading.Event = field(default_factory=threading.Event)
    parou: threading.Event = field(default_factory=threading.Event)
    seguir: threading.Event = field(default_factory=threading.Event)
    futuro: Future[Any] = field(default_factory=Future)

    def resultado(self) -> Any:
        return self.futuro.result(SEGUNDOS_LIMITE)


class Palco:
    """Dono das threads: ao sair, inclusive por falha, solta toda parada."""

    def __init__(self, engine: Engine) -> None:
        self._engine = engine
        self._executor = ThreadPoolExecutor(max_workers=3)
        self._atores: list[Ator] = []

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self,
        tipo: type[BaseException] | None,
        erro: BaseException | None,
        rastro: TracebackType | None,
    ) -> None:
        for ator in self._atores:
            ator.seguir.set()
        self._executor.shutdown(wait=True)

    def entrar(
        self,
        operar: Operacao,
        *,
        parar_em: Comando | None = None,
        preparar: Operacao = lambda _sessao: None,
    ) -> Ator:
        """Roda `operar` e commita, em outra thread. Volta quando ela parou em
        `parar_em` ou, sem parada, quando ela tem conexao."""
        ator = Ator()

        def _parar() -> None:
            if not ator.parou.is_set():
                ator.parou.set()
                assert ator.seguir.wait(SEGUNDOS_LIMITE), "parada nao liberada"

        def _rodar() -> Any:
            with Session(self._engine) as sessao:
                sessao.execute(text("SET LOCAL statement_timeout = '15s'"))
                ator.pid = pid_de(sessao)
                preparar(sessao)
                if parar_em is not None:
                    antes_de(sessao, parar_em, _parar)
                ator.conectou.set()
                resultado = operar(sessao)
                sessao.commit()
                return resultado

        self._atores.append(ator)
        ator.futuro = self._executor.submit(_rodar)
        esperado = ator.conectou if parar_em is None else ator.parou
        self._aguardar(esperado.is_set, ator, "a parada")
        return ator

    def esperar_bloqueio(self, ator: Ator, dono: int) -> None:
        """`ator` espera uma trava de `dono`, segundo o PostgreSQL."""
        with self._engine.connect() as observador:
            observador.execution_options(isolation_level="AUTOCOMMIT")
            self._aguardar(
                lambda: (
                    dono
                    in observador.execute(
                        text("SELECT pg_blocking_pids(:pid)"), {"pid": ator.pid}
                    ).scalar_one()
                ),
                ator,
                f"o backend {ator.pid} esperar o {dono}",
            )

    @staticmethod
    def _aguardar(condicao: Callable[[], bool], ator: Ator, descricao: str) -> None:
        fim = time.monotonic() + SEGUNDOS_LIMITE
        while not condicao():
            if ator.futuro.done():
                ator.futuro.result()
                if condicao():
                    return
                pytest.fail(f"a thread terminou antes de {descricao}")
            assert time.monotonic() < fim, f"tempo esgotado esperando {descricao}"
            threading.Event().wait(0.01)


def pid_de(sessao: Session) -> int:
    return int(sessao.execute(text("SELECT pg_backend_pid()")).scalar_one())


def esperar_bloqueio_por(engine: Engine, dono: int, descida: Future[None]) -> None:
    """Alguem espera uma trava de `dono`, segundo o PostgreSQL. `descida` e o
    downgrade em outra thread, que abre a propria conexao e nao diz o pid."""
    fim = time.monotonic() + SEGUNDOS_LIMITE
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
