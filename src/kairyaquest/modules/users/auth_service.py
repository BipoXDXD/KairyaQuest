"""Casos de uso de credenciais; a fronteira é responsável pelo commit."""

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from uuid import UUID

from psycopg.errors import UniqueViolation
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.modules.users.auth_crypto import (
    generate_token,
    hash_password,
    normalize_email,
    token_digest,
    verify_password,
)
from kairyaquest.modules.users.auth_domain import (
    AccountState,
    AuthenticatedAccount,
    AuthTokenPurpose,
    EmailIntentionState,
    purpose_allows,
)
from kairyaquest.modules.users.auth_errors import (
    AuthenticationRequiredError,
    InvalidAuthTokenError,
    PasswordNotConfiguredError,
)
from kairyaquest.modules.users.auth_models import (
    AuthSession,
    AuthToken,
    EmailIntention,
    UserCredential,
)
from kairyaquest.modules.users.auth_schemas import RegisterAccount
from kairyaquest.modules.users.models import User

_TOKEN_LIFETIMES = {
    AuthTokenPurpose.EMAIL_VERIFICATION: timedelta(hours=24),
    AuthTokenPurpose.PASSWORD_RESET: timedelta(minutes=30),
    AuthTokenPurpose.ACCOUNT_DELETION: timedelta(minutes=30),
}


@dataclass(frozen=True)
class DeletionTarget:
    """Conta travada para exclusão.

    `identifiers` são os valores em claro de que derivam os contadores de abuso
    da conta; ficam fora do `repr` para não chegarem a log.
    """

    user_id: int
    account_id: UUID
    identifiers: tuple[str, ...] = field(repr=False)


def register_account(
    session: Session, *, email: str, password: str, display_name: str, clock: Clock
) -> None:
    """Cadastro e duplicidade têm o mesmo retorno; nunca adotam o legado."""
    data = RegisterAccount(email=email, password=password, display_name=display_name)
    canonical, delivery = normalize_email(data.email)
    encoded = hash_password(data.password)
    if (
        session.scalar(
            select(UserCredential.user_id).where(
                UserCredential.canonical_email == canonical
            )
        )
        is not None
    ):
        return
    now = clock()
    try:
        with session.begin_nested():
            user = User(
                display_name=data.display_name,
                created_at=now,
                state=AccountState.PENDING_VERIFICATION,
            )
            session.add(user)
            session.flush()
            session.add(
                UserCredential(
                    user_id=user.id,
                    canonical_email=canonical,
                    delivery_email=delivery,
                    password_hash=encoded,
                    security_generation=1,
                    created_at=now,
                    updated_at=now,
                )
            )
            _add_intention(
                session, user.id, AuthTokenPurpose.EMAIL_VERIFICATION, 1, now
            )
            session.flush()
    except IntegrityError as error:
        if (
            not isinstance(error.orig, UniqueViolation)
            or error.orig.diag.constraint_name != "uq_user_credentials_canonical_email"
        ):
            raise


def _add_intention(
    session: Session,
    user_id: int,
    purpose: AuthTokenPurpose,
    generation: int,
    now: datetime,
) -> None:
    session.add(
        EmailIntention(
            user_id=user_id,
            purpose=purpose,
            credential_generation=generation,
            state=EmailIntentionState.PENDING,
            created_at=now,
            expires_at=now + _TOKEN_LIFETIMES[purpose],
            available_at=now,
            attempts=0,
        )
    )


def request_email_verification(session: Session, *, email: str, clock: Clock) -> None:
    _request_intention(session, email, AuthTokenPurpose.EMAIL_VERIFICATION, clock)


def request_password_reset(session: Session, *, email: str, clock: Clock) -> None:
    _request_intention(session, email, AuthTokenPurpose.PASSWORD_RESET, clock)


