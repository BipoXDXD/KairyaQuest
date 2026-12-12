"""Despacho real no PostgreSQL, com transporte exclusivo do harness."""

import multiprocessing
import re
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from multiprocessing.connection import Connection
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, delete, select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session, sessionmaker
from starlette.testclient import TestClient

from kairyaquest import main
from kairyaquest.core.clock import system_now
from kairyaquest.core.config import ConfiguracaoDeEmail
from kairyaquest.core.database import create_engine_from_url
from kairyaquest.modules.users import auth_service
from kairyaquest.modules.users import email_delivery as delivery
from kairyaquest.modules.users import email_worker as worker_module
from kairyaquest.modules.users.auth_crypto import token_digest, verify_password
from kairyaquest.modules.users.auth_domain import (
    AccountState,
    AuthTokenPurpose,
    EmailIntentionState,
)
from kairyaquest.modules.users.auth_errors import InvalidAuthTokenError
from kairyaquest.modules.users.auth_models import (
    AuthRateBucket,
    AuthToken,
    EmailIntention,
    UserCredential,
)
from kairyaquest.modules.users.email_delivery import DeliveryResult, EmailMessage
from kairyaquest.modules.users.models import User

NOW = datetime(2026, 12, 4, 15, tzinfo=UTC)
PASSWORD = "EmailEntregaForte!1"


@pytest.fixture(autouse=True)
def email_factory(fabrica: sessionmaker[Session]) -> Iterator[sessionmaker[Session]]:
    with fabrica() as session:
        session.execute(
            delete(AuthRateBucket).where(AuthRateBucket.scope.like("email_delivery.%"))
        )
        session.commit()
    try:
        yield fabrica
    finally:
        with fabrica() as session:
            session.execute(
                delete(User).where(User.display_name == "A3 entrega durável")
            )
            session.execute(
                delete(AuthRateBucket).where(
                    AuthRateBucket.scope.like("email_delivery.%")
                )
            )
            session.commit()


def _account(
    factory: sessionmaker[Session],
    *,
    purpose: AuthTokenPurpose = AuthTokenPurpose.EMAIL_VERIFICATION,
    now: datetime = NOW,
) -> tuple[int, UUID]:
    with factory() as session:
        email = f"a3-{uuid4()}@example.org"
        auth_service.register_account(
            session,
            email=email,
            password=PASSWORD,
            display_name="A3 entrega durável",
            clock=lambda: now,
        )
        credential = session.scalars(
            select(UserCredential).where(UserCredential.canonical_email == email)
        ).one()
        intention = session.scalars(
            select(EmailIntention).where(EmailIntention.user_id == credential.user_id)
        ).one()
        if purpose == AuthTokenPurpose.PASSWORD_RESET:
            intention.purpose = purpose
            intention.expires_at = now + timedelta(minutes=30)
            user = session.get(User, credential.user_id)
            assert user is not None
            user.state = AccountState.ACTIVE
            credential.email_verified_at = now
        session.commit()
        return credential.user_id, intention.id


def _intention(session: Session, identifier: UUID) -> EmailIntention:
    value = session.get(EmailIntention, identifier)
    assert value is not None
    return value


def _credential(session: Session, identifier: int) -> UserCredential:
    value = session.get(UserCredential, identifier)
    assert value is not None
    return value


def _user(session: Session, identifier: int) -> User:
    value = session.get(User, identifier)
    assert value is not None
    return value


def _config(**changes: object) -> ConfiguracaoDeEmail:
    values: dict[str, Any] = {
        "email_enabled": True,
        "email_api_key": "re_fake_harness_only",
        "email_from": "noreply@example.org",
        "email_public_base_url": "https://study.example.org",
        "email_daily_limit": 100,
        "email_monthly_limit": 1000,
    }
    values.update(changes)
    return ConfiguracaoDeEmail(_env_file=None, **values)


def _token(body: str) -> str:
    found = re.search(r"#token=([A-Za-z0-9_-]+)", body)
    assert found is not None
    return found.group(1)


class RecordingSender:
    def __init__(
        self,
        callback: Callable[[EmailMessage], None] | None,
        state: str,
    ) -> None:
        self.messages: list[EmailMessage] = []
        self.callback = callback
        self.state = delivery.DeliveryState(state)

    def send(self, message: EmailMessage) -> DeliveryResult:
        self.messages.append(message)
        if self.callback is not None:
            self.callback(message)
        return DeliveryResult(
            state=self.state,
            provider_id=UUID("8d355695-bd8e-47b3-b989-e7377fde3333")
            if self.state == delivery.DeliveryState.ACCEPTED
            else None,
        )


def _sender(
    *, callback: Callable[[EmailMessage], None] | None = None, state: str = "accepted"
) -> RecordingSender:
    return RecordingSender(callback, state)


