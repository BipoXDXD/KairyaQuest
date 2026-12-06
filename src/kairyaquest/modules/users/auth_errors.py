"""Recusas de autenticação, traduzidas por HTTP somente na fronteira."""

from kairyaquest.core.errors import DomainError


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


class CsrfRejectedError(DomainError):
    """Origem ou prova vinculada ao contexto inválida."""


class SessionChangedError(DomainError):
    """O contexto esperado difere da sessão autenticada pelo cookie."""


class SessionNotFoundError(DomainError):
    """Sessão inexistente ou alheia indistinguíveis."""
