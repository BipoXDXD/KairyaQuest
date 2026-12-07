"""Testes unitários de configuração/envio SMTP e seleção de provedor."""

import smtplib
import ssl
from email.message import EmailMessage as MimeEmailMessage
from types import TracebackType
from typing import Any, Literal
from uuid import UUID

import pytest
from pydantic import HttpUrl, SecretStr

from kairyaquest.core.config import ConfiguracaoDeEmail
from kairyaquest.modules.users import email_delivery as delivery
from kairyaquest.modules.users import email_worker as worker_module


def _smtp_config(
    *,
    security: Literal["ssl", "starttls"] = "ssl",
    port: int = 465,
    host: str | None = "smtp.zoho.com",
    username: str | None = "noreply@example.org",
    password: str | None = "smtp-secret-token",
    enabled: bool = True,
    email_from: str | None = "noreply@example.org",
    base_url: str | None = "https://study.example.org",
    daily_limit: int = 10,
    monthly_limit: int = 100,
) -> ConfiguracaoDeEmail:
    return ConfiguracaoDeEmail(
        _env_file=None,
        email_enabled=enabled,
        email_provider="smtp",
        email_from=email_from,
        email_public_base_url=HttpUrl(base_url) if base_url is not None else None,
        email_smtp_host=host,
        email_smtp_port=port,
        email_smtp_username=username,
        email_smtp_password=SecretStr(password) if password is not None else None,
        email_smtp_security=security,
        email_daily_limit=daily_limit,
        email_monthly_limit=monthly_limit,
        email_timeout_seconds=5,
    )


class _FakeSmtpClient:
    def __init__(self, *, error: Exception | None = None) -> None:
        self.calls: list[tuple[str, tuple[object, ...]]] = []
        self.sent_messages: list[MimeEmailMessage] = []
        self.entered = False
        self.exited = False
        self._error = error

    def __enter__(self) -> _FakeSmtpClient:
        self.entered = True
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self.exited = True

    def ehlo(self) -> tuple[int, bytes]:
        self.calls.append(("ehlo", ()))
        return (250, b"ok")

    def starttls(self, *, context: ssl.SSLContext | None = None) -> tuple[int, bytes]:
        self.calls.append(("starttls", (context,)))
        return (220, b"ready")

    def login(self, user: str, password: str) -> tuple[int, bytes]:
        self.calls.append(("login", (user, password)))
        if isinstance(self._error, smtplib.SMTPAuthenticationError):
            raise self._error
        return (235, b"authenticated")

    def send_message(self, msg: MimeEmailMessage) -> dict[str, tuple[int, bytes]]:
        self.calls.append(("send_message", (msg["To"],)))
        self.sent_messages.append(msg)
        if self._error is not None:
            raise self._error
        return {}


def test_email_is_configured_valida_provedor_resend_e_smtp() -> None:
    resend_ok = ConfiguracaoDeEmail(
        _env_file=None,
        email_enabled=True,
        email_provider="resend",
        email_api_key=SecretStr("re_test"),
        email_from="noreply@example.org",
        email_public_base_url=HttpUrl("https://study.example.org"),
        email_daily_limit=5,
        email_monthly_limit=20,
    )
    assert delivery.email_is_configured(resend_ok) is True
    assert (
        delivery.email_is_configured(
            resend_ok.model_copy(update={"email_api_key": None})
        )
        is False
    )

    smtp_ok = _smtp_config()
    assert delivery.email_is_configured(smtp_ok) is True
    assert delivery.email_is_configured(_smtp_config(enabled=False)) is False
    assert delivery.email_is_configured(_smtp_config(email_from=None)) is False
    assert delivery.email_is_configured(_smtp_config(base_url=None)) is False
    assert delivery.email_is_configured(_smtp_config(daily_limit=0)) is False
    assert delivery.email_is_configured(_smtp_config(monthly_limit=0)) is False
    assert delivery.email_is_configured(_smtp_config(host=None)) is False
    assert delivery.email_is_configured(_smtp_config(username=None)) is False
    assert delivery.email_is_configured(_smtp_config(password=None)) is False


def test_create_email_sender_seleciona_adaptador_por_provedor() -> None:
    resend_cfg = ConfiguracaoDeEmail(_env_file=None, email_provider="resend")
    smtp_cfg = _smtp_config()

    assert isinstance(
        delivery.create_email_sender(resend_cfg), delivery.ResendEmailSender
    )
    assert isinstance(delivery.create_email_sender(smtp_cfg), delivery.SmtpEmailSender)


