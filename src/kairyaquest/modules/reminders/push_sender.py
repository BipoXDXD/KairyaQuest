"""Envio de um aviso por Web Push (RFC 8030), cifrado para o aparelho (RFC 8291)
e assinado pelo servidor (RFC 8292).

O endereco vem do navegador do aluno: so sai pedido para os servicos de push
conhecidos. Nada aqui escreve em log; quem chama recebe desfecho e status.
"""

import re
from dataclasses import dataclass, field
from datetime import timedelta
from enum import StrEnum
from uuid import UUID

import http_ece
import httpx2
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from py_vapid import Vapid02, VapidException

from kairyaquest.core.clock import Clock, system_now
from kairyaquest.core.config import ConfiguracaoDePush
from kairyaquest.modules.reminders.domain import decode_base64url, encode_base64url

# Por fase (conexao, TLS, cada escrita, espera da resposta), e nao do envio todo.
TIMEOUT_SECONDS = 10.0
# A RFC 8292 recusa assinatura que valha mais de 24 horas.
SIGNATURE_LIFETIME = timedelta(hours=12)

# Chrome e Edge antigo (Google), Safari (Apple), Firefox (Mozilla) e Edge (Microsoft).
# Nome fora das regras do DNS passaria aqui e falharia so na conexao. Punycode fica
# de fora: nenhum destes servicos o usa.
_LABEL = r"(?!-|xn--)[a-z0-9-]{1,63}(?<!-)"
_ALLOWED_HOSTS = re.compile(
    r"fcm\.googleapis\.com"
    r"|updates\.push\.services\.mozilla\.com"
    rf"|(?:{_LABEL}\.)+(?:push\.apple\.com|notify\.windows\.com)"
)
_MAX_HOST_LENGTH = 253
# ASCII visivel, sem a barra invertida: e nela que os leitores de URL discordam
# sobre onde termina o host.
_PLAIN_URL = re.compile(r"[!-\[\]-~]+")


class PushConfigurationError(Exception):
    """Push ligado com configuracao ausente ou invalida. Nunca traz o valor."""


def is_allowed_endpoint(url: str) -> bool:
    """Se `url` e https, na porta padrao, de um servico de push conhecido.

    Le com o mesmo `httpx2.URL` que faz o pedido: outro leitor poderia aprovar um
    host e o pedido sair para outro.
    """
    if _PLAIN_URL.fullmatch(url) is None:
        return False
    try:
        parsed = httpx2.URL(url)
    except httpx2.InvalidURL:
        return False
    # `raw_host` e o que vai para o DNS; `host` tentaria decodificar o punycode.
    host = parsed.raw_host.decode("ascii")
    return (
        parsed.scheme == "https"
        and parsed.port is None
        and not parsed.userinfo
        and len(host) <= _MAX_HOST_LENGTH
        and _ALLOWED_HOSTS.fullmatch(host) is not None
    )


@dataclass(frozen=True)
class PushTarget:
    """Um aparelho no instante da leitura, sem depender da sessao do banco."""

    id: UUID
    endpoint: str = field(repr=False)
    p256dh: bytes = field(repr=False)
    auth_secret: bytes = field(repr=False)


class PushOutcome(StrEnum):
    DELIVERED = "delivered"
    GONE = "gone"  # a inscricao nao existe mais: apagar o aparelho
    RETRY = "retry"
    REJECTED = "rejected"


@dataclass(frozen=True)
class PushResult:
    """`status` e nulo quando nao houve resposta. `retry_after`, em segundos, e o
    que o servico pediu para esperar."""

    outcome: PushOutcome
    status: int | None
    retry_after: int | None = None


def _outcome_of(status: int) -> PushOutcome:
    if 200 <= status < 300:
        return PushOutcome.DELIVERED
    if status in (404, 410):
        return PushOutcome.GONE
    if status == 429 or status >= 500:
        return PushOutcome.RETRY
    return PushOutcome.REJECTED


def _retry_after(response: httpx2.Response) -> int | None:
    value = response.headers.get("retry-after", "")
    return int(value) if re.fullmatch(r"[0-9]{1,9}", value) else None


def default_transport() -> httpx2.BaseTransport:
    return httpx2.HTTPTransport(retries=0, trust_env=False)


