"""Recusas dos lembretes; o codigo e o status HTTP pertencem ao main.py."""

from kairyaquest.core.errors import DomainError


class DeviceNotFoundError(DomainError):
    """Aparelho ausente, ja desligado ou de outra conta; a resposta e a mesma."""


class PushUnavailableError(DomainError):
    """O servidor esta sem as chaves de envio."""


class DeviceExpiredError(DomainError):
    """O servico de push disse que a inscricao acabou; o aparelho ja foi apagado."""


class PushFailedError(DomainError):
    """O aviso de teste nao saiu; o aparelho continua ligado."""
