"""Guardas que valem para a suite inteira, unidade e integracao."""

from collections.abc import Iterator

import pytest

from kairyaquest import main
from kairyaquest.modules.reminders import push_sender
from kairyaquest.modules.tutoring import groq_provider
from kairyaquest.modules.users import auth_turnstile, email_delivery

# A porta 9 e a do servico "discard", fechada em qualquer maquina de
# desenvolvimento e no runner do CI: uma conexao ali e recusada na hora.
GROQ_INALCANCAVEL = "http://127.0.0.1:9"


@pytest.fixture(autouse=True, scope="session")
def _nenhum_teste_alcanca_a_api_real_do_groq() -> Iterator[None]:
    """Aponta `groq_provider.ENDPOINT_GROQ` para uma porta fechada na suite inteira.

    Protege contra uma chave posta por engano no ambiente ou no .env local, e
    contra o `pre-push`, que exporta toda `KAIRYAQUEST_*` do .env para o
    worktree do gate (docs/QUALITY.md s6). Sem esta guarda, um teste que
    esquecesse de trocar o provedor pelo servidor falso faria uma chamada real
    a `api.groq.com` -- e passaria, o que e pior. Com ela, o esquecimento vira
    erro de conexao.
    """
    with pytest.MonkeyPatch.context() as guarda:
        guarda.setattr(groq_provider, "ENDPOINT_GROQ", GROQ_INALCANCAVEL)
        yield


@pytest.fixture(autouse=True, scope="session")
def _nenhum_teste_alcanca_a_api_real_do_resend() -> Iterator[None]:
    """Mesmo uma configuração opt-in acidental só alcança loopback na suíte."""
    with pytest.MonkeyPatch.context() as guarda:
        guarda.setattr(email_delivery, "ENDPOINT_RESEND", "http://127.0.0.1:9/emails")
        yield


@pytest.fixture(autouse=True, scope="session")
def _consumidor_email_inerte_no_harness_geral() -> Iterator[None]:
    """Overrides HTTP não alcançam a factory de background do lifespan.

    O harness geral não inicia consumidor, mesmo se um teste reconfigurar o
    ambiente. Opt-in dedicado constrói worker/factory/sender de teste ou
    substitui explicitamente este ponto de startup, sem modo falso em src/.
    Valores não vazios também impedem fallback ao dotenv de credenciais.
    """
    with pytest.MonkeyPatch.context() as guarda:
        for name, value in {
            "EMAIL_ENABLED": "false",
            "EMAIL_API_KEY": "pytest-email-disabled",
            "EMAIL_FROM": "pytest-disabled@example.org",
            "EMAIL_PUBLIC_BASE_URL": "https://example.org",
            "EMAIL_DAILY_LIMIT": "0",
            "EMAIL_MONTHLY_LIMIT": "0",
            "EMAIL_MAX_ATTEMPTS": "3",
            "EMAIL_TIMEOUT_SECONDS": "10",
            "EMAIL_LEASE_SECONDS": "60",
        }.items():
            guarda.setenv(f"KAIRYAQUEST_{name}", value)
        guarda.setattr(main, "start_email_worker", lambda **_: None)
        yield


@pytest.fixture(autouse=True, scope="session")
def _limpeza_diaria_inerte_no_harness_geral() -> Iterator[None]:
    """A limpeza usa a engine e o relogio reais, fora dos overrides HTTP.

    Ligada, cada teste que sobe o app apagaria linhas vencidas do banco que os
    outros testes estao usando. Os testes dela constroem o worker ou substituem
    este ponto de partida.
    """
    with pytest.MonkeyPatch.context() as guarda:
        guarda.setattr(main, "start_cleanup_worker", lambda: None)
        yield


@pytest.fixture(autouse=True, scope="session")
def _nenhum_teste_alcanca_um_servico_de_push_real() -> Iterator[None]:
    """Push desligado no ambiente, acima de qualquer .env, e o transporte padrao
    reprova o teste que esquecer de passar um falso.

    As chaves vazias contam como ausentes (`env_ignore_empty`), e o .env voltaria
    a valer: por isso os dois valores sao preenchidos, e invalidos.
    O worker nao inicia nem se um teste ligar o push: ele usaria o banco real.
    """

    def proibido() -> None:
        pytest.fail("o teste tentou usar um servico de push real")

    with pytest.MonkeyPatch.context() as guarda:
        guarda.setenv("KAIRYAQUEST_PUSH_ENABLED", "false")
        guarda.setenv("KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY", "pytest-push-disabled")
        guarda.setenv("KAIRYAQUEST_PUSH_CONTACT_URL", "https://example.org")
        guarda.setattr(push_sender, "default_transport", proibido)
        guarda.setattr(main, "start_reminder_worker", lambda: None)
        yield


@pytest.fixture(autouse=True, scope="session")
def _alertas_e_retencao_inertes_no_harness_geral() -> Iterator[None]:
    """A retencao apaga contas e os alertas gravam contagens, com a engine e o
    relogio reais. Os testes deles chamam as pecas direto.
    """
    with pytest.MonkeyPatch.context() as guarda:
        guarda.setenv("KAIRYAQUEST_ALERTS_ENABLED", "false")
        guarda.setenv("KAIRYAQUEST_RETENTION_ENABLED", "false")
        guarda.setattr(main, "start_operations_worker", lambda: None)
        guarda.setattr(main, "attach_alert_counter", lambda: lambda: None)
        yield


@pytest.fixture(autouse=True, scope="session")
def _nenhum_teste_alcanca_a_api_real_do_turnstile() -> Iterator[None]:
    """Desliga Turnstile por padrão e aponta siteverify para loopback fechado."""
    with pytest.MonkeyPatch.context() as guarda:
        guarda.setenv("KAIRYAQUEST_AUTH_TURNSTILE_ENABLED", "false")
        guarda.setattr(
            auth_turnstile,
            "TURNSTILE_VERIFY_URL",
            "http://127.0.0.1:9/siteverify",
        )
        yield