class PushSender:
    """Um POST por chamada, sem redirecionamento, proxy de ambiente ou repeticao."""

    def __init__(
        self,
        *,
        private_key: str,
        contact: str,
        clock: Clock,
        transport: httpx2.BaseTransport | None = None,
    ) -> None:
        self._vapid = Vapid02(_load_private_key(private_key))
        # O `py-vapid` aceita so `https://host`, sem a barra final.
        self._contact = contact.rstrip("/")
        self._clock = clock
        self._transport = transport
        self.public_key: str = encode_base64url(
            self._vapid.public_key.public_bytes(
                Encoding.X962, PublicFormat.UncompressedPoint
            )
        )
        try:
            # Sem esta prova, um contato recusado so apareceria no primeiro envio.
            self._authorization("https://example.org")
        except VapidException:
            raise PushConfigurationError(
                "KAIRYAQUEST_PUSH_CONTACT_URL deve ser https://host, sem porta nem "
                "caminho"
            ) from None

    def send(
        self, target: PushTarget, payload: bytes, *, ttl: int, topic: str
    ) -> PushResult:
        if not is_allowed_endpoint(target.endpoint):
            return PushResult(PushOutcome.REJECTED, None)
        try:
            # Par novo a cada mensagem, como a RFC 8291 exige.
            body = http_ece.encrypt(
                payload,
                private_key=ec.generate_private_key(ec.SECP256R1()),
                dh=target.p256dh,
                auth_secret=target.auth_secret,
            )
        except ValueError:
            # A chave do aparelho nao e um ponto da curva P-256.
            return PushResult(PushOutcome.REJECTED, None)
        url = httpx2.URL(target.endpoint)
        try:
            # `stream`: o corpo da resposta nunca e lido. Um servico que aceitasse o
            # aviso e travasse no corpo pareceria uma falha, e o aviso sairia de novo.
            with (
                httpx2.Client(
                    transport=self._transport or default_transport(),
                    timeout=TIMEOUT_SECONDS,
                    trust_env=False,
                    follow_redirects=False,
                ) as client,
                client.stream(
                    "POST",
                    url,
                    headers={
                        "Authorization": self._authorization(f"https://{url.host}"),
                        "Content-Encoding": "aes128gcm",
                        "Content-Type": "application/octet-stream",
                        "TTL": str(ttl),
                        "Topic": topic,
                    },
                    content=body,
                ) as response,
            ):
                return PushResult(
                    _outcome_of(response.status_code),
                    response.status_code,
                    _retry_after(response),
                )
        except httpx2.HTTPError:
            return PushResult(PushOutcome.RETRY, None)
        except httpx2.InvalidURL, UnicodeError:
            # Um endereco que o cliente HTTP nao consegue usar: repetir nao muda.
            return PushResult(PushOutcome.REJECTED, None)

    def _authorization(self, audience: str) -> str:
        expires_at = self._clock() + SIGNATURE_LIFETIME
        headers: dict[str, str] = self._vapid.sign(
            {
                "aud": audience,
                "exp": int(expires_at.timestamp()),
                "sub": self._contact,
            }
        )
        return headers["Authorization"]


def _load_private_key(value: str) -> ec.EllipticCurvePrivateKey:
    try:
        raw = decode_base64url(value)
        if len(raw) != 32:
            raise ValueError
        return ec.derive_private_key(int.from_bytes(raw), ec.SECP256R1())
    except ValueError:
        raise PushConfigurationError(
            "KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY deve ser uma chave P-256 de 32 bytes "
            "em base64url, sem '='"
        ) from None


def load_push_sender(
    config: ConfiguracaoDePush, *, clock: Clock = system_now
) -> PushSender | None:
    """O envio pronto, ou `None` com o push desligado."""
    if not config.push_enabled:
        return None
    if config.push_vapid_private_key is None:
        raise PushConfigurationError("KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY ausente")
    if config.push_contact_url is None:
        raise PushConfigurationError("KAIRYAQUEST_PUSH_CONTACT_URL ausente")
    return PushSender(
        private_key=config.push_vapid_private_key.get_secret_value(),
        contact=str(config.push_contact_url),
        clock=clock,
    )
