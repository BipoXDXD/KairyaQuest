"""Reaplica as exclusoes de conta depois de restaurar um backup.

Um dump antigo traz de volta contas ja excluidas. O runbook
(`docs/deploy/production.md`, secao 7) recarrega `account_deletions` e, com o
app fora do ar, roda:

    python -m kairyaquest.modules.privacy.reapply

A saida e so a quantidade de contas apagadas. Os registros ficam como estao:
quem os expurga pelo prazo e a limpeza diaria (`cleanup.py`).
"""

import sys
from collections.abc import Callable

from sqlalchemy import select, text, update
from sqlalchemy.orm import Session

# Registra toda tabela que a exclusao apaga: este comando roda sem o app.
import kairyaquest.model_registry  # noqa: F401
from kairyaquest.core.clock import Clock, system_now
from kairyaquest.core.config import Settings
from kairyaquest.core.database import descartar_engine, get_engine
from kairyaquest.modules.privacy.deletion_service import erase_account
from kairyaquest.modules.privacy.models import AccountDeletion
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import UserCredential
from kairyaquest.modules.users.models import User


def reapply_deletions(
    factory: Callable[[], Session], *, abuse_secret: bytes, clock: Clock
) -> int:
    """Apaga toda conta que tem registro de exclusao e devolve quantas apagou.

    Uma transacao por conta: se uma falhar, o erro sobe, as anteriores ja estao
    commitadas e rodar de novo continua dali.
    """
    erased = 0
    while _erase_next(factory, abuse_secret=abuse_secret, clock=clock):
        erased += 1
    return erased


def restart_retention(factory: Callable[[], Session], *, clock: Clock) -> None:
    """Recomeca os prazos de inatividade depois de restaurar um backup.

    O dump nao sabe quem voltou a usar o app nem quem confirmou o cadastro depois
    dele: com os avisos e as datas antigas, essas contas seriam apagadas. Rodar sem
    ter restaurado nada so adia prazos.
    """
    with factory() as session, session.begin():
        # SQL puro: `operations` depende deste modulo e nao pode ser importado aqui.
        session.execute(
            text(
                "DELETE FROM notification_emails "
                "WHERE kind IN ('retention_first', 'retention_second')"
            )
        )
        session.execute(
            update(User)
            .where(User.state == AccountState.PENDING_VERIFICATION)
            .values(created_at=clock())
        )


def _erase_next(
    factory: Callable[[], Session], *, abuse_secret: bytes, clock: Clock
) -> bool:
    """Apaga a proxima conta com registro; `False` quando nao ha mais nenhuma."""
    with factory() as session:
        target = session.execute(
            select(
                User.id,
                User.account_id,
                UserCredential.canonical_email,
                UserCredential.delivery_email,
            )
            .join(AccountDeletion, AccountDeletion.account_id == User.account_id)
            # Externo: uma conta sem credencial tambem precisa sumir.
            .outerjoin(UserCredential, UserCredential.user_id == User.id)
            .order_by(AccountDeletion.deleted_at, User.id)
            .limit(1)
        ).one_or_none()
        if target is None:
            return False
        emails = (target.canonical_email, target.delivery_email)
        erase_account(
            session,
            user_id=target.id,
            identifiers=(
                *(email for email in emails if email is not None),
                str(target.account_id),
            ),
            abuse_secret=abuse_secret,
            clock=clock,
        )
        session.commit()
        return True


def main() -> int:
    secret = Settings().auth_abuse_secret
    if secret is None:
        # Sem ele, os limites de tentativas da conta ficariam para tras.
        print("KAIRYAQUEST_AUTH_ABUSE_SECRET nao configurado", file=sys.stderr)
        return 1

    def factory() -> Session:
        return Session(bind=get_engine(), expire_on_commit=False)

    try:
        # Primeiro: se a reaplicacao falhar no meio, os prazos ja recomecaram.
        restart_retention(factory, clock=system_now)
        erased = reapply_deletions(
            factory,
            abuse_secret=secret.get_secret_value().encode(),
            clock=system_now,
        )
    finally:
        descartar_engine()
    print(erased)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
