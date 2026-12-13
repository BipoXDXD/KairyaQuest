"""Entradas de autenticação: campos extras e valores secretos não são ecoados."""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from kairyaquest.core.validation import TextoPersistivel
from kairyaquest.modules.users.auth_crypto import (
    MAX_PASSWORD_LENGTH,
    MIN_PASSWORD_LENGTH,
    normalize_email,
    validate_login_password,
    validate_new_password,
)
from kairyaquest.modules.users.schemas import MeRead as ProfileRead

LoginPassword = Annotated[
    str,
    Field(
        strict=True,
        min_length=MIN_PASSWORD_LENGTH,
        max_length=MAX_PASSWORD_LENGTH,
        repr=False,
    ),
    AfterValidator(validate_login_password),
]
NewPassword = Annotated[
    str,
    Field(
        strict=True,
        min_length=MIN_PASSWORD_LENGTH,
        max_length=MAX_PASSWORD_LENGTH,
        repr=False,
    ),
    AfterValidator(validate_new_password),
]
Token = Annotated[str, Field(strict=True, min_length=1, max_length=128, repr=False)]


class AuthInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class EmailRequest(AuthInput):
    email: str = Field(strict=True, max_length=320, repr=False)

    @field_validator("email")
    @classmethod
    def email_valido(cls, value: str) -> str:
        return normalize_email(value)[1]


class RegisterAccount(EmailRequest):
    password: NewPassword
    display_name: TextoPersistivel = Field(strict=True, min_length=1, max_length=120)
    turnstile_token: str | None = Field(
        default=None, strict=True, min_length=1, max_length=2048, repr=False
    )

    @field_validator("display_name")
    @classmethod
    def nome_nao_vazio(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("nome nao pode ficar vazio")
        return value


class LoginAccount(EmailRequest):
    password: LoginPassword


class ConfirmEmail(AuthInput):
    token: Token


class ResetPassword(ConfirmEmail):
    password: NewPassword


class ChangePassword(AuthInput):
    current_password: LoginPassword
    new_password: NewPassword

    @model_validator(mode="after")
    def _nova_senha_diferente(self) -> ChangePassword:
        if self.new_password == self.current_password:
            raise ValueError("a nova senha precisa ser diferente da atual")
        return self


class EmptyAuthRequest(AuthInput):
    """Mutações sem parâmetros ainda exigem objeto JSON sem campos extras."""


class PendingLogout(AuthInput):
    session_id: UUID
    revocation_token: Token


class MeRead(ProfileRead):
    account_id: UUID
    session_id: UUID
    email: str
    email_verified: bool
    offline_until: datetime


class PendingRevocationRead(BaseModel):
    session_id: UUID
    revocation_token: str = Field(repr=False)
    expires_at: datetime


class LoginRead(BaseModel):
    account: MeRead
    csrf_token: str = Field(repr=False)
    pending_revocation: PendingRevocationRead


class CsrfRead(BaseModel):
    csrf_token: str = Field(repr=False)


class AuthStatusRead(BaseModel):
    status: str


class PasswordChangeRead(BaseModel):
    status: str
    revoked_sessions: int
    csrf_token: str = Field(repr=False)


class SessionRead(BaseModel):
    session_id: UUID
    created_at: datetime
    last_seen_at: datetime
    idle_expires_at: datetime
    expires_at: datetime
    current: bool


class SessionsRead(BaseModel):
    sessions: list[SessionRead]


class AuthProvidersRead(BaseModel):
    google: bool
    turnstile_site_key: str | None = None
