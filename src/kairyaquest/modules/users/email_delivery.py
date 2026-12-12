"""Intenções duráveis; segredo efêmero e HTTP fora de qualquer transação."""

import hashlib
import logging
import smtplib
import ssl
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage as MimeEmailMessage
from enum import StrEnum
from types import TracebackType
from typing import Literal, Protocol
from uuid import UUID, uuid4

import httpx2
from sqlalchemy import ColumnElement, and_, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from kairyaquest.core.clock import Clock
from kairyaquest.core.config import ConfiguracaoDeEmail
from kairyaquest.modules.users.auth_domain import (
    AuthTokenPurpose,
    EmailIntentionState,
    purpose_allows,
)
from kairyaquest.modules.users.auth_models import (
    AuthRateBucket,
    EmailIntention,
    UserCredential,
)
from kairyaquest.modules.users.auth_service import issue_token
from kairyaquest.modules.users.models import User

ENDPOINT_RESEND = "https://api.resend.com/emails"
_BUDGET_KEY = hashlib.sha256(b"global-email-delivery").hexdigest()
SessionFactory = Callable[[], Session]
_log = logging.getLogger(__name__)
# A ultima janela em que cada teto esgotado foi ao log: o consumidor tenta de novo a
# cada poucos segundos. Por processo; um reinicio pode repetir a linha.
_reported_windows: dict[str, datetime] = {}


class DeliveryState(StrEnum):
    ACCEPTED = "accepted"
    TEMPORARY_FAILURE = "temporary_failure"
    PERMANENT_FAILURE = "permanent_failure"


@dataclass(frozen=True)
class EmailMessage:
    recipient: str = field(repr=False)
    subject: str = field(repr=False)
    body: str = field(repr=False)


@dataclass(frozen=True)
class DeliveryResult:
    state: DeliveryState
    provider_id: UUID | None = None


class EmailSender(Protocol):
    def send(self, message: EmailMessage) -> DeliveryResult: ...


class DispatchResult(StrEnum):
    SENT = "sent"
    RETRY_SCHEDULED = "retry_scheduled"
    EXPIRED = "expired"
    UNCONFIGURED = "unconfigured"
    IDLE = "idle"
    FAILED = "failed"


class ResendEmailSender:
    """Um POST por tentativa física, sem redirects, proxy de ambiente ou retry."""

    def __init__(
        self,
        config: ConfiguracaoDeEmail,
        *,
        transport: httpx2.BaseTransport | None = None,
    ) -> None:
        self._config = config
        self._transport = transport

    def send(self, message: EmailMessage) -> DeliveryResult:
        assert self._config.email_api_key is not None
        try:
            with httpx2.Client(
                transport=self._transport
                or httpx2.HTTPTransport(retries=0, trust_env=False),
                timeout=self._config.email_timeout_seconds,
                trust_env=False,
                follow_redirects=False,
            ) as client:
                response = client.post(
                    ENDPOINT_RESEND,
                    headers={
                        "Authorization": (
                            f"Bearer {self._config.email_api_key.get_secret_value()}"
                        ),
                        "User-Agent": "KairyaQuest-email/1",
                    },
                    json={
                        "from": self._config.email_from,
                        "to": [message.recipient],
                        "subject": message.subject,
                        "text": message.body,
                    },
                )
                if response.status_code == 429 or response.status_code >= 500:
                    return DeliveryResult(DeliveryState.TEMPORARY_FAILURE)
                if not response.is_success:
                    return DeliveryResult(DeliveryState.PERMANENT_FAILURE)
                payload = response.json()
                if not isinstance(payload, dict) or not isinstance(
                    payload.get("id"), str
                ):
                    return DeliveryResult(DeliveryState.TEMPORARY_FAILURE)
                return DeliveryResult(DeliveryState.ACCEPTED, UUID(payload["id"]))
        except httpx2.HTTPError, ValueError:
            # Nem resposta, destinatário, chave ou exceção arbitrária vão ao log/fila.
            return DeliveryResult(DeliveryState.TEMPORARY_FAILURE)


def _contem_controle_de_cabecalho(valor: str) -> bool:
    return any(ch in valor for ch in ("\r", "\n", "\x00"))


class _SmtpClient(Protocol):
    def __enter__(self) -> _SmtpClient: ...

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> object: ...

    def ehlo(self) -> object: ...

    def starttls(self, *, context: ssl.SSLContext | None = None) -> object: ...

    def login(self, user: str, password: str) -> object: ...

    def send_message(self, msg: MimeEmailMessage) -> object: ...


SmtpFactory = Callable[
    [str, int, float, Literal["ssl", "starttls"], ssl.SSLContext],
    _SmtpClient,
]


