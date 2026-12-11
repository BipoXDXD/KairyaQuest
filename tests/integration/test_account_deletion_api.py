"""Pedido e confirmacao da exclusao de conta, e o `401` da conta que sumiu.

Cookie, CSRF, limites e transacoes sao os de producao, sobre o banco de teste. Os
testes `test_confirmacao_*` cobrem a rota publica, que so precisa do token.
"""

import logging
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import httpx2
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, event, func, select, text
from sqlalchemy.orm import Session, sessionmaker

from integration.authenticated_client import ORIGIN
from integration.conftest import POLITICA_DE_TESTE, apagar_conta
from integration.conta_completa import (
    SEGREDO_DE_ABUSO,
    ContaDeTeste,
    conta_gravada,
    contar_linhas,
)
from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_engine
from kairyaquest.main import app
from kairyaquest.modules.flashcards.dependencies import (
    get_ai_policy,
    get_flashcards_provider,
)
from kairyaquest.modules.flashcards.models import FlashcardSuggestion
from kairyaquest.modules.privacy.models import AccountDeletion
from kairyaquest.modules.tutoring.dependencies import get_tutoria
from kairyaquest.modules.tutoring.service import Tutoria
from kairyaquest.modules.users.auth_crypto import token_digest
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE, issue_csrf
from kairyaquest.modules.users.auth_dependencies import get_auth_configuration
from kairyaquest.modules.users.auth_domain import (
    AuthTokenPurpose,
    EmailIntentionState,
)
from kairyaquest.modules.users.auth_models import (
    AuthRateBucket,
    AuthSession,
    EmailIntention,
    UserCredential,
)
from kairyaquest.modules.users.auth_service import issue_token
from kairyaquest.modules.users.auth_sessions import issue_session_for_user
from kairyaquest.modules.users.models import User

AGORA = datetime(2026, 12, 11, 12, tzinfo=UTC)
PEDIDO = "/api/me/deletion-request"
CONFIRMACAO = "/api/account-deletion/confirm"
OPERACAO = "8919239c-e994-438c-923f-a7ad43c37426"
MISSAO = {
    "instructions": "Ler",
    "completion_criterion": "Resumo",
    "difficulty": 2,
    "estimated_minutes": 30,
    "deadline": "2026-12-14T12:00:00Z",
}
SUGESTAO = {
    "operation_id": OPERACAO,
    "subject": "Unicode",
    "source_text": "Um texto",
    "count": 1,
}
CONFIG = ConfiguracaoDeAuth(
    _env_file=None,
    auth_public_origin=ORIGIN,
    auth_csrf_secret="c" * 32,
    auth_abuse_secret=SEGREDO_DE_ABUSO,
    auth_request_email_per_hour=3,
    auth_request_origin_per_hour=20,
    email_enabled=True,
    email_provider="resend",
    email_api_key="chave-ficticia",
    email_from="kairya@example.org",
    email_public_base_url="https://example.org",
    email_daily_limit=1,
    email_monthly_limit=1,
)

Entrar = Callable[[ContaDeTeste], TestClient]
Fabrica = sessionmaker[Session]


def _cliente() -> TestClient:
    """Um navegador sem cookie; um defeito vira `500`, e nao excecao no teste."""
    return TestClient(
        app,
        base_url=ORIGIN,
        headers={"Origin": ORIGIN},
        raise_server_exceptions=False,
    )


def _usar_config(**mudancas: Any) -> None:
    config = CONFIG.model_copy(update=mudancas)
    app.dependency_overrides[get_auth_configuration] = lambda: config


@pytest.fixture
def entrar(fabrica: Fabrica, banco_migrado: Engine) -> Iterator[Entrar]:
    """Um cliente novo com a sessao da conta e a prova CSRF dela."""

    def abrir(conta: ContaDeTeste) -> TestClient:
        with fabrica() as s:
            _, cookie, _ = issue_session_for_user(
                s,
                user_id=conta.id,
                credential_generation=1,
                config=CONFIG,
                clock=lambda: AGORA,
            )
            s.commit()
        return _com_sessao(cookie)

    anteriores = app.dependency_overrides.copy()
    app.dependency_overrides[get_engine] = lambda: banco_migrado
    app.dependency_overrides[get_clock] = lambda: lambda: AGORA
    _usar_config()
    try:
        yield abrir
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)
        with fabrica() as s:
            s.execute(
                delete(AuthRateBucket).where(
                    AuthRateBucket.scope.like("account_deletion_%")
                )
            )
            s.commit()


