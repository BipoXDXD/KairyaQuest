"""Contratos HTTP de `/api/me/reminders`. Chaves em ingles: contrato externo."""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from cryptography.hazmat.primitives.asymmetric import ec
from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    model_validator,
)

from kairyaquest.modules.reminders.domain import (
    AUTH_SECRET_BYTES,
    FIRST_HOUR,
    LAST_HOUR,
    MAX_ENDPOINT_BYTES,
    P256DH_BYTES,
    BlockedBy,
    Platform,
    decode_base64url,
)
from kairyaquest.modules.reminders.push_sender import is_allowed_endpoint


def _known_service(value: str) -> str:
    if not is_allowed_endpoint(value):
        raise ValueError("endpoint nao e de um servico de push conhecido")
    return value


def _from_base64url(value: object) -> bytes:
    if not isinstance(value, str):
        raise ValueError("precisa ser texto em base64url")
    return decode_base64url(value)


def _public_key(value: bytes) -> bytes:
    """Um ponto da curva P-256 sem compressao (0x04), como a RFC 8291 pede."""
    if len(value) != P256DH_BYTES or value[0] != 4:
        raise ValueError("p256dh precisa ser um ponto P-256 sem compressao")
    ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), value)
    return value


def _auth_secret(value: bytes) -> bytes:
    if len(value) != AUTH_SECRET_BYTES:
        raise ValueError(f"auth precisa ter {AUTH_SECRET_BYTES} bytes")
    return value


# So ASCII passa por `is_allowed_endpoint`: aqui, caracteres e bytes sao iguais.
Endpoint = Annotated[
    str,
    Field(max_length=MAX_ENDPOINT_BYTES, repr=False),
    AfterValidator(_known_service),
]
PublicKey = Annotated[
    bytes,
    Field(repr=False),
    BeforeValidator(_from_base64url),
    AfterValidator(_public_key),
]
AuthSecret = Annotated[
    bytes,
    Field(repr=False),
    BeforeValidator(_from_base64url),
    AfterValidator(_auth_secret),
]


class DeviceRenew(BaseModel):
    """A inscricao atual do navegador. `endpoint` e chaves permitem enviar avisos:
    nao aparecem no `repr` nem no texto do erro."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    endpoint: Endpoint
    p256dh: PublicKey
    auth: AuthSecret


class DeviceActivate(DeviceRenew):
    platform: Platform


class RemindersUpdate(BaseModel):
    """Corpo do `PATCH`: horario, fim da oferta ou os dois."""

    model_config = ConfigDict(extra="forbid")

    reminder_hour: StrictInt | None = Field(default=None, ge=FIRST_HOUR, le=LAST_HOUR)
    offer_dismissed: StrictBool | None = None

    @model_validator(mode="after")
    def _ao_menos_um_campo(self) -> RemindersUpdate:
        if not self.model_fields_set:
            raise ValueError("ao menos um campo deve ser informado")
        if "reminder_hour" in self.model_fields_set and self.reminder_hour is None:
            raise ValueError("reminder_hour nao pode ser nulo")
        if "offer_dismissed" in self.model_fields_set and not self.offer_dismissed:
            raise ValueError("offer_dismissed so aceita true")
        return self


class DeviceRead(BaseModel):
    """Um aparelho que pode receber agora."""

    id: UUID
    platform: Platform
    created_at: datetime
    last_opened_at: datetime


class RemindersRead(BaseModel):
    """`available` e falso quando o servidor nao tem chaves de envio."""

    available: bool
    public_key: str | None
    reminder_hour: int
    blocked_by: BlockedBy | None
    show_offer: bool
    devices: list[DeviceRead]


class DeviceActivated(BaseModel):
    id: UUID


class DeviceTest(BaseModel):
    """Sem campos: o texto do teste e fixo."""

    model_config = ConfigDict(extra="forbid")
