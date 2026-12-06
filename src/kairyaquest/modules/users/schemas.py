"""Contratos HTTP de `/api/me`. Chaves em ingles: contrato externo (README s3)."""

import unicodedata

from pydantic import BaseModel, ConfigDict, field_validator, model_validator

from kairyaquest.core.idioma import Idioma
from kairyaquest.core.validation import TextoPersistivel

TAMANHO_MINIMO_DO_NOME = 1
TAMANHO_MAXIMO_DO_NOME = 80


class MeRead(BaseModel):
    """O que o front precisa do usuario. `locale` e `null` enquanto ele nunca
    escolheu: e o sinal para o front detectar pelo navegador."""

    display_name: str
    locale: Idioma | None


class MeUpdate(BaseModel):
    """Corpo do `PATCH /api/me`. Aceita `locale` e/ou `display_name`.

    Campo extra e recusado (400, ver `RotaQueRecusaCampoExtra`), para `id` ou
    `role` nunca passarem calados; payload vazio ou `null` explicito e 422.
    """

    model_config = ConfigDict(extra="forbid")

    locale: Idioma | None = None
    display_name: TextoPersistivel | None = None

    @field_validator("locale", mode="before")
    @classmethod
    def _locale_nao_nulo(cls, value: object) -> object:
        if value is None:
            raise ValueError("locale nao pode ser nulo")
        return value

    @field_validator("display_name", mode="before")
    @classmethod
    def _display_name_valido(cls, value: object) -> str:
        if not isinstance(value, str):
            raise ValueError("display_name precisa ser texto")
        if any(unicodedata.category(ch) == "Cc" for ch in value):
            raise ValueError("display_name nao pode conter caracteres de controle")
        trimmed = value.strip()
        if not (TAMANHO_MINIMO_DO_NOME <= len(trimmed) <= TAMANHO_MAXIMO_DO_NOME):
            raise ValueError("display_name deve ter entre 1 e 80 caracteres")
        return trimmed

    @model_validator(mode="after")
    def _ao_menos_um_campo(self) -> MeUpdate:
        if self.locale is None and self.display_name is None:
            raise ValueError("ao menos um campo deve ser informado")
        return self