def _com_sessao(cookie: str) -> TestClient:
    cliente = _cliente()
    cliente.cookies.set(SESSION_COOKIE, cookie, domain="testserver.local", path="/")
    cliente.headers["X-CSRF-Token"] = issue_csrf(
        context="session:" + token_digest(cookie), secret=b"c" * 32, now=AGORA
    )
    return cliente


@pytest.fixture
def ana(fabrica: Fabrica, banco_migrado: Engine) -> Iterator[ContaDeTeste]:
    with _conta(banco_migrado, "ana@example.org") as conta:
        yield conta


@pytest.fixture
def bia(fabrica: Fabrica, banco_migrado: Engine) -> Iterator[ContaDeTeste]:
    with _conta(banco_migrado, "bia@example.org") as conta:
        yield conta


@contextmanager
def _conta(
    engine: Engine, email: str, *, completa: bool = False
) -> Iterator[ContaDeTeste]:
    with conta_gravada(engine, email=email, agora=AGORA, completa=completa) as conta:
        try:
            yield conta
        finally:
            with engine.begin() as conexao:
                conexao.execute(
                    delete(AccountDeletion).where(
                        AccountDeletion.account_id == conta.account_id
                    )
                )


def _intencoes(fabrica: Fabrica, conta: ContaDeTeste) -> list[EmailIntention]:
    with fabrica() as s:
        return list(
            s.scalars(select(EmailIntention).where(EmailIntention.user_id == conta.id))
        )


def _escopos_de_limite(fabrica: Fabrica) -> dict[str, int]:
    with fabrica() as s:
        linhas = s.execute(
            select(AuthRateBucket.scope, AuthRateBucket.count).where(
                AuthRateBucket.scope.like("account_deletion_%")
            )
        )
        return {escopo: total for escopo, total in linhas}


def _existe(fabrica: Fabrica, conta: ContaDeTeste) -> bool:
    with fabrica() as s:
        return s.scalar(select(User.id).where(User.id == conta.id)) is not None


def _exigir_401(resposta: httpx2.Response) -> None:
    assert resposta.status_code == 401, resposta.text
    assert resposta.json()["code"] == "authentication_required"
    assert resposta.headers["cache-control"] == "private, no-store"


# --- Pedido


def test_pedido_aceito_grava_uma_intencao(
    entrar: Entrar, ana: ContaDeTeste, fabrica: Fabrica
) -> None:
    r = entrar(ana).post(PEDIDO, json={})
    assert (r.status_code, r.json()) == (202, {"status": "accepted"})
    assert r.headers.get_list("cache-control") == ["private, no-store"]
    (intencao,) = _intencoes(fabrica, ana)
    assert intencao.purpose == AuthTokenPurpose.ACCOUNT_DELETION
    assert intencao.state == EmailIntentionState.PENDING
    assert intencao.expires_at == AGORA + timedelta(minutes=30)
    assert _existe(fabrica, ana)


def test_pedido_sem_sessao_e_401(entrar: Entrar) -> None:
    _exigir_401(_cliente().post(PEDIDO, json={}))


@pytest.mark.parametrize(
    "cabecalho", [{"X-CSRF-Token": "forjado"}, {"Origin": "https://evil.example.org"}]
)
def test_pedido_sem_prova_csrf_e_403(
    entrar: Entrar, ana: ContaDeTeste, fabrica: Fabrica, cabecalho: dict[str, str]
) -> None:
    r = entrar(ana).post(PEDIDO, json={}, headers=cabecalho)
    assert (r.status_code, r.json()["code"]) == (403, "csrf_rejected")
    assert _intencoes(fabrica, ana) == []


@pytest.mark.parametrize("corpo", [{"email": "outra@example.org"}, {"extra": 1}, []])
def test_pedido_com_campo_extra_e_422(
    entrar: Entrar, ana: ContaDeTeste, fabrica: Fabrica, corpo: object
) -> None:
    r = entrar(ana).post(PEDIDO, json=corpo)
    assert r.status_code == 422
    assert _intencoes(fabrica, ana) == []


