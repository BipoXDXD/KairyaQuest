"""Derivação de senhas, políticas ASCII e verificadores; nenhum segredo é registrado."""

import hashlib
import secrets

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from argon2.low_level import Type
from email_validator import EmailNotValidError, validate_email

_HASHER = PasswordHasher(time_cost=2, memory_cost=19456, parallelism=1, type=Type.ID)

MIN_PASSWORD_LENGTH = 8
MAX_PASSWORD_LENGTH = 128


def is_ascii_printable_no_space(value: str) -> bool:
    """Aceita apenas ASCII visível (0x21..0x7E), bloqueando emojis e espaços."""
    return bool(value) and all(0x21 <= ord(ch) <= 0x7E for ch in value)


def validate_login_password(password: str) -> str:
    """Valida senha existente: 8..128 caracteres ASCII sem emojis ou espaços."""
    if not MIN_PASSWORD_LENGTH <= len(password) <= MAX_PASSWORD_LENGTH:
        raise ValueError("senha deve ter entre 8 e 128 caracteres")
    if not is_ascii_printable_no_space(password):
        raise ValueError(
            "senha deve conter apenas caracteres ASCII padrao sem espacos ou emojis"
        )
    return password


def validate_new_password(password: str) -> str:
    """Valida criação de senha: 8..128 ASCII, maiúscula, número e especial."""
    validate_login_password(password)
    if not any("A" <= ch <= "Z" for ch in password):
        raise ValueError("senha deve conter ao menos uma letra maiuscula")
    if not any("0" <= ch <= "9" for ch in password):
        raise ValueError("senha deve conter ao menos um numero")
    if not any(not ch.isalnum() for ch in password):
        raise ValueError("senha deve conter ao menos um caractere especial")
    return password


def hash_password(password: str) -> str:
    """Aplica política forte de criação e deriva o hash Argon2id."""
    validate_new_password(password)
    return _HASHER.hash(password)


def verify_password(password: str, encoded: str | None) -> bool:
    if encoded is None:
        return False
    try:
        return _HASHER.verify(encoded, password)
    except InvalidHashError, VerificationError:
        return False


def normalize_email(email: str) -> tuple[str, str]:
    """Valida ASCII estrito e devolve chaves case-insensitive e de entrega."""
    if not is_ascii_printable_no_space(email):
        raise ValueError("endereco de email invalido")
    try:
        delivery = validate_email(
            email, check_deliverability=False, allow_smtputf8=False
        ).normalized
    except EmailNotValidError:
        raise ValueError("endereco de email invalido") from None
    return delivery.casefold(), delivery


def generate_token() -> str:
    return secrets.token_urlsafe(32)


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8", errors="surrogatepass")).hexdigest()
