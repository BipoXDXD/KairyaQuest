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

import json
import os
import select
import signal
import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import make_url

from aparelho_de_teste import CHAVE_VAPID
from kairyaquest.core.configuracao_de_teste import ConfiguracaoDeTeste

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "e2e-env.sh"

# Um banco SEM o sufixo `_test`: o de desenvolvimento, que e justamente o erro
# de configuracao que a guarda precisa recusar.
URL_DE_DESENVOLVIMENTO = (
    "postgresql+psycopg://kairyaquest:x@127.0.0.1:55432/kairyaquest"
)


def _rodar(
    comando: list[str],
    extra_env: dict[str, str],
    *,
    inherit_application_env: bool = True,
) -> subprocess.CompletedProcess[str]:
    """Executa o script com o ambiente atual mais `extra_env`."""
    environment = {
        name: value
        for name, value in os.environ.items()
        if inherit_application_env or not name.lower().startswith("kairyaquest_")
    }
    return subprocess.run(
        [str(SCRIPT), *comando],
        capture_output=True,
        text=True,
        check=False,
        env=environment | extra_env,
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


_EMAIL_OPT_IN = {
    "KAIRYAQUEST_EMAIL_ENABLED": "true",
    "KAIRYAQUEST_EMAIL_API_KEY": "re_inherited_synthetic",
    "KAIRYAQUEST_EMAIL_FROM": "inherited@example.org",
    "KAIRYAQUEST_EMAIL_PUBLIC_BASE_URL": "https://inherited.example.org",
    "KAIRYAQUEST_EMAIL_DAILY_LIMIT": "5",
    "KAIRYAQUEST_EMAIL_MONTHLY_LIMIT": "15",
    "KAIRYAQUEST_EMAIL_MAX_ATTEMPTS": "3",
    "KAIRYAQUEST_EMAIL_TIMEOUT_SECONDS": "10",
    "KAIRYAQUEST_EMAIL_LEASE_SECONDS": "60",
}

_EMAIL_LIFESPAN_PROBE = """
import json
import threading
from starlette.testclient import TestClient
from kairyaquest.core.config import ConfiguracaoDeEmail
from kairyaquest.modules.users import email_worker
from kairyaquest.modules.users.email_delivery import ResendEmailSender

counts = {"worker_starts": 0, "runtime_engine": 0, "external_sends": 0}
attempted = threading.Event()
original_start = email_worker.EmailWorker.start

def runtime_engine():
    counts["runtime_engine"] += 1
    attempted.set()
    raise RuntimeError("sentinela: nenhuma conexão de banco")

def observed_start(worker):
    counts["worker_starts"] += 1
    original_start(worker)
    assert attempted.wait(2)

def no_real_send(sender, message):
    counts["external_sends"] += 1
    raise RuntimeError("sentinela: nenhuma conexão externa")

email_worker.get_engine = runtime_engine
email_worker.EmailWorker.start = observed_start
ResendEmailSender.send = no_real_send
IMPORT_APP
with TestClient(app) as client:
    counts["health"] = client.get("/health").status_code
policy = ConfiguracaoDeEmail()
counts.update({
    "enabled": policy.email_enabled,
    "daily": policy.email_daily_limit,
    "monthly": policy.email_monthly_limit,
    "max_attempts": policy.email_max_attempts,
    "timeout": policy.email_timeout_seconds,
    "lease": policy.email_lease_seconds,
    "key_neutralized": policy.email_api_key.get_secret_value() == "e2e-email-disabled",
    "sender_neutralized": policy.email_from == "e2e-disabled@example.org",
    "origin_neutralized": str(policy.email_public_base_url) == "https://example.org/",
})
print(json.dumps(counts))
"""


def _assert_email_inert(result: subprocess.CompletedProcess[str]) -> None:
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {
        "worker_starts": 0,
        "runtime_engine": 0,
        "external_sends": 0,
        "health": 200,
        "enabled": False,
        "daily": 0,
        "monthly": 0,
        "max_attempts": 3,
        "timeout": 10,
        "lease": 60,
        "key_neutralized": True,
        "sender_neutralized": True,
        "origin_neutralized": True,
    }


@pytest.mark.parametrize("invalid_limits", [False, True])
def test_script_e2e_neutraliza_opt_in_herdado_antes_do_lifespan(
    invalid_limits: bool,
) -> None:
    """Executa produção sem conftest: somente o script pode impor inércia."""
    opt_in = _EMAIL_OPT_IN | (
        {
            "KAIRYAQUEST_EMAIL_MAX_ATTEMPTS": "99",
            "KAIRYAQUEST_EMAIL_TIMEOUT_SECONDS": "0",
            "KAIRYAQUEST_EMAIL_LEASE_SECONDS": "1",
        }
        if invalid_limits
        else {}
    )
    result = _rodar(
        [
            sys.executable,
            "-B",
            "-c",
            _EMAIL_LIFESPAN_PROBE.replace(
                "IMPORT_APP", "from kairyaquest.main import app"
            ),
        ],
        opt_in
        | {
            "KAIRYAQUEST_DATABASE_URL": (
                "postgresql+psycopg://synthetic:synthetic@127.0.0.1:9/runtime"
            ),
            "KAIRYAQUEST_TEST_DATABASE_URL": (
                "postgresql+psycopg://synthetic:synthetic@127.0.0.1:9/isolated_test"
            ),
            "KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL,
        },
        inherit_application_env=False,
    )
    _assert_email_inert(result)


@pytest.mark.parametrize("invalid_limits", [False, True])
def test_entrada_e2e_direta_inerte_sem_conftest_e_sem_script(
    tmp_path: Path,
    invalid_limits: bool,
) -> None:
    """Credenciais vazias no env não podem cair de volta ao dotenv opt-in."""
    (tmp_path / ".env").write_text(
        "".join(f"{key}={value}\n" for key, value in _EMAIL_OPT_IN.items())
    )
    environment = {
        key: value
        for key, value in os.environ.items()
        if not key.lower().startswith("kairyaquest_")
    }
    environment.update(_EMAIL_OPT_IN)
    if invalid_limits:
        environment.update(
            {
                "KAIRYAQUEST_EMAIL_MAX_ATTEMPTS": "99",
                "KAIRYAQUEST_EMAIL_TIMEOUT_SECONDS": "0",
                "KAIRYAQUEST_EMAIL_LEASE_SECONDS": "1",
            }
        )
    environment.update(
        {
            "PYTHONPATH": str(SCRIPT.parent.parent / "tests"),
            "KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL,
            "KAIRYAQUEST_EMAIL_API_KEY": "",
            "KAIRYAQUEST_EMAIL_FROM": "",
            "KAIRYAQUEST_EMAIL_PUBLIC_BASE_URL": "",
        }
    )
    result = subprocess.run(
        [
            sys.executable,
            "-B",
            "-c",
            _EMAIL_LIFESPAN_PROBE.replace(
                "IMPORT_APP", "from integration.e2e_app import app"
            ),
        ],
        cwd=tmp_path,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
        timeout=20,
    )
    _assert_email_inert(result)


@pytest.mark.parametrize("entry", ["script", "direct"])
@pytest.mark.parametrize("alias_case", ["lower", "mixed"])
@pytest.mark.parametrize("alias_first", [False, True])
@pytest.mark.parametrize("invalid_limits", [False, True])
def test_aliases_de_caixa_nao_controlam_email_do_harness(
    tmp_path: Path,
    entry: str,
    alias_case: str,
    alias_first: bool,
    invalid_limits: bool,
) -> None:
    """Ambas as ordens devem ser seguras com aliases válidos ou inválidos."""
    canonical = {
        "KAIRYAQUEST_EMAIL_ENABLED": "false",
        "KAIRYAQUEST_EMAIL_API_KEY": "e2e-email-disabled",
        "KAIRYAQUEST_EMAIL_FROM": "e2e-disabled@example.org",
        "KAIRYAQUEST_EMAIL_PUBLIC_BASE_URL": "https://example.org",
        "KAIRYAQUEST_EMAIL_DAILY_LIMIT": "0",
        "KAIRYAQUEST_EMAIL_MONTHLY_LIMIT": "0",
        "KAIRYAQUEST_EMAIL_MAX_ATTEMPTS": "3",
        "KAIRYAQUEST_EMAIL_TIMEOUT_SECONDS": "10",
        "KAIRYAQUEST_EMAIL_LEASE_SECONDS": "60",
    }
    inherited = _EMAIL_OPT_IN | (
        {
            "KAIRYAQUEST_EMAIL_MAX_ATTEMPTS": "99",
            "KAIRYAQUEST_EMAIL_TIMEOUT_SECONDS": "0",
            "KAIRYAQUEST_EMAIL_LEASE_SECONDS": "1",
        }
        if invalid_limits
        else {}
    )
    aliases = {
        (
            name.lower()
            if alias_case == "lower"
            else "".join(
                char.lower() if position % 2 == 0 else char.upper()
                for position, char in enumerate(name)
            )
        ): value
        for name, value in inherited.items()
    }
    collisions = aliases | canonical if alias_first else canonical | aliases
    environment = {
        name: value
        for name, value in os.environ.items()
        if not name.lower().startswith("kairyaquest_")
    }
    environment.update(collisions)
    environment.update(
        {
            "PYTHONPATH": str(SCRIPT.parent.parent / "tests"),
            "KAIRYAQUEST_DATABASE_URL": (
                "postgresql+psycopg://synthetic:synthetic@127.0.0.1:9/runtime"
            ),
            "KAIRYAQUEST_TEST_DATABASE_URL": (
                "postgresql+psycopg://synthetic:synthetic@127.0.0.1:9/isolated_test"
            ),
            "KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL,
        }
    )
    (tmp_path / ".env").write_text(
        "".join(f"{key}={value}\n" for key, value in _EMAIL_OPT_IN.items())
    )
    command = [
        sys.executable,
        "-B",
        "-c",
        _EMAIL_LIFESPAN_PROBE.replace(
            "IMPORT_APP",
            "from integration.e2e_app import app"
            if entry == "direct"
            else "from kairyaquest.main import app",
        ),
    ]
    result = subprocess.run(
        [str(SCRIPT), *command] if entry == "script" else command,
        cwd=tmp_path,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
        timeout=20,
    )
    _assert_email_inert(result)


def test_wrapper_e2e_preserva_argumentos_stdin_e_codigo_de_saida() -> None:
    environment = {
        name: value
        for name, value in os.environ.items()
        if not name.lower().startswith("kairyaquest_")
    }
    environment.update(
        {
            "KAIRYAQUEST_TEST_DATABASE_URL": (
                "postgresql+psycopg://synthetic:synthetic@127.0.0.1:9/isolated_test"
            ),
            "KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL,
        }
    )
    result = subprocess.run(
        [
            str(SCRIPT),
            sys.executable,
            "-c",
            (
                "import json,sys; "
                "print(json.dumps({'args':sys.argv[1:],'stdin':sys.stdin.read()})); "
                "sys.exit(23)"
            ),
            "argumento com espaços",
            "$(sem-execução)",
            "",
        ],
        input="entrada preservada\nsegunda linha\n",
        env=environment,
        capture_output=True,
        text=True,
        check=False,
        timeout=20,
    )
    assert result.returncode == 23
    assert json.loads(result.stdout) == {
        "args": ["argumento com espaços", "$(sem-execução)", ""],
        "stdin": "entrada preservada\nsegunda linha\n",
    }


def test_wrapper_e2e_preserva_sinal_do_filho_sem_supervisor() -> None:
    environment = {
        name: value
        for name, value in os.environ.items()
        if not name.lower().startswith("kairyaquest_")
    }
    environment.update(
        {
            "KAIRYAQUEST_TEST_DATABASE_URL": (
                "postgresql+psycopg://synthetic:synthetic@127.0.0.1:9/isolated_test"
            ),
            "KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL,
        }
    )
    process = subprocess.Popen(
        [
            str(SCRIPT),
            sys.executable,
            "-c",
            "import signal; print('READY',flush=True); signal.pause()",
        ],
        env=environment,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert process.stdout is not None
        ready, _write, _error = select.select([process.stdout], [], [], 10)
        assert ready
        assert process.stdout.readline() == "READY\n"
        process.send_signal(signal.SIGTERM)
        process.communicate(timeout=10)
        assert process.returncode == -signal.SIGTERM
    finally:
        if process.poll() is None:
            process.kill()
        process.communicate(timeout=10)


def test_script_e2e_garante_variaveis_sinteticas_de_auth_quando_ausentes_ou_vazias() -> (  # noqa: E501
    None
):
    """Sem auth no ambiente (ou com aliases vazios), o script impoe defaults validos."""
    resultado = _rodar(
        [
            sys.executable,
            "-c",
            (
                "import json; from kairyaquest.core.config import ConfiguracaoDeAuth; "
                "c = ConfiguracaoDeAuth(_env_file=None); "
                "print(json.dumps({'origin': str(c.auth_public_origin), "
                "'csrf_len': len(c.auth_csrf_secret.get_secret_value()), "
                "'abuse_len': len(c.auth_abuse_secret.get_secret_value()), "
                "'distinct': c.auth_csrf_secret != c.auth_abuse_secret}))"
            ),
        ],
        {
            "KAIRYAQUEST_TEST_DATABASE_URL": (
                "postgresql+psycopg://synthetic:synthetic@127.0.0.1:9/isolated_test"
            ),
            "KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL,
            "KAIRYAQUEST_E2E_PORT_OFFSET": "7",
            "kairyaquest_auth_public_origin": " ",
            "KAIRYAQUEST_AUTH_CSRF_SECRET": "",
        },
        inherit_application_env=False,
    )
    assert resultado.returncode == 0, resultado.stderr
    assert json.loads(resultado.stdout) == {
        "origin": "https://127.0.0.1:5280/",
        "csrf_len": 41,
        "abuse_len": 42,
        "distinct": True,
    }


def test_e2e_app_liga_flashcards_ao_falso_e_aceita_opt_in_de_email_em_loopback(
    tmp_path: Path,
) -> None:
    """Flashcards usa o provedor falso; fake email so liga por opt-in sem Resend."""
    probe = """
import json
from starlette.testclient import TestClient
import kairyaquest.main as prod
from kairyaquest.modules.flashcards.dependencies import (
    get_ai_policy,
    get_flashcards_provider,
)
from kairyaquest.modules.users.email_delivery import ResendEmailSender
from kairyaquest.modules.users import email_worker

def fail_resend(self, message):
    raise AssertionError("ResendEmailSender nao deve ser chamado no E2E")

ResendEmailSender.send = fail_resend
email_worker.get_engine = lambda: (_ for _ in ()).throw(RuntimeError("sentinela"))

started = {"count": 0}
orig_start = email_worker.EmailWorker.start
def spy_start(self):
    started["count"] += 1
    assert self._sender.__class__.__name__ == "LoopbackEmailStore"
    self._stop.set()

email_worker.EmailWorker.start = spy_start

from integration.e2e_app import app, ia_e2e
from kairyaquest.modules.ai_usage.dependencies import get_quota_policy
from kairyaquest.modules.tutoring.dependencies import get_tutoria
with TestClient(app) as client:
    assert client.get("/health").status_code == 200
    assert client.get("/_e2e/emails?flush=false").json() == {"emails": []}

provider = prod.app.dependency_overrides[get_flashcards_provider]()
ia_e2e.definir_cota(7)
overrides = prod.app.dependency_overrides
policy = overrides[get_ai_policy]()
iguais = policy == overrides[get_quota_policy]() == overrides[get_tutoria]().politica_ia
com_cota = policy.user_daily_requests
ia_e2e.resetar()
policy = overrides[get_ai_policy]()
print(json.dumps({
    "endpoint": provider._endpoint,
    "policy_daily": policy.user_daily_requests,
    "mesma_politica": iguais and com_cota == 7,
    "worker_starts": started["count"],
    "prod_has_e2e": any(
        getattr(r, "path", "").startswith("/_e2e") for r in prod.app.routes
    ),
}))
"""
    environment = {
        key: value
        for key, value in os.environ.items()
        if not key.lower().startswith("kairyaquest_")
    }
    environment.update(
        {
            "PYTHONPATH": str(SCRIPT.parent.parent / "tests"),
            "KAIRYAQUEST_DATABASE_URL": (
                "postgresql+psycopg://synthetic:synthetic@127.0.0.1:9/isolated_test"
            ),
            "KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL,
            "KAIRYAQUEST_E2E_FAKE_EMAIL": "1",
        }
    )
    resultado = subprocess.run(
        [sys.executable, "-B", "-c", probe],
        cwd=tmp_path,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
        timeout=20,
    )
    assert resultado.returncode == 0, resultado.stderr
    assert json.loads(resultado.stdout) == {
        "endpoint": f"{FALSO_LOCAL}/openai/v1/chat/completions",
        "policy_daily": 100,
        "mesma_politica": True,
        "worker_starts": 1,
        "prod_has_e2e": False,
    }


def test_e2e_app_nao_liga_a_limpeza_diaria(tmp_path: Path) -> None:
    """Ela usa o relogio real, e o E2E, um relogio controlado no banco de teste."""
    probe = """
from starlette.testclient import TestClient
from kairyaquest.modules.privacy.cleanup_worker import CleanupWorker

iniciadas = []
CleanupWorker.start = lambda worker: iniciadas.append(worker)

from integration.e2e_app import app
with TestClient(app) as client:
    assert client.get("/health").status_code == 200
print(len(iniciadas))
"""
    environment = {
        key: value
        for key, value in os.environ.items()
        if not key.lower().startswith("kairyaquest_")
    }
    environment.update(
        {
            "PYTHONPATH": str(SCRIPT.parent.parent / "tests"),
            "KAIRYAQUEST_DATABASE_URL": (
                "postgresql+psycopg://synthetic:synthetic@127.0.0.1:9/isolated_test"
            ),
            "KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL,
        }
    )
    resultado = subprocess.run(
        [sys.executable, "-B", "-c", probe],
        cwd=tmp_path,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
        timeout=20,
    )
    assert resultado.returncode == 0, resultado.stderr
    assert resultado.stdout.strip() == "0"


_OPERACAO_INERTE = {
    "KAIRYAQUEST_ALERTS_ENABLED": "false",
    "KAIRYAQUEST_RETENTION_ENABLED": "false",
    "KAIRYAQUEST_CONTACT_EMAIL": "e2e-disabled@example.org",
}
# Com apelidos de caixa, que o `Settings` aceita e uma troca simples nao veria.
_OPERACAO_HERDADA = {
    "KAIRYAQUEST_ALERTS_ENABLED": "true",
    "kairyaquest_alerts_enabled": "true",
    "Kairyaquest_Retention_Enabled": "true",
    "KAIRYAQUEST_CONTACT_EMAIL": "inherited@example.org",
    "kairyaquest_contact_email": "inherited@example.org",
}
_SONDA_DA_OPERACAO = (
    "import json, os; print(json.dumps({k: v for k, v in os.environ.items() "
    "if k.lower().startswith(('kairyaquest_alerts_', 'kairyaquest_retention_', "
    "'kairyaquest_contact_'))}))"
)


def test_script_e2e_neutraliza_alertas_retencao_e_contato_herdados() -> None:
    resultado = _rodar(
        [sys.executable, "-c", _SONDA_DA_OPERACAO],
        {"KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL} | _OPERACAO_HERDADA,
    )
    assert resultado.returncode == 0, resultado.stderr
    assert json.loads(resultado.stdout) == _OPERACAO_INERTE


def test_entrada_e2e_direta_neutraliza_a_operacao_herdada() -> None:
    resultado = subprocess.run(
        [
            sys.executable,
            "-B",
            "-c",
            "import integration.e2e_app; " + _SONDA_DA_OPERACAO,
        ],
        env=os.environ
        | {
            "PYTHONPATH": str(SCRIPT.parent.parent / "tests"),
            "KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL,
        }
        | _OPERACAO_HERDADA,
        capture_output=True,
        text=True,
        check=False,
        timeout=20,
    )
    assert resultado.returncode == 0, resultado.stderr
    assert json.loads(resultado.stdout) == _OPERACAO_INERTE


_PUSH_INERTE = {
    "KAIRYAQUEST_PUSH_ENABLED": "false",
    "KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY": "e2e-push-disabled",
    "KAIRYAQUEST_PUSH_CONTACT_URL": "https://example.org",
}
# Com um apelido de caixa, que o `Settings` aceita e uma troca simples nao veria.
_PUSH_HERDADO = {
    "KAIRYAQUEST_PUSH_ENABLED": "true",
    "kairyaquest_push_enabled": "true",
    "KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY": CHAVE_VAPID,
    "Kairyaquest_Push_Contact_Url": "https://inherited.example.org",
}


def test_script_e2e_neutraliza_o_push_herdado() -> None:
    sonda = (
        "import json, os; print(json.dumps({k: v for k, v in os.environ.items() "
        "if k.lower().startswith('kairyaquest_push_')}))"
    )
    resultado = _rodar(
        [sys.executable, "-c", sonda],
        {"KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL} | _PUSH_HERDADO,
    )
    assert resultado.returncode == 0, resultado.stderr
    assert json.loads(resultado.stdout) == _PUSH_INERTE


def test_e2e_app_envia_push_so_em_memoria_e_so_quando_o_cenario_liga(
    tmp_path: Path,
) -> None:
    """Mesmo com chaves herdadas no ambiente e no .env, e sem o worker diario."""
    probe = """
import json
from starlette.testclient import TestClient
from kairyaquest.modules.reminders import push_sender
from kairyaquest.modules.reminders.dependencies import get_push_sender
from kairyaquest.modules.reminders.worker import ReminderWorker

iniciados = []
ReminderWorker.start = lambda worker: iniciados.append(worker)

def sem_rede():
    raise AssertionError("transporte real no E2E")

push_sender.default_transport = sem_rede

from aparelho_de_teste import AparelhoDeTeste
from integration import e2e_app

atual = e2e_app.app_de_producao.dependency_overrides[get_push_sender]
visto = {"chaves": [atual() is not None]}
with TestClient(e2e_app.app) as client:
    visto["partida"] = client.get("/_e2e/push").json()
    visto["ligar"] = client.put("/_e2e/push", json={"enabled": True}).json()
    sender = atual()
    visto["chave_publica"] = sender.public_key
    for topico in ("kairya-test", "kairya-reminder"):
        sender.send(AparelhoDeTeste().alvo, b"{}", ttl=60, topic=topico)
    visto["enviados"] = client.get("/_e2e/push").json()
    visto["extra"] = client.put("/_e2e/push", json={"enabled": 1, "x": 1}).status_code
    visto["numero"] = client.put("/_e2e/push", json={"enabled": 1}).status_code
    client.put("/_e2e/push", json={"enabled": False})
    visto["chaves"].append(atual() is not None)
    client.put("/_e2e/push", json={"enabled": True})
    e2e_app._resetar_e2e()
    visto["chaves"].append(atual() is not None)
    visto["reset"] = client.get("/_e2e/push").json()
visto["workers"] = len(iniciados)
visto["em_producao"] = any(
    getattr(rota, "path", "").startswith("/_e2e")
    for rota in e2e_app.app_de_producao.routes
)
print(json.dumps(visto))
"""
    ambiente = {
        nome: valor
        for nome, valor in os.environ.items()
        if not nome.lower().startswith("kairyaquest_")
    }
    ambiente.update(_PUSH_HERDADO)
    ambiente.update(
        {
            "PYTHONPATH": str(SCRIPT.parent.parent / "tests"),
            "KAIRYAQUEST_DATABASE_URL": (
                "postgresql+psycopg://synthetic:synthetic@127.0.0.1:9/isolated_test"
            ),
            "KAIRYAQUEST_E2E_GROQ_URL": FALSO_LOCAL,
        }
    )
    (tmp_path / ".env").write_text(
        "".join(f"{nome}={valor}\n" for nome, valor in _PUSH_HERDADO.items())
    )
    chaves_publicas = set()
    for _ in range(2):
        resultado = subprocess.run(
            [sys.executable, "-B", "-c", probe],
            cwd=tmp_path,
            env=ambiente,
            capture_output=True,
            text=True,
            check=False,
            timeout=20,
        )
        assert resultado.returncode == 0, resultado.stderr
        visto = json.loads(resultado.stdout)
        chaves_publicas.add(visto.pop("chave_publica"))
        assert visto == {
            "chaves": [False, False, False],
            "partida": {"sent": 0, "topics": []},
            "ligar": {"enabled": True},
            "enviados": {"sent": 2, "topics": ["kairya-test", "kairya-reminder"]},
            "extra": 422,
            "numero": 422,
            "reset": {"sent": 0, "topics": []},
            "workers": 0,
            "em_producao": False,
        }
    # O par nasce com o processo, e nao e o herdado.
    assert len(chaves_publicas) == 2