def test_quarto_pedido_na_hora_e_429_so_para_a_conta(
    entrar: Entrar, ana: ContaDeTeste, bia: ContaDeTeste, fabrica: Fabrica
) -> None:
    cliente = entrar(ana)
    respostas = [cliente.post(PEDIDO, json={}) for _ in range(4)]
    assert [r.status_code for r in respostas] == [202, 202, 202, 429]
    assert respostas[-1].json()["code"] == "auth_rate_limited"
    assert int(respostas[-1].headers["retry-after"]) > 0
    assert len(_intencoes(fabrica, ana)) == 3
    # Alunos na mesma rede dividem o IP: a origem nao conta.
    assert _escopos_de_limite(fabrica) == {"account_deletion_request.email": 3}
    assert entrar(bia).post(PEDIDO, json={}).status_code == 202


def test_pedido_sem_email_configurado_e_503_e_nao_gasta_o_limite(
    entrar: Entrar, ana: ContaDeTeste, fabrica: Fabrica
) -> None:
    cliente = entrar(ana)
    _usar_config(email_enabled=False)
    r = cliente.post(PEDIDO, json={})
    assert (r.status_code, r.json()) == (
        503,
        {"detail": "envio de e-mail indisponivel", "code": "email_unavailable"},
    )
    assert _intencoes(fabrica, ana) == []
    assert _escopos_de_limite(fabrica) == {}
    _usar_config()
    assert [cliente.post(PEDIDO, json={}).status_code for _ in range(3)] == [202] * 3


# --- Conta que some no meio de uma requisicao


@contextmanager
def _apos_commit(acao: Callable[[], bool]) -> Iterator[list[bool]]:
    """Roda `acao` depois de cada commit, ate ela dizer que agiu.

    E o ponto em que a requisicao solta as travas: a exclusao entra ali sem
    threads nem espera. Devolve uma lista com um item quando agiu.
    """
    agiu: list[bool] = []
    ocupado = False

    def ao_commitar(_session: Session) -> None:
        nonlocal ocupado
        if ocupado or agiu:
            return
        ocupado = True
        try:
            if acao():
                agiu.append(True)
        finally:
            ocupado = False

    event.listen(Session, "after_commit", ao_commitar)
    try:
        yield agiu
    finally:
        event.remove(Session, "after_commit", ao_commitar)


@pytest.mark.parametrize(
    ("metodo", "rota", "corpo"),
    [
        pytest.param("GET", "/api/me", None, id="assertion-error"),
        pytest.param("GET", "/api/me/export", None, id="exportacao"),
        pytest.param("PATCH", "/api/me", {"locale": "en"}, id="perfil"),
        pytest.param(
            "PATCH", "/api/me/preferences", {"intensity": "firm"}, id="preferencias"
        ),
        pytest.param("POST", "/api/missions", MISSAO, id="integrity-error"),
        pytest.param(
            "POST",
            "/api/tutoring/messages",
            {"client_message_id": OPERACAO, "content": "Oi"},
            id="tutoria",
        ),
        pytest.param("POST", "/api/flashcards/suggestions", SUGESTAO, id="sugestoes"),
    ],
)
def test_conta_excluida_depois_da_autenticacao_e_401(
    entrar: Entrar,
    ana: ContaDeTeste,
    fabrica: Fabrica,
    tutoria: Tutoria,
    metodo: str,
    rota: str,
    corpo: dict[str, object] | None,
) -> None:
    cliente = entrar(ana)
    app.dependency_overrides[get_tutoria] = lambda: tutoria
    app.dependency_overrides[get_ai_policy] = lambda: POLITICA_DE_TESTE
    app.dependency_overrides[get_flashcards_provider] = lambda: None

    def excluir() -> bool:
        apagar_conta(fabrica, ana.id, clock=lambda: AGORA)
        return True

    with _apos_commit(excluir) as agiu:
        resposta = cliente.request(metodo, rota, json=corpo)
    assert agiu == [True]
    _exigir_401(resposta)
    assert not _existe(fabrica, ana)


