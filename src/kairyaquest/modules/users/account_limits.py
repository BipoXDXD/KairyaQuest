"""Os tetos por conta: a trava que serializa a contagem e a conferencia.

Mora em `users`, e nao em `core/`, porque a trava e na linha da conta.
"""

from sqlalchemy import select
from sqlalchemy.orm import Session

from kairyaquest.core.errors import CodigoDeLimite, LimiteAtingidoError
from kairyaquest.modules.users.models import User


def travar_conta(session: Session, user_id: int) -> None:
    """FOR NO KEY UPDATE em `users`: duas abas contam uma de cada vez, sem
    bloquear os INSERTs que so conferem a FK.

    Sempre depois das travas de `LOCK_ORDER` (`privacy/deletion_service.py`),
    inclusive as que uma FK vai pedir no INSERT.
    """
    session.execute(
        select(User.id).where(User.id == user_id).with_for_update(key_share=True)
    )


def exigir_espaco(
    *, usados: int, novos: int, limite: int, codigo: CodigoDeLimite
) -> None:
    if usados + novos > limite:
        raise LimiteAtingidoError(codigo, limite)
