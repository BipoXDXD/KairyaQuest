"""A exclusao da conta: apaga tudo do aluno, nada dos outros, uma vez so."""

import json
import logging
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, delete, func, inspect, select
from sqlalchemy.orm import Session, sessionmaker

from integration.conftest import POLITICA_DE_TESTE
from integration.conta_completa import (
    SEGREDO_DE_ABUSO,
    ContaDeTeste,
    conta_gravada,
    contar_linhas,
    ler_linhas,
)
from integration.palco_da_exclusao import (
    AGORA,
    antes_de,
    comeca_com,
    confirmar,
    emitir_link,
    nova_missao,
    outra_aba,
    trava_do_usuario,
)
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.log import JsonLogFormatter
from kairyaquest.core.request_context import bind_request_context
from kairyaquest.modules.ai_usage.domain import AIRequestKind, AIReservationState
from kairyaquest.modules.ai_usage.models import AIReservationRecord, AIUsageBucket
from kairyaquest.modules.ai_usage.service import mark_ai_dispatched, reserve_ai_request
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.privacy.deletion_service import (
    DELETION_RECORD_RETENTION,
    log_account_deleted,
)
from kairyaquest.modules.privacy.models import AccountDeletion
from kairyaquest.modules.users.auth_abuse import (
    delete_auth_limits,
    pseudonymize_identifier,
)
from kairyaquest.modules.users.auth_crypto import token_digest
from kairyaquest.modules.users.auth_errors import InvalidAuthTokenError
from kairyaquest.modules.users.auth_google import (
    GoogleUserIdentity,
    authenticate_or_register_google,
)
from kairyaquest.modules.users.auth_models import (
    AuthRateBucket,
    UserCredential,
    UserOAuthIdentity,
)
from kairyaquest.modules.users.auth_service import register_account
from kairyaquest.modules.users.models import User

Fabrica = sessionmaker[Session]
CHAVE = SEGREDO_DE_ABUSO.encode()
JANELA = timedelta(seconds=84)


# As contas pedem `fabrica` so pela ordem da limpeza (ver `conta_gravada`).
@pytest.fixture
def ana(banco_migrado: Engine, fabrica: Fabrica) -> Iterator[ContaDeTeste]:
    with conta_gravada(banco_migrado, email="ana@example.org", agora=AGORA) as criada:
        yield criada


@pytest.fixture
def bia(banco_migrado: Engine, fabrica: Fabrica) -> Iterator[ContaDeTeste]:
    with conta_gravada(banco_migrado, email="bia@example.org", agora=AGORA) as criada:
        yield criada


@pytest.fixture(autouse=True)
def _sem_registros(banco_migrado: Engine) -> Iterator[None]:
    yield
    with banco_migrado.begin() as conexao:
        conexao.execute(delete(AccountDeletion))


def _registros(engine: Engine) -> list[tuple[UUID, str, datetime]]:
    with Session(engine) as s:
        return [
            (r.account_id, r.token_hash, r.deleted_at)
            for r in s.scalars(select(AccountDeletion).order_by("deleted_at"))
        ]


def _excluir(fabrica: Fabrica, token: str) -> UUID:
    with fabrica() as s:
        account_id = confirmar(s, token)
        s.commit()
    return account_id


def test_apaga_um_aluno_e_nao_toca_no_outro(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste, bia: ContaDeTeste
) -> None:
    token = emitir_link(banco_migrado, ana)
    antes = ler_linhas(banco_migrado, bia)
    assert all(antes.values())
    assert all(contar_linhas(banco_migrado, ana).values())

    assert _excluir(fabrica, token) == ana.account_id

    assert set(contar_linhas(banco_migrado, ana).values()) == {0}
    assert ler_linhas(banco_migrado, bia) == antes
    assert _registros(banco_migrado) == [(ana.account_id, token_digest(token), AGORA)]
    with banco_migrado.connect() as conexao:
        colunas = inspect(conexao).get_columns("account_deletions")
    assert {c["name"] for c in colunas} == {"account_id", "token_hash", "deleted_at"}