def test_sugestao_sem_provedor_com_a_conta_excluida_no_meio_e_401(
    entrar: Entrar, ana: ContaDeTeste, fabrica: Fabrica
) -> None:
    """A conta some entre a reserva e a transacao que a devolveria."""
    cliente = entrar(ana)
    app.dependency_overrides[get_ai_policy] = lambda: POLITICA_DE_TESTE
    app.dependency_overrides[get_flashcards_provider] = lambda: None

    def excluir_depois_da_reserva() -> bool:
        with fabrica() as s:
            reservadas = s.scalar(
                select(func.count())
                .select_from(FlashcardSuggestion)
                .where(FlashcardSuggestion.user_id == ana.id)
            )
        if not reservadas:
            return False
        apagar_conta(fabrica, ana.id, clock=lambda: AGORA)
        return True

    with _apos_commit(excluir_depois_da_reserva) as agiu:
        resposta = cliente.post("/api/flashcards/suggestions", json=SUGESTAO)
    assert agiu == [True]
    _exigir_401(resposta)


def _esperar_alguem_atras_de(fabrica: Fabrica, pid: int) -> None:
    prazo = time.monotonic() + 10
    with fabrica() as observador:
        while time.monotonic() < prazo:
            presos = observador.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity"
                    " WHERE :pid = ANY(pg_blocking_pids(pid))"
                ),
                {"pid": pid},
            )
            observador.rollback()
            if presos:
                return
            time.sleep(0.01)
    pytest.fail("a requisicao nao esperou pela trava de users")


@pytest.mark.parametrize(
    ("metodo", "rota", "corpo"),
    [
        pytest.param("POST", "/api/missions", MISSAO, id="gravacao"),
        pytest.param("PATCH", "/api/me", {"locale": "en"}, id="perfil"),
    ],
)
def test_escrita_retida_na_trava_da_exclusao_e_401(
    entrar: Entrar,
    ana: ContaDeTeste,
    fabrica: Fabrica,
    metodo: str,
    rota: str,
    corpo: dict[str, object],
) -> None:
    cliente = entrar(ana)
    with fabrica() as exclusao, ThreadPoolExecutor(max_workers=1) as executor:
        pid = exclusao.execute(text("SELECT pg_backend_pid()")).scalar_one()
        exclusao.execute(select(User.id).where(User.id == ana.id).with_for_update())
        futuro = executor.submit(cliente.request, metodo, rota, json=corpo)
        try:
            _esperar_alguem_atras_de(fabrica, pid)
            for modelo in (AuthSession, UserCredential):
                exclusao.execute(delete(modelo).where(modelo.user_id == ana.id))
            exclusao.execute(delete(User).where(User.id == ana.id))
            exclusao.commit()
        finally:
            # Solta a trava se algo falhou acima: sem isso o executor nao termina.
            exclusao.rollback()
        _exigir_401(futuro.result(timeout=10))


def test_erro_de_integridade_com_a_conta_viva_continua_500(
    entrar: Entrar, ana: ContaDeTeste, fabrica: Fabrica, banco_migrado: Engine
) -> None:
    cliente = entrar(ana)
    with banco_migrado.begin() as conexao:
        conexao.execute(
            text(
                "ALTER TABLE missions ADD CONSTRAINT ck_so_deste_teste"
                " CHECK (instructions <> 'Ler') NOT VALID"
            )
        )
    try:
        r = cliente.post("/api/missions", json=MISSAO)
    finally:
        with banco_migrado.begin() as conexao:
            conexao.execute(
                text("ALTER TABLE missions DROP CONSTRAINT ck_so_deste_teste")
            )
    assert r.status_code == 500
    assert cliente.get("/api/me").status_code == 200


# --- Confirmacao


def _token(
    fabrica: Fabrica, conta: ContaDeTeste, *, emitido_em: datetime = AGORA
) -> str:
    with fabrica() as s:
        token = issue_token(
            s,
            user_id=conta.id,
            purpose=AuthTokenPurpose.ACCOUNT_DELETION,
            credential_generation=1,
            clock=lambda: emitido_em,
        )
        s.commit()
    assert token is not None
    return token


def _visitante() -> TestClient:
    """Sem sessao: a prova CSRF vem da pre-sessao, como na pagina do link."""
    cliente = _cliente()
    csrf = cliente.get("/api/auth/csrf")
    assert csrf.status_code == 200
    cliente.headers["X-CSRF-Token"] = csrf.json()["csrf_token"]
    return cliente


