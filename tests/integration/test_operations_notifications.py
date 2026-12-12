"""A fila dos avisos no PostgreSQL real, atras dos e-mails de conta."""

import logging
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, delete, select, text, update
from sqlalchemy.orm import Session, sessionmaker

from integration.conftest import apagar_conta
from integration.conta_completa import ContaDeTeste, conta_gravada
from integration.operacao import (
    CONTATO,
    Remetente,
    config_de_operacao,
    em,
    limpar_operacao,
)
from kairyaquest.core.config import ConfiguracaoDeOperacao
from kairyaquest.modules.operations.domain import NotificationKind, Screen, Signal
from kairyaquest.modules.operations.models import (
    AlertCounter,
    NotificationEmail,
    UserFeedback,
)
from kairyaquest.modules.operations.notifications import (
    dispatch_next_notification,
    enqueue,
    last_access,
    retention_key,
)
from kairyaquest.modules.users import email_delivery as delivery
from kairyaquest.modules.users.auth_domain import AccountState, EmailIntentionState
from kairyaquest.modules.users.auth_models import (
    AuthRateBucket,
    AuthSession,
    UserCredential,
)
from kairyaquest.modules.users.auth_service import request_password_reset
from kairyaquest.modules.users.email_delivery import (
    DeliveryState,
    DispatchResult,
    EmailMessage,
    dispatch_email_intention,
)
from kairyaquest.modules.users.models import User

Fabrica = sessionmaker[Session]
AGORA = em("2026-12-12T15:00:00Z")
PRIMEIRO = NotificationKind.RETENTION_FIRST