def _criar_cliente_smtp(
    host: str,
    port: int,
    timeout: float,
    security: Literal["ssl", "starttls"],
    context: ssl.SSLContext,
) -> _SmtpClient:
    if security == "ssl":
        return smtplib.SMTP_SSL(host, port, timeout=timeout, context=context)
    return smtplib.SMTP(host, port, timeout=timeout)


class SmtpEmailSender:
    """Envio SMTP direto via TLS implícito ou STARTTLS, sem retry de transporte."""

    def __init__(
        self,
        config: ConfiguracaoDeEmail,
        *,
        smtp_factory: SmtpFactory | None = None,
    ) -> None:
        self._config = config
        self._smtp_factory = smtp_factory

    def send(self, message: EmailMessage) -> DeliveryResult:
        assert self._config.email_from is not None
        if any(
            _contem_controle_de_cabecalho(valor)
            for valor in (self._config.email_from, message.recipient, message.subject)
        ):
            return DeliveryResult(DeliveryState.PERMANENT_FAILURE)
        assert self._config.email_smtp_host is not None
        assert self._config.email_smtp_username is not None
        assert self._config.email_smtp_password is not None

        mime = MimeEmailMessage()
        mime["From"] = self._config.email_from
        mime["To"] = message.recipient
        mime["Subject"] = message.subject
        mime.set_content(message.body)

        context = ssl.create_default_context()
        factory = self._smtp_factory or _criar_cliente_smtp
        try:
            with factory(
                self._config.email_smtp_host,
                self._config.email_smtp_port,
                self._config.email_timeout_seconds,
                self._config.email_smtp_security,
                context,
            ) as client:
                if self._config.email_smtp_security == "starttls":
                    client.ehlo()
                    client.starttls(context=context)
                    client.ehlo()
                client.login(
                    self._config.email_smtp_username,
                    self._config.email_smtp_password.get_secret_value(),
                )
                client.send_message(mime)
            return DeliveryResult(DeliveryState.ACCEPTED, uuid4())
        except smtplib.SMTPResponseException as exc:
            if exc.smtp_code >= 500:
                return DeliveryResult(DeliveryState.PERMANENT_FAILURE)
            return DeliveryResult(DeliveryState.TEMPORARY_FAILURE)
        except smtplib.SMTPException, OSError:
            # Nem resposta, destinatário, credencial ou exceção vão ao log/fila.
            return DeliveryResult(DeliveryState.TEMPORARY_FAILURE)


def create_email_sender(config: ConfiguracaoDeEmail) -> EmailSender:
    """Seleciona o adaptador de entrega conforme o provedor configurado."""
    if config.email_provider == "smtp":
        return SmtpEmailSender(config)
    return ResendEmailSender(config)


def email_is_configured(config: ConfiguracaoDeEmail) -> bool:
    if not (
        config.email_enabled
        and config.email_from is not None
        and config.email_public_base_url is not None
        and config.email_daily_limit > 0
        and config.email_monthly_limit > 0
    ):
        return False
    if config.email_provider == "smtp":
        return (
            config.email_smtp_host is not None
            and config.email_smtp_username is not None
            and config.email_smtp_password is not None
        )
    return config.email_api_key is not None


class EmailBudgetUnavailableError(Exception):
    """A cota de envio da janela acabou; nada foi reservado."""


@dataclass(frozen=True)
class _Reservation:
    intention_id: UUID
    user_id: int
    lease_id: UUID
    token: str = field(repr=False)


def _available(now: datetime) -> ColumnElement[bool]:
    return or_(
        and_(
            EmailIntention.state == EmailIntentionState.PENDING,
            EmailIntention.available_at <= now,
        ),
        and_(
            EmailIntention.state == EmailIntentionState.SENDING,
            EmailIntention.lease_expires_at <= now,
        ),
    )


def _eligible(
    session: Session, credential: UserCredential, intention: EmailIntention
) -> bool:
    user = session.get(User, credential.user_id, populate_existing=True)
    assert user is not None
    return (
        credential.security_generation == intention.credential_generation
        and purpose_allows(intention.purpose, user.state)
    )


def _terminal(intention: EmailIntention, state: EmailIntentionState) -> None:
    intention.state = state
    intention.lease_id = None
    intention.lease_expires_at = None