def test_despatch_commita_digest_e_lease_antes_de_enviar_sem_travas(
    email_factory: sessionmaker[Session],
    caplog: pytest.LogCaptureFixture,
) -> None:
    user_id, intention_id = _account(email_factory)
    secrets: list[str] = []

    def inspect(message: EmailMessage) -> None:
        token = _token(message.body)
        secrets.append(token)
        assert token not in repr(message)
        assert "/account/verify-email#token=" in message.body
        with email_factory() as session:
            session.execute(text("SET LOCAL lock_timeout = '100ms'"))
            credential = session.get(UserCredential, user_id, with_for_update=True)
            intention = session.get(EmailIntention, intention_id, with_for_update=True)
            assert credential is not None and intention is not None
            assert intention.state == EmailIntentionState.SENDING
            assert intention.attempts == 1
            assert intention.lease_expires_at == NOW + timedelta(seconds=60)
            stored = session.scalars(select(AuthToken)).one()
            assert stored.token_hash == token_digest(token)
            assert stored.expires_at == NOW + timedelta(days=1)
            for table in ("auth_tokens", "email_intentions", "auth_rate_buckets"):
                assert token not in str(
                    session.execute(text(f"SELECT row_to_json(t) FROM {table} t")).all()
                )

    sender = _sender(callback=inspect)
    result = delivery.dispatch_email_intention(
        email_factory, sender, clock=lambda: NOW, config=_config()
    )
    assert result == delivery.DispatchResult.SENT
    assert len(secrets) == 1
    assert secrets[0] not in caplog.text
    with email_factory() as session:
        intention = session.get(EmailIntention, intention_id)
        assert intention is not None
        assert intention.state == EmailIntentionState.SENT
        assert intention.sent_at == NOW
        assert intention.lease_id is None and intention.lease_expires_at is None
        auth_service.confirm_email(session, token=secrets[0], clock=lambda: NOW)
        session.commit()
    with email_factory() as session:
        with pytest.raises(InvalidAuthTokenError):
            auth_service.confirm_email(session, token=secrets[0], clock=lambda: NOW)
        assert _user(session, user_id).state == AccountState.ACTIVE


@pytest.mark.parametrize(
    "changes",
    [
        {"email_enabled": False},
        {"email_api_key": None},
        {"email_from": None},
        {"email_public_base_url": None},
        {"email_daily_limit": 0},
        {"email_monthly_limit": 0},
    ],
)
def test_configuracao_ausente_nao_consome_intencao_token_ou_cota(
    email_factory: sessionmaker[Session],
    changes: dict[str, object],
) -> None:
    _user_id, intention_id = _account(email_factory)
    sender = _sender()
    assert (
        delivery.dispatch_email_intention(
            email_factory, sender, clock=lambda: NOW, config=_config(**changes)
        )
        == delivery.DispatchResult.UNCONFIGURED
    )
    assert sender.messages == []
    with email_factory() as session:
        intention = session.get(EmailIntention, intention_id)
        assert intention is not None
        assert intention.state == EmailIntentionState.PENDING
        assert intention.attempts == 0
        assert session.scalars(select(AuthToken)).all() == []
        assert session.scalars(select(AuthRateBucket)).all() == []


def test_intencao_expirada_nao_gera_token_nem_envia(
    email_factory: sessionmaker[Session],
) -> None:
    _user_id, intention_id = _account(email_factory)
    sender = _sender()
    assert (
        delivery.dispatch_email_intention(
            email_factory,
            sender,
            clock=lambda: NOW + timedelta(days=1),
            config=_config(),
        )
        == delivery.DispatchResult.EXPIRED
    )
    with email_factory() as session:
        assert _intention(session, intention_id).state == EmailIntentionState.EXPIRED
        assert session.scalars(select(AuthToken)).all() == []
        assert session.scalars(select(AuthRateBucket)).all() == []
    assert sender.messages == []


@pytest.mark.parametrize("change", ["generation", "disabled", "already_verified"])
def test_credencial_inelegivel_cancela_intencao_sem_emitir_token(
    email_factory: sessionmaker[Session], change: str
) -> None:
    user_id, intention_id = _account(email_factory)
    with email_factory() as session:
        if change == "generation":
            _credential(session, user_id).security_generation = 2
        else:
            _user(session, user_id).state = (
                AccountState.DISABLED if change == "disabled" else AccountState.ACTIVE
            )
        session.commit()
    sender = _sender()
    assert (
        delivery.dispatch_email_intention(
            email_factory, sender, clock=lambda: NOW, config=_config()
        )
        == delivery.DispatchResult.EXPIRED
    )
    with email_factory() as session:
        assert _intention(session, intention_id).state == EmailIntentionState.CANCELLED
        assert session.scalars(select(AuthToken)).all() == []
    assert sender.messages == []


