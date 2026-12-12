"""Recusas da opiniao; o codigo e o status HTTP pertencem ao main.py."""

from kairyaquest.core.errors import DomainError


class FeedbackOperationReusedError(DomainError):
    """O mesmo `operation_id` ja gravou uma opiniao com outro conteudo."""

    def __init__(self) -> None:
        super().__init__("esta operacao ja gravou outra opiniao")
