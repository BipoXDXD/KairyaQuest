"""Conta abandonada: dois avisos por e-mail e, so depois deles, a exclusao.

A exclusao e irreversivel. Por isso ela confere tudo de novo com a credencial
travada, a mesma linha que toda entrada trava: quem entra naquele instante ou chega
antes, e a conta fica, ou chega depois, e recebe 401.
"""

import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from enum import Enum, auto
from functools import partial
from uuid import UUID

from sqlalchemy import ColumnElement, Row, and_, exists, insert, select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.core.config import ConfiguracaoDeOperacao
from kairyaquest.core.database import sqlstate_de
from kairyaquest.modules.operations.domain import NotificationKind
from kairyaquest.modules.operations.messages import SAO_PAULO
from kairyaquest.modules.operations.models import NotificationEmail
from kairyaquest.modules.operations.notifications import (
    NOTICE_LEAD,
    access_expression,
    enqueue,
    last_access,
    retention_key,
)
from kairyaquest.modules.privacy.deletion_service import (
    erase_account,
    log_account_deleted,
)
from kairyaquest.modules.privacy.models import AccountDeletion
from kairyaquest.modules.users.auth_domain import (
    AccountState,
    AuthTokenPurpose,
    EmailIntentionState,
)
from kairyaquest.modules.users.auth_models import (
    AuthToken,
    EmailIntention,
    UserCredential,
)
from kairyaquest.modules.users.models import User

_log = logging.getLogger(__name__)

FIRST_NOTICE_AFTER = timedelta(days=335)
SECOND_NOTICE_AFTER_FIRST = timedelta(days=23)
INACTIVE_AFTER = timedelta(days=365)
UNCONFIRMED_AFTER = timedelta(days=7)
MAX_FIRST_NOTICES_PER_ROUND = 20
RETRY_AFTER = timedelta(days=7)

_FIRST = NotificationKind.RETENTION_FIRST
_SECOND = NotificationKind.RETENTION_SECOND


@dataclass(frozen=True)
class RetentionSummary:
    """O que a rodada fez. `retried` sao avisos que voltaram a fila."""

    first_notices: int = 0
    second_notices: int = 0
    retried: int = 0
    erased: int = 0
    unconfirmed_erased: int = 0


class _Step(Enum):
    FIRST = auto()
    SECOND = auto()
    RETRIED = auto()


# O passo dado, o `account_id` da conta apagada, ou nada a fazer.
type _Outcome = _Step | UUID | None


def run_retention_round(
    factory: Callable[[], Session],
    *,
    config: ConfiguracaoDeOperacao,
    can_email: bool,
    can_erase: bool,
    clock: Clock,
) -> RetentionSummary:
    """Avisa e apaga o que venceu, uma transacao por conta.

    Sem `can_erase`, so os avisos saem.

    Sem e-mail, sem a retencao ligada ou sem o segredo dos limites, de que a
    exclusao precisa para apagar tudo, nada acontece, nem aos cadastros pendentes.
    """
    if not can_email or not config.retention_enabled or not config.auth_abuse_secret:
        return RetentionSummary()
    secret = config.auth_abuse_secret.get_secret_value().encode()
    with factory() as session:
        inactive = _inactive_ids(session, clock())
        unconfirmed = (
            session.scalars(
                select(User.id).where(_unconfirmed(clock())).order_by(User.id)
            ).all()
            if can_erase
            else []
        )

    steps: list[_Outcome] = []
    for user_id in inactive:
        advance = partial(
            _advance,
            user_id=user_id,
            allow_first=steps.count(_Step.FIRST) < MAX_FIRST_NOTICES_PER_ROUND,
            can_erase=can_erase,
            abuse_secret=secret,
            clock=clock,
        )
        steps.append(_isolated(factory, advance))
    pending = [
        _isolated(
            factory,
            partial(
                erase_if_still_unconfirmed,
                user_id=user_id,
                abuse_secret=secret,
                clock=clock,
            ),
        )
        for user_id in unconfirmed
    ]
    return RetentionSummary(
        first_notices=steps.count(_Step.FIRST),
        second_notices=steps.count(_Step.SECOND),
        retried=steps.count(_Step.RETRIED),
        erased=sum(isinstance(step, UUID) for step in steps),
        unconfirmed_erased=sum(step is not None for step in pending),
    )


def _isolated(
    factory: Callable[[], Session], act: Callable[[Session], _Outcome]
) -> _Outcome:
    """Uma conta em uma transacao: se ela falhar, as outras seguem."""
    try:
        with factory() as session, session.begin():
            outcome = act(session)
    except Exception as exc:
        # So o tipo e o SQLSTATE: a mensagem pode trazer dados do aluno.
        _log.warning(
            "falha na retencao de uma conta; nova tentativa na proxima rodada",
            extra={
                "event": "retention_failed",
                "outcome": "error",
                "error_type": type(exc).__name__,
                "sqlstate": sqlstate_de(exc),
            },
        )
        return None
    if isinstance(outcome, UUID):
        log_account_deleted(outcome)
    return outcome


def _inactive_ids(session: Session, now: datetime) -> Sequence[int]:
    """Contas sem uso ha 335 dias, da mais antiga para a mais nova."""
    access = access_expression()
    return session.scalars(
        select(User.id)
        .join(UserCredential, UserCredential.user_id == User.id)
        .where(User.state == AccountState.ACTIVE, access <= now - FIRST_NOTICE_AFTER)
        .order_by(access, User.id)
    ).all()


