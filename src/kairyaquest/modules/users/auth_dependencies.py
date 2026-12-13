"""Fronteiras HTTP: origem, contexto CSRF, identidade e contagem durável."""

import logging
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import timedelta
from ipaddress import IPv6Address, IPv6Network, ip_address
from time import monotonic
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Request, Response
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, NoResultFound, SQLAlchemyError
from sqlalchemy.orm import Session
from sqlalchemy.orm.exc import StaleDataError

from kairyaquest.core.clock import Clock, get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import SessaoDaRequisicao
from kairyaquest.modules.users.auth_abuse import (
    consume_auth_limit,
    pseudonymize_identifier,
)
from kairyaquest.modules.users.auth_crypto import token_digest
from kairyaquest.modules.users.auth_csrf import (
    PRE_SESSION_COOKIE,
    SESSION_COOKIE,
    verify_csrf,
)
from kairyaquest.modules.users.auth_domain import AuthenticatedAccount
from kairyaquest.modules.users.auth_errors import (
    AuthenticationRateLimitError,
    AuthenticationRequiredError,
    AuthUnavailableError,
    CsrfRejectedError,
)
from kairyaquest.modules.users.auth_sessions import authenticate_session
from kairyaquest.modules.users.email_delivery import email_is_configured
from kairyaquest.modules.users.models import User

_log = logging.getLogger(__name__)

AuthClock = Annotated[Clock, Depends(get_clock)]

INTERVALO_DO_AVISO_DE_PROXY = 3600.0
_ultimo_aviso_de_proxy: float | None = None
_trava_do_aviso_de_proxy = threading.Lock()


def get_auth_configuration() -> ConfiguracaoDeAuth:
    config = ConfiguracaoDeAuth()
    if (
        config.auth_public_origin is None
        or config.auth_csrf_secret is None
        or config.auth_abuse_secret is None
    ):
        raise AuthUnavailableError
    return config


AuthConfig = Annotated[ConfiguracaoDeAuth, Depends(get_auth_configuration)]


def email_available(config: AuthConfig) -> bool:
    """Se um e-mail pedido agora chega a sair; o E2E troca pelo envio falso."""
    return email_is_configured(config)


def require_auth_origin(request: Request, config: AuthConfig) -> None:
    if request.method in {"POST", "PATCH", "PUT", "DELETE"}:
        assert config.auth_public_origin is not None
        if request.headers.get("origin") != str(config.auth_public_origin).removesuffix(
            "/"
        ):
            raise CsrfRejectedError


def csrf_context(request: Request) -> str:
    raw = request.cookies.get(SESSION_COOKIE)
    if raw:
        return "session:" + token_digest(raw)
    pre = request.cookies.get(PRE_SESSION_COOKIE)
    if pre:
        return "pre:" + token_digest(pre)
    raise CsrfRejectedError


def require_auth_csrf(request: Request, config: AuthConfig, clock: AuthClock) -> None:
    require_auth_origin(request, config)
    assert config.auth_csrf_secret is not None
    verify_csrf(
        request.headers.get("x-csrf-token", ""),
        context=csrf_context(request),
        secret=config.auth_csrf_secret.get_secret_value().encode(),
        now=clock(),
        lifetime_seconds=(
            config.auth_session_absolute_seconds
            if request.cookies.get(SESSION_COOKIE)
            else config.auth_pre_session_seconds
        ),
    )


def require_matching_session_context(
    request: Request, config: AuthConfig, session: SessaoDaRequisicao, clock: AuthClock
) -> None:
    expected = request.headers.get("x-session-id")
    if expected is not None:
        authenticate_session(
            session,
            raw=get_auth_cookie(request),
            expected_session_id=expected,
            config=config,
            clock=clock,
            renew=False,
        )
        session.commit()


def get_auth_cookie(request: Request) -> str:
    raw = request.cookies.get(SESSION_COOKIE)
    if not raw or len(raw) > 128:
        raise AuthenticationRequiredError
    return raw


def get_authenticated_account(
    request: Request,
    config: AuthConfig,
    raw: Annotated[str, Depends(get_auth_cookie)],
    session: SessaoDaRequisicao,
    clock: AuthClock,
) -> AuthenticatedAccount:
    principal = authenticate_session(
        session,
        raw=raw,
        expected_session_id=request.headers.get("x-session-id"),
        config=config,
        clock=clock,
    )
    # Finaliza a renovação antes de qualquer transação de negócio/stream.
    session.commit()
    return principal


def account_guard(
    account: Annotated[AuthenticatedAccount, Depends(get_authenticated_account)],
    session: SessaoDaRequisicao,
) -> Iterator[AuthenticatedAccount]:
    """Responde `401` quando a conta é excluída no meio da requisição.

    Sem a linha de `users`, a rota falha por FK, por linha ausente ou por uma
    invariante. Com a conta viva, o mesmo erro é um defeito e sobe intacto.
    """
    try:
        yield account
    except (IntegrityError, StaleDataError, NoResultFound, AssertionError) as error:
        if not _account_is_gone(session, account.user_id):
            raise
        raise AuthenticationRequiredError from error


def _account_is_gone(session: Session, user_id: int) -> bool:
    """Na dúvida responde não: a falha desta consulta não esconde o erro original."""
    try:
        # O erro pode ter abortado a transação, que recusaria a consulta.
        session.rollback()
        return session.scalar(select(User.id).where(User.id == user_id)) is None
    except SQLAlchemyError:
        return False