def test_smtp_ssl_envia_mensagem_e_fecha_contexto_sem_vazar_segredos() -> None:
    client = _FakeSmtpClient()
    observed: list[tuple[str, int, float, str, ssl.SSLContext]] = []

    def factory(
        host: str,
        port: int,
        timeout: float,
        security: Literal["ssl", "starttls"],
        context: ssl.SSLContext,
    ) -> _FakeSmtpClient:
        observed.append((host, port, timeout, security, context))
        return client

    sender = delivery.SmtpEmailSender(_smtp_config(), smtp_factory=factory)
    msg = delivery.EmailMessage(
        recipient="student@example.org",
        subject="Confirme seu e-mail",
        body="https://study.example.org/account/verify-email#token=segredo-link",
    )
    result = sender.send(msg)

    assert result.state == delivery.DeliveryState.ACCEPTED
    assert isinstance(result.provider_id, UUID)
    assert "segredo-link" not in repr(result)
    assert "student@example.org" not in repr(result)
    assert len(observed) == 1
    host, port, timeout, security, context = observed[0]
    assert (host, port, timeout, security) == ("smtp.zoho.com", 465, 5.0, "ssl")
    assert isinstance(context, ssl.SSLContext)
    assert client.entered is True
    assert client.exited is True
    assert [name for name, _ in client.calls] == ["login", "send_message"]
    assert client.calls[0] == ("login", ("noreply@example.org", "smtp-secret-token"))
    mime = client.sent_messages[0]
    assert mime["From"] == "noreply@example.org"
    assert mime["To"] == "student@example.org"
    assert mime["Subject"] == "Confirme seu e-mail"
    assert "segredo-link" in mime.get_content()


def test_smtp_starttls_executa_ehlo_starttls_ehlo_login_e_send_message() -> None:
    client = _FakeSmtpClient()
    observed_security: list[tuple[int, str]] = []

    def factory(
        host: str,
        port: int,
        timeout: float,
        security: Literal["ssl", "starttls"],
        context: ssl.SSLContext,
    ) -> _FakeSmtpClient:
        observed_security.append((port, security))
        return client

    sender = delivery.SmtpEmailSender(
        _smtp_config(security="starttls", port=587), smtp_factory=factory
    )
    result = sender.send(
        delivery.EmailMessage(
            recipient="student@example.org",
            subject="Redefina sua senha",
            body="link",
        )
    )

    assert result.state == delivery.DeliveryState.ACCEPTED
    assert isinstance(result.provider_id, UUID)
    assert observed_security == [(587, "starttls")]
    assert [name for name, _ in client.calls] == [
        "ehlo",
        "starttls",
        "ehlo",
        "login",
        "send_message",
    ]
    starttls_context = client.calls[1][1][0]
    assert isinstance(starttls_context, ssl.SSLContext)


