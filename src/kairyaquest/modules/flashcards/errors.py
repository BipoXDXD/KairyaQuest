"""Recusas de flashcards; os codigos/status HTTP pertencem ao main.py."""

from kairyaquest.core.errors import DomainError


class FlashcardNaoEncontradoError(DomainError):
    """Baralho/cartao ausente ou de outra conta; a resposta publica e igual."""


class FlashcardOperacaoReutilizadaError(DomainError):
    """A mesma conta reutilizou a operacao com tipo, alvo ou corpo diferente."""


class FlashcardConteudoAlteradoError(DomainError):
    """A versao esperada de conteudo nao corresponde mais ao cartao."""


class FlashcardSugestaoIndisponivelError(DomainError):
    """A geracao falhou/ficou desconhecida; repetir nao dispara outra chamada."""
