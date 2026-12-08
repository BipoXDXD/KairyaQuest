"""Sessões opacas persistidas. Credencial precede sessão na ordem de travas."""

import hmac
from datetime import timedelta
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.modules.users.auth_crypto import (
    generate_token,
    normalize_email,
    token_digest,
    verify_password,
)
from kairyaquest.modules.users.auth_domain import AccountState, AuthenticatedAccount
from kairyaquest.modules.users.auth_errors import (
    AuthenticationRequiredError,
    SessionChangedError,
    SessionNotFoundError,
)
from kairyaquest.modules.users.auth_models import AuthSession, UserCredential
from kairyaquest.modules.users.auth_schemas import MeRead, SessionRead
from kairyaquest.modules.users.models import User

# PHC público sem conta, Argon2id m=19456,t=2,p=1, pré-calculado localmente.
# Login desconhecido também executa só uma verificação, sem KDF extra ou em import.
_DUMMY_PASSWORD_HASH = (
    "$argon2id$v=19$m=19456,t=2,p=1$7diTdVRnvAXkGkU+P6d"
    "0XQ$bzKov5pcz0d6U/Ld72wqXoTsQ5BpH9GD+MUxDdxAsEw"
)


def issue_session_for_user(
    session: Session,
    *,
    user_id: int,
    credential_generation: int,
    config: ConfiguracaoDeAuth,
    clock: Clock,
) -> tuple[AuthSession, str, str]:
    now = clock()
    raw, revocation = generate_token(), generate_token()
    result = AuthSession(
        user_id=user_id,
        auth_secret_hash=token_digest(raw),
        revocation_secret_hash=token_digest(revocation),
        credential_generation=credential_generation,
        created_at=now,
        last_seen_at=now,
        idle_expires_at=now + timedelta(seconds=config.auth_session_idle_seconds),
        expires_at=now + timedelta(seconds=config.auth_session_absolute_seconds),
    )
    session.add(result)
    session.flush()
    return result, raw, revocation


def create_session(
    session: Session,
    *,
    email: str,
    password: str,
    config: ConfiguracaoDeAuth,
    clock: Clock,
) -> tuple[AuthSession, str, str]:
    canonical, _ = normalize_email(email)
    credential = session.scalar(
        select(UserCredential)
        .where(UserCredential.canonical_email == canonical)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    # A verificação tem o mesmo custo e os mesmos parâmetros em ambos os caminhos.
    encoded = (
        credential.password_hash
        if credential is not None and credential.password_hash is not None
        else _DUMMY_PASSWORD_HASH
    )
    valid = verify_password(password, encoded)
    user = (
        session.get(User, credential.user_id, populate_existing=True)
        if credential
        else None
    )
    if (
        not valid
        or credential is None
        or credential.password_hash is None
        or user is None
        or user.state != AccountState.ACTIVE
        or credential.email_verified_at is None
    ):
        raise AuthenticationRequiredError
    return issue_session_for_user(
        session,
        user_id=user.id,
        credential_generation=credential.security_generation,
        config=config,
        clock=clock,
    )


def authenticate_session(
    session: Session,
    *,
    raw: str,
    expected_session_id: str | None,
    config: ConfiguracaoDeAuth,
    clock: Clock,
    renew: bool = True,
) -> AuthenticatedAccount:
    digest = token_digest(raw)
    owner = session.scalar(
        select(AuthSession.user_id).where(AuthSession.auth_secret_hash == digest)
    )
    if owner is None:
        raise AuthenticationRequiredError
    credential = session.get(
        UserCredential, owner, with_for_update=True, populate_existing=True
    )
    row = session.scalar(
        select(AuthSession)
        .where(AuthSession.auth_secret_hash == digest)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    user = session.get(User, owner, populate_existing=True)
    now = clock()
    if (
        row is None
        or credential is None
        or user is None
        or row.revoked_at is not None
        or row.idle_expires_at <= now
        or row.expires_at <= now
        or row.credential_generation != credential.security_generation
        or user.state != AccountState.ACTIVE
        or credential.email_verified_at is None
    ):
        raise AuthenticationRequiredError
    if expected_session_id is not None and expected_session_id != str(row.id):
        raise SessionChangedError
    if renew:
        row.last_seen_at = max(row.last_seen_at, now)
        row.idle_expires_at = min(
            row.expires_at,
            row.last_seen_at + timedelta(seconds=config.auth_session_idle_seconds),
        )
        session.flush()
    return AuthenticatedAccount(
        user_id=owner,
        account_id=user.account_id,
        session_id=row.id,
        offline_until=min(
            row.expires_at,
            row.idle_expires_at,
            now + timedelta(seconds=config.auth_offline_seconds),
        ),
    )


def read_me(session: Session, principal: AuthenticatedAccount) -> MeRead:
    user = session.get(User, principal.user_id)
    credential = session.get(UserCredential, principal.user_id)
    assert user is not None and credential is not None
    return MeRead(
        display_name=user.display_name,
        locale=user.locale,
        account_id=principal.account_id,
        session_id=principal.session_id,
        email=credential.delivery_email,
        email_verified=credential.email_verified_at is not None,
        offline_until=principal.offline_until,
    )


def list_sessions(
    session: Session, principal: AuthenticatedAccount, *, clock: Clock
) -> list[SessionRead]:
    now = clock()
    rows = session.scalars(
        select(AuthSession)
        .where(
            AuthSession.user_id == principal.user_id,
            AuthSession.revoked_at.is_(None),
            AuthSession.idle_expires_at > now,
            AuthSession.expires_at > now,
        )
        .order_by(AuthSession.created_at, AuthSession.id)
    ).all()
    return [
        SessionRead(
            session_id=row.id,
            created_at=row.created_at,
            last_seen_at=row.last_seen_at,
            idle_expires_at=row.idle_expires_at,
            expires_at=row.expires_at,
            current=row.id == principal.session_id,
        )
        for row in rows
    ]


def revoke_session(
    session: Session, principal: AuthenticatedAccount, target: UUID, *, clock: Clock
) -> None:
    row = session.scalar(
        select(AuthSession)
        .where(AuthSession.id == target, AuthSession.user_id == principal.user_id)
        .with_for_update()
    )
    if row is None:
        raise SessionNotFoundError
    if row.revoked_at is None:
        row.revoked_at = clock()
    session.flush()


def revoke_all_sessions(
    session: Session, principal: AuthenticatedAccount, *, clock: Clock
) -> None:
    session.execute(
        update(AuthSession)
        .where(
            AuthSession.user_id == principal.user_id, AuthSession.revoked_at.is_(None)
        )
        .values(revoked_at=clock())
    )


def pending_logout(
    session: Session, *, session_id: UUID, revocation_token: str, clock: Clock
) -> None:
    row = session.get(
        AuthSession, session_id, with_for_update=True, populate_existing=True
    )
    now = clock()
    digest = token_digest(revocation_token)
    if (
        row is None
        or not hmac.compare_digest(row.revocation_secret_hash, digest)
        or row.expires_at <= now
    ):
        raise AuthenticationRequiredError
    if row.revoked_at is None:
        row.revoked_at = now
    session.flush()
