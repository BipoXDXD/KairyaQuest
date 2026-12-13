"""Recusas de autenticação, traduzidas por HTTP somente na fronteira."""

from typing import Literal

from kairyaquest.core.errors import DomainError

GoogleOAuthReason = Literal["failed", "cancelled", "unavailable"]


class InvalidAuthTokenError(DomainError):
    """Segredo inválido, expirado, consumido ou de finalidade/geração errada."""


class AuthenticationRateLimitError(DomainError):
    def __init__(self, retry_after_seconds: int) -> None:
        super().__init__("limite de tentativas de autenticacao excedido")
        self.retry_after_seconds = retry_after_seconds


class AuthenticationRequiredError(DomainError):
    """Sessão/credencial ausente ou inelegível, sem informação da conta."""


class AuthUnavailableError(DomainError):
    """Autenticação fechada por configuração ausente."""


class EmailUnavailableError(DomainError):
    """Envio de e-mail não configurado: o link pedido nunca chegaria."""


class CsrfRejectedError(DomainError):
    """Origem ou prova vinculada ao contexto inválida."""


class SessionChangedError(DomainError):
    """O contexto esperado difere da sessão autenticada pelo cookie."""


class SessionNotFoundError(DomainError):
    """Sessão inexistente ou alheia indistinguíveis."""


class GoogleOAuthError(DomainError):
    """Falha no fluxo OAuth Google traduzida para redirecionamento seguro."""

    def __init__(self, reason: GoogleOAuthReason = "failed") -> None:
        super().__init__("falha na autenticacao com Google")
        self.reason: GoogleOAuthReason = reason


class PasswordNotConfiguredError(DomainError):
    """Conta criada sem senha local (ex.: Google OAuth)."""


class TurnstileVerificationError(DomainError):
    """Verificação anti-robô ausente, recusada ou indisponível (fail-closed)."""
