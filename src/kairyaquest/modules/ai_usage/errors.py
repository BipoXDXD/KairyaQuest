"""Erros da guarda; a integração HTTP fica no chamador."""

from kairyaquest.core.errors import DomainError


class AIUnavailableError(DomainError):
    """Falta configuração segura para admitir uma tentativa nova."""

    code = "ai_unavailable"

    def __init__(self) -> None:
        super().__init__("orcamento seguro de IA nao configurado")


class AILimitExceededError(DomainError):
    """O chamador traduz em 429 e Retry-After, sem prometer desbloqueio."""

    code = "ai_limit_exceeded"

    def __init__(self, *, limit: str, retry_after: int) -> None:
        super().__init__("limite do orcamento de IA atingido")
        self.limit = limit
        self.retry_after = retry_after


class AIRequestTooLargeError(DomainError):
    """O pedido passa do minuto inteiro: esperar nao resolve, so um texto menor."""

    code = "ai_request_too_large"

    def __init__(self) -> None:
        super().__init__("pedido de IA maior que o limite por minuto")


class AIReservationConflictError(DomainError):
    code = "ai_operation_reused"

    def __init__(self) -> None:
        super().__init__("operacao de IA reutilizada com conteudo diferente")


class AIReservationStateError(DomainError):
    code = "ai_reservation_state_conflict"

    def __init__(self) -> None:
        super().__init__("reserva de IA nao permite esta transicao")


class AIReservationNotFoundError(DomainError):
    code = "ai_reservation_not_found"

    def __init__(self) -> None:
        super().__init__("reserva de IA nao encontrada")