def test_dois_consumidores_nao_despacham_a_mesma_lease_viva(
    email_factory: sessionmaker[Session],
) -> None:
    _account(email_factory)
    entered, release = threading.Event(), threading.Event()

    def block(_message: EmailMessage) -> None:
        entered.set()
        assert release.wait(10)

    first, second = _sender(callback=block), _sender()
    config = _config()
    with ThreadPoolExecutor(max_workers=1) as executor:
        future = executor.submit(
            delivery.dispatch_email_intention,
            email_factory,
            first,
            clock=lambda: NOW,
            config=config,
        )
        try:
            assert entered.wait(10)
            assert (
                delivery.dispatch_email_intention(
                    email_factory, second, clock=lambda: NOW, config=config
                )
                == delivery.DispatchResult.IDLE
            )
        finally:
            release.set()
        assert future.result(timeout=10) == delivery.DispatchResult.SENT
    assert len(first.messages) == 1 and second.messages == []


def test_queda_apos_envio_preserva_custo_e_retoma_lease_sem_duplicar_reset(
    email_factory: sessionmaker[Session],
) -> None:
    user_id, intention_id = _account(
        email_factory, purpose=AuthTokenPurpose.PASSWORD_RESET
    )
    sent: list[str] = []

    def crash(message: EmailMessage) -> None:
        sent.append(_token(message.body))
        raise RuntimeError("queda simulada após aceite")

    with pytest.raises(RuntimeError, match="queda simulada"):
        delivery.dispatch_email_intention(
            email_factory,
            _sender(callback=crash),
            clock=lambda: NOW,
            config=_config(),
        )
    with email_factory() as session:
        assert _intention(session, intention_id).state == EmailIntentionState.SENDING
        assert sorted(session.scalars(select(AuthRateBucket.count)).all()) == [1, 1]
    sender = _sender()
    assert (
        delivery.dispatch_email_intention(
            email_factory,
            sender,
            clock=lambda: NOW + timedelta(seconds=60),
            config=_config(),
        )
        == delivery.DispatchResult.SENT
    )
    sent.append(_token(sender.messages[0].body))
    assert sent[0] != sent[1]
    assert "/account/reset-password#token=" in sender.messages[0].body
    with email_factory() as session:
        assert sorted(session.scalars(select(AuthRateBucket.count)).all()) == [2, 2]
        assert {t.expires_at for t in session.scalars(select(AuthToken))} == {
            NOW + timedelta(minutes=30)
        }
        auth_service.reset_password(
            session,
            token=sent[0],
            password="NovaSenhaEmailForte!2",
            clock=lambda: NOW,
        )
        session.commit()
    with email_factory() as session:
        with pytest.raises(InvalidAuthTokenError):
            auth_service.reset_password(
                session,
                token=sent[1],
                password="OutraSenhaEmailForte!3",
                clock=lambda: NOW,
            )
        credential = session.get(UserCredential, user_id)
        assert credential is not None and credential.security_generation == 2
        assert verify_password("NovaSenhaEmailForte!2", credential.password_hash)


def test_falhas_tem_retry_limitado_e_nao_estendem_validade_da_intencao(
    email_factory: sessionmaker[Session],
) -> None:
    _user_id, intention_id = _account(email_factory)
    sender = _sender(state="temporary_failure")
    now = NOW

    def clock() -> datetime:
        return now

    for attempt in range(1, 4):
        result = delivery.dispatch_email_intention(
            email_factory, sender, clock=clock, config=_config()
        )
        assert result == (
            delivery.DispatchResult.RETRY_SCHEDULED
            if attempt < 3
            else delivery.DispatchResult.FAILED
        )
        with email_factory() as session:
            intention = session.get(EmailIntention, intention_id)
            assert intention is not None and intention.attempts == attempt
            assert intention.lease_id is None
            assert intention.last_error_code == "provider_unavailable"
            if attempt < 3:
                assert intention.state == EmailIntentionState.PENDING
                assert intention.available_at > now
                assert (
                    delivery.dispatch_email_intention(
                        email_factory, sender, clock=clock, config=_config()
                    )
                    == delivery.DispatchResult.IDLE
                )
                now = intention.available_at
            else:
                assert intention.state == EmailIntentionState.FAILED
    assert len(sender.messages) == 3
    assert (
        delivery.dispatch_email_intention(
            email_factory, sender, clock=lambda: now, config=_config()
        )
        == delivery.DispatchResult.IDLE
    )


@pytest.mark.parametrize("limited", ["email_daily_limit", "email_monthly_limit"])
def test_reserva_de_cota_e_duravel_e_recusa_sem_token_ou_tentativa(
    email_factory: sessionmaker[Session], limited: str
) -> None:
    _account(email_factory)
    config = _config(**{limited: 1})
    first = _sender()
    assert (
        delivery.dispatch_email_intention(
            email_factory, first, clock=lambda: NOW, config=config
        )
        == delivery.DispatchResult.SENT
    )
    _user_id, intention_id = _account(email_factory)
    second = _sender()
    assert (
        delivery.dispatch_email_intention(
            email_factory, second, clock=lambda: NOW, config=config
        )
        == delivery.DispatchResult.UNCONFIGURED
    )
    assert second.messages == []
    with email_factory() as session:
        intention = session.get(EmailIntention, intention_id)
        assert intention is not None and intention.attempts == 0
        assert intention.state == EmailIntentionState.PENDING
        assert len(session.scalars(select(AuthToken)).all()) == 1
        assert sorted(session.scalars(select(AuthRateBucket.count)).all()) == [1, 1]