def _cookies_apagados(resposta: httpx2.Response) -> set[str]:
    return {
        valor.split("=", 1)[0]
        for valor in resposta.headers.get_list("set-cookie")
        if "Max-Age=0" in valor
    }


def test_confirmacao_so_com_a_pre_sessao_exclui_a_conta(
    entrar: Entrar, ana: ContaDeTeste, bia: ContaDeTeste, fabrica: Fabrica
) -> None:
    r = _visitante().post(CONFIRMACAO, json={"token": _token(fabrica, ana)})
    assert (r.status_code, r.json()) == (
        200,
        {"status": "deleted", "account_id": str(ana.account_id)},
    )
    assert r.headers.get_list("cache-control") == ["private, no-store"]
    assert r.headers.get_list("set-cookie") == []
    assert not _existe(fabrica, ana)
    assert _existe(fabrica, bia)


def test_confirmacao_com_token_vencido_ou_inexistente_e_o_mesmo_400(
    entrar: Entrar, ana: ContaDeTeste, fabrica: Fabrica
) -> None:
    vencido = _token(fabrica, ana, emitido_em=AGORA - timedelta(minutes=30))
    respostas = [
        _visitante().post(CONFIRMACAO, json={"token": token})
        for token in (vencido, "inexistente")
    ]
    assert [r.status_code for r in respostas] == [400, 400]
    assert respostas[0].json()["code"] == "invalid_auth_token"
    assert respostas[0].content == respostas[1].content
    assert _existe(fabrica, ana)


@pytest.mark.parametrize(
    "cabecalho", [{"X-CSRF-Token": ""}, {"Origin": "https://evil.example.org"}]
)
def test_confirmacao_sem_prova_csrf_e_403(
    entrar: Entrar, ana: ContaDeTeste, fabrica: Fabrica, cabecalho: dict[str, str]
) -> None:
    r = _visitante().post(
        CONFIRMACAO, json={"token": _token(fabrica, ana)}, headers=cabecalho
    )
    assert (r.status_code, r.json()["code"]) == (403, "csrf_rejected")
    assert _existe(fabrica, ana)


def test_confirmacao_por_get_e_405_e_nao_apaga(
    entrar: Entrar, ana: ContaDeTeste, fabrica: Fabrica
) -> None:
    r = _visitante().get(CONFIRMACAO, params={"token": _token(fabrica, ana)})
    assert r.status_code == 405
    assert _existe(fabrica, ana)


def test_confirmacao_tem_limite_so_por_origem(
    entrar: Entrar, ana: ContaDeTeste, fabrica: Fabrica
) -> None:
    _usar_config(auth_request_origin_per_hour=2)
    cliente = _visitante()
    codigos = [
        cliente.post(CONFIRMACAO, json={"token": token}).status_code
        for token in ("a", "b", _token(fabrica, ana))
    ]
    assert codigos == [400, 400, 429]
    assert _escopos_de_limite(fabrica) == {"account_deletion_confirmation.origin": 2}
    assert _existe(fabrica, ana)


def test_confirmacao_limpa_os_cookies_da_conta_excluida_e_na_repeticao(
    entrar: Entrar, ana: ContaDeTeste, fabrica: Fabrica
) -> None:
    cliente = entrar(ana)
    cookie = cliente.cookies[SESSION_COOKIE]
    token = _token(fabrica, ana)
    primeira = cliente.post(CONFIRMACAO, json={"token": token})
    assert primeira.status_code == 200
    assert SESSION_COOKIE in _cookies_apagados(primeira)
    assert SESSION_COOKIE not in cliente.cookies

    # A resposta se perdeu na rede: o navegador ainda tem o cookie antigo.
    repetida = _com_sessao(cookie).post(CONFIRMACAO, json={"token": token})
    assert (repetida.status_code, repetida.json()) == (200, primeira.json())
    assert SESSION_COOKIE in _cookies_apagados(repetida)


def test_confirmacao_preserva_a_sessao_de_outra_conta(
    entrar: Entrar, ana: ContaDeTeste, bia: ContaDeTeste, fabrica: Fabrica
) -> None:
    cliente = entrar(bia)
    r = cliente.post(CONFIRMACAO, json={"token": _token(fabrica, ana)})
    assert (r.status_code, UUID(r.json()["account_id"])) == (200, ana.account_id)
    assert _cookies_apagados(r) == set()
    me = cliente.get("/api/me")
    assert (me.status_code, me.json()["account_id"]) == (200, str(bia.account_id))


