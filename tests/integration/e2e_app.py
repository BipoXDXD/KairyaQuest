"""Entrada EXCLUSIVA do navegador de testes, ausente do pacote de producao.

Liga a tutoria ao servidor falso do Groq em loopback, com os roteiros
deterministas. Nao e uma opcao da dependencia de producao: nao recebe chave
real nem aceita host externo. O script e2e-env valida tambem o banco.

E troca o relogio pelo controlavel de `relogio_do_e2e` (pendencia 116): real
ate o cenario fixar um instante por `PUT /_e2e/clock`. A rota mora num app
externo que monta o de producao, e nao no de producao.
"""

import os
from dataclasses import replace
from datetime import timedelta
from functools import cache
from urllib.parse import urlsplit

import kairyaquest.main as main_module
from integration.auth_do_e2e import (
    LoopbackEmailStore,
    LoopbackGoogleOAuthClient,
    LoopbackTurnstileClient,
    create_loopback_email_worker,
    roteador_de_auth_do_e2e,
)
from integration.ia_do_e2e import IADoE2E, roteador_da_ia_do_e2e
from integration.push_do_e2e import PushDoE2E, roteador_de_push_do_e2e
from integration.relogio_do_e2e import RelogioDoE2E, montar_app_do_e2e
from kairyaquest.core.config import ConfiguracaoDeEmail, Settings
from kairyaquest.core.database import get_engine
from kairyaquest.main import app as app_de_producao
from kairyaquest.modules.ai_usage.dependencies import get_quota_policy
from kairyaquest.modules.ai_usage.domain import AIPolicy
from kairyaquest.modules.flashcards.dependencies import (
    MAX_TOKENS_SUGGESTIONS,
    get_ai_policy,
    get_flashcards_provider,
)
from kairyaquest.modules.reminders.dependencies import get_push_sender
from kairyaquest.modules.tutoring.dependencies import get_tutoria
from kairyaquest.modules.tutoring.groq_provider import MODELO_GROQ, ProvedorGroq
from kairyaquest.modules.tutoring.service import Tutoria
from kairyaquest.modules.users.auth_dependencies import email_available
from kairyaquest.modules.users.email_worker import EmailWorker


def _garantir_auth_sintetica() -> None:
    raw_offset = os.environ.get("KAIRYAQUEST_E2E_PORT_OFFSET", "")
    offset = (
        int(raw_offset) if raw_offset.isdigit() and 0 <= int(raw_offset) <= 49 else 0
    )
    defaults = {
        "KAIRYAQUEST_AUTH_PUBLIC_ORIGIN": f"https://127.0.0.1:{5273 + offset}",
        "KAIRYAQUEST_AUTH_CSRF_SECRET": "e2e-synthetic-csrf-secret-only-32chars-01",
        "KAIRYAQUEST_AUTH_ABUSE_SECRET": "e2e-synthetic-abuse-secret-only-32chars-02",
    }
    for target_key, default_value in defaults.items():
        matching = [
            key for key in tuple(os.environ) if key.lower() == target_key.lower()
        ]
        chosen = next(
            (os.environ[key] for key in matching if os.environ[key].strip()),
            default_value,
        )
        for key in matching:
            del os.environ[key]
        os.environ[target_key] = chosen


_garantir_auth_sintetica()


def _url_do_falso() -> str:
    """O endereco do provedor, que so pode ser o falso em loopback."""
    url = os.environ.get("KAIRYAQUEST_E2E_GROQ_URL", "")
    if urlsplit(url).hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise RuntimeError("o E2E so aceita o provedor falso em loopback")
    return url


relogio_e2e = RelogioDoE2E()
ia_e2e = IADoE2E(
    relogio_e2e,
    AIPolicy(
        user_daily_requests=100,
        global_daily_requests=1000,
        # A bateria inteira conversa com a mesma conta e reserva ate 7 mil por turno.
        user_daily_tokens=400_000,
        global_daily_tokens=2_000_000,
        global_requests_per_minute=100,
        global_tokens_per_minute=400_000,
        user_concurrency=10,
        global_concurrency=100,
        reserved_ttl_seconds=120,
    ),
    engine=get_engine,
)


def tutoria_falsa() -> Tutoria:
    """A tutoria com a politica de agora: o cenario pode ter mudado a cota."""
    return replace(_tutoria_de_base(), politica_ia=ia_e2e.politica())


@cache
def _tutoria_de_base() -> Tutoria:
    settings = Settings()
    base_url = _url_do_falso()
    return Tutoria(
        provedor=ProvedorGroq(
            chave="e2e-chave-ficticia",
            max_tokens=settings.tutor_max_tokens,
            timeout_segundos=settings.tutor_timeout_seconds,
            endpoint=f"{base_url.rstrip('/')}/openai/v1/chat/completions",
        ),
        historico=settings.tutor_history_messages,
        turnos_por_dia=settings.tutor_daily_turn_limit,
        limite=timedelta(seconds=settings.tutor_timeout_seconds),
        modelo=MODELO_GROQ,
        politica_ia=ia_e2e.politica(),
        max_tokens=settings.tutor_max_tokens,
    )


