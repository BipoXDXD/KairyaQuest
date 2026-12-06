"""Derivação de senhas e verificadores; nenhum segredo é registrado."""

import hashlib
import secrets

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from argon2.low_level import Type
from email_validator import EmailNotValidError, validate_email

_HASHER = PasswordHasher(time_cost=2, memory_cost=19456, parallelism=1, type=Type.ID)


def hash_password(password: str) -> str:
    """Mantém o valor exato; mede caracteres, não bytes UTF-8."""
    if not 15 <= len(password) <= 128:
        raise ValueError("senha deve ter entre 15 e 128 caracteres")
    return _HASHER.hash(password)


def verify_password(password: str, encoded: str) -> bool:
    try:
        return _HASHER.verify(encoded, password)
    except InvalidHashError, VerificationError:
        return False


def normalize_email(email: str) -> tuple[str, str]:
    """Chave case-insensitive e entrega normalizada, sem consulta DNS."""
    try:
        delivery = validate_email(email, check_deliverability=False).normalized
    except EmailNotValidError:
        raise ValueError("endereco de email invalido") from None
    return delivery.casefold(), delivery


def generate_token() -> str:
    return secrets.token_urlsafe(32)


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8", errors="surrogatepass")).hexdigest()
