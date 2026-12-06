"""Associa explicitamente um dono ao legado, sem mover seu histórico.

Uso operacional: uv run python scripts/provision_legacy_account.py --user-id ID
--email EMAIL. A senha é lida pelo terminal, nunca por argumento ou log. O operador deve
verificar o proprietário e o endereço antes deste provisionamento explícito;
não há envio de e-mail nem login automático.
"""

import argparse
import getpass
import sys
from collections.abc import Sequence

from psycopg.errors import UniqueViolation
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock, get_clock
from kairyaquest.core.database import get_engine
from kairyaquest.modules.users.auth_crypto import hash_password, normalize_email
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import UserCredential
from kairyaquest.modules.users.auth_schemas import LoginAccount
from kairyaquest.modules.users.models import User


def provision_legacy_account(
    session: Session, *, user_id: int, email: str, password: str, clock: Clock
) -> None:
    """Cria credencial apenas em identidade LEGACY desassociada; não commita."""
    data = LoginAccount(email=email, password=password)
    canonical, delivery = normalize_email(data.email)
    encoded = hash_password(data.password)
    user = session.scalar(
        select(User)
        .where(User.id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if user is None or user.state != AccountState.LEGACY:
        raise ValueError("identidade legada indisponível para associação")
    if (
        session.get(UserCredential, user_id) is not None
        or session.scalar(
            select(UserCredential.user_id).where(
                UserCredential.canonical_email == canonical
            )
        )
        is not None
    ):
        raise ValueError("identidade ou e-mail já associado")
    now = clock()
    try:
        with session.begin_nested():
            session.add(
                UserCredential(
                    user_id=user_id,
                    canonical_email=canonical,
                    delivery_email=delivery,
                    password_hash=encoded,
                    email_verified_at=now,
                    security_generation=1,
                    created_at=now,
                    updated_at=now,
                )
            )
            user.state = AccountState.ACTIVE
            session.flush()
    except IntegrityError as error:
        if isinstance(
            error.orig, UniqueViolation
        ) and error.orig.diag.constraint_name in {
            "uq_user_credentials_canonical_email",
            "user_credentials_pkey",
        }:
            raise ValueError("identidade ou e-mail já associado") from None
        raise


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Associar dono explícito a uma identidade legada"
    )
    parser.add_argument("--user-id", type=int, required=True)
    parser.add_argument("--email", required=True)
    args = parser.parse_args(argv)
    if args.user_id <= 0:
        parser.error("--user-id deve ser positivo")
    password = getpass.getpass("Senha (15–128 caracteres): ")
    confirmation = getpass.getpass("Confirme a senha: ")
    if password != confirmation:
        print("As senhas não conferem.", file=sys.stderr)
        return 1
    try:
        with Session(get_engine()) as session:
            provision_legacy_account(
                session,
                user_id=args.user_id,
                email=args.email,
                password=password,
                clock=get_clock(),
            )
            session.commit()
    except ValueError, ValidationError:
        print(
            "Associação recusada: confira identidade, e-mail e senha.", file=sys.stderr
        )
        return 1
    print("Credencial verificada criada; use o login habitual para entrar.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