def test_smtp_producao_usa_smtplib_ssl_e_starttls_nativos(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ssl_calls: list[tuple[tuple[object, ...], dict[str, object]]] = []
    plain_calls: list[tuple[tuple[object, ...], dict[str, object]]] = []
    ssl_client = _FakeSmtpClient()
    plain_client = _FakeSmtpClient()

    def fake_smtp_ssl(*args: object, **kwargs: object) -> _FakeSmtpClient:
        ssl_calls.append((args, kwargs))
        return ssl_client

    def fake_smtp(*args: object, **kwargs: object) -> _FakeSmtpClient:
        plain_calls.append((args, kwargs))
        return plain_client

    monkeypatch.setattr(smtplib, "SMTP_SSL", fake_smtp_ssl)
    monkeypatch.setattr(smtplib, "SMTP", fake_smtp)

    message = delivery.EmailMessage(
        recipient="student@example.org", subject="Assunto", body="Corpo"
    )
    res_ssl = delivery.SmtpEmailSender(_smtp_config(security="ssl", port=465)).send(
        message
    )
    res_tls = delivery.SmtpEmailSender(
        _smtp_config(security="starttls", port=587)
    ).send(message)

    assert res_ssl.state == delivery.DeliveryState.ACCEPTED
    assert res_tls.state == delivery.DeliveryState.ACCEPTED
    assert ssl_calls[0][0] == ("smtp.zoho.com", 465)
    assert ssl_calls[0][1]["timeout"] == 5.0
    assert isinstance(ssl_calls[0][1]["context"], ssl.SSLContext)
    assert plain_calls[0][0] == ("smtp.zoho.com", 587)
    assert plain_calls[0][1] == {"timeout": 5.0}
    assert [name for name, _ in plain_client.calls] == [
        "ehlo",
        "starttls",
        "ehlo",
        "login",
        "send_message",
    ]


@pytest.mark.parametrize("bad_char", ["\r", "\n", "\x00"])
@pytest.mark.parametrize("field_name", ["recipient", "subject", "email_from"])
def test_smtp_rejeita_crlf_e_nul_em_cabecalhos_antes_de_conectar(
    bad_char: str, field_name: str
) -> None:
    called = False

    def factory(*_args: Any) -> _FakeSmtpClient:
        nonlocal called
        called = True
        return _FakeSmtpClient()

    cfg = _smtp_config()
    recipient = "student@example.org"
    subject = "Assunto"
    if field_name == "email_from":
        cfg = ConfiguracaoDeEmail.model_construct(
            **{**cfg.model_dump(), "email_from": f"noreply@example.org{bad_char}Bcc: x"}
        )
    elif field_name == "recipient":
        recipient = f"student@example.org{bad_char}Bcc: evil@example.org"
    else:
        subject = f"Oi{bad_char}Bcc: evil@example.org"

    result = delivery.SmtpEmailSender(cfg, smtp_factory=factory).send(
        delivery.EmailMessage(recipient=recipient, subject=subject, body="Corpo")
    )

    assert result == delivery.DeliveryResult(delivery.DeliveryState.PERMANENT_FAILURE)
    assert called is False


@pytest.mark.parametrize(
    ("exc", "expected"),
    [
        (
            smtplib.SMTPResponseException(421, b"canario-4xx"),
            delivery.DeliveryState.TEMPORARY_FAILURE,
        ),
        (
            smtplib.SMTPResponseException(499, b"canario-499"),
            delivery.DeliveryState.TEMPORARY_FAILURE,
        ),
        (
            smtplib.SMTPResponseException(354, b"canario-3xx"),
            delivery.DeliveryState.TEMPORARY_FAILURE,
        ),
        (
            smtplib.SMTPResponseException(550, b"canario-5xx"),
            delivery.DeliveryState.PERMANENT_FAILURE,
        ),
        (
            smtplib.SMTPAuthenticationError(535, b"canario-auth"),
            delivery.DeliveryState.PERMANENT_FAILURE,
        ),
        (
            smtplib.SMTPServerDisconnected("canario-disconnect"),
            delivery.DeliveryState.TEMPORARY_FAILURE,
        ),
        (
            smtplib.SMTPRecipientsRefused({"a@example.org": (550, b"canario-rcpt")}),
            delivery.DeliveryState.TEMPORARY_FAILURE,
        ),
        (
            OSError("canario-oserror"),
            delivery.DeliveryState.TEMPORARY_FAILURE,
        ),
        (
            TimeoutError("canario-timeout"),
            delivery.DeliveryState.TEMPORARY_FAILURE,
        ),
        (
            ssl.SSLError("canario-tls"),
            delivery.DeliveryState.TEMPORARY_FAILURE,
        ),
    ],
)
def test_smtp_mapeia_excecoes_sem_vazar_detalhes(
    exc: Exception, expected: delivery.DeliveryState
) -> None:
    client = _FakeSmtpClient(error=exc)
    sender = delivery.SmtpEmailSender(
        _smtp_config(), smtp_factory=lambda *_args: client
    )
    result = sender.send(
        delivery.EmailMessage(
            recipient="student@example.org", subject="Assunto", body="segredo"
        )
    )
    assert result.state == expected
    assert result.provider_id is None
    assert "canario" not in repr(result)


def test_smtp_porta_fechada_em_loopback_retorna_falha_temporaria() -> None:
    sender = delivery.SmtpEmailSender(_smtp_config(host="127.0.0.1", port=9))
    result = sender.send(
        delivery.EmailMessage(
            recipient="student@example.org", subject="Assunto", body="segredo"
        )
    )
    assert result == delivery.DeliveryResult(delivery.DeliveryState.TEMPORARY_FAILURE)


def test_start_email_worker_usa_smtp_sender_quando_configurado(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started_workers: list[worker_module.EmailWorker] = []

    def fake_start(self: worker_module.EmailWorker) -> None:
        started_workers.append(self)

    monkeypatch.setattr(worker_module, "get_engine", lambda: None)
    monkeypatch.setattr(worker_module.EmailWorker, "start", fake_start)

    worker = worker_module.start_email_worker(_smtp_config())
    assert worker is not None
    assert len(started_workers) == 1
    assert isinstance(started_workers[0]._sender, delivery.SmtpEmailSender)
