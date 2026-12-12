"""Fila dos avisos por e-mail, atras dos e-mails de conta.

Duas transacoes curtas em volta do envio, como em `users/email_delivery.py`. Com a
linha do aviso travada, nada aqui espera `users` nem a credencial: a exclusao de
conta segura as duas antes de apagar os avisos.
"""

import logging
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import ColumnElement, and_, case, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.core.config import ConfiguracaoDeOperacao
from kairyaquest.modules.operations.domain import NotificationKind
from kairyaquest.modules.operations.messages import (
    SAO_PAULO,
    digest_message,
    feedback_message,
    retention_message,
)
from kairyaquest.modules.operations.models import (
    AlertCounter,
    NotificationEmail,
    UserFeedback,
)
from kairyaquest.modules.users.auth_domain import AccountState, EmailIntentionState
from kairyaquest.modules.users.auth_models import AuthSession, UserCredential
from kairyaquest.modules.users.email_delivery import (
    DeliveryResult,
    DeliveryState,
    DispatchResult,
    EmailBudgetUnavailableError,
    EmailMessage,
    EmailSender,
    SessionFactory,
    email_is_configured,
    reserve_email_budget,
)
from kairyaquest.modules.users.models import User
from kairyaquest.modules.users.service import ler_idioma

_log = logging.getLogger(__name__)

# Quantos dias cada aviso promete, a contar do envio dele.
NOTICE_LEAD = {
    NotificationKind.RETENTION_FIRST: timedelta(days=30),
    NotificationKind.RETENTION_SECOND: timedelta(days=7),
}
_KEY_PREFIX = {
    NotificationKind.RETENTION_FIRST: "retention-1",
    NotificationKind.RETENTION_SECOND: "retention-2",
}
_PRIORITY = case(
    {kind: position for position, kind in enumerate(NotificationKind)},
    value=NotificationEmail.kind,
)


@dataclass(frozen=True)
class _Reservation:
    id: UUID
    lease_id: UUID
    message: EmailMessage = field(repr=False)


def access_expression() -> ColumnElement[datetime]:
    """O ultimo uso da conta de `User`: a sessao mais recente, a criacao da conta ou
    a ultima mudanca da credencial, que so o dono faz (confirmar o e-mail, trocar ou
    redefinir a senha)."""
    seen = select(func.max(AuthSession.last_seen_at)).where(
        AuthSession.user_id == User.id
    )
    changed = select(UserCredential.updated_at).where(UserCredential.user_id == User.id)
    # So `User` vem de fora: quem chama pode juntar a credencial na propria consulta.
    # GREATEST ignora os nulos no PostgreSQL.
    return func.greatest(
        User.created_at,
        seen.correlate(User).scalar_subquery(),
        changed.correlate(User).scalar_subquery(),
    )


def last_access(session: Session, user_id: int) -> datetime | None:
    """`access_expression` de uma conta; `None` se ela nao existe mais."""
    return session.scalar(select(access_expression()).where(User.id == user_id))


def retention_key(kind: NotificationKind, account_id: UUID, access: datetime) -> str:
    """A chave pertence a um periodo de inatividade: um acesso novo a muda, e os
    avisos do periodo anterior deixam de valer."""
    return f"{_KEY_PREFIX[kind]}:{account_id}:{access.astimezone(UTC).isoformat()}"


def enqueue(
    session: Session,
    *,
    kind: NotificationKind,
    dedupe_key: str,
    user_id: int | None = None,
    feedback_id: UUID | None = None,
    clock: Clock,
) -> UUID | None:
    """Poe um aviso na fila; `None` se a chave ja existe. Nao commita."""
    now = clock()
    return session.scalar(
        insert(NotificationEmail)
        .values(
            id=uuid4(),
            kind=kind,
            dedupe_key=dedupe_key,
            user_id=user_id,
            feedback_id=feedback_id,
            state=EmailIntentionState.PENDING,
            attempts=0,
            created_at=now,
            available_at=now,
        )
        .on_conflict_do_nothing(index_elements=[NotificationEmail.dedupe_key])
        .returning(NotificationEmail.id)
    )