@cache
def provedor_flashcards_falso() -> ProvedorGroq:
    settings = Settings()
    base_url = _url_do_falso()
    return ProvedorGroq(
        chave="e2e-chave-ficticia",
        max_tokens=MAX_TOKENS_SUGGESTIONS,
        timeout_segundos=settings.tutor_timeout_seconds,
        endpoint=f"{base_url.rstrip('/')}/openai/v1/chat/completions",
    )


app_de_producao.dependency_overrides[get_tutoria] = tutoria_falsa
app_de_producao.dependency_overrides[get_flashcards_provider] = (
    provedor_flashcards_falso
)
# A cota que a tela mostra e a fila leem a mesma politica que reserva.
app_de_producao.dependency_overrides[get_ai_policy] = lambda: ia_e2e.politica()
app_de_producao.dependency_overrides[get_quota_policy] = lambda: ia_e2e.politica()
# Esta entrada pode ser importada diretamente sem e2e-env/conftest. O
# consumidor de producao deve continuar inerte no harness nesse caminho
# tambem. Nao usar vazio: env_ignore_empty permitiria fallback ao .env.
# P7 liga o consumidor fake em memoria somente com opt-in explicito no
# ambiente (`KAIRYAQUEST_E2E_FAKE_EMAIL=1`), sem usar ResendEmailSender.
for name in tuple(os.environ):
    if name.lower().startswith(
        (
            "kairyaquest_email_",
            "kairyaquest_push_",
            "kairyaquest_alerts_",
            "kairyaquest_retention_",
            "kairyaquest_contact_",
            "kairyaquest_auth_turnstile_",
        )
    ):
        del os.environ[name]
os.environ.update(
    {
        "KAIRYAQUEST_EMAIL_ENABLED": "false",
        "KAIRYAQUEST_EMAIL_API_KEY": "e2e-email-disabled",
        "KAIRYAQUEST_EMAIL_FROM": "e2e-disabled@example.org",
        "KAIRYAQUEST_EMAIL_PUBLIC_BASE_URL": "https://example.org",
        "KAIRYAQUEST_EMAIL_DAILY_LIMIT": "0",
        "KAIRYAQUEST_EMAIL_MONTHLY_LIMIT": "0",
        "KAIRYAQUEST_EMAIL_MAX_ATTEMPTS": "3",
        "KAIRYAQUEST_EMAIL_TIMEOUT_SECONDS": "10",
        "KAIRYAQUEST_EMAIL_LEASE_SECONDS": "60",
        "KAIRYAQUEST_PUSH_ENABLED": "false",
        "KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY": "e2e-push-disabled",
        "KAIRYAQUEST_PUSH_CONTACT_URL": "https://example.org",
        "KAIRYAQUEST_ALERTS_ENABLED": "false",
        "KAIRYAQUEST_RETENTION_ENABLED": "false",
        "KAIRYAQUEST_CONTACT_EMAIL": "e2e-disabled@example.org",
        "KAIRYAQUEST_AUTH_TURNSTILE_ENABLED": "false",
    }
)


def _start_loopback_email_worker(
    _config: ConfiguracaoDeEmail | None = None, **_opcoes: object
) -> EmailWorker:
    return create_loopback_email_worker(email_store_e2e, relogio_e2e)


email_store_e2e = LoopbackEmailStore()
google_oauth_e2e = LoopbackGoogleOAuthClient()
google_oauth_e2e.reset()
app_de_producao.state.google_oauth_client = google_oauth_e2e
turnstile_e2e = LoopbackTurnstileClient()
turnstile_e2e.reset()
app_de_producao.state.turnstile_client = turnstile_e2e
fake_email_enabled = os.environ.get("KAIRYAQUEST_E2E_FAKE_EMAIL") == "1"
# A configuracao real fica desligada acima; quem entrega aqui e o consumidor falso.
app_de_producao.dependency_overrides[email_available] = lambda: fake_email_enabled
if fake_email_enabled:
    vars(main_module)["start_email_worker"] = _start_loopback_email_worker
# A limpeza diaria apaga pelo relogio real; aqui o relogio e controlado.
vars(main_module)["start_cleanup_worker"] = lambda: None
# Alertas e retencao tambem: a retencao apagaria contas pelo relogio real.
vars(main_module)["start_operations_worker"] = lambda: None
vars(main_module)["attach_alert_counter"] = lambda: lambda: None
# O push do E2E so envia o teste que a tela pede, e em memoria.
vars(main_module)["start_reminder_worker"] = lambda: None
push_e2e = PushDoE2E(relogio_e2e)
app_de_producao.dependency_overrides[get_push_sender] = push_e2e.atual


def _resetar_e2e() -> None:
    email_store_e2e.clear()
    google_oauth_e2e.reset()
    turnstile_e2e.reset()
    push_e2e.resetar()
    ia_e2e.resetar()


app = montar_app_do_e2e(
    app_de_producao,
    relogio_e2e,
    falso_url=_url_do_falso(),
    roteadores_extras=[
        roteador_de_auth_do_e2e(
            relogio_e2e,
            email_store_e2e,
            fake_email_enabled=fake_email_enabled,
            google_oauth=google_oauth_e2e,
            turnstile=turnstile_e2e,
        ),
        roteador_de_push_do_e2e(push_e2e),
        roteador_da_ia_do_e2e(ia_e2e),
    ],
    ao_resetar=_resetar_e2e,
)
