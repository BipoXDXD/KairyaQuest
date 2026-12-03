"""Testes do `scripts/e2e-env.sh`, o script que aponta a API do E2E para o
banco de teste.

Por que estes testes existem: o script carrega uma GUARDA -- recusa subir a
API se o banco configurado nao tiver nome terminando em `_test` --, e nesta
base toda guarda precisa de um teste que a faca dizer nao. Sem ele, a guarda
poderia estar quebrada (uma comparacao invertida, um `case` que nunca casa) e
o unico sintoma seria o E2E escrevendo missoes no banco de DESENVOLVIMENTO,
em silencio, que e exatamente o que ela existe para impedir.

Sao testes de processo, nao de banco: nenhum dos dois abre conexao, e por isso
nenhum deles pede a fixture `banco_migrado`. Moram em `integration/` porque
executam o script de verdade, com o ambiente de verdade -- e nao um dublê
dele.
"""

import os
import subprocess
from pathlib import Path

import pytest
from sqlalchemy import make_url

from kairyaquest.core.configuracao_de_teste import ConfiguracaoDeTeste

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "e2e-env.sh"

# Um banco SEM o sufixo `_test`: o de desenvolvimento, que e justamente o erro
# de configuracao que a guarda precisa recusar.
URL_DE_DESENVOLVIMENTO = (
    "postgresql+psycopg://kairyaquest:x@127.0.0.1:55432/kairyaquest"
)


def _rodar(
    comando: list[str], extra_env: dict[str, str]
) -> subprocess.CompletedProcess[str]:
    """Executa o script com o ambiente atual mais `extra_env`."""
    return subprocess.run(
        [str(SCRIPT), *comando],
        capture_output=True,
        text=True,
        check=False,
        env=os.environ | extra_env,
    )


def test_recusa_banco_sem_sufixo_de_teste() -> None:
    """A guarda diz NAO, e o comando recebido nem chega a rodar."""
    resultado = _rodar(
        ["sh", "-c", "echo A GUARDA DEIXOU PASSAR"],
        {"KAIRYAQUEST_TEST_DATABASE_URL": URL_DE_DESENVOLVIMENTO},
    )

    assert resultado.returncode != 0
    assert "recusando subir a API do E2E" in resultado.stderr
    # O que mais importa: o comando NAO foi executado. Uma guarda que reprova
    # depois de deixar o processo subir nao e guarda, e autopsia.
    assert "A GUARDA DEIXOU PASSAR" not in resultado.stdout


def test_recusa_parametro_de_alvo_antes_de_subir_api() -> None:
    url = make_url(URL_DE_DESENVOLVIMENTO).set(
        database="fixture_test", query={"service": "fixture"}
    )
    resultado = _rodar(
        ["echo", "A API SUBIU"],
        {"KAIRYAQUEST_TEST_DATABASE_URL": url.render_as_string(hide_password=False)},
    )

    assert resultado.returncode != 0
    assert "parâmetros de conexão não permitidos" in resultado.stderr
    assert "A API SUBIU" not in resultado.stdout


def test_aponta_kairyaquest_database_url_para_o_banco_de_teste() -> None:
    """A guarda diz SIM: o processo filho recebe a URL do banco de TESTE.

    A comparacao e com `ConfiguracaoDeTeste().test_database_url` -- a mesma fonte que o
    script consulta --, e nao com uma URL escrita aqui: o teste confere que a
    variavel do FILHO passou a ser a de teste, nao qual banco esta configurado
    nesta maquina.
    """
    resultado = _rodar(
        ["printenv", "KAIRYAQUEST_DATABASE_URL"],
        {"KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL},
    )

    assert resultado.returncode == 0, resultado.stderr
    assert resultado.stdout.strip() == ConfiguracaoDeTeste().test_database_url


FALSO_LOCAL = "http://127.0.0.1:8150"


@pytest.mark.parametrize(
    "url",
    [
        "",
        "https://api.groq.com",
        "https://api.groq.com.",
        "http://127.0.0.1.nip.io:8150",
        # O host de uma URL com credencial e o que vem DEPOIS do `@`.
        "http://127.0.0.1@api.groq.com",
        "http://192.168.0.10:8150",
    ],
)
def test_recusa_provedor_fora_do_loopback(url: str) -> None:
    """A guarda diz NAO, e a API do E2E nem sobe.

    E uma lista de PERMISSAO (loopback), e nao a recusa de um nome. Mesmo com
    uma chave real posta no ambiente ou no `.env` por engano (ou exportada pelo
    `pre-push`), a API do E2E nao pode falar com nenhum endereco fora da
    maquina local.
    """
    resultado = _rodar(
        ["sh", "-c", "echo A GUARDA DEIXOU PASSAR"],
        {"KAIRYAQUEST_E2E_GROQ_URL": url},
    )

    assert resultado.returncode != 0
    assert "recusando subir a API do E2E" in resultado.stderr
    assert "loopback" in resultado.stderr
    assert "A GUARDA DEIXOU PASSAR" not in resultado.stdout


def test_sem_o_endereco_do_falso_e_recusado() -> None:
    """Sem `KAIRYAQUEST_E2E_GROQ_URL` no ambiente, a guarda recusa subir a API."""
    ambiente = {k: v for k, v in os.environ.items() if k != "KAIRYAQUEST_E2E_GROQ_URL"}
    resultado = subprocess.run(
        [str(SCRIPT), "sh", "-c", "echo A GUARDA DEIXOU PASSAR"],
        capture_output=True,
        text=True,
        check=False,
        env=ambiente,
    )
    assert resultado.returncode != 0
    assert "loopback" in resultado.stderr
    assert "A GUARDA DEIXOU PASSAR" not in resultado.stdout


@pytest.mark.parametrize(
    "url", [FALSO_LOCAL, "http://localhost:8150", "http://[::1]:8150"]
)
def test_aceita_o_falso_local(url: str) -> None:
    resultado = _rodar(
        ["printenv", "KAIRYAQUEST_E2E_GROQ_URL"],
        {"KAIRYAQUEST_E2E_GROQ_URL": url},
    )
    assert resultado.returncode == 0, resultado.stderr
    assert resultado.stdout.strip() == url


def test_impoe_a_chave_ficticia_mesmo_com_uma_chave_no_ambiente() -> None:
    """Uma chave posta por engano no ambiente ou no .env chegaria ao E2E --
    tambem pelo `pre-push`, que exporta toda KAIRYAQUEST_* do .env. O script a
    SUBSTITUI pela chave ficticia."""
    resultado = _rodar(
        ["printenv", "KAIRYAQUEST_GROQ_API_KEY"],
        {
            "KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL,
            "KAIRYAQUEST_GROQ_API_KEY": "gsk_parece_de_verdade_teste",
        },
    )
    assert resultado.returncode == 0, resultado.stderr
    assert resultado.stdout.strip() == "e2e-chave-ficticia"