def test_cadastros_em_massa_nao_gastam_o_email_de_quem_troca_a_senha(
    email_factory: sessionmaker[Session],
) -> None:
    config = _config(email_daily_limit=5, email_reserved_daily=4)
    sender = _sender()

    def dispatch() -> delivery.DispatchResult:
        return delivery.dispatch_email_intention(
            email_factory, sender, clock=lambda: NOW, config=config
        )

    for _ in range(4):
        _account(email_factory, now=NOW - timedelta(minutes=1))
    # Metade da reserva fica para senha e exclusao: 5 - 4 // 2 = 3 cadastros.
    assert [dispatch() for _ in range(4)] == [
        *[delivery.DispatchResult.SENT] * 3,
        delivery.DispatchResult.UNCONFIGURED,
    ]
    # O cadastro que ficou esperando e mais antigo e nao segura a fila.
    _account(email_factory, purpose=AuthTokenPurpose.PASSWORD_RESET)
    assert dispatch() is delivery.DispatchResult.SENT
    assert sender.messages[-1].subject == "Redefina sua senha"
    assert dispatch() is delivery.DispatchResult.UNCONFIGURED


def test_releitura_antes_do_http_recusa_reset_que_mudou_geracao(
    email_factory: sessionmaker[Session],
) -> None:
    user_id, intention_id = _account(
        email_factory, purpose=AuthTokenPurpose.PASSWORD_RESET
    )
    calls = 0

    def factory() -> Session:
        nonlocal calls
        calls += 1
        if calls == 2:
            with email_factory() as session:
                token = auth_service.issue_token(
                    session,
                    user_id=user_id,
                    purpose=AuthTokenPurpose.PASSWORD_RESET,
                    credential_generation=1,
                    clock=lambda: NOW,
                )
                assert token is not None
                auth_service.reset_password(
                    session,
                    token=token,
                    password="NovaSenhaEmailForte!2",
                    clock=lambda: NOW,
                )
                session.commit()
        return email_factory()

    sender = _sender()
    assert (
        delivery.dispatch_email_intention(
            factory, sender, clock=lambda: NOW, config=_config()
        )
        == delivery.DispatchResult.EXPIRED
    )
    assert sender.messages == []
    with email_factory() as session:
        assert _intention(session, intention_id).state == EmailIntentionState.CANCELLED
        assert _credential(session, user_id).security_generation == 2


def test_cota_independente_de_abuso_nao_apaga_contadores_existentes(
    email_factory: sessionmaker[Session],
) -> None:
    _account(email_factory)
    with email_factory() as session:
        session.add(
            AuthRateBucket(
                scope="login-email",
                key_hash="hash-pseudonimo",
                window_start=NOW,
                count=4,
                expires_at=NOW + timedelta(minutes=1),
            )
        )
        session.commit()
    try:
        assert (
            delivery.dispatch_email_intention(
                email_factory, _sender(), clock=lambda: NOW, config=_config()
            )
            == delivery.DispatchResult.SENT
        )
        with email_factory() as session:
            assert (
                session.scalar(
                    select(AuthRateBucket.count).where(
                        AuthRateBucket.scope == "login-email"
                    )
                )
                == 4
            )
    finally:
        with email_factory() as session:
            session.execute(
                delete(AuthRateBucket).where(AuthRateBucket.scope == "login-email")
            )
            session.commit()


def test_consumidor_envia_e_para_sem_esperar_intervalo_de_poll(
    email_factory: sessionmaker[Session],
) -> None:
    _account(email_factory)
    sent = threading.Event()
    sender = _sender(callback=lambda message: sent.set())
    worker = worker_module.EmailWorker(
        email_factory, sender, config=_config(), clock=lambda: NOW, poll_seconds=60
    )
    worker.start()
    try:
        assert sent.wait(10)
    finally:
        start = time.monotonic()
        assert worker.stop(join_seconds=2)
        assert time.monotonic() - start < 3
    assert len(sender.messages) == 1