def test_nao_commita(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    token = emitir_link(banco_migrado, ana)
    antes = contar_linhas(banco_migrado, ana)
    with fabrica() as s:
        confirmar(s, token)
    assert contar_linhas(banco_migrado, ana) == antes
    assert _registros(banco_migrado) == []


def test_repetir_o_link_devolve_a_mesma_conta_sem_gravar_de_novo(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    token = emitir_link(banco_migrado, ana)
    _excluir(fabrica, token)
    registros = _registros(banco_migrado)

    with fabrica() as s:
        # Muito depois do prazo do link: quem responde e o registro.
        repetida = confirmar(s, token, clock=lambda: AGORA + timedelta(days=3))
        s.commit()

    assert repetida == ana.account_id
    assert _registros(banco_migrado) == registros


def test_outro_link_da_conta_ja_excluida_e_invalido(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    usado, outro = emitir_link(banco_migrado, ana), emitir_link(banco_migrado, ana)
    _excluir(fabrica, usado)
    with fabrica() as s, pytest.raises(InvalidAuthTokenError):
        confirmar(s, outro)


@pytest.mark.parametrize("com_volta", [False, True], ids=["direto", "com_savepoint"])
def test_falha_no_ultimo_delete_reverte_tudo_e_o_link_segue_valendo(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste, com_volta: bool
) -> None:
    token = emitir_link(banco_migrado, ana)
    esperado = contar_linhas(banco_migrado, ana)
    novas: list[int] = []

    def criar_uma_vez() -> None:
        if not novas:
            with outra_aba(banco_migrado) as aba:
                novas.append(nova_missao(aba, ana.id).id)

    def falhar() -> None:
        raise RuntimeError("falha injetada")

    with pytest.raises(RuntimeError, match="falha injetada"), fabrica() as s:
        if com_volta:
            # Uma missao nova antes da trava de `users` obriga a voltar ao savepoint.
            antes_de(s, trava_do_usuario, criar_uma_vez)
        antes_de(s, comeca_com("DELETE FROM users"), falhar)
        confirmar(s, token)

    assert len(novas) == com_volta
    esperado["missions"] += len(novas)
    assert contar_linhas(banco_migrado, ana) == esperado
    assert _registros(banco_migrado) == []
    assert _excluir(fabrica, token) == ana.account_id
    assert set(contar_linhas(banco_migrado, ana).values()) == {0}


def test_registro_vencido_sai_na_proxima_exclusao(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste
) -> None:
    assert timedelta(days=245) == DELETION_RECORD_RETENTION
    token = emitir_link(banco_migrado, ana)
    vencido, vigente = uuid4(), uuid4()
    with fabrica() as s:
        for conta, dias in ((vencido, 246), (vigente, 244)):
            s.add(
                AccountDeletion(
                    account_id=conta,
                    token_hash=conta.hex,
                    deleted_at=AGORA - timedelta(days=dias),
                )
            )
        s.commit()
    _excluir(fabrica, token)
    assert [r[0] for r in _registros(banco_migrado)] == [vigente, ana.account_id]


def _limite(scope: str, valor: str) -> AuthRateBucket:
    return AuthRateBucket(
        scope=scope,
        key_hash=pseudonymize_identifier(valor, secret=CHAVE),
        window_start=AGORA,
        count=1,
        expires_at=AGORA + timedelta(hours=1),
    )


def test_limites_da_conta_somem_e_os_de_origem_ficam(session: Session) -> None:
    conta = str(uuid4())
    session.add_all(
        [
            _limite("login.email", "ana@example.org"),
            _limite("password_reset.email", "ana@example.org"),
            _limite("data_export.email", conta),
            _limite("login.origin", "203.0.113.7"),
            _limite("login.email", "bia@example.org"),
        ]
    )
    session.flush()

    # Como a credencial guarda o endereco de entrega, com maiusculas.
    delete_auth_limits(session, identifiers=("Ana@Example.org", conta), secret=CHAVE)

    assert set(
        (scope, key_hash)
        for scope, key_hash in session.execute(
            select(AuthRateBucket.scope, AuthRateBucket.key_hash)
        )
    ) == {
        ("login.origin", pseudonymize_identifier("203.0.113.7", secret=CHAVE)),
        ("login.email", pseudonymize_identifier("bia@example.org", secret=CHAVE)),
    }


def _com_senha(s: Session, conta: ContaDeTeste, _subject: str) -> None:
    register_account(
        s,
        email=conta.email,
        password="OutraSenhaForte!1",
        display_name="Ana",
        clock=lambda: AGORA,
    )


def _com_google(s: Session, conta: ContaDeTeste, subject: str) -> None:
    authenticate_or_register_google(
        s,
        identity=GoogleUserIdentity(
            subject=subject,
            email=conta.email,
            display_name="Ana",
            email_verified=True,
        ),
        config=ConfiguracaoDeAuth(_env_file=None),
        clock=lambda: AGORA,
    )


@pytest.mark.parametrize("cadastrar", [_com_senha, _com_google])
def test_o_mesmo_email_cria_outra_conta_sem_historico(
    fabrica: Fabrica,
    banco_migrado: Engine,
    ana: ContaDeTeste,
    cadastrar: Callable[[Session, ContaDeTeste, str], None],
) -> None:
    with fabrica() as s:
        subject = s.scalars(
            select(UserOAuthIdentity.provider_subject).where(
                UserOAuthIdentity.user_id == ana.id
            )
        ).one()
    _excluir(fabrica, emitir_link(banco_migrado, ana))
    with fabrica() as s:
        cadastrar(s, ana, subject)
        s.commit()
        nova = s.scalars(
            select(User)
            .join(UserCredential, UserCredential.user_id == User.id)
            .where(UserCredential.canonical_email == ana.email)
        ).one()
        try:
            assert nova.account_id != ana.account_id
            assert nova.id != ana.id
            assert not s.scalar(
                select(func.count())
                .select_from(Mission)
                .where(Mission.user_id == nova.id)
            )
        finally:
            s.execute(delete(User).where(User.id == nova.id))
            s.commit()


def test_log_da_exclusao_tem_so_o_account_id(
    fabrica: Fabrica,
    banco_migrado: Engine,
    ana: ContaDeTeste,
    caplog: pytest.LogCaptureFixture,
) -> None:
    token = emitir_link(banco_migrado, ana)
    caplog.set_level(logging.DEBUG, logger="kairyaquest")
    with bind_request_context(request_id="req-exclusao"):
        log_account_deleted(_excluir(fabrica, token))
        linhas = [JsonLogFormatter().format(r) for r in caplog.records]
    registros: list[dict[str, Any]] = [json.loads(linha) for linha in linhas]
    (registro,) = [r for r in registros if r["message"] == "account_deleted"]
    assert registro["event"] == "account_deleted"
    assert registro["account_id"] == str(ana.account_id)
    assert registro["request_id"] == "req-exclusao"
    tudo = caplog.text + "".join(linhas)
    for segredo in (ana.email, "Ana", token, token_digest(token)):
        assert segredo not in tudo


def test_chamada_de_ia_em_voo_devolve_a_vaga_global(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste, bia: ContaDeTeste
) -> None:
    def reservar(conta: ContaDeTeste) -> None:
        with fabrica() as s:
            reserva = reserve_ai_request(
                s,
                user_id=conta.id,
                kind=AIRequestKind.CHAT,
                operation_id=f"em-voo-{conta.id}",
                fingerprint="em-voo",
                estimated_input_tokens=10,
                max_output_tokens=10,
                policy=POLITICA_DE_TESTE,
                clock=lambda: AGORA,
            )
            mark_ai_dispatched(
                s,
                reservation_id=reserva.id,
                clock=lambda: AGORA,
                response_window=JANELA,
            )
            s.commit()

    def vagas() -> int:
        with fabrica() as s:
            return s.scalars(
                select(AIUsageBucket.active).where(
                    AIUsageBucket.key == "global:concurrency"
                )
            ).one()

    # A vaga da Bia denuncia uma devolucao dupla.
    reservar(bia)
    antes = vagas()
    reservar(ana)
    assert vagas() == antes + 1
    _excluir(fabrica, emitir_link(banco_migrado, ana))
    assert vagas() == antes == 1


def test_exclusao_com_reserva_vencida_nao_devolve_a_vaga_de_novo(
    fabrica: Fabrica, banco_migrado: Engine, ana: ContaDeTeste, bia: ContaDeTeste
) -> None:
    def reservar(conta: ContaDeTeste, agora: datetime) -> UUID:
        with fabrica() as s:
            reserva = reserve_ai_request(
                s,
                user_id=conta.id,
                kind=AIRequestKind.CHAT,
                operation_id=f"vencida-{conta.id}",
                fingerprint="vencida",
                estimated_input_tokens=50,
                max_output_tokens=100,
                policy=POLITICA_DE_TESTE,
                clock=lambda: agora,
            )
            s.commit()
            return reserva.id

    def contadores_globais() -> dict[str, tuple[int, int, int]]:
        with fabrica() as s:
            return {
                b.key: (b.requests, b.tokens, b.active)
                for b in s.scalars(
                    select(AIUsageBucket).where(AIUsageBucket.key.startswith("global:"))
                )
            }

    da_ana = reservar(ana, AGORA)
    with fabrica() as s:
        mark_ai_dispatched(
            s, reservation_id=da_ana, clock=lambda: AGORA, response_window=JANELA
        )
        s.commit()
    # A reserva da Bia recolhe a vaga da Ana e ocupa a propria.
    reservar(bia, AGORA + JANELA)
    with fabrica() as s:
        vencida = s.get_one(AIReservationRecord, da_ana)
        assert vencida.state is AIReservationState.EXPIRED
    antes = contadores_globais()
    assert antes["global:concurrency"] == (0, 0, 1)
    (do_dia,) = [v for k, v in antes.items() if k.startswith("global:day:")]
    assert do_dia == (2, 300, 0)

    _excluir(fabrica, emitir_link(banco_migrado, ana))
    assert contadores_globais() == antes
