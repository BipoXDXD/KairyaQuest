"""Pecas dos testes da operacao: configuracao ligada, remetente falso e limpeza."""

from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import Engine, delete
from sqlalchemy.orm import Session

from integration.conta_completa import SEGREDO_DE_ABUSO
from kairyaquest.core.config import ConfiguracaoDeOperacao
from kairyaquest.modules.operations.models import AlertCounter, NotificationEmail
from kairyaquest.modules.privacy.models import AccountDeletion
from kairyaquest.modules.users.auth_models import AuthRateBucket
from kairyaquest.modules.users.email_delivery import (
    DeliveryResult,
    DeliveryState,
    EmailMessage,
)

CONTATO = "avisos@example.org"
ORIGEM = "https://study.example.org"


def config_de_operacao(**troca: Any) -> ConfiguracaoDeOperacao:
    """Tudo ligado, com os limites do plano do Zoho e a reserva do design."""
    valores: dict[str, Any] = {
        "email_enabled": True,
        "email_api_key": "re_fake_harness_only",
        "email_from": "noreply@example.org",
        "email_public_base_url": ORIGEM,
        "email_daily_limit": 50,
        "email_monthly_limit": 1000,
        "email_reserved_daily": 20,
        "email_reserved_monthly": 300,
        "auth_abuse_secret": SEGREDO_DE_ABUSO,
        "contact_email": CONTATO,
        "alerts_enabled": True,
        "retention_enabled": True,
    }
    return ConfiguracaoDeOperacao(_env_file=None, **{**valores, **troca})


class Remetente:
    """Guarda as mensagens; responde os estados na ordem e repete o ultimo."""

    def __init__(
        self,
        *estados: DeliveryState,
        ao_enviar: Callable[[EmailMessage], None] = lambda _mensagem: None,
    ) -> None:
        self.mensagens: list[EmailMessage] = []
        self._estados = list(estados) or [DeliveryState.ACCEPTED]
        self._ao_enviar = ao_enviar

    def send(self, message: EmailMessage) -> DeliveryResult:
        self.mensagens.append(message)
        self._ao_enviar(message)
        estado = self._estados[0]
        if len(self._estados) > 1:
            self._estados.pop(0)
        return DeliveryResult(
            estado, uuid4() if estado is DeliveryState.ACCEPTED else None
        )


def em(instante: str) -> datetime:
    """`2026-12-01` ou `2026-12-01T12:00:00Z`, sempre em UTC."""
    lido = datetime.fromisoformat(instante)
    return lido if lido.tzinfo is not None else lido.replace(tzinfo=UTC)


def limpar_operacao(engine: Engine) -> None:
    modelos: Iterable[Any] = (AlertCounter, NotificationEmail, AccountDeletion)
    with Session(engine) as sessao:
        for modelo in modelos:
            sessao.execute(delete(modelo))
        sessao.execute(
            delete(AuthRateBucket).where(AuthRateBucket.scope.like("email_delivery.%"))
        )
        sessao.commit()
