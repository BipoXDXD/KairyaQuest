"""Contratos do pedido e da confirmacao da exclusao de conta."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel

from kairyaquest.modules.users.auth_schemas import AuthInput, Token


class AccountDeletionRequest(AuthInput):
    """Sem campos: o link so vai para o e-mail da propria conta."""


class AccountDeletionRequested(BaseModel):
    status: Literal["accepted"] = "accepted"


class AccountDeletionConfirm(AuthInput):
    token: Token


class AccountDeleted(BaseModel):
    """`account_id` diz ao navegador de qual conta limpar os dados locais."""

    status: Literal["deleted"] = "deleted"
    account_id: UUID