def test_repetir_o_link_da_o_mesmo_sucesso_sem_sessao_e_com_outra_conta(
    entrar: Entrar, ana: ContaDeTeste, bia: ContaDeTeste, fabrica: Fabrica
) -> None:
    corpo = {"token": _token(fabrica, ana)}
    primeira = _visitante().post(CONFIRMACAO, json=corpo)
    da_bia = entrar(bia)
    repetidas = [c.post(CONFIRMACAO, json=corpo) for c in (_visitante(), da_bia)]
    assert primeira.status_code == 200
    assert [(r.status_code, r.json()) for r in repetidas] == [
        (200, primeira.json())
    ] * 2
    assert _cookies_apagados(repetidas[1]) == set()
    me = da_bia.get("/api/me")
    assert (me.status_code, me.json()["account_id"]) == (200, str(bia.account_id))


def _exclusoes_no_log(caplog: pytest.LogCaptureFixture) -> list[object]:
    return [
        r.__dict__["account_id"]
        for r in caplog.records
        if r.getMessage() == "account_deleted"
    ]


@contextmanager
def _registro_que_falha(engine: Engine, momento: str) -> Iterator[None]:
    """O PostgreSQL recusa o registro da exclusao, no `INSERT` ou so no `COMMIT`."""
    with engine.begin() as conexao:
        conexao.execute(
            text(
                "CREATE FUNCTION falha_deste_teste() RETURNS trigger LANGUAGE plpgsql"
                " AS $$ BEGIN RAISE EXCEPTION 'falha injetada'; END $$"
            )
        )
        conexao.execute(
            text(
                "CREATE CONSTRAINT TRIGGER falha_deste_teste AFTER INSERT"
                " ON account_deletions DEFERRABLE INITIALLY "
                f"{momento} FOR EACH ROW EXECUTE FUNCTION falha_deste_teste()"
            )
        )
    try:
        yield
    finally:
        with engine.begin() as conexao:
            conexao.execute(text("DROP FUNCTION falha_deste_teste() CASCADE"))


@pytest.mark.parametrize("momento", ["IMMEDIATE", "DEFERRED"])
def test_confirmacao_que_falha_nao_apaga_nada_e_o_link_segue_valendo(
    entrar: Entrar,
    fabrica: Fabrica,
    banco_migrado: Engine,
    caplog: pytest.LogCaptureFixture,
    momento: str,
) -> None:
    with _conta(banco_migrado, "ana@example.org", completa=True) as ana:
        cliente = entrar(ana)
        corpo = {"token": _token(fabrica, ana)}
        antes = contar_linhas(banco_migrado, ana)
        with (
            caplog.at_level(logging.INFO, logger="kairyaquest"),
            _registro_que_falha(banco_migrado, momento),
        ):
            falha = cliente.post(CONFIRMACAO, json=corpo)
        assert falha.status_code == 500
        assert _cookies_apagados(falha) == set()
        assert contar_linhas(banco_migrado, ana) == antes
        assert _exclusoes_no_log(caplog) == []
        assert cliente.get("/api/me").status_code == 200

        with caplog.at_level(logging.INFO, logger="kairyaquest"):
            sucesso = cliente.post(CONFIRMACAO, json=corpo)
        assert sucesso.status_code == 200
        assert set(contar_linhas(banco_migrado, ana).values()) == {0}
        assert _exclusoes_no_log(caplog) == [ana.account_id]
        registros = [f"{r.getMessage()} {r.__dict__}" for r in caplog.records]
        for proibido in (corpo["token"], ana.email):
            assert not [r for r in registros if proibido in r]


@pytest.mark.parametrize("extra", [{}, {"email": "ana@example.org"}])
def test_confirmacao_recusada_com_422_nao_devolve_o_token(
    entrar: Entrar, extra: dict[str, str]
) -> None:
    token = "segredo" * 20 if not extra else "segredo"
    r = _visitante().post(CONFIRMACAO, json={"token": token} | extra)
    assert r.status_code == 422
    assert "segredo" not in r.text
    assert "ana@example.org" not in r.text