def reserve_email_budget(
    session: Session,
    config: ConfiguracaoDeEmail,
    now: datetime,
    *,
    keep_daily: int = 0,
    keep_monthly: int = 0,
    sender: str = "",
) -> None:
    """Janelas civis UTC; ambas reservam ou toda a transação é revertida.

    `keep_*` é quanto quem chama deixa livre para quem tem prioridade sobre ele.
    `sender` identifica no log quem parou antes do teto.
    """
    utc = now.astimezone(UTC)
    day = utc.replace(hour=0, minute=0, second=0, microsecond=0)
    month = day.replace(day=1)
    next_month = (
        month.replace(year=month.year + 1, month=1)
        if month.month == 12
        else month.replace(month=month.month + 1)
    )
    for window, start, expiry, limit, keep in (
        (
            "daily",
            day,
            day + timedelta(days=1),
            config.email_daily_limit,
            keep_daily,
        ),
        ("monthly", month, next_month, config.email_monthly_limit, keep_monthly),
    ):
        statement = insert(AuthRateBucket).values(
            scope=f"email_delivery.{window}",
            key_hash=_BUDGET_KEY,
            window_start=start,
            expires_at=expiry,
            count=1,
        )
        accepted = session.scalar(
            statement.on_conflict_do_update(
                index_elements=[
                    AuthRateBucket.scope,
                    AuthRateBucket.key_hash,
                    AuthRateBucket.window_start,
                ],
                set_={"count": AuthRateBucket.count + 1},
                where=AuthRateBucket.count < limit - keep,
            ).returning(AuthRateBucket.count)
        )
        if accepted is None:
            _report_exhausted(f"{sender}_{window}" if keep else window, start)
            raise EmailBudgetUnavailableError


def _report_exhausted(limit: str, window_start: datetime) -> None:
    if _reported_windows.get(limit) == window_start:
        return
    _reported_windows[limit] = window_start
    _log.warning(
        "cota de envio de e-mail esgotada",
        extra={
            "event": "email_budget_exhausted",
            "limit": limit,
            "outcome": "limit_exceeded",
        },
    )


def _reserve(
    factory: SessionFactory, config: ConfiguracaoDeEmail, clock: Clock
) -> _Reservation | DispatchResult:
    with factory() as session, session.begin():
        # A ordem é credencial → intenção → orçamento. SKIP LOCKED evita que
        # consumidores diferentes esperem uma conta já sendo preparada.
        candidate = session.execute(
            select(EmailIntention.id, EmailIntention.user_id)
            .join(UserCredential, UserCredential.user_id == EmailIntention.user_id)
            .where(_available(clock()))
            # O cadastro é aberto a qualquer um: fica atrás de senha e exclusão.
            .order_by(
                EmailIntention.purpose == AuthTokenPurpose.EMAIL_VERIFICATION,
                EmailIntention.created_at,
                EmailIntention.id,
            )
            .limit(1)
            .with_for_update(of=UserCredential, skip_locked=True)
        ).one_or_none()
        if candidate is None:
            return DispatchResult.IDLE
        credential = session.get(
            UserCredential, candidate.user_id, populate_existing=True
        )
        intention = session.scalar(
            select(EmailIntention)
            .where(EmailIntention.id == candidate.id, _available(clock()))
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        )
        if intention is None:
            return DispatchResult.IDLE
        assert credential is not None
        now = clock()
        if intention.expires_at <= now:
            _terminal(intention, EmailIntentionState.EXPIRED)
            return DispatchResult.EXPIRED
        if not _eligible(session, credential, intention):
            _terminal(intention, EmailIntentionState.CANCELLED)
            return DispatchResult.EXPIRED
        if intention.attempts >= config.email_max_attempts:
            _terminal(intention, EmailIntentionState.FAILED)
            intention.last_error_code = "attempt_limit"
            return DispatchResult.FAILED
        with session.begin_nested() as budget:
            if intention.purpose == AuthTokenPurpose.EMAIL_VERIFICATION:
                # Cadastros em massa não gastam o e-mail de quem troca a senha.
                reserve_email_budget(
                    session,
                    config,
                    now,
                    keep_daily=config.email_reserved_daily // 2,
                    keep_monthly=config.email_reserved_monthly // 2,
                    sender="verification",
                )
            else:
                reserve_email_budget(session, config, now)
            token = issue_token(
                session,
                user_id=intention.user_id,
                purpose=intention.purpose,
                credential_generation=intention.credential_generation,
                clock=clock,
                expires_at=intention.expires_at,
            )
            if token is None:
                # O prazo pode terminar durante emissão. Reverter somente
                # custo/token permite confirmar a expiração na transação externa.
                budget.rollback()
                _terminal(intention, EmailIntentionState.EXPIRED)
                return DispatchResult.EXPIRED
        lease_id = uuid4()
        intention.state = EmailIntentionState.SENDING
        intention.lease_id = lease_id
        intention.lease_expires_at = now + timedelta(seconds=config.email_lease_seconds)
        intention.attempts += 1
        intention.last_error_code = None
        return _Reservation(intention.id, intention.user_id, lease_id, token)


@dataclass(frozen=True)
class _Template:
    path: str
    subject: str
    body: str