def test_parada_tem_join_limitado_mesmo_com_transporte_em_andamento(
    email_factory: sessionmaker[Session],
) -> None:
    _account(email_factory)
    _account(email_factory)
    sent, release = threading.Event(), threading.Event()

    def block(_message: EmailMessage) -> None:
        sent.set()
        assert release.wait(10)

    sender = _sender(callback=block)
    worker = worker_module.EmailWorker(
        email_factory,
        sender,
        config=_config(),
        clock=lambda: NOW,
        poll_seconds=60,
    )
    worker.start()
    try:
        assert sent.wait(10)
        start = time.monotonic()
        assert worker.stop(join_seconds=0.01) is False
        assert time.monotonic() - start < 1
    finally:
        release.set()
        assert worker.stop(join_seconds=2)
    assert len(sender.messages) == 1
    with email_factory() as session:
        pending = session.scalars(
            select(EmailIntention).where(
                EmailIntention.state == EmailIntentionState.PENDING
            )
        ).one()
        assert pending.attempts == 0
        assert len(session.scalars(select(AuthToken)).all()) == 1


def _process_dispatch(url: str, connection: Connection) -> None:
    """Outro processo usa somente PostgreSQL e um transporte em memória."""
    engine = create_engine_from_url(url)
    try:
        factory = sessionmaker(bind=engine, expire_on_commit=False)

        def hold(_message: EmailMessage) -> None:
            connection.send("sending")
            if not connection.poll(15) or connection.recv() != "release":
                raise RuntimeError("harness não liberou transporte")

        result = delivery.dispatch_email_intention(
            factory,
            _sender(callback=hold),
            config=_config(email_daily_limit=1),
            clock=lambda: NOW,
        )
        connection.send(result.value)
    finally:
        engine.dispose()
        connection.close()


def test_cota_e_lease_sao_compartilhadas_com_outro_processo(
    email_factory: sessionmaker[Session],
) -> None:
    first_user, _first_intention = _account(email_factory)
    _account(email_factory)
    with email_factory() as session:
        engine = session.get_bind()
        assert isinstance(engine, Engine)
        url = engine.url.render_as_string(hide_password=False)
    context = multiprocessing.get_context("spawn")
    parent, child = context.Pipe()
    process = context.Process(target=_process_dispatch, args=(url, child))
    process.start()
    child.close()
    released = False
    try:
        assert parent.poll(15)
        assert parent.recv() == "sending"
        sender = _sender()
        assert (
            delivery.dispatch_email_intention(
                email_factory,
                sender,
                config=_config(email_daily_limit=1),
                clock=lambda: NOW,
            )
            == delivery.DispatchResult.UNCONFIGURED
        )
        with email_factory() as session:
            assert len(session.scalars(select(AuthToken)).all()) == 1
            assert sorted(session.scalars(select(AuthRateBucket.count)).all()) == [1, 1]
            pending = session.scalars(
                select(EmailIntention).where(
                    EmailIntention.state == EmailIntentionState.PENDING
                )
            ).one()
            assert pending.attempts == 0
            assert _credential(session, first_user).security_generation == 1
        assert sender.messages == []
        released = True
        parent.send("release")
        assert parent.poll(15)
        assert parent.recv() == "sent"
    finally:
        if not released and process.is_alive():
            with suppress(BrokenPipeError, OSError):
                parent.send("release")
        process.join(timeout=15)
        if process.is_alive():
            process.terminate()
            process.join(timeout=5)
        parent.close()
    assert process.exitcode == 0


def test_mudanca_de_mes_utc_abre_cota_nova_sem_estender_intencao(
    email_factory: sessionmaker[Session],
) -> None:
    before = datetime(2026, 11, 30, 23, 59, 59, tzinfo=UTC)
    _account(email_factory, now=before)
    config = _config(email_daily_limit=1, email_monthly_limit=1)
    assert (
        delivery.dispatch_email_intention(
            email_factory, _sender(), config=config, clock=lambda: before
        )
        == delivery.DispatchResult.SENT
    )
    _account(email_factory, now=before)
    assert (
        delivery.dispatch_email_intention(
            email_factory, _sender(), config=config, clock=lambda: before
        )
        == delivery.DispatchResult.UNCONFIGURED
    )
    assert (
        delivery.dispatch_email_intention(
            email_factory,
            _sender(),
            config=config,
            clock=lambda: before + timedelta(seconds=1),
        )
        == delivery.DispatchResult.SENT
    )
    with email_factory() as session:
        assert sorted(session.scalars(select(AuthRateBucket.count)).all()) == [
            1,
            1,
            1,
            1,
        ]
        assert {token.expires_at for token in session.scalars(select(AuthToken))} == {
            datetime(2026, 12, 1, 23, 59, 59, tzinfo=UTC)
        }


def test_intencao_travada_por_finalizacao_nao_bloqueia_outro_consumidor(
    email_factory: sessionmaker[Session],
) -> None:
    _user_id, intention_id = _account(email_factory)
    with email_factory() as holder:
        holder.get(EmailIntention, intention_id, with_for_update=True)
        sender = _sender()
        assert (
            delivery.dispatch_email_intention(
                email_factory, sender, config=_config(), clock=lambda: NOW
            )
            == delivery.DispatchResult.IDLE
        )
        assert sender.messages == []