@pytest.fixture(autouse=True)
def _limpa(banco_migrado: Engine, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    # A memoria de "ja avisei nesta janela" e do processo.
    monkeypatch.setattr(delivery, "_reported_windows", {})
    limpar_operacao(banco_migrado)
    yield
    limpar_operacao(banco_migrado)


@pytest.fixture
def ana(banco_migrado: Engine, fabrica: Fabrica) -> Iterator[ContaDeTeste]:
    with conta_gravada(
        banco_migrado,
        email="ana@example.org",
        agora=em("2026-01-01T12:00:00Z"),
        completa=False,
    ) as criada:
        yield criada


def _despachar(
    fabrica: Fabrica,
    remetente: Remetente,
    *,
    agora: datetime = AGORA,
    config: ConfiguracaoDeOperacao | None = None,
) -> DispatchResult:
    return dispatch_next_notification(
        fabrica,
        remetente,
        config=config or config_de_operacao(),
        clock=lambda: agora,
    )


def _enfileirar(
    fabrica: Fabrica,
    conta: ContaDeTeste,
    kind: NotificationKind = PRIMEIRO,
    *,
    agora: datetime = AGORA,
) -> UUID:
    with fabrica() as s:
        if kind is NotificationKind.ALERT_DIGEST:
            novo = enqueue(
                s, kind=kind, dedupe_key=f"alerts:{uuid4()}", clock=lambda: agora
            )
            assert novo is not None
            s.add(
                AlertCounter(
                    signal=Signal.HTTP_5XX, hour_start=agora, count=7, reported_in=novo
                )
            )
        elif kind is NotificationKind.FEEDBACK:
            opiniao = UserFeedback(
                user_id=conta.id,
                operation_id=uuid4(),
                body="Segredo do aluno",
                screen=Screen.JOURNAL,
                created_at=agora,
            )
            s.add(opiniao)
            s.flush()
            novo = enqueue(
                s,
                kind=kind,
                dedupe_key=f"feedback:{opiniao.id}",
                user_id=conta.id,
                feedback_id=opiniao.id,
                clock=lambda: agora,
            )
        else:
            acesso = last_access(s, conta.id)
            assert acesso is not None
            novo = enqueue(
                s,
                kind=kind,
                dedupe_key=retention_key(kind, conta.account_id, acesso),
                user_id=conta.id,
                clock=lambda: agora,
            )
        s.commit()
    assert novo is not None
    return novo


def _linha(fabrica: Fabrica, aviso: UUID) -> NotificationEmail:
    with fabrica() as s:
        return s.get_one(NotificationEmail, aviso)


def _gastar(fabrica: Fabrica, escopo: str, inicio: datetime, quantos: int) -> None:
    with fabrica() as s:
        s.add(
            AuthRateBucket(
                scope=f"email_delivery.{escopo}",
                key_hash=delivery._BUDGET_KEY,
                window_start=inicio,
                expires_at=inicio + timedelta(days=31),
                count=quantos,
            )
        )
        s.commit()


def _pedir_senha(fabrica: Fabrica, conta: ContaDeTeste) -> None:
    with fabrica() as s:
        request_password_reset(s, email=conta.email, clock=lambda: AGORA)
        s.commit()


def test_enfileirar_duas_vezes_a_mesma_chave_grava_uma(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    primeiro = _enfileirar(fabrica, ana)
    with fabrica() as s:
        linha = s.get_one(NotificationEmail, primeiro)
        assert (
            enqueue(
                s,
                kind=PRIMEIRO,
                dedupe_key=linha.dedupe_key,
                user_id=ana.id,
                clock=lambda: AGORA,
            )
            is None
        )
        s.commit()
        assert s.scalars(select(NotificationEmail.id)).all() == [primeiro]
    assert (linha.state, linha.attempts) == (EmailIntentionState.PENDING, 0)
    assert linha.created_at == linha.available_at == AGORA


def test_envia_o_aviso_com_a_data_do_despacho_e_grava_o_aceite(
    fabrica: Fabrica, ana: ContaDeTeste, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    aviso = _enfileirar(fabrica, ana, agora=AGORA - timedelta(days=5))
    remetente = Remetente()
    # 02:30 UTC ainda e o dia anterior em Sao Paulo.
    agora = em("2026-12-13T02:30:00Z")
    assert _despachar(fabrica, remetente, agora=agora) is DispatchResult.SENT
    (mensagem,) = remetente.mensagens
    assert mensagem.recipient == ana.email
    assert mensagem.subject.endswith("11 de janeiro de 2027")
    assert "https://study.example.org." in mensagem.body
    linha = _linha(fabrica, aviso)
    assert (linha.state, linha.sent_at, linha.attempts) == (
        EmailIntentionState.SENT,
        agora,
        1,
    )
    assert linha.lease_id is None and linha.lease_expires_at is None
    assert _despachar(fabrica, remetente, agora=agora) is DispatchResult.IDLE
    assert ana.email not in caplog.text


def test_segundo_aviso_promete_sete_dias_e_segue_o_idioma(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    with fabrica() as s:
        s.execute(update(User).where(User.id == ana.id).values(locale="en"))
        s.commit()
    _enfileirar(fabrica, ana, NotificationKind.RETENTION_SECOND)
    remetente = Remetente()
    assert _despachar(fabrica, remetente) is DispatchResult.SENT
    assert remetente.mensagens[0].subject.endswith("December 19, 2026")


def test_ordem_entre_avisos(fabrica: Fabrica, ana: ContaDeTeste) -> None:
    """Inatividade, alerta, opiniao, mesmo com a opiniao mais antiga."""
    for atraso, kind in enumerate(
        (
            NotificationKind.FEEDBACK,
            NotificationKind.ALERT_DIGEST,
            NotificationKind.RETENTION_SECOND,
            NotificationKind.RETENTION_FIRST,
        )
    ):
        _enfileirar(fabrica, ana, kind, agora=AGORA - timedelta(minutes=10 - atraso))
    remetente = Remetente()
    for _ in range(4):
        assert _despachar(fabrica, remetente) is DispatchResult.SENT
    assert [m.recipient for m in remetente.mensagens] == [
        ana.email,
        ana.email,
        CONTATO,
        CONTATO,
    ]
    assert [m.subject for m in remetente.mensagens[2:]] == [
        "[KairyaQuest] Resumo de alertas",
        "[KairyaQuest] Opinião: Diário",
    ]
    assert "http_5xx: 7" in remetente.mensagens[2].body
    assert f"Conta: {ana.account_id}" in remetente.mensagens[3].body
    assert "Segredo do aluno" in remetente.mensagens[3].body


def test_avisos_param_antes_do_teto_do_dia_e_a_conta_segue(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    _gastar(fabrica, "daily", em("2026-12-12"), 30)
    aviso = _enfileirar(fabrica, ana)
    _pedir_senha(fabrica, ana)
    remetente = Remetente()
    assert _despachar(fabrica, remetente) is DispatchResult.UNCONFIGURED
    assert remetente.mensagens == []
    linha = _linha(fabrica, aviso)
    assert (linha.state, linha.attempts) == (EmailIntentionState.PENDING, 0)
    assert (
        dispatch_email_intention(
            fabrica, remetente, clock=lambda: AGORA, config=config_de_operacao()
        )
        is DispatchResult.SENT
    )
    # No dia seguinte o aviso sai.
    amanha = AGORA + timedelta(days=1)
    assert _despachar(fabrica, remetente, agora=amanha) is DispatchResult.SENT


def test_opinioes_nao_gastam_a_cota_dos_alertas(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    # 50 por dia, 20 reservados: as opinioes param em 35 - 20 = 15 dos 30 avisos.
    _gastar(fabrica, "daily", em("2026-12-12"), 14)
    remetente = Remetente()
    for _ in range(2):
        _enfileirar(fabrica, ana, NotificationKind.FEEDBACK)
    assert _despachar(fabrica, remetente) is DispatchResult.SENT
    assert _despachar(fabrica, remetente) is DispatchResult.UNCONFIGURED
    _enfileirar(fabrica, ana, NotificationKind.ALERT_DIGEST)
    assert _despachar(fabrica, remetente) is DispatchResult.SENT
    # A opiniao que sobrou espera o dia seguinte.
    amanha = AGORA + timedelta(days=1)
    assert _despachar(fabrica, remetente, agora=amanha) is DispatchResult.SENT
    assert len(remetente.mensagens) == 3


def test_avisos_param_antes_do_teto_do_mes_sem_gastar_o_dia(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    _gastar(fabrica, "monthly", em("2026-12-01"), 700)
    _enfileirar(fabrica, ana)
    assert _despachar(fabrica, Remetente()) is DispatchResult.UNCONFIGURED
    with fabrica() as s:
        assert (
            s.scalars(
                select(AuthRateBucket.count).where(
                    AuthRateBucket.scope == "email_delivery.daily"
                )
            ).all()
            == []
        )


def test_cota_esgotada_avisa_uma_vez_por_janela(
    fabrica: Fabrica, ana: ContaDeTeste, caplog: pytest.LogCaptureFixture
) -> None:
    _gastar(fabrica, "daily", em("2026-12-12"), 50)
    _enfileirar(fabrica, ana)
    _pedir_senha(fabrica, ana)
    config = config_de_operacao()
    remetente = Remetente()

    def eventos() -> list[tuple[str, str]]:
        return [
            (r.levelname, str(r.__dict__["limit"]))
            for r in caplog.records
            if r.__dict__.get("event") == "email_budget_exhausted"
        ]

    for _ in range(3):
        _despachar(fabrica, remetente)
        dispatch_email_intention(fabrica, remetente, clock=lambda: AGORA, config=config)
    # A parada dos avisos e a dos e-mails de conta sao fatos diferentes.
    assert eventos() == [("WARNING", "notices_daily"), ("WARNING", "daily")]
    assert remetente.mensagens == []

    _gastar(fabrica, "daily", em("2026-12-13"), 50)
    _despachar(fabrica, remetente, agora=AGORA + timedelta(days=1))
    assert eventos()[2:] == [("WARNING", "notices_daily")]


def test_sem_transacao_nem_trava_durante_o_envio(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    aviso = _enfileirar(fabrica, ana)

    def conferir(_mensagem: EmailMessage) -> None:
        with fabrica() as s:
            s.execute(text("SET LOCAL lock_timeout = '100ms'"))
            linha = s.get_one(NotificationEmail, aviso, with_for_update=True)
            s.get_one(UserCredential, ana.id, with_for_update=True)
            assert linha.state is EmailIntentionState.SENDING
            assert linha.lease_expires_at == AGORA + timedelta(seconds=60)
            assert linha.sent_at is None

    remetente = Remetente(ao_enviar=conferir)
    assert _despachar(fabrica, remetente) is DispatchResult.SENT
    assert len(remetente.mensagens) == 1


def test_dois_consumidores_enviam_uma_vez(fabrica: Fabrica, ana: ContaDeTeste) -> None:
    _enfileirar(fabrica, ana)
    remetente = Remetente()
    with ThreadPoolExecutor(max_workers=2) as executor:
        resultados = [
            f.result(15)
            for f in [executor.submit(_despachar, fabrica, remetente) for _ in range(2)]
        ]
    assert sorted(resultados) == [DispatchResult.IDLE, DispatchResult.SENT]
    assert len(remetente.mensagens) == 1


def test_lease_vencida_tenta_de_novo_e_a_viva_nao(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    aviso = _enfileirar(fabrica, ana)

    def cair(_mensagem: EmailMessage) -> None:
        raise RuntimeError("queda depois do envio")

    with pytest.raises(RuntimeError, match="queda"):
        _despachar(fabrica, Remetente(ao_enviar=cair))
    assert _linha(fabrica, aviso).state is EmailIntentionState.SENDING

    remetente = Remetente()
    assert _despachar(fabrica, remetente) is DispatchResult.IDLE
    depois = AGORA + timedelta(seconds=60)
    assert _despachar(fabrica, remetente, agora=depois) is DispatchResult.SENT
    assert _linha(fabrica, aviso).attempts == 2


def test_falha_passageira_reagenda_e_a_terceira_encerra(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    aviso = _enfileirar(fabrica, ana)
    remetente = Remetente(DeliveryState.TEMPORARY_FAILURE)
    agora = AGORA
    for tentativa in (1, 2):
        assert (
            _despachar(fabrica, remetente, agora=agora)
            is DispatchResult.RETRY_SCHEDULED
        )
        linha = _linha(fabrica, aviso)
        assert linha.state is EmailIntentionState.PENDING
        assert linha.available_at == agora + timedelta(minutes=tentativa)
        assert _despachar(fabrica, remetente, agora=agora) is DispatchResult.IDLE
        agora = linha.available_at
    assert _despachar(fabrica, remetente, agora=agora) is DispatchResult.FAILED
    linha = _linha(fabrica, aviso)
    assert (linha.state, linha.attempts, linha.sent_at) == (
        EmailIntentionState.FAILED,
        3,
        None,
    )
    assert linha.last_error_code == "provider_unavailable"
    # O dia da falha, que a retencao usa para tentar de novo so no seguinte.
    assert linha.available_at == agora


def test_recusa_permanente_encerra_na_primeira(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    aviso = _enfileirar(fabrica, ana)
    remetente = Remetente(DeliveryState.PERMANENT_FAILURE)
    assert _despachar(fabrica, remetente) is DispatchResult.FAILED
    linha = _linha(fabrica, aviso)
    assert (linha.state, linha.sent_at) == (EmailIntentionState.FAILED, None)
    assert linha.last_error_code == "provider_rejected"


def test_lease_vencida_na_ultima_tentativa_nao_envia_a_quarta(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    aviso = _enfileirar(fabrica, ana)
    with fabrica() as s:
        linha = s.get_one(NotificationEmail, aviso)
        linha.state = EmailIntentionState.SENDING
        linha.attempts = 3
        linha.lease_id, linha.lease_expires_at = uuid4(), AGORA
        s.commit()
    remetente = Remetente()
    assert _despachar(fabrica, remetente) is DispatchResult.FAILED
    assert remetente.mensagens == []
    linha = _linha(fabrica, aviso)
    assert (linha.state, linha.last_error_code) == (
        EmailIntentionState.FAILED,
        "attempt_limit",
    )


def test_resultado_tardio_nao_sobrescreve_outra_lease(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    aviso = _enfileirar(fabrica, ana)
    nova = uuid4()

    def retomar(_mensagem: EmailMessage) -> None:
        with fabrica() as s:
            s.execute(
                update(NotificationEmail)
                .where(NotificationEmail.id == aviso)
                .values(lease_id=nova)
            )
            s.commit()

    assert _despachar(fabrica, Remetente(ao_enviar=retomar)) is DispatchResult.IDLE
    linha = _linha(fabrica, aviso)
    assert (linha.state, linha.lease_id) == (EmailIntentionState.SENDING, nova)


def test_conta_apagada_durante_o_envio_nao_quebra_a_gravacao(
    fabrica: Fabrica, ana: ContaDeTeste
) -> None:
    _enfileirar(fabrica, ana)
    remetente = Remetente(
        ao_enviar=lambda _m: apagar_conta(fabrica, ana.id, clock=lambda: AGORA)
    )
    assert _despachar(fabrica, remetente) is DispatchResult.IDLE
    with fabrica() as s:
        assert s.scalars(select(NotificationEmail)).all() == []


def _sem_credencial(s: Session, conta: ContaDeTeste) -> None:
    s.execute(delete(UserCredential).where(UserCredential.user_id == conta.id))


def _desativada(s: Session, conta: ContaDeTeste) -> None:
    s.execute(
        update(User).where(User.id == conta.id).values(state=AccountState.DISABLED)
    )


def _voltou(s: Session, conta: ContaDeTeste) -> None:
    s.add(
        AuthSession(
            user_id=conta.id,
            auth_secret_hash=uuid4().hex,
            revocation_secret_hash=uuid4().hex,
            credential_generation=1,
            created_at=AGORA,
            last_seen_at=AGORA,
            idle_expires_at=AGORA + timedelta(days=1),
            expires_at=AGORA + timedelta(days=1),
        )
    )


@pytest.mark.parametrize("mudar", [_sem_credencial, _desativada, _voltou])
def test_aviso_de_quem_nao_esta_mais_inativo_e_cancelado(
    fabrica: Fabrica,
    ana: ContaDeTeste,
    mudar: Callable[[Session, ContaDeTeste], None],
) -> None:
    aviso = _enfileirar(fabrica, ana)
    with fabrica() as s:
        mudar(s, ana)
        s.commit()
    remetente = Remetente()
    assert _despachar(fabrica, remetente) is DispatchResult.EXPIRED
    assert remetente.mensagens == []
    assert _linha(fabrica, aviso).state is EmailIntentionState.CANCELLED
    with fabrica() as s:
        # Cancelar nao gasta cota.
        assert (
            s.scalars(
                select(AuthRateBucket).where(
                    AuthRateBucket.scope.like("email_delivery.%")
                )
            ).all()
            == []
        )


@pytest.mark.parametrize(
    ("kind", "troca"),
    [
        (NotificationKind.RETENTION_FIRST, {"retention_enabled": False}),
        (
            NotificationKind.ALERT_DIGEST,
            {"alerts_enabled": False},
        ),
        (
            NotificationKind.FEEDBACK,
            {"alerts_enabled": False, "contact_email": None},
        ),
        (NotificationKind.RETENTION_FIRST, {"email_enabled": False}),
    ],
)
def test_desligado_deixa_o_aviso_na_fila(
    fabrica: Fabrica, ana: ContaDeTeste, kind: NotificationKind, troca: dict[str, Any]
) -> None:
    aviso = _enfileirar(fabrica, ana, kind)
    remetente = Remetente()
    resultado = _despachar(fabrica, remetente, config=config_de_operacao(**troca))
    assert resultado in (DispatchResult.IDLE, DispatchResult.UNCONFIGURED)
    assert remetente.mensagens == []
    assert _linha(fabrica, aviso).state is EmailIntentionState.PENDING


def test_resumo_que_falha_de_vez_registra_erro_e_outro_aviso_nao(
    fabrica: Fabrica, ana: ContaDeTeste, caplog: pytest.LogCaptureFixture
) -> None:
    remetente = Remetente(DeliveryState.PERMANENT_FAILURE)
    for kind in (PRIMEIRO, NotificationKind.ALERT_DIGEST):
        _enfileirar(fabrica, ana, kind)
        assert _despachar(fabrica, remetente) is DispatchResult.FAILED
    falhas = [
        r.levelname
        for r in caplog.records
        if r.__dict__.get("event") == "alert_digest_failed"
    ]
    assert falhas == ["ERROR"]
    assert CONTATO not in caplog.text
