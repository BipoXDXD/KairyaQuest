"""Segredos exatos, Argon2id e normalização sem regras de provedor."""

import pytest

from kairyaquest.modules.users import auth_abuse as abuse
from kairyaquest.modules.users import auth_crypto as crypto
from kairyaquest.modules.users import auth_schemas as schemas


def test_senha_nao_sofre_trim() -> None:
    senha = "SenhaForte!1"
    encoded = crypto.hash_password(senha)
    assert encoded != senha
    assert encoded.startswith("$argon2id$v=19$m=19456,t=2,p=1$")
    assert crypto.verify_password(senha, encoded)
    assert not crypto.verify_password(senha + " ", encoded)
    assert not crypto.verify_password(senha, "hash-invalido")
    assert not crypto.verify_password(senha, None)


@pytest.mark.parametrize("tamanho", [8, 128])
def test_aceita_limites_da_senha(tamanho: int) -> None:
    senha = "Aa1!" + "a" * (tamanho - 4)
    assert crypto.verify_password(senha, crypto.hash_password(senha))


@pytest.mark.parametrize("tamanho", [0, 7, 129])
def test_recusa_senha_fora_dos_limites(tamanho: int) -> None:
    senha = "A1!" + "a" * max(0, tamanho - 3) if tamanho >= 3 else "a" * tamanho
    with pytest.raises(ValueError, match="senha"):
        crypto.hash_password(senha)


@pytest.mark.parametrize(
    "senha",
    [
        "semmaiuscula1!",
        "SEMNUMERO!abc",
        "SemEspecial123",
        "SenhaForte!1 ",
        "SenhaForte!1😀",
        "SenhaForte!1é",
        "SenhaForte!1\x00",
        "SenhaForte!1\n",
    ],
)
def test_recusa_senha_fora_da_politica_e_caracteres_invalidos(senha: str) -> None:
    with pytest.raises(ValueError, match="senha"):
        crypto.hash_password(senha)


@pytest.mark.parametrize("senha", ["legadoascii", "Legado!1", "A" * 128])
def test_validate_login_password_aceita_ascii_sem_espacos(senha: str) -> None:
    assert crypto.validate_login_password(senha) == senha


@pytest.mark.parametrize(
    "senha",
    ["curta7", "A" * 129, "com espaco1!", "emoji😀1!A", "acentuação1!A", "nul\x001!Aa"],
)
def test_validate_login_password_recusa_invalida(senha: str) -> None:
    with pytest.raises(ValueError, match="senha"):
        crypto.validate_login_password(senha)


def test_normaliza_sem_remover_pontos_ou_sufixo() -> None:
    assert crypto.normalize_email("Ana.Silva+Estudo@EXAMPLE.ORG") == (
        "ana.silva+estudo@example.org",
        "Ana.Silva+Estudo@example.org",
    )
    assert crypto.normalize_email("A@xn--bcher-kva.de")[0] == "a@bücher.de"


def test_token_aleatorio_tem_digest_unidirecional() -> None:
    a, b = crypto.generate_token(), crypto.generate_token()
    assert a != b
    assert len(a) >= 43
    assert len(crypto.token_digest(a)) == 64
    assert crypto.token_digest(a) != a
    assert crypto.token_digest(a) != crypto.token_digest(b)


@pytest.mark.parametrize(
    "email",
    [
        "",
        "sem-arroba",
        "a@localhost",
        "ana silva@example.org",
        "ana😀@example.org",
        "aná@example.org",
        "ana\x00@example.org",
    ],
)
def test_recusa_email_invalido_sem_expor_entrada(email: str) -> None:
    with pytest.raises(ValueError, match="endereco de email invalido"):
        crypto.normalize_email(email)


def test_schema_preserva_senha_e_recusa_extra() -> None:
    senha = "SenhaForte!1"
    body = schemas.RegisterAccount(
        email="A@EXAMPLE.ORG", password=senha, display_name="Ana"
    )
    assert body.password == senha
    assert senha not in repr(body)
    assert "A@EXAMPLE.ORG" not in repr(body)
    with pytest.raises(ValueError):
        schemas.RegisterAccount.model_validate(
            {
                "email": "a@example.org",
                "password": senha,
                "display_name": "Ana",
                "role": "admin",
            }
        )
    with pytest.raises(ValueError):
        schemas.RegisterAccount(
            email="a@example.org", password=senha, display_name="   "
        )


def test_pseudonimo_nao_expoe_identificador_e_exige_chave() -> None:
    hashed = abuse.pseudonymize_identifier("pessoa@example.org", secret=b"x" * 32)
    assert len(hashed) == 64
    assert hashed != abuse.pseudonymize_identifier(
        "outra@example.org", secret=b"x" * 32
    )
    assert hashed != abuse.pseudonymize_identifier(
        "pessoa@example.org", secret=b"y" * 32
    )
    with pytest.raises(ValueError):
        abuse.pseudonymize_identifier("pessoa@example.org", secret=b"")


@pytest.mark.parametrize(
    "name,body",
    [
        (
            "LoginAccount",
            {"email": "a@example.org", "password": "SenhaForte!1"},
        ),
        ("EmailRequest", {"email": "A@EXAMPLE.ORG"}),
        ("ConfirmEmail", {"token": "token-sintetico"}),
        (
            "ResetPassword",
            {"token": "token-sintetico", "password": "SenhaForte!1"},
        ),
        ("EmptyAuthRequest", {}),
        (
            "PendingLogout",
            {
                "session_id": "0d250672-d258-42f5-b551-46c69c6c8d60",
                "revocation_token": "token-sintetico",
            },
        ),
    ],
)
def test_schemas_http_rejeitam_campos_extras(name: str, body: dict[str, str]) -> None:
    model = getattr(schemas, name)
    request = model.model_validate(body)
    assert "token-sintetico" not in repr(request)
    assert "SenhaForte!1" not in repr(request)
    with pytest.raises(ValueError):
        model.model_validate({**body, "extra": "invalido"})


def test_email_valido_nao_dispara_dns(monkeypatch: pytest.MonkeyPatch) -> None:
    import dns.resolver

    def dns_proibido(*args: object, **kwargs: object) -> None:
        raise AssertionError("validacao nao pode consultar DNS")

    monkeypatch.setattr(dns.resolver.Resolver, "resolve", dns_proibido)
    assert crypto.normalize_email("pessoa@example.org") == (
        "pessoa@example.org",
        "pessoa@example.org",
    )


def test_nome_persistido_recusa_nul() -> None:
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="NUL"):
        schemas.RegisterAccount(
            email="a@example.org",
            password="SenhaForte!1",
            display_name="Ana\x00Silva",
        )


def test_senha_e_email_recusam_nul_e_espacos_no_schema() -> None:
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        schemas.RegisterAccount(
            email="a@example.org", password="Senha\x00Forte!1", display_name="Ana"
        )
    with pytest.raises(ValidationError):
        schemas.LoginAccount(email="a@example.org", password="Senha\x00Forte!1")
    with pytest.raises(ValidationError):
        schemas.LoginAccount(email="ana silva@example.org", password="SenhaForte!1")
    assert schemas.AuthProvidersRead(google=True).google is True