def dispatch_next_notification(
    factory: SessionFactory,
    sender: EmailSender,
    *,
    config: ConfiguracaoDeOperacao,
    clock: Clock,
) -> DispatchResult:
    """Envia o proximo aviso. `expired` quer dizer que ele foi cancelado."""
    if not email_is_configured(config):
        return DispatchResult.UNCONFIGURED
    try:
        reservation = _reserve(factory, config, clock)
    except EmailBudgetUnavailableError:
        return DispatchResult.UNCONFIGURED
    if isinstance(reservation, DispatchResult):
        return reservation
    result = sender.send(reservation.message)
    return _record(factory, reservation, result, config, clock)


def _enabled_kinds(config: ConfiguracaoDeOperacao) -> list[NotificationKind]:
    """Sem retencao ligada, nenhum e-mail promete uma exclusao que nao vira."""
    kinds: list[NotificationKind] = []
    if config.retention_enabled:
        kinds += NOTICE_LEAD
    if config.alerts_enabled:
        kinds.append(NotificationKind.ALERT_DIGEST)
    if config.contact_email is not None:
        kinds.append(NotificationKind.FEEDBACK)
    return kinds


def _reserve(
    factory: SessionFactory, config: ConfiguracaoDeOperacao, clock: Clock
) -> _Reservation | DispatchResult:
    with factory() as session, session.begin():
        now = clock()
        notice = session.scalar(
            select(NotificationEmail)
            .where(
                NotificationEmail.kind.in_(_enabled_kinds(config)),
                or_(
                    and_(
                        NotificationEmail.state == EmailIntentionState.PENDING,
                        NotificationEmail.available_at <= now,
                    ),
                    and_(
                        NotificationEmail.state == EmailIntentionState.SENDING,
                        NotificationEmail.lease_expires_at <= now,
                    ),
                ),
            )
            .order_by(_PRIORITY, NotificationEmail.created_at, NotificationEmail.id)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if notice is None:
            return DispatchResult.IDLE
        if notice.attempts >= config.email_max_attempts:
            _fail(notice, "attempt_limit", now)
            return DispatchResult.FAILED
        message = _message(session, notice, config, now)
        if message is None:
            _close(notice, EmailIntentionState.CANCELLED)
            return DispatchResult.EXPIRED
        daily, monthly = config.email_reserved_daily, config.email_reserved_monthly
        sender = "notices"
        if notice.kind is NotificationKind.FEEDBACK:
            # Qualquer aluno escreve opiniao: metade dos avisos fica para os demais.
            daily += (config.email_daily_limit - daily) // 2
            monthly += (config.email_monthly_limit - monthly) // 2
            sender = "feedback"
        reserve_email_budget(
            session,
            config,
            now,
            keep_daily=daily,
            keep_monthly=monthly,
            sender=sender,
        )
        lease_id = uuid4()
        notice.state = EmailIntentionState.SENDING
        notice.lease_id = lease_id
        notice.lease_expires_at = now + timedelta(seconds=config.email_lease_seconds)
        notice.attempts += 1
        notice.last_error_code = None
        return _Reservation(notice.id, lease_id, message)


def _message(
    session: Session,
    notice: NotificationEmail,
    config: ConfiguracaoDeOperacao,
    now: datetime,
) -> EmailMessage | None:
    """A mensagem, montada no despacho; `None` se o aviso nao vale mais."""
    if notice.kind in NOTICE_LEAD:
        return _retention_email(session, notice, config, now)
    if notice.kind is NotificationKind.ALERT_DIGEST:
        subject, body = digest_message(
            (signal, hour, count)
            for signal, hour, count in session.execute(
                select(
                    AlertCounter.signal, AlertCounter.hour_start, AlertCounter.count
                ).where(AlertCounter.reported_in == notice.id)
            )
        )
    else:
        # A FK com cascata garante a opiniao e a conta enquanto o aviso existe.
        feedback, account_id = session.execute(
            select(UserFeedback, User.account_id)
            .join(User, User.id == UserFeedback.user_id)
            .where(UserFeedback.id == notice.feedback_id)
        ).one()
        subject, body = feedback_message(
            account_id=account_id,
            screen=feedback.screen,
            body=feedback.body,
            created_at=feedback.created_at,
        )
    assert config.contact_email is not None
    return EmailMessage(config.contact_email, subject, body)


def _retention_email(
    session: Session,
    notice: NotificationEmail,
    config: ConfiguracaoDeOperacao,
    now: datetime,
) -> EmailMessage | None:
    """Relida no envio: quem voltou a usar o app nao recebe ameaca de exclusao."""
    assert notice.user_id is not None
    # Sem trava, de proposito (ver o topo do modulo).
    account = session.execute(
        select(User.account_id, User.display_name, UserCredential.delivery_email)
        .join(UserCredential, UserCredential.user_id == User.id)
        .where(User.id == notice.user_id, User.state == AccountState.ACTIVE)
    ).one_or_none()
    access = last_access(session, notice.user_id)
    if (
        account is None
        or access is None
        or notice.dedupe_key != retention_key(notice.kind, account.account_id, access)
    ):
        return None
    subject, body = retention_message(
        name=account.display_name,
        deletion_day=(now + NOTICE_LEAD[notice.kind]).astimezone(SAO_PAULO).date(),
        language=ler_idioma(session, notice.user_id),
        origin=str(config.email_public_base_url).rstrip("/"),
    )
    return EmailMessage(account.delivery_email, subject, body)


def _record(
    factory: SessionFactory,
    reservation: _Reservation,
    result: DeliveryResult,
    config: ConfiguracaoDeOperacao,
    clock: Clock,
) -> DispatchResult:
    with factory() as session, session.begin():
        # `None`: a conta foi apagada durante o envio, e o aviso foi junto.
        notice = session.get(NotificationEmail, reservation.id, with_for_update=True)
        if notice is None or notice.lease_id != reservation.lease_id:
            return DispatchResult.IDLE
        now = clock()
        if result.state is DeliveryState.ACCEPTED:
            _close(notice, EmailIntentionState.SENT)
            notice.sent_at = now
            return DispatchResult.SENT
        if result.state is DeliveryState.PERMANENT_FAILURE:
            _fail(notice, "provider_rejected", now)
            return DispatchResult.FAILED
        if notice.attempts >= config.email_max_attempts:
            _fail(notice, "provider_unavailable", now)
            return DispatchResult.FAILED
        _close(notice, EmailIntentionState.PENDING)
        notice.last_error_code = "provider_unavailable"
        notice.available_at = now + timedelta(seconds=60 * notice.attempts)
        return DispatchResult.RETRY_SCHEDULED


def _close(notice: NotificationEmail, state: EmailIntentionState) -> None:
    notice.state = state
    notice.lease_id = None
    notice.lease_expires_at = None


def _fail(notice: NotificationEmail, code: str, now: datetime) -> None:
    """Encerra sem envio. `available_at` guarda a hora da falha: a retencao so tenta
    de novo sete dias depois."""
    _close(notice, EmailIntentionState.FAILED)
    notice.last_error_code = code
    notice.available_at = now
    if notice.kind is NotificationKind.ALERT_DIGEST:
        # Fora da tabela de sinais: contado, este erro geraria outro resumo.
        _log.error(
            "resumo de alertas nao enviado; as contagens vao no proximo",
            extra={
                "event": "alert_digest_failed",
                "outcome": "error",
                "error_code": code,
            },
        )
