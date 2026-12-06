"""Contexto de requisicao e ponto de entrada para correlacao de logs."""

import re
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar, Token
from uuid import uuid4

_REQUEST_ID: ContextVar[str | None] = ContextVar("kairyaquest_request_id", default=None)
_ENTRY_POINT: ContextVar[str | None] = ContextVar(
    "kairyaquest_entry_point", default=None
)
_VALID_REQUEST_ID = re.compile(r"\A[A-Za-z0-9._-]{1,64}\Z")


def sanitize_request_id(value: str | None) -> str:
    """Aceita identificador em `^[A-Za-z0-9._-]{1,64}$` ou gera UUID4 hex."""
    if value is not None and _VALID_REQUEST_ID.match(value):
        return value
    return uuid4().hex


def get_request_id() -> str | None:
    """Retorna o `request_id` do contexto atual, se definido."""
    return _REQUEST_ID.get()


def get_entry_point() -> str | None:
    """Retorna o `entry_point` do contexto atual, se definido."""
    return _ENTRY_POINT.get()


@contextmanager
def bind_request_context(
    *,
    request_id: str | None = None,
    entry_point: str | None = None,
) -> Iterator[None]:
    """Define `request_id` e/ou `entry_point` no contexto atual e restaura ao sair."""
    request_token: Token[str | None] | None = None
    entry_token: Token[str | None] | None = None
    if request_id is not None:
        request_token = _REQUEST_ID.set(request_id)
    if entry_point is not None:
        entry_token = _ENTRY_POINT.set(entry_point)
    try:
        yield
    finally:
        if entry_token is not None:
            _ENTRY_POINT.reset(entry_token)
        if request_token is not None:
            _REQUEST_ID.reset(request_token)
