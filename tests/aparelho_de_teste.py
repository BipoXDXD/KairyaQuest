"""Um navegador inscrito e um servico de push de mentira, com chaves de verdade."""

import os
from base64 import urlsafe_b64encode
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import NoReturn
from uuid import UUID, uuid4

import http_ece
import httpx2
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from kairyaquest.core.clock import Clock
from kairyaquest.modules.reminders.domain import encode_base64url
from kairyaquest.modules.reminders.push_sender import PushSender, PushTarget

# So desta suite: 32 bytes fixos, nenhuma instalacao a usa.
CHAVE_VAPID = urlsafe_b64encode(b"\x07" * 32).decode().rstrip("=")
ENDERECO = "https://fcm.googleapis.com/fcm/send/CANARIO-ENDERECO"


@dataclass(frozen=True)
class AparelhoDeTeste:
    endpoint: str = ENDERECO
    id: UUID = field(default_factory=uuid4)
    privada: ec.EllipticCurvePrivateKey = field(
        default_factory=lambda: ec.generate_private_key(ec.SECP256R1())
    )
    auth: bytes = field(default_factory=lambda: os.urandom(16))

    @property
    def p256dh(self) -> bytes:
        return self.privada.public_key().public_bytes(
            Encoding.X962, PublicFormat.UncompressedPoint
        )

    @property
    def alvo(self) -> PushTarget:
        return PushTarget(self.id, self.endpoint, self.p256dh, self.auth)

    @property
    def corpo(self) -> dict[str, str]:
        """O que o front envia ao ativar ou renovar, menos a plataforma."""
        return {
            "endpoint": self.endpoint,
            "p256dh": encode_base64url(self.p256dh),
            "auth": encode_base64url(self.auth),
        }

    def abrir(self, corpo: bytes) -> bytes:
        """O que o navegador faz ao receber: so ele tem a chave privada."""
        mensagem: bytes = http_ece.decrypt(
            corpo, private_key=self.privada, auth_secret=self.auth
        )
        return mensagem


Resposta = Callable[[httpx2.Request], httpx2.Response]


class ServicoDePushFalso:
    """Transporte em memoria: aceita tudo (201), salvo o que o teste programar."""

    def __init__(self) -> None:
        self.pedidos: list[httpx2.Request] = []
        self._roteiro: deque[Resposta] = deque()

    def responde(
        self,
        status: int,
        *,
        depois: Callable[[], object] = lambda: None,
        retry_after: int | None = None,
    ) -> None:
        """Programa a proxima resposta; `depois` roda com o pedido ja recebido."""

        def responder(_pedido: httpx2.Request) -> httpx2.Response:
            depois()
            cabecalhos = (
                {} if retry_after is None else {"retry-after": str(retry_after)}
            )
            return httpx2.Response(status, headers=cabecalhos)

        self._roteiro.append(responder)

    def quebra(self, erro: Exception) -> None:
        """A proxima chamada levanta `erro`."""

        def levantar(_pedido: httpx2.Request) -> NoReturn:
            raise erro

        self._roteiro.append(levantar)

    def sender(self, clock: Clock) -> PushSender:
        return PushSender(
            private_key=CHAVE_VAPID,
            contact="https://study.example.org",
            clock=clock,
            transport=httpx2.MockTransport(self._atender),
        )

    def _atender(self, pedido: httpx2.Request) -> httpx2.Response:
        self.pedidos.append(pedido)
        if self._roteiro:
            return self._roteiro.popleft()(pedido)
        return httpx2.Response(201)