def test_lease_desconhecida_com_tres_tentativas_nao_emite_quarta(
    email_factory: sessionmaker[Session],
) -> None:
    _user_id, intention_id = _account(email_factory)
    with email_factory() as session:
        intention = _intention(session, intention_id)
        intention.state = EmailIntentionState.SENDING
        intention.attempts = 3
        intention.lease_id = uuid4()
        intention.lease_expires_at = NOW + timedelta(seconds=60)
        session.commit()
    sender = _sender()
    assert (
        delivery.dispatch_email_intention(
            email_factory,
            sender,
            config=_config(),
            clock=lambda: NOW + timedelta(seconds=60),
        )
        == delivery.DispatchResult.FAILED
    )
    assert sender.messages == []
    with email_factory() as session:
        intention = _intention(session, intention_id)
        assert intention.state == EmailIntentionState.FAILED
        assert intention.last_error_code == "attempt_limit"
        assert intention.attempts == 3
        assert session.scalars(select(AuthToken)).all() == []


def test_prazo_cruzado_na_emissao_expira_sem_consumir_cota(
    email_factory: sessionmaker[Session],
) -> None:
    _user_id, intention_id = _account(email_factory)
    calls = 0

    def clock() -> datetime:
        nonlocal calls
        calls += 1
        return NOW if calls < 4 else NOW + timedelta(days=1)

    sender = _sender()
    assert (
        delivery.dispatch_email_intention(
            email_factory, sender, config=_config(), clock=clock
        )
        == delivery.DispatchResult.EXPIRED
    )
    assert sender.messages == []
    with email_factory() as session:
        assert _intention(session, intention_id).state == EmailIntentionState.EXPIRED
        assert _intention(session, intention_id).attempts == 0
        assert session.scalars(select(AuthToken)).all() == []
        assert session.scalars(select(AuthRateBucket)).all() == []


@pytest.mark.parametrize(
    "change", ["deleted", "new_lease", "cancelled", "expired", "late"]
)
def test_decisao_de_despacho_rele_lease_existencia_e_prazo(
    email_factory: sessionmaker[Session], change: str
) -> None:
    user_id, intention_id = _account(email_factory)
    calls = 0

    def factory() -> Session:
        nonlocal calls
        calls += 1
        if calls == 2:
            with email_factory() as session:
                if change == "deleted":
                    session.delete(_user(session, user_id))
                elif change == "new_lease":
                    _intention(session, intention_id).lease_id = uuid4()
                elif change == "cancelled":
                    intention = _intention(session, intention_id)
                    intention.state = EmailIntentionState.CANCELLED
                    intention.lease_id = None
                    intention.lease_expires_at = None
                session.commit()
        return email_factory()

    def clock() -> datetime:
        if calls < 2:
            return NOW
        if change == "expired":
            return NOW + timedelta(days=1)
        if change == "late":
            return NOW + timedelta(seconds=60)
        return NOW

    sender = _sender()
    assert delivery.dispatch_email_intention(
        factory, sender, config=_config(), clock=clock
    ) == (
        delivery.DispatchResult.EXPIRED
        if change == "expired"
        else delivery.DispatchResult.IDLE
    )
    assert sender.messages == []


def test_resultado_tardio_nao_sobrescreve_lease_mais_recente(
    email_factory: sessionmaker[Session],
) -> None:
    _user_id, intention_id = _account(email_factory)

    def second_dispatch(_message: EmailMessage) -> None:
        assert (
            delivery.dispatch_email_intention(
                email_factory,
                _sender(),
                config=_config(),
                clock=lambda: NOW + timedelta(seconds=60),
            )
            == delivery.DispatchResult.SENT
        )

    assert (
        delivery.dispatch_email_intention(
            email_factory,
            _sender(callback=second_dispatch),
            config=_config(),
            clock=lambda: NOW,
        )
        == delivery.DispatchResult.IDLE
    )
    with email_factory() as session:
        intention = _intention(session, intention_id)
        assert intention.state == EmailIntentionState.SENT
        assert intention.sent_at == NOW + timedelta(seconds=60)
        assert intention.attempts == 2


@pytest.mark.parametrize("permanent", [False, True])
def test_falha_apos_http_e_terminal_quando_rejeitada_ou_expirada(
    email_factory: sessionmaker[Session], permanent: bool
) -> None:
    _user_id, intention_id = _account(email_factory)
    now = NOW

    def timeout(_message: EmailMessage) -> None:
        nonlocal now
        now += timedelta(days=1)

    sender = _sender(
        callback=timeout,
        state="permanent_failure" if permanent else "temporary_failure",
    )
    assert delivery.dispatch_email_intention(
        email_factory, sender, config=_config(), clock=lambda: now
    ) == (
        delivery.DispatchResult.FAILED if permanent else delivery.DispatchResult.EXPIRED
    )
    with email_factory() as session:
        intention = _intention(session, intention_id)
        assert intention.state == (
            EmailIntentionState.FAILED if permanent else EmailIntentionState.EXPIRED
        )
        assert intention.last_error_code == (
            "provider_rejected" if permanent else "provider_unavailable"
        )