def _advance(
    session: Session,
    *,
    user_id: int,
    allow_first: bool,
    can_erase: bool,
    abuse_secret: bytes,
    clock: Clock,
) -> _Outcome:
    """O proximo passo da conta. Cada um so depende do anterior ter sido aceito."""
    now = clock()
    account_id = session.scalar(select(User.account_id).where(User.id == user_id))
    access = last_access(session, user_id)
    # A conta pode ter sumido ou voltado a ser usada desde a lista.
    if account_id is None or access is None or access > now - FIRST_NOTICE_AFTER:
        return None
    first, second = (
        session.scalar(
            select(NotificationEmail).where(
                NotificationEmail.dedupe_key == retention_key(kind, account_id, access)
            )
        )
        for kind in (_FIRST, _SECOND)
    )

    def notify(kind: NotificationKind) -> bool:
        key = retention_key(kind, account_id, access)
        return (
            enqueue(session, kind=kind, dedupe_key=key, user_id=user_id, clock=clock)
            is not None
        )

    if first is None:
        return _Step.FIRST if allow_first and notify(_FIRST) else None
    if first.sent_at is None:
        return _retry(first, now)
    if second is None:
        due = now >= first.sent_at + SECOND_NOTICE_AFTER_FIRST
        return _Step.SECOND if due and notify(_SECOND) else None
    if second.sent_at is None:
        return _retry(second, now)
    if not can_erase:
        return None
    return erase_if_still_inactive(
        session, user_id, abuse_secret=abuse_secret, clock=clock
    )


def _retry(notice: NotificationEmail, now: datetime) -> _Step | None:
    """Poe de volta na fila um aviso que nao saiu, uma vez a cada sete dias. Sem o
    aceite, a conta nunca e apagada."""
    if notice.state not in (EmailIntentionState.FAILED, EmailIntentionState.CANCELLED):
        return None
    if now < notice.available_at + RETRY_AFTER:
        return None
    notice.state = EmailIntentionState.PENDING
    notice.attempts = 0
    notice.last_error_code = None
    # No fim da fila: um endereco que sempre recusa nao segura os outros avisos.
    notice.created_at = now
    notice.available_at = now
    return _Step.RETRIED


def _day(instant: datetime) -> date:
    return instant.astimezone(SAO_PAULO).date()


def erase_if_still_inactive(
    session: Session, user_id: int, *, abuse_secret: bytes, clock: Clock
) -> UUID | None:
    """Apaga a conta se, com a credencial travada, tudo ainda vale. Nao commita.

    Devolve o `account_id`, para registrar a exclusao depois do commit.
    """
    emails = _lock_credential(session, user_id)
    if emails is None:
        return None
    now = clock()
    account_id = session.scalar(
        select(User.account_id).where(
            User.id == user_id, User.state == AccountState.ACTIVE
        )
    )
    access = last_access(session, user_id)
    if account_id is None or access is None or now < access + INACTIVE_AFTER:
        return None
    # Pela chave do acesso atual: avisos de outro periodo nao contam.
    first_sent, second_sent = (
        session.scalar(
            select(NotificationEmail.sent_at).where(
                NotificationEmail.dedupe_key == retention_key(kind, account_id, access)
            )
        )
        for kind in (_FIRST, _SECOND)
    )
    if (
        first_sent is None
        or second_sent is None
        # O e-mail diz "ate o dia X": o dia X inteiro ainda e do aluno.
        or _day(now) <= _day(first_sent + NOTICE_LEAD[_FIRST])
        or _day(now) <= _day(second_sent + NOTICE_LEAD[_SECOND])
    ):
        return None
    _erase(session, user_id, account_id, emails, "inactive", abuse_secret, clock)
    return account_id


def erase_if_still_unconfirmed(
    session: Session, user_id: int, *, abuse_secret: bytes, clock: Clock
) -> UUID | None:
    """Apaga um cadastro nunca confirmado, sem aviso. Nao commita."""
    emails = _lock_credential(session, user_id)
    if emails is None:
        return None
    account_id = session.scalar(
        select(User.account_id).where(User.id == user_id, _unconfirmed(clock()))
    )
    if account_id is None:
        return None
    _erase(session, user_id, account_id, emails, "unconfirmed", abuse_secret, clock)
    return account_id


def _unconfirmed(now: datetime) -> ColumnElement[bool]:
    """Cadastro de sete dias sem link de confirmacao valido nem a caminho."""
    purpose = AuthTokenPurpose.EMAIL_VERIFICATION
    return and_(
        User.state == AccountState.PENDING_VERIFICATION,
        User.created_at <= now - UNCONFIRMED_AFTER,
        ~exists().where(
            AuthToken.user_id == User.id,
            AuthToken.purpose == purpose,
            AuthToken.consumed_at.is_(None),
            AuthToken.expires_at > now,
        ),
        ~exists().where(
            EmailIntention.user_id == User.id,
            EmailIntention.purpose == purpose,
            EmailIntention.state.in_(
                (EmailIntentionState.PENDING, EmailIntentionState.SENDING)
            ),
            EmailIntention.expires_at > now,
        ),
    )


def _lock_credential(session: Session, user_id: int) -> Row[str, str] | None:
    """A primeira trava da ordem da exclusao de conta, e a que toda entrada espera."""
    return session.execute(
        select(UserCredential.canonical_email, UserCredential.delivery_email)
        .where(UserCredential.user_id == user_id)
        .with_for_update()
    ).one_or_none()


def _erase(
    session: Session,
    user_id: int,
    account_id: UUID,
    emails: Row[str, str],
    reason: str,
    abuse_secret: bytes,
    clock: Clock,
) -> None:
    erase_account(
        session,
        user_id=user_id,
        identifiers=(*emails, str(account_id)),
        abuse_secret=abuse_secret,
        clock=clock,
    )
    # O registro faz um backup restaurado apagar a conta de novo.
    session.execute(
        insert(AccountDeletion).values(
            account_id=account_id,
            token_hash=f"{reason}:{account_id}",
            deleted_at=clock(),
        )
    )