# `scope="function"` encerra a guarda quando a rota retorna, antes do envio. No
# escopo padrão ela ficaria aberta durante o stream da tutoria, quando a resposta
# já começou e não há mais `401` a dar.
Authenticated = Annotated[
    AuthenticatedAccount, Depends(account_guard, scope="function")
]


def set_secure_cookie(
    response: Response, key: str, value: str, *, max_age: int
) -> None:
    response.set_cookie(
        key,
        value,
        secure=True,
        httponly=True,
        samesite="lax",
        path="/",
        max_age=max_age,
    )


def clear_secure_cookie(response: Response, key: str) -> None:
    response.delete_cookie(key, secure=True, httponly=True, samesite="lax", path="/")


def client_network(address: str) -> str:
    """IPv4 inteiro ou o /64 do IPv6: quem tem um /64 troca de endereço à vontade."""
    try:
        parsed = ip_address(address)
    except ValueError:
        return address
    if not isinstance(parsed, IPv6Address):
        return address
    if parsed.ipv4_mapped is not None:
        return str(parsed.ipv4_mapped)
    return str(IPv6Network((int(parsed), 64), strict=False))


def _avisar_proxy_nao_confiavel() -> None:
    """Uma vez por hora por processo, e sem o IP: é sinal de lista desatualizada."""
    global _ultimo_aviso_de_proxy
    with _trava_do_aviso_de_proxy:
        agora = monotonic()
        if (
            _ultimo_aviso_de_proxy is not None
            and agora - _ultimo_aviso_de_proxy < INTERVALO_DO_AVISO_DE_PROXY
        ):
            return
        _ultimo_aviso_de_proxy = agora
    _log.warning(
        "X-Forwarded-For recebido de um par fora da lista de proxies confiaveis",
        extra={"event": "untrusted_proxy"},
    )


def trusted_client_origin(request: Request, config: ConfiguracaoDeAuth) -> str:
    """A rede de quem pediu. O `nginx` entrega um IP só, já resolvido."""
    return client_network(_client_address(request, config))


def trusted_client_ip(request: Request, config: ConfiguracaoDeAuth) -> str | None:
    """Endereço do cliente após proxies confiáveis, ou `None` se indisponível."""
    address = _client_address(request, config)
    return None if address == "unknown" else address


def _client_address(request: Request, config: ConfiguracaoDeAuth) -> str:
    peer = request.client.host if request.client is not None else "unknown"
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded is None:
        return peer
    if peer not in config.auth_trusted_proxy_ips:
        _avisar_proxy_nao_confiavel()
        return peer
    try:
        addresses = [str(ip_address(value.strip())) for value in forwarded.split(",")]
    except ValueError:
        raise CsrfRejectedError from None
    for address in reversed(addresses):
        if address not in config.auth_trusted_proxy_ips:
            return address
    return addresses[0]


def _abuse_key(config: ConfiguracaoDeAuth) -> bytes:
    assert config.auth_abuse_secret is not None
    return config.auth_abuse_secret.get_secret_value().encode()


@contextmanager
def _durable_attempt(session: Session) -> Iterator[None]:
    """Commita a tentativa no sucesso e na recusa.

    Credencial errada, token vencido ou falha no negócio não a desfazem.
    """
    try:
        yield
    except AuthenticationRateLimitError:
        session.commit()
        raise
    session.commit()


def _consume_identifier_limit(
    session: Session,
    config: ConfiguracaoDeAuth,
    clock: Clock,
    *,
    purpose: str,
    identifier: str,
    limit: int,
    window: timedelta,
) -> None:
    consume_auth_limit(
        session,
        scope=purpose + ".email",
        key_hash=pseudonymize_identifier(
            identifier.casefold(), secret=_abuse_key(config)
        ),
        limit=limit,
        window=window,
        clock=clock,
    )


def enforce_auth_limits(
    request: Request,
    session: SessaoDaRequisicao,
    config: ConfiguracaoDeAuth,
    clock: Clock,
    *,
    purpose: str,
    email: str | None = None,
    include_origin: bool = True,
) -> None:
    login = purpose == "login"
    window = timedelta(minutes=1) if login else timedelta(hours=1)
    origin_limit = (
        config.auth_login_origin_per_minute
        if login
        else config.auth_request_origin_per_hour
    )
    email_limit = (
        config.auth_login_email_per_minute
        if login
        else config.auth_request_email_per_hour
    )
    with _durable_attempt(session):
        if include_origin:
            consume_auth_limit(
                session,
                scope=purpose + ".origin",
                key_hash=pseudonymize_identifier(
                    trusted_client_origin(request, config), secret=_abuse_key(config)
                ),
                limit=origin_limit,
                window=window,
                clock=clock,
            )
        if email is not None:
            _consume_identifier_limit(
                session,
                config,
                clock,
                purpose=purpose,
                identifier=email,
                limit=email_limit,
                window=window,
            )


def enforce_account_limit(
    session: Session,
    config: ConfiguracaoDeAuth,
    clock: Clock,
    *,
    purpose: str,
    account_id: UUID,
    limit: int | None = None,
) -> None:
    """Limite por hora de uma conta já autenticada, sem contar a origem.

    Alunos na mesma rede dividem o IP, e aqui a conta já identifica quem pede.
    Sem `limit`, vale o dos pedidos por e-mail.
    """
    with _durable_attempt(session):
        _consume_identifier_limit(
            session,
            config,
            clock,
            purpose=purpose,
            identifier=str(account_id),
            limit=config.auth_request_email_per_hour if limit is None else limit,
            window=timedelta(hours=1),
        )