def test_consumidor_recupera_excecao_sem_logar_token_ou_erro_externo(
    email_factory: sessionmaker[Session], caplog: pytest.LogCaptureFixture
) -> None:
    _account(email_factory)
    failed = threading.Event()

    def crash(message: EmailMessage) -> None:
        failed.set()
        raise RuntimeError(f"canario-privado {message.body}")

    worker = worker_module.EmailWorker(
        email_factory,
        _sender(callback=crash),
        config=_config(),
        clock=lambda: NOW,
        poll_seconds=60,
    )
    worker.start()
    try:
        assert failed.wait(10)
    finally:
        assert worker.stop(join_seconds=2)
    assert "lease preservada" in caplog.text
    assert "canario-privado" not in caplog.text
    assert "#token=" not in caplog.text
    with email_factory() as session:
        assert (
            session.scalars(select(EmailIntention.state)).one()
            == EmailIntentionState.SENDING
        )
        assert sorted(session.scalars(select(AuthRateBucket.count)).all()) == [1, 1]


def test_iniciador_configurado_liga_worker_com_engine_preguicosa(
    email_factory: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    _account(email_factory, now=system_now())
    sent = threading.Event()
    sender = _sender(callback=lambda message: sent.set())
    with email_factory() as session:
        engine = session.get_bind()
    monkeypatch.setattr(worker_module, "get_engine", lambda: engine)
    monkeypatch.setattr(worker_module, "create_email_sender", lambda config: sender)
    for name, value in {
        "EMAIL_ENABLED": "true",
        "EMAIL_API_KEY": "re_only_dedicated_test",
        "EMAIL_FROM": "dedicated@example.org",
        "EMAIL_PUBLIC_BASE_URL": "https://dedicated.example.org",
        "EMAIL_DAILY_LIMIT": "100",
        "EMAIL_MONTHLY_LIMIT": "1000",
    }.items():
        monkeypatch.setenv(f"KAIRYAQUEST_{name}", value)
    worker = worker_module.start_email_worker()
    assert worker is not None
    try:
        assert sent.wait(10)
    finally:
        assert worker.stop(join_seconds=2)


def test_opt_in_dedicado_do_lifespan_usa_factory_e_sender_do_teste(
    email_factory: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    """O guard geral pode ser substituído somente pela composição explícita."""
    _account(email_factory)
    sent = threading.Event()
    sender = _sender(callback=lambda message: sent.set())
    workers: list[worker_module.EmailWorker] = []

    def no_runtime_engine() -> None:
        pytest.fail("opt-in dedicado tentou resolver banco runtime")

    def start_isolated(**_opcoes: object) -> worker_module.EmailWorker:
        worker = worker_module.EmailWorker(
            email_factory, sender, config=_config(), clock=lambda: NOW, poll_seconds=60
        )
        workers.append(worker)
        worker.start()
        return worker

    monkeypatch.setattr(worker_module, "get_engine", no_runtime_engine)
    monkeypatch.setattr(main, "start_email_worker", start_isolated)
    with TestClient(main.app) as client:
        assert client.get("/health").status_code == 200
        assert sent.wait(10)
    assert len(sender.messages) == 1
    assert workers[0].stop(join_seconds=2)
    with email_factory() as session:
        assert (
            session.scalars(select(EmailIntention.state)).one()
            == EmailIntentionState.SENT
        )
        assert len(session.scalars(select(AuthToken)).all()) == 1


def _deletion_request(
    factory: sessionmaker[Session], *, google_only: bool = False
) -> tuple[int, UUID]:
    """Conta ativa cujo unico e-mail pendente e o pedido de exclusao em `NOW`."""
    user_id, verification_id = _account(factory)
    with factory() as session:
        session.delete(_intention(session, verification_id))
        _user(session, user_id).state = AccountState.ACTIVE
        credential = _credential(session, user_id)
        credential.email_verified_at = NOW
        if google_only:
            credential.password_hash = None
        session.flush()
        auth_service.request_account_deletion(
            session, user_id=user_id, clock=lambda: NOW
        )
        intention_id = session.scalars(
            select(EmailIntention.id).where(EmailIntention.user_id == user_id)
        ).one()
        session.commit()
    return user_id, intention_id


@pytest.mark.parametrize(
    ("purpose", "subject", "body"),
    [
        (
            AuthTokenPurpose.EMAIL_VERIFICATION,
            "Confirme seu e-mail",
            "Confirme seu e-mail no KairyaQuest:\n\n"
            "https://study.example.org/account/verify-email#token={token}\n\n"
            "Se não pediu, ignore esta mensagem.",
        ),
        (
            AuthTokenPurpose.PASSWORD_RESET,
            "Redefina sua senha",
            "Redefina sua senha no KairyaQuest:\n\n"
            "https://study.example.org/account/reset-password#token={token}\n\n"
            "Se não pediu, ignore esta mensagem.",
        ),
        (
            AuthTokenPurpose.ACCOUNT_DELETION,
            "Confirme a exclusão da sua conta",
            "Confirme a exclusão da sua conta no KairyaQuest:\n\n"
            "https://study.example.org/account/delete#token={token}\n\n"
            "Ao confirmar, sua conta e todo o histórico de estudo são apagados. "
            "Não dá para desfazer. O link vale por 30 minutos.\n\n"
            "Se não foi você, ignore esta mensagem: nada será apagado. Por "
            "segurança, troque sua senha ou encerre as sessões em Conta.",
        ),
    ],
    ids=list(AuthTokenPurpose),
)
def test_cada_proposito_tem_assunto_corpo_e_link_proprios(
    email_factory: sessionmaker[Session],
    purpose: AuthTokenPurpose,
    subject: str,
    body: str,
) -> None:
    if purpose == AuthTokenPurpose.ACCOUNT_DELETION:
        _deletion_request(email_factory)
    else:
        _account(email_factory, purpose=purpose)
    sender = _sender()
    assert (
        delivery.dispatch_email_intention(
            email_factory, sender, clock=lambda: NOW, config=_config()
        )
        == delivery.DispatchResult.SENT
    )
    [message] = sender.messages
    assert message.subject == subject
    assert message.body == body.format(token=_token(message.body))


@pytest.mark.parametrize("google_only", [False, True])
def test_link_de_exclusao_vence_trinta_minutos_apos_o_pedido(
    email_factory: sessionmaker[Session], google_only: bool
) -> None:
    user_id, intention_id = _deletion_request(email_factory, google_only=google_only)
    sender = _sender()
    assert (
        delivery.dispatch_email_intention(
            email_factory,
            sender,
            clock=lambda: NOW + timedelta(minutes=20),
            config=_config(),
        )
        == delivery.DispatchResult.SENT
    )
    [message] = sender.messages
    token = _token(message.body)
    deadline = NOW + timedelta(minutes=30)
    with email_factory() as session:
        assert _intention(session, intention_id).state == EmailIntentionState.SENT
        assert message.recipient == _credential(session, user_id).delivery_email
        assert session.scalars(select(AuthToken)).one().expires_at == deadline
        target = auth_service.lock_deletion_target(
            session, token=token, clock=lambda: deadline - timedelta(seconds=1)
        )
        assert target.user_id == user_id
        # Sem commit interno, as travas continuam com quem chamou.
        for table in ("user_credentials", "auth_tokens"):
            with email_factory() as other, pytest.raises(OperationalError):
                other.execute(
                    text(f"SELECT 1 FROM {table} WHERE user_id = :u FOR UPDATE NOWAIT"),
                    {"u": user_id},
                )
    with email_factory() as session, pytest.raises(InvalidAuthTokenError):
        auth_service.lock_deletion_target(session, token=token, clock=lambda: deadline)


def test_pedido_de_exclusao_vencido_na_fila_nao_envia(
    email_factory: sessionmaker[Session],
) -> None:
    _user_id, intention_id = _deletion_request(email_factory)
    sender = _sender()
    assert (
        delivery.dispatch_email_intention(
            email_factory,
            sender,
            clock=lambda: NOW + timedelta(minutes=30),
            config=_config(),
        )
        == delivery.DispatchResult.EXPIRED
    )
    assert sender.messages == []
    with email_factory() as session:
        assert _intention(session, intention_id).state == EmailIntentionState.EXPIRED
        assert session.scalars(select(AuthToken)).all() == []


@pytest.mark.parametrize(
    "state", [AccountState.DISABLED, AccountState.PENDING_VERIFICATION]
)
def test_exclusao_exige_conta_ativa_ao_enviar_e_ao_confirmar(
    email_factory: sessionmaker[Session], state: AccountState
) -> None:
    user_id, _intention_id = _deletion_request(email_factory)
    sender = _sender()

    def dispatch() -> delivery.DispatchResult:
        return delivery.dispatch_email_intention(
            email_factory, sender, clock=lambda: NOW, config=_config()
        )

    assert dispatch() == delivery.DispatchResult.SENT
    with email_factory() as session:
        auth_service.request_account_deletion(
            session, user_id=user_id, clock=lambda: NOW
        )
        _user(session, user_id).state = state
        session.commit()

    with email_factory() as session, pytest.raises(InvalidAuthTokenError):
        auth_service.lock_deletion_target(
            session, token=_token(sender.messages[0].body), clock=lambda: NOW
        )
    assert dispatch() == delivery.DispatchResult.EXPIRED
    assert len(sender.messages) == 1
    with email_factory() as session:
        assert sorted(
            session.scalars(
                select(EmailIntention.state).where(EmailIntention.user_id == user_id)
            )
        ) == [EmailIntentionState.CANCELLED, EmailIntentionState.SENT]
