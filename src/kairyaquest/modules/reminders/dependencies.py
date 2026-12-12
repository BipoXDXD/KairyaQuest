"""O envio de push para as rotas; os testes o trocam por `dependency_overrides`."""

from typing import Annotated

from fastapi import Depends

from kairyaquest.core.config import ConfiguracaoDePush
from kairyaquest.modules.reminders.errors import PushUnavailableError
from kairyaquest.modules.reminders.push_sender import PushSender, load_push_sender


def get_push_sender() -> PushSender | None:
    """`None` com o push desligado. Configuracao invalida impede a API de subir."""
    return load_push_sender(ConfiguracaoDePush())


OptionalSender = Annotated[PushSender | None, Depends(get_push_sender)]


def require_push_sender(sender: OptionalSender) -> PushSender:
    if sender is None:
        raise PushUnavailableError
    return sender


RequiredSender = Annotated[PushSender, Depends(require_push_sender)]