_TEMPLATES: Mapping[AuthTokenPurpose, _Template] = {
    AuthTokenPurpose.EMAIL_VERIFICATION: _Template(
        path="/account/verify-email",
        subject="Confirme seu e-mail",
        body=(
            "Confirme seu e-mail no KairyaQuest:\n\n{link}\n\n"
            "Se não pediu, ignore esta mensagem."
        ),
    ),
    AuthTokenPurpose.PASSWORD_RESET: _Template(
        path="/account/reset-password",
        subject="Redefina sua senha",
        body=(
            "Redefina sua senha no KairyaQuest:\n\n{link}\n\n"
            "Se não pediu, ignore esta mensagem."
        ),
    ),
    AuthTokenPurpose.ACCOUNT_DELETION: _Template(
        path="/account/delete",
        subject="Confirme a exclusão da sua conta",
        body=(
            "Confirme a exclusão da sua conta no KairyaQuest:\n\n{link}\n\n"
            "Ao confirmar, sua conta e todo o histórico de estudo são apagados. "
            "Não dá para desfazer. O link vale por 30 minutos.\n\n"
            "Se não foi você, ignore esta mensagem: nada será apagado. Por "
            "segurança, troque sua senha ou encerre as sessões em Conta."
        ),
    ),
}


def _message(
    factory: SessionFactory,
    reservation: _Reservation,
    config: ConfiguracaoDeEmail,
    clock: Clock,
) -> EmailMessage | DispatchResult:
    with factory() as session, session.begin():
        credential = session.get(
            UserCredential,
            reservation.user_id,
            with_for_update=True,
            populate_existing=True,
        )
        intention = session.get(
            EmailIntention,
            reservation.intention_id,
            with_for_update=True,
            populate_existing=True,
        )
        if (
            credential is None
            or intention is None
            or intention.state != EmailIntentionState.SENDING
            or intention.lease_id != reservation.lease_id
        ):
            return DispatchResult.IDLE
        now = clock()
        if intention.expires_at <= now:
            _terminal(intention, EmailIntentionState.EXPIRED)
            return DispatchResult.EXPIRED
        if not _eligible(session, credential, intention):
            _terminal(intention, EmailIntentionState.CANCELLED)
            return DispatchResult.EXPIRED
        if intention.lease_expires_at is None or intention.lease_expires_at <= now:
            return DispatchResult.IDLE
        template = _TEMPLATES[intention.purpose]
        base = str(config.email_public_base_url).rstrip("/")
        link = f"{base}{template.path}#token={reservation.token}"
        return EmailMessage(
            recipient=credential.delivery_email,
            subject=template.subject,
            body=template.body.format(link=link),
        )


def _record(
    factory: SessionFactory,
    reservation: _Reservation,
    result: DeliveryResult,
    config: ConfiguracaoDeEmail,
    clock: Clock,
) -> DispatchResult:
    with factory() as session, session.begin():
        intention = session.get(
            EmailIntention,
            reservation.intention_id,
            with_for_update=True,
            populate_existing=True,
        )
        if (
            intention is None
            or intention.state != EmailIntentionState.SENDING
            or intention.lease_id != reservation.lease_id
        ):
            return DispatchResult.IDLE
        now = clock()
        if result.state == DeliveryState.ACCEPTED:
            _terminal(intention, EmailIntentionState.SENT)
            intention.sent_at = now
            return DispatchResult.SENT
        intention.last_error_code = (
            "provider_rejected"
            if result.state == DeliveryState.PERMANENT_FAILURE
            else "provider_unavailable"
        )
        if (
            result.state == DeliveryState.PERMANENT_FAILURE
            or intention.attempts >= config.email_max_attempts
        ):
            _terminal(intention, EmailIntentionState.FAILED)
            return DispatchResult.FAILED
        if intention.expires_at <= now:
            _terminal(intention, EmailIntentionState.EXPIRED)
            return DispatchResult.EXPIRED
        _terminal(intention, EmailIntentionState.PENDING)
        intention.available_at = now + timedelta(seconds=60 * intention.attempts)
        return DispatchResult.RETRY_SCHEDULED


def dispatch_email_intention(
    factory: SessionFactory,
    sender: EmailSender,
    *,
    clock: Clock,
    config: ConfiguracaoDeEmail | None = None,
) -> DispatchResult:
    """Despacha uma intenção. `expired` também representa cancelamento.

    As três transações são curtas; somente digest/lease/custos são duráveis.
    Queda após HTTP mantém custo e lease, pois a entrega é desconhecida.
    """
    policy = config if config is not None else ConfiguracaoDeEmail()
    if not email_is_configured(policy):
        return DispatchResult.UNCONFIGURED
    try:
        reservation = _reserve(factory, policy, clock)
    except EmailBudgetUnavailableError:
        return DispatchResult.UNCONFIGURED
    if isinstance(reservation, DispatchResult):
        return reservation
    message = _message(factory, reservation, policy, clock)
    if isinstance(message, DispatchResult):
        return message
    result = sender.send(message)
    return _record(factory, reservation, result, policy, clock)
