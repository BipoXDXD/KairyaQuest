"""Ambiente do Alembic. A URL vem da configuracao, nunca do alembic.ini."""

from logging.config import fileConfig
from typing import Any

from alembic import context
from sqlalchemy import event, make_url, pool

# Importados pelo efeito colateral de registrar as tabelas no `Base.metadata`:
# sem eles, o `target_metadata` do autogenerate nao conheceria a tutoria.
import kairyaquest.modules.ai_usage.models  # noqa: F401
import kairyaquest.modules.flashcards.models  # noqa: F401
import kairyaquest.modules.missions.models  # noqa: F401
import kairyaquest.modules.operations.models  # noqa: F401
import kairyaquest.modules.privacy.models  # noqa: F401
import kairyaquest.modules.progression.models  # noqa: F401
import kairyaquest.modules.quizzes.models  # noqa: F401
import kairyaquest.modules.reminders.models  # noqa: F401
import kairyaquest.modules.subjects.models  # noqa: F401
import kairyaquest.modules.tutoring.models  # noqa: F401
import kairyaquest.modules.users.auth_models  # noqa: F401
import kairyaquest.modules.users.models  # noqa: F401
from kairyaquest.core.base import Base
from kairyaquest.core.config import Settings
from kairyaquest.core.configuracao_de_teste import (
    ConfiguracaoDeTeste,
    exigir_alvo_de_banco_de_teste,
)
from kairyaquest.core.database import create_engine_from_url

config = context.config

if config.config_file_name is not None:
    # `disable_existing_loggers=False` corrige um efeito colateral que o
    # template do Alembic traz e que so aparece quando a migracao roda DENTRO
    # de outro processo -- como na fixture `banco_migrado`, que chama
    # `command.upgrade` na mesma interpretacao Python da suite.
    #
    # O padrao do `fileConfig` e True, e "existing" ali significa "todo logger
    # que ja foi criado e nao esta nomeado neste arquivo". O alembic.ini nomeia
    # root, sqlalchemy e alembic; `kairyaquest.*` nao esta la. Resultado
    # medido: depois de um `upgrade`, `logging.getLogger("kairyaquest.main")`
    # volta com `disabled = True`, e todo log da aplicacao desaparece em
    # silencio pelo resto do processo. Foi assim que o teste do 404 de missao
    # alheia descobriu o problema: o handler rodava e o log nao chegava.
    #
    # Configurar o log da FERRAMENTA nao e motivo para calar o da APLICACAO.
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = Base.metadata


def _url() -> str:
    """Em modo de teste, valida o alvo antes de configurar a migracao."""
    modo = context.get_x_argument(as_dictionary=True).get("test", "false")
    if modo == "false":
        return Settings().database_url
    if modo != "true":
        raise ValueError("valor inválido para -x test; use true ou false")
    url = ConfiguracaoDeTeste().test_database_url
    exigir_alvo_de_banco_de_teste(make_url(url))
    return url


def run_migrations_offline() -> None:
    context.configure(url=_url(), target_metadata=target_metadata, literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()


def _limitar_espera_por_trava(conexao_dbapi: Any, _registro: object) -> None:
    """Desiste em 5 s de uma tabela em uso, em vez de enfileirar atras de si toda
    consulta nova a ela. Nao e um teto de duracao: a migracao longa segue livre.

    Em `autocommit`, para valer em todas as transacoes da sessao.
    """
    autocommit_anterior = conexao_dbapi.autocommit
    conexao_dbapi.autocommit = True
    try:
        conexao_dbapi.execute("SET lock_timeout = '5s'")
    finally:
        conexao_dbapi.autocommit = autocommit_anterior


def run_migrations_online() -> None:
    """A engine nasce pela MESMA fabrica da aplicacao, e nao por
    `engine_from_config`: e o que da a migracao a mesma configuracao de
    conexao que a aplicacao usa -- a sessao em UTC, hoje. O `alembic.ini` nao
    tem chave `sqlalchemy.*` nenhuma (a URL vem de `_url()`), entao o
    `engine_from_config` do template nao trazia nada que se perca aqui."""
    # Sem `limites`, de proposito: nem comando nem transacao da migracao tem teto
    # (ADR 0001). So a espera por trava e limitada.
    connectable = create_engine_from_url(_url(), poolclass=pool.NullPool)
    event.listen(connectable, "connect", _limitar_espera_por_trava)
    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