def _request_intention(
    session: Session,
    email: str,
    purpose: AuthTokenPurpose,
    clock: Clock,
) -> None:
    canonical, _delivery = normalize_email(email)
    credential = session.scalar(
        select(UserCredential)
        .where(UserCredential.canonical_email == canonical)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    _intend_if_allowed(session, credential, purpose, clock)


def request_account_deletion(session: Session, *, user_id: int, clock: Clock) -> None:
    """Pede o link pela conta da sessão; não invalida um pedido anterior."""
    _intend_if_allowed(
        session,
        _lock_credential(session, user_id),
        AuthTokenPurpose.ACCOUNT_DELETION,
        clock,
    )


def _intend_if_allowed(
    session: Session,
    credential: UserCredential | None,
    purpose: AuthTokenPurpose,
    clock: Clock,
) -> None:
    """Grava a intenção da credencial já travada; inelegível não deixa rastro."""
    if credential is None:
        return
    user = session.get(User, credential.user_id, populate_existing=True)
    assert user is not None
    if not purpose_allows(purpose, user.state):
        return
    _add_intention(
        session, credential.user_id, purpose, credential.security_generation, clock()
    )
    session.flush()


def _lock_credential(session: Session, user_id: int) -> UserCredential | None:
    return session.get(
        UserCredential, user_id, with_for_update=True, populate_existing=True
    )


def issue_token(
    session: Session,
    *,
    user_id: int,
    purpose: AuthTokenPurpose,
    credential_generation: int,
    clock: Clock,
    expires_at: datetime | None = None,
) -> str | None:
    """Emissão efêmera para A3, com credencial travada antes de token/intenção.

    Token bruto existe só no retorno; o despacho fica fora da transação. O
    prazo opcional permite limitar a validade ao prazo original da intenção.
    """
    credential = _lock_credential(session, user_id)
    if credential is None or credential.security_generation != credential_generation:
        return None
    user = session.get(User, user_id, populate_existing=True)
    assert user is not None
    if not purpose_allows(purpose, user.state):
        return None
    now = clock()
    expiry = min(
        now + _TOKEN_LIFETIMES[purpose], expires_at or now + _TOKEN_LIFETIMES[purpose]
    )
    if expiry <= now:
        return None
    token = generate_token()
    session.add(
        AuthToken(
            user_id=user_id,
            purpose=purpose,
            token_hash=token_digest(token),
            credential_generation=credential_generation,
            created_at=now,
            expires_at=expiry,
        )
    )
    session.flush()
    return token


def _lock_action_token(
    session: Session,
    token: str,
    purpose: AuthTokenPurpose,
    clock: Clock,
) -> tuple[UserCredential, AuthToken, User, datetime]:
    digest = token_digest(token)
    owner = session.scalar(
        select(AuthToken.user_id).where(AuthToken.token_hash == digest)
    )
    if owner is None:
        raise InvalidAuthTokenError
    credential = _lock_credential(session, owner)
    action = session.scalar(
        select(AuthToken)
        .where(AuthToken.token_hash == digest)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    now = clock()
    if (
        credential is None
        or action is None
        or action.purpose != purpose
        or action.consumed_at is not None
        or action.expires_at <= now
        or action.credential_generation != credential.security_generation
    ):
        raise InvalidAuthTokenError
    user = session.get(User, owner, populate_existing=True)
    assert user is not None
    if not purpose_allows(purpose, user.state):
        raise InvalidAuthTokenError
    return credential, action, user, now


def confirm_email(session: Session, *, token: str, clock: Clock) -> None:
    credential, action, user, now = _lock_action_token(
        session, token, AuthTokenPurpose.EMAIL_VERIFICATION, clock
    )
    credential.email_verified_at = now
    credential.updated_at = now
    user.state = AccountState.ACTIVE
    action.consumed_at = now
    session.flush()


def reset_password(
    session: Session,
    *,
    token: str,
    password: str,
    clock: Clock,
) -> None:
    encoded = hash_password(password)
    credential, action, _user, now = _lock_action_token(
        session, token, AuthTokenPurpose.PASSWORD_RESET, clock
    )
    credential.password_hash = encoded
    credential.security_generation += 1
    credential.updated_at = now
    action.consumed_at = now
    session.execute(
        update(AuthSession)
        .where(
            AuthSession.user_id == credential.user_id, AuthSession.revoked_at.is_(None)
        )
        .values(revoked_at=now)
        .execution_options(synchronize_session="fetch")
    )
    session.flush()


def lock_deletion_target(
    session: Session, *, token: str, clock: Clock
) -> DeletionTarget:
    """Trava credencial e token e devolve a conta a excluir.

    Não consome o token: a exclusão apaga a linha na mesma transação, e um erro
    no meio do caminho deixa o link válido para nova tentativa.
    """
    credential, _action, user, _now = _lock_action_token(
        session, token, AuthTokenPurpose.ACCOUNT_DELETION, clock
    )
    return DeletionTarget(
        user_id=user.id,
        account_id=user.account_id,
        identifiers=(
            credential.canonical_email,
            credential.delivery_email,
            str(user.account_id),
        ),
    )


def change_password(
    session: Session,
    *,
    account: AuthenticatedAccount,
    current_password: str,
    new_password: str,
    clock: Clock,
) -> int:
    """Troca a senha da conta autenticada, preservando apenas a sessao atual."""
    credential = _lock_credential(session, account.user_id)
    current_session = session.get(
        AuthSession, account.session_id, with_for_update=True, populate_existing=True
    )
    if (
        credential is None
        or current_session is None
        or current_session.user_id != account.user_id
        or current_session.revoked_at is not None
    ):
        raise AuthenticationRequiredError
    if credential.password_hash is None:
        raise PasswordNotConfiguredError
    if not verify_password(current_password, credential.password_hash):
        raise AuthenticationRequiredError
    now = clock()
    credential.password_hash = hash_password(new_password)
    credential.security_generation += 1
    credential.updated_at = now
    current_session.credential_generation = credential.security_generation
    revoked_ids = session.scalars(
        update(AuthSession)
        .where(
            AuthSession.user_id == account.user_id,
            AuthSession.id != account.session_id,
            AuthSession.revoked_at.is_(None),
        )
        .values(revoked_at=now)
        .returning(AuthSession.id)
        .execution_options(synchronize_session="fetch")
    ).all()
    session.flush()
    return len(revoked_ids)
