"""O envio de push do E2E: em memoria, e ausente do pacote de producao.

Desligado ate o cenario ligar por `PUT /_e2e/push`, como uma instalacao sem chaves.
O par VAPID nasce com o processo e nunca e gravado. O envio passa pelo `PushSender`
real (cifra e assinatura); so o transporte e falso, e aceita tudo com `201`.
"""

import threading

import httpx2
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, StrictBool

from kairyaquest.core.clock import Clock
from kairyaquest.modules.reminders.domain import encode_base64url
from kairyaquest.modules.reminders.push_sender import PushSender

ROTA_DE_PUSH = "/_e2e/push"


class PushLigado(BaseModel):
    """O corpo do `PUT`."""

    model_config = ConfigDict(extra="forbid")

    enabled: StrictBool


class PushEnviado(BaseModel):
    """Quantos avisos sairam desde a partida ou o ultimo reset, e o `Topic` deles."""

    sent: int
    topics: list[str]


class PushDoE2E:
    """A trava existe porque o uvicorn serve rotas sincronas numa threadpool."""

    def __init__(self, clock: Clock) -> None:
        numero = ec.generate_private_key(ec.SECP256R1()).private_numbers().private_value
        self._sender = PushSender(
            private_key=encode_base64url(numero.to_bytes(32)),
            contact="https://example.org",
            clock=clock,
            transport=httpx2.MockTransport(self._aceitar),
        )
        self._trava = threading.Lock()
        self._ligado = False
        self._topicos: list[str] = []

    def _aceitar(self, pedido: httpx2.Request) -> httpx2.Response:
        with self._trava:
            self._topicos.append(pedido.headers["topic"])
        return httpx2.Response(201)

    def atual(self) -> PushSender | None:
        """Substitui `get_push_sender`."""
        with self._trava:
            return self._sender if self._ligado else None

    def ligar(self, ligado: bool) -> None:
        with self._trava:
            self._ligado = ligado

    def enviados(self) -> PushEnviado:
        with self._trava:
            return PushEnviado(sent=len(self._topicos), topics=list(self._topicos))

    def resetar(self) -> None:
        """Volta ao estado da partida: desligado e sem envios."""
        with self._trava:
            self._ligado = False
            self._topicos.clear()


def roteador_de_push_do_e2e(push: PushDoE2E) -> APIRouter:
    router = APIRouter()

    @router.put(ROTA_DE_PUSH)
    def ligar(dados: PushLigado) -> PushLigado:
        push.ligar(dados.enabled)
        return dados

    @router.get(ROTA_DE_PUSH)
    def enviados() -> PushEnviado:
        return push.enviados()

    return router
