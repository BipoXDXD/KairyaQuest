"""Credenciais públicas reais, sem adotar o histórico legado."""

import threading
import time
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import Engine, delete, select, text
from sqlalchemy.orm import Session

from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.missions.service import criar_missao
from kairyaquest.modules.users import auth_abuse as abuse
from kairyaquest.modules.users import auth_crypto as crypto
from kairyaquest.modules.users import auth_errors as errors
from kairyaquest.modules.users import auth_service as service
from kairyaquest.modules.users.auth_domain import (
    AccountState,
    AuthenticatedAccount,
    AuthTokenPurpose,
    purpose_allows,
)
from kairyaquest.modules.users.auth_models import (
    AuthRateBucket,
    AuthSession,
    AuthToken,
    EmailIntention,
    UserCredential,
)
from kairyaquest.modules.users.models import User

AGORA = datetime(2026, 12, 4, 15, tzinfo=UTC)
SENHA = "CredencialEstudoForte!1"


def test_primeiro_cadastro_real_nao_recebe_legado(session: Session) -> None:
    legacy = session.get(User, 1)
    assert legacy is not None
    public_id = legacy.account_id
    legacy_mission = criar_missao(
        session,
        user_id=1,
        instructions="Missao privada do legado A2",
        completion_criterion="Historico deve continuar privado",
        difficulty=2,
        estimated_minutes=30,
        deadline=AGORA + timedelta(days=1),
    )
    legacy_mission_id = legacy_mission.id
    service.register_account(
        session,
        email="Pessoa@EXAMPLE.ORG",
        password=SENHA,
        display_name="Estudante",
        clock=lambda: AGORA,
    )
    cred = session.scalars(select(UserCredential)).one()
    user = session.get(User, cred.user_id)
    assert user is not None
    assert user.id != 1
    assert user.account_id != public_id
    assert user.state == AccountState.PENDING_VERIFICATION
    assert user.display_name == "Estudante"
    assert cred.canonical_email == "pessoa@example.org"
    assert cred.delivery_email == "Pessoa@example.org"
    assert cred.security_generation == 1
    intention = session.scalars(select(EmailIntention)).one()
    assert intention.user_id == user.id
    assert intention.purpose == AuthTokenPurpose.EMAIL_VERIFICATION
    assert intention.credential_generation == 1
    assert (
        session.scalars(select(Mission).where(Mission.user_id == user.id)).all() == []
    )
    assert legacy.account_id == public_id
    assert legacy.state == AccountState.LEGACY
    assert session.execute(
        select(Mission.user_id, Mission.instructions).where(
            Mission.id == legacy_mission_id
        )
    ).one() == (1, "Missao privada do legado A2")


def test_cadastro_equivalente_nao_troca_senha(session: Session) -> None:
    for email, senha in [
        ("Pessoa@EXAMPLE.ORG", SENHA),
        ("pessoa@example.org", "OutraSenhaExtensa!2"),
    ]:
        service.register_account(
            session,
            email=email,
            password=senha,
            display_name="Estudante",
            clock=lambda: AGORA,
        )
    cred = session.scalars(select(UserCredential)).one()
    assert crypto.verify_password(SENHA, cred.password_hash)
    assert not crypto.verify_password("OutraSenhaExtensa!2", cred.password_hash)
    assert len(session.scalars(select(EmailIntention)).all()) == 1


def _cadastro(session: Session) -> UserCredential:
    service.register_account(
        session,
        email="pessoa@example.org",
        password=SENHA,
        display_name="Estudante",
        clock=lambda: AGORA,
    )
    return session.scalars(select(UserCredential)).one()


def test_confirmacao_consumo_unico_e_finalidade(session: Session) -> None:
    cred = _cadastro(session)
    token = service.issue_token(
        session,
        user_id=cred.user_id,
        purpose=AuthTokenPurpose.EMAIL_VERIFICATION,
        credential_generation=1,
        clock=lambda: AGORA,
    )
    assert token is not None
    with pytest.raises(errors.InvalidAuthTokenError):
        service.reset_password(
            session,
            token=token,
            password="NovaCredencialForte!2",
            clock=lambda: AGORA,
        )
    assert cred.security_generation == 1
    service.confirm_email(session, token=token, clock=lambda: AGORA)
    assert cred.email_verified_at == AGORA
    user = session.get(User, cred.user_id)
    assert user is not None and user.state == AccountState.ACTIVE
    with pytest.raises(errors.InvalidAuthTokenError):
        service.confirm_email(session, token=token, clock=lambda: AGORA)


def test_token_expirado_nao_altera_conta(session: Session) -> None:
    cred = _cadastro(session)
    token = service.issue_token(
        session,
        user_id=cred.user_id,
        purpose=AuthTokenPurpose.EMAIL_VERIFICATION,
        credential_generation=1,
        clock=lambda: AGORA,
    )
    assert token is not None
    with pytest.raises(errors.InvalidAuthTokenError):
        service.confirm_email(
            session, token=token, clock=lambda: AGORA + timedelta(hours=24)
        )
    assert cred.email_verified_at is None


def test_reset_troca_senha_revoga_sessoes_e_invalida_geracao(session: Session) -> None:
    cred = _cadastro(session)
    sessao = AuthSession(
        user_id=cred.user_id,
        auth_secret_hash="a" * 64,
        revocation_secret_hash="b" * 64,
        credential_generation=1,
        created_at=AGORA,
        last_seen_at=AGORA,
        idle_expires_at=AGORA + timedelta(days=7),
        expires_at=AGORA + timedelta(days=30),
        id=uuid4(),
    )
    session.add(sessao)
    first = service.issue_token(
        session,
        user_id=cred.user_id,
        purpose=AuthTokenPurpose.PASSWORD_RESET,
        credential_generation=1,
        clock=lambda: AGORA,
    )
    second = service.issue_token(
        session,
        user_id=cred.user_id,
        purpose=AuthTokenPurpose.PASSWORD_RESET,
        credential_generation=1,
        clock=lambda: AGORA,
    )
    assert first is not None and second is not None
    session.refresh(sessao)
    new_password = "NovaCredencialForte!2"
    service.reset_password(
        session, token=first, password=new_password, clock=lambda: AGORA
    )
    assert crypto.verify_password(new_password, cred.password_hash)
    assert not crypto.verify_password(SENHA, cred.password_hash)
    assert cred.security_generation == 2
    assert (
        session.scalar(
            select(AuthSession.revoked_at).where(AuthSession.id == sessao.id)
        )
        == AGORA
    )
    assert sessao.revoked_at == AGORA
    with pytest.raises(errors.InvalidAuthTokenError):
        service.reset_password(
            session, token=second, password=SENHA, clock=lambda: AGORA
        )
    rows = session.scalars(select(AuthToken)).all()
    assert len(rows) == 2
    assert all(row.token_hash not in (first, second) for row in rows)
    assert all(
        first not in str(row.__dict__)
        and second not in str(row.__dict__)
        and new_password not in str(row.__dict__)
        for row in rows
    )


def test_abuso_nao_cria_conta_token_ou_intencao(session: Session) -> None:
    for _ in range(2):
        abuse.consume_auth_limit(
            session,
            scope="register",
            key_hash="a" * 64,
            limit=2,
            window=timedelta(minutes=10),
            clock=lambda: AGORA,
        )
    with pytest.raises(errors.AuthenticationRateLimitError) as error:
        abuse.consume_auth_limit(
            session,
            scope="register",
            key_hash="a" * 64,
            limit=2,
            window=timedelta(minutes=10),
            clock=lambda: AGORA,
        )
        service.register_account(
            session,
            email="pessoa@example.org",
            password=SENHA,
            display_name="Estudante",
            clock=lambda: AGORA,
        )
    assert error.value.retry_after_seconds == 600
    assert session.scalars(select(UserCredential)).all() == []
    assert session.scalars(select(AuthToken)).all() == []
    assert session.scalars(select(EmailIntention)).all() == []
    assert session.scalars(select(AuthRateBucket)).one().count == 2


def test_pedidos_genericos_criam_somente_intencoes_elegiveis(session: Session) -> None:
    cred = _cadastro(session)
    service.request_email_verification(
        session, email="nao-existe@example.org", clock=lambda: AGORA
    )
    service.request_password_reset(
        session, email="nao-existe@example.org", clock=lambda: AGORA
    )
    service.request_email_verification(
        session, email="PESSOA@EXAMPLE.ORG", clock=lambda: AGORA
    )
    service.request_password_reset(
        session, email="PESSOA@EXAMPLE.ORG", clock=lambda: AGORA
    )
    rows = session.scalars(select(EmailIntention)).all()
    assert len(rows) == 3
    assert all(
        row.credential_generation == 1 and row.user_id == cred.user_id for row in rows
    )
    reset = [row for row in rows if row.purpose == AuthTokenPurpose.PASSWORD_RESET]
    assert len(reset) == 1
    assert reset[0].expires_at == AGORA + timedelta(minutes=30)
    assert session.scalars(select(AuthToken)).all() == []
    token = service.issue_token(
        session,
        user_id=cred.user_id,
        purpose=AuthTokenPurpose.EMAIL_VERIFICATION,
        credential_generation=1,
        clock=lambda: AGORA,
    )
    assert token is not None
    service.confirm_email(session, token=token, clock=lambda: AGORA)
    service.request_email_verification(
        session, email="pessoa@example.org", clock=lambda: AGORA
    )
    assert len(session.scalars(select(EmailIntention)).all()) == 3
    user = session.get(User, cred.user_id)
    assert user is not None
    user.state = AccountState.DISABLED
    session.flush()
    service.request_password_reset(
        session, email="pessoa@example.org", clock=lambda: AGORA
    )
    assert len(session.scalars(select(EmailIntention)).all()) == 3


def test_reset_falhado_nao_deixa_escritas_parciais(session: Session) -> None:
    cred = _cadastro(session)
    original = cred.password_hash
    token = service.issue_token(
        session,
        user_id=cred.user_id,
        purpose=AuthTokenPurpose.PASSWORD_RESET,
        credential_generation=1,
        clock=lambda: AGORA,
    )
    assert token is not None
    with pytest.raises(ValueError):
        service.reset_password(
            session, token=token, password="curta", clock=lambda: AGORA
        )
    assert cred.password_hash == original
    assert cred.security_generation == 1
    assert session.scalars(select(AuthToken)).one().consumed_at is None
    with pytest.raises(errors.InvalidAuthTokenError):
        service.reset_password(
            session, token="inexistente", password=SENHA, clock=lambda: AGORA
        )
    assert cred.password_hash == original
    assert cred.security_generation == 1


def test_rollback_do_chamador_reverte_cadastro(session: Session) -> None:
    with pytest.raises(RuntimeError), session.begin_nested():
        service.register_account(
            session,
            email="pessoa@example.org",
            password=SENHA,
            display_name="Estudante",
            clock=lambda: AGORA,
        )
        raise RuntimeError("fronteira falhou")
    assert session.scalars(select(UserCredential)).all() == []
    assert session.scalars(select(EmailIntention)).all() == []
    assert session.scalars(select(User).where(User.id != 1)).all() == []


def test_emissao_confere_geracao_prazo_e_estado(session: Session) -> None:
    cred = _cadastro(session)

    def emitir(
        *,
        user_id: int = cred.user_id,
        generation: int = 1,
        expiry: datetime | None = None,
    ) -> str | None:
        return service.issue_token(
            session,
            user_id=user_id,
            purpose=AuthTokenPurpose.EMAIL_VERIFICATION,
            credential_generation=generation,
            clock=lambda: AGORA,
            expires_at=expiry,
        )

    assert emitir(user_id=-1) is None
    assert emitir(generation=2) is None
    assert emitir(expiry=AGORA) is None
    user = session.get(User, cred.user_id)
    assert user is not None
    user.state = AccountState.DISABLED
    session.flush()
    assert emitir() is None
    user.state = AccountState.ACTIVE
    session.flush()
    assert emitir() is None
    user.state = AccountState.PENDING_VERIFICATION
    session.flush()
    assert emitir(expiry=AGORA + timedelta(minutes=2)) is not None
    assert session.scalars(select(AuthToken)).one().expires_at == AGORA + timedelta(
        minutes=2
    )


def test_limite_vira_janela_e_separa_escopos(session: Session) -> None:
    def consumir(
        scope: str,
        at: datetime = AGORA,
        *,
        limit: int = 1,
        window: timedelta = timedelta(minutes=10),
    ) -> None:
        abuse.consume_auth_limit(
            session,
            scope=scope,
            key_hash="a" * 64,
            limit=limit,
            window=window,
            clock=lambda: at,
        )

    consumir("register")
    consumir("login")
    consumir("register", AGORA + timedelta(minutes=10))
    with pytest.raises(ValueError):
        consumir("login", limit=0)
    with pytest.raises(ValueError):
        consumir("login", window=timedelta(0))


@pytest.fixture
def conta_commitada(banco_migrado: Engine) -> Iterator[int]:
    with Session(banco_migrado) as own:
        service.register_account(
            own,
            email="concorrente@example.org",
            password=SENHA,
            display_name="Conta concorrente A2",
            clock=lambda: AGORA,
        )
        user_id = own.scalars(select(UserCredential.user_id)).one()
        own.commit()
    try:
        yield user_id
    finally:
        with Session(banco_migrado) as own:
            own.execute(delete(User).where(User.id == user_id))
            own.commit()


def _aguardar_bloqueio(
    engine: Engine, pid: int, owner: int, future: Future[str]
) -> None:
    deadline = time.monotonic() + 10
    with engine.connect() as watcher:
        while time.monotonic() < deadline:
            if future.done():
                future.result()
                pytest.fail("pedido nao aguardou a credencial")
            blocked_by = watcher.scalar(
                text("SELECT pg_blocking_pids(:pid)"), {"pid": pid}
            )
            watcher.commit()
            if owner in blocked_by:
                return
            time.sleep(0.01)
    pytest.fail("nao foi observada a espera real pela credencial")


@pytest.mark.parametrize("mesmo_token", [True, False])
def test_dois_resets_concorrentes_so_tem_um_vencedor(
    banco_migrado: Engine,
    conta_commitada: int,
    mesmo_token: bool,
) -> None:
    with Session(banco_migrado) as own:
        token = service.issue_token(
            own,
            user_id=conta_commitada,
            purpose=AuthTokenPurpose.PASSWORD_RESET,
            credential_generation=1,
            clock=lambda: AGORA,
        )
        assert token is not None
        other = (
            token
            if mesmo_token
            else service.issue_token(
                own,
                user_id=conta_commitada,
                purpose=AuthTokenPurpose.PASSWORD_RESET,
                credential_generation=1,
                clock=lambda: AGORA,
            )
        )
        assert token is not None and other is not None
        own.add(
            AuthSession(
                user_id=conta_commitada,
                auth_secret_hash="c" * 64,
                revocation_secret_hash="d" * 64,
                credential_generation=1,
                created_at=AGORA,
                last_seen_at=AGORA,
                idle_expires_at=AGORA + timedelta(days=7),
                expires_at=AGORA + timedelta(days=30),
            )
        )
        own.commit()
    loaded, start = threading.Event(), threading.Event()
    pids: list[int] = []

    def esperar() -> str:
        with Session(banco_migrado) as request:
            request.execute(text("SET LOCAL statement_timeout = '15s'"))
            pids.append(request.scalar(text("SELECT pg_backend_pid()")))
            stale = request.get(UserCredential, conta_commitada)
            old_token = request.scalars(
                select(AuthToken).where(
                    AuthToken.token_hash == crypto.token_digest(other)
                )
            ).one()
            assert stale is not None and stale.security_generation == 1
            assert old_token.consumed_at is None
            loaded.set()
            assert start.wait(10)
            try:
                service.reset_password(
                    request,
                    token=other,
                    password="SenhaPerdedoraForte!2",
                    clock=lambda: AGORA,
                )
            except errors.InvalidAuthTokenError:
                request.rollback()
                return "invalid"
            request.commit()
            return "ok"

    with ThreadPoolExecutor(max_workers=1) as executor, Session(banco_migrado) as owner:
        future = executor.submit(esperar)
        try:
            assert loaded.wait(10)
            owner_pid = owner.scalar(text("SELECT pg_backend_pid()"))
            service.reset_password(
                owner,
                token=token,
                password="SenhaVencedoraForte!3",
                clock=lambda: AGORA,
            )
            start.set()
            _aguardar_bloqueio(banco_migrado, pids[0], owner_pid, future)
            owner.commit()
            assert future.result(timeout=10) == "invalid"
        finally:
            owner.rollback()
            start.set()
    with Session(banco_migrado) as check:
        cred = check.get(UserCredential, conta_commitada)
        assert cred is not None
        assert cred.security_generation == 2
        assert crypto.verify_password("SenhaVencedoraForte!3", cred.password_hash)
        assert check.scalars(select(AuthSession)).one().revoked_at == AGORA
        assert (
            len(
                check.scalars(
                    select(AuthToken).where(AuthToken.consumed_at.is_not(None))
                ).all()
            )
            == 1
        )


def test_cadastros_concorrentes_nao_deixam_usuario_orfao(banco_migrado: Engine) -> None:
    barrier = threading.Barrier(2)

    def simultaneo() -> datetime:
        barrier.wait(timeout=10)
        return AGORA

    def cadastrar(email: str) -> None:
        with Session(banco_migrado) as own:
            own.execute(text("SET LOCAL statement_timeout = '15s'"))
            service.register_account(
                own,
                email=email,
                password=SENHA,
                display_name="Cadastro concorrente A2",
                clock=simultaneo,
            )
            own.commit()

    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            a = executor.submit(cadastrar, "Simultaneo@example.org")
            b = executor.submit(cadastrar, "simultaneo@EXAMPLE.ORG")
            a.result(timeout=15)
            b.result(timeout=15)
        with Session(banco_migrado) as check:
            users = check.scalars(
                select(User).where(User.display_name == "Cadastro concorrente A2")
            ).all()
            assert len(users) == 1
            assert len(check.scalars(select(UserCredential)).all()) == 1
            assert len(check.scalars(select(EmailIntention)).all()) == 1
    finally:
        with Session(banco_migrado) as own:
            own.execute(
                delete(User).where(User.display_name == "Cadastro concorrente A2")
            )
            own.commit()


def test_limite_atomico_concorrente_persiste_recusa(banco_migrado: Engine) -> None:
    barrier = threading.Barrier(2)

    def consumir() -> str:
        with Session(banco_migrado) as own:
            barrier.wait(timeout=10)
            try:
                abuse.consume_auth_limit(
                    own,
                    scope="concurrent-a2",
                    key_hash="e" * 64,
                    limit=1,
                    window=timedelta(minutes=10),
                    clock=lambda: AGORA,
                )
            except errors.AuthenticationRateLimitError:
                own.commit()
                return "denied"
            own.commit()
            return "accepted"

    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(consumir) for _ in range(2)]
            assert sorted(future.result(timeout=15) for future in futures) == [
                "accepted",
                "denied",
            ]
        with Session(banco_migrado) as check:
            assert check.scalars(select(AuthRateBucket)).one().count == 1
    finally:
        with Session(banco_migrado) as own:
            own.execute(
                delete(AuthRateBucket).where(AuthRateBucket.scope == "concurrent-a2")
            )
            own.commit()


def test_cadastro_erro_real_nao_e_mascarado_nem_deixa_metade(session: Session) -> None:
    from sqlalchemy.exc import IntegrityError

    session.execute(
        text(
            "ALTER TABLE email_intentions ADD CONSTRAINT a2_recusa_teste "
            "CHECK (attempts > 0)"
        )
    )
    with pytest.raises(IntegrityError):
        service.register_account(
            session,
            email="pessoa@example.org",
            password=SENHA,
            display_name="Estudante",
            clock=lambda: AGORA,
        )
    assert session.scalars(select(UserCredential)).all() == []
    assert session.scalars(select(EmailIntention)).all() == []
    assert session.scalars(select(User).where(User.id != 1)).all() == []


def test_outra_unicidade_deve_subir_em_vez_de_sumir(session: Session) -> None:
    from sqlalchemy.exc import IntegrityError

    session.execute(
        text(
            "CREATE UNIQUE INDEX a2_nome_unico_teste ON users(display_name) "
            "WHERE id <> 1"
        )
    )
    _cadastro(session)
    with pytest.raises(IntegrityError):
        service.register_account(
            session,
            email="outro@example.org",
            password=SENHA,
            display_name="Estudante",
            clock=lambda: AGORA,
        )
    assert len(session.scalars(select(UserCredential)).all()) == 1
    assert len(session.scalars(select(EmailIntention)).all()) == 1
    assert len(session.scalars(select(User).where(User.id != 1)).all()) == 1


def test_confirmacao_recusa_conta_ativa_e_desabilitada(session: Session) -> None:
    cred = _cadastro(session)
    tokens: list[str] = []
    for _ in range(3):
        token = service.issue_token(
            session,
            user_id=cred.user_id,
            purpose=AuthTokenPurpose.EMAIL_VERIFICATION,
            credential_generation=1,
            clock=lambda: AGORA,
        )
        assert token is not None
        tokens.append(token)
    service.confirm_email(session, token=tokens[0], clock=lambda: AGORA)
    with pytest.raises(errors.InvalidAuthTokenError):
        service.confirm_email(session, token=tokens[1], clock=lambda: AGORA)
    user = session.get(User, cred.user_id)
    assert user is not None
    user.state = AccountState.DISABLED
    session.flush()
    with pytest.raises(errors.InvalidAuthTokenError):
        service.confirm_email(session, token=tokens[2], clock=lambda: AGORA)
    assert (
        len(
            session.scalars(
                select(AuthToken).where(AuthToken.consumed_at.is_not(None))
            ).all()
        )
        == 1
    )


def test_rollback_reverte_reset_e_revogacao_juntos(session: Session) -> None:
    cred = _cadastro(session)
    original = cred.password_hash
    token = service.issue_token(
        session,
        user_id=cred.user_id,
        purpose=AuthTokenPurpose.PASSWORD_RESET,
        credential_generation=1,
        clock=lambda: AGORA,
    )
    assert token is not None
    session.add(
        AuthSession(
            user_id=cred.user_id,
            auth_secret_hash="a" * 64,
            revocation_secret_hash="b" * 64,
            credential_generation=1,
            created_at=AGORA,
            last_seen_at=AGORA,
            idle_expires_at=AGORA + timedelta(days=7),
            expires_at=AGORA + timedelta(days=30),
        )
    )
    session.flush()
    with pytest.raises(RuntimeError), session.begin_nested():
        service.reset_password(
            session,
            token=token,
            password="NovaCredencialForte!2",
            clock=lambda: AGORA,
        )
        raise RuntimeError("commit do chamador nao aconteceu")
    assert cred.password_hash == original
    assert cred.security_generation == 1
    assert session.scalars(select(AuthToken)).one().consumed_at is None
    assert session.scalars(select(AuthSession)).one().revoked_at is None


@pytest.mark.parametrize("purpose", list(AuthTokenPurpose))
def test_rele_validade_do_token_depois_da_espera_real(
    banco_migrado: Engine,
    conta_commitada: int,
    purpose: AuthTokenPurpose,
) -> None:
    ttl = (
        timedelta(hours=24)
        if purpose == AuthTokenPurpose.EMAIL_VERIFICATION
        else timedelta(minutes=30)
    )
    with Session(banco_migrado) as own:
        if purpose == AuthTokenPurpose.ACCOUNT_DELETION:
            own.get_one(User, conta_commitada).state = AccountState.ACTIVE
        token = service.issue_token(
            own,
            user_id=conta_commitada,
            purpose=purpose,
            credential_generation=1,
            clock=lambda: AGORA,
        )
        assert token is not None
        own.commit()
    ready, expired = threading.Event(), threading.Event()
    pids: list[int] = []

    def relogio() -> datetime:
        return AGORA + ttl if expired.is_set() else AGORA

    def esperar() -> str:
        with Session(banco_migrado) as request:
            request.execute(text("SET LOCAL statement_timeout = '15s'"))
            pids.append(request.scalar(text("SELECT pg_backend_pid()")))
            ready.set()
            try:
                if purpose == AuthTokenPurpose.EMAIL_VERIFICATION:
                    service.confirm_email(request, token=token, clock=relogio)
                elif purpose == AuthTokenPurpose.ACCOUNT_DELETION:
                    service.lock_deletion_target(request, token=token, clock=relogio)
                else:
                    service.reset_password(
                        request, token=token, password=SENHA, clock=relogio
                    )
            except errors.InvalidAuthTokenError:
                request.rollback()
                return "expired"
            request.commit()
            return "ok"

    with ThreadPoolExecutor(max_workers=1) as executor, Session(banco_migrado) as owner:
        owner.get(UserCredential, conta_commitada, with_for_update=True)
        owner_pid = owner.scalar(text("SELECT pg_backend_pid()"))
        future = executor.submit(esperar)
        try:
            assert ready.wait(10)
            _aguardar_bloqueio(banco_migrado, pids[0], owner_pid, future)
            expired.set()
            owner.commit()
            assert future.result(timeout=10) == "expired"
        finally:
            owner.rollback()
    with Session(banco_migrado) as check:
        cred = check.get(UserCredential, conta_commitada)
        assert cred is not None
        assert cred.security_generation == 1
        assert cred.email_verified_at is None
        assert check.scalars(select(AuthToken)).one().consumed_at is None


def test_banco_e_logs_nao_contem_senha_ou_token_bruto(
    session: Session,
    caplog: pytest.LogCaptureFixture,
) -> None:
    cred = _cadastro(session)
    token = service.issue_token(
        session,
        user_id=cred.user_id,
        purpose=AuthTokenPurpose.PASSWORD_RESET,
        credential_generation=1,
        clock=lambda: AGORA,
    )
    assert token is not None
    snapshot = str(session.execute(select(UserCredential.__table__)).all())
    snapshot += str(session.execute(select(AuthToken.__table__)).all())
    snapshot += str(session.execute(select(EmailIntention.__table__)).all())
    assert SENHA not in snapshot
    assert token not in snapshot
    assert SENHA not in caplog.text
    assert token not in caplog.text


def test_nome_com_nul_recusa_antes_de_escrever(session: Session) -> None:
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="NUL"):
        service.register_account(
            session,
            email="pessoa@example.org",
            password=SENHA,
            display_name="Nome\x00Invalido",
            clock=lambda: AGORA,
        )
    assert session.scalars(select(UserCredential)).all() == []
    assert session.scalars(select(EmailIntention)).all() == []
    assert session.scalars(select(User).where(User.id != 1)).all() == []


@pytest.mark.parametrize(
    ("proposito", "estado", "permitido"),
    [
        (AuthTokenPurpose.EMAIL_VERIFICATION, AccountState.LEGACY, False),
        (AuthTokenPurpose.EMAIL_VERIFICATION, AccountState.PENDING_VERIFICATION, True),
        (AuthTokenPurpose.EMAIL_VERIFICATION, AccountState.ACTIVE, False),
        (AuthTokenPurpose.EMAIL_VERIFICATION, AccountState.DISABLED, False),
        (AuthTokenPurpose.PASSWORD_RESET, AccountState.LEGACY, False),
        (AuthTokenPurpose.PASSWORD_RESET, AccountState.PENDING_VERIFICATION, True),
        (AuthTokenPurpose.PASSWORD_RESET, AccountState.ACTIVE, True),
        (AuthTokenPurpose.PASSWORD_RESET, AccountState.DISABLED, False),
        (AuthTokenPurpose.ACCOUNT_DELETION, AccountState.LEGACY, False),
        (AuthTokenPurpose.ACCOUNT_DELETION, AccountState.PENDING_VERIFICATION, False),
        (AuthTokenPurpose.ACCOUNT_DELETION, AccountState.ACTIVE, True),
        (AuthTokenPurpose.ACCOUNT_DELETION, AccountState.DISABLED, False),
    ],
)
def test_estado_permitido_por_proposito(
    proposito: AuthTokenPurpose, estado: AccountState, permitido: bool
) -> None:
    assert purpose_allows(proposito, estado) is permitido


def _conta_ativa(session: Session) -> UserCredential:
    """Cadastro `Pessoa@` ja verificado, sem a intencao de verificacao."""
    service.register_account(
        session,
        email="Pessoa@EXAMPLE.ORG",
        password=SENHA,
        display_name="Estudante",
        clock=lambda: AGORA,
    )
    cred = session.scalars(select(UserCredential)).one()
    cred.email_verified_at = AGORA
    session.get_one(User, cred.user_id).state = AccountState.ACTIVE
    session.execute(delete(EmailIntention))
    session.flush()
    return cred


def _token_de(
    session: Session,
    user_id: int,
    purpose: AuthTokenPurpose = AuthTokenPurpose.ACCOUNT_DELETION,
) -> str:
    token = service.issue_token(
        session,
        user_id=user_id,
        purpose=purpose,
        credential_generation=1,
        clock=lambda: AGORA,
    )
    assert token is not None
    return token


def test_pedido_de_exclusao_vale_trinta_minutos_do_pedido(session: Session) -> None:
    cred = _conta_ativa(session)
    service.request_account_deletion(session, user_id=cred.user_id, clock=lambda: AGORA)
    intention = session.scalars(select(EmailIntention)).one()
    assert intention.user_id == cred.user_id
    assert intention.purpose == AuthTokenPurpose.ACCOUNT_DELETION
    assert intention.credential_generation == 1
    assert intention.created_at == AGORA
    assert intention.expires_at == AGORA + timedelta(minutes=30)


@pytest.mark.parametrize(
    "estado",
    [AccountState.LEGACY, AccountState.PENDING_VERIFICATION, AccountState.DISABLED],
)
def test_pedido_de_exclusao_exige_conta_ativa(
    session: Session, estado: AccountState
) -> None:
    cred = _conta_ativa(session)
    session.get_one(User, cred.user_id).state = estado
    session.flush()
    service.request_account_deletion(session, user_id=cred.user_id, clock=lambda: AGORA)
    assert session.scalars(select(EmailIntention)).all() == []


def test_pedido_de_exclusao_de_conta_inexistente_nao_cria_nada(
    session: Session,
) -> None:
    service.request_account_deletion(session, user_id=-1, clock=lambda: AGORA)
    assert session.scalars(select(EmailIntention)).all() == []


def test_alvo_da_exclusao_identifica_a_conta_sem_consumir_o_token(
    session: Session,
) -> None:
    cred = _conta_ativa(session)
    account_id = session.get_one(User, cred.user_id).account_id
    token = _token_de(session, cred.user_id)

    alvo = service.lock_deletion_target(session, token=token, clock=lambda: AGORA)

    assert alvo == service.DeletionTarget(
        user_id=cred.user_id,
        account_id=account_id,
        identifiers=("pessoa@example.org", "Pessoa@example.org", str(account_id)),
    )
    assert "example.org" not in repr(alvo)
    assert session.scalars(select(AuthToken)).one().consumed_at is None
    assert (
        service.lock_deletion_target(session, token=token, clock=lambda: AGORA) == alvo
    )


def test_token_de_exclusao_vence_no_trigesimo_minuto(session: Session) -> None:
    cred = _conta_ativa(session)
    token = _token_de(session, cred.user_id)
    prazo = AGORA + timedelta(minutes=30)
    service.lock_deletion_target(
        session, token=token, clock=lambda: prazo - timedelta(microseconds=1)
    )
    with pytest.raises(errors.InvalidAuthTokenError):
        service.lock_deletion_target(session, token=token, clock=lambda: prazo)


def test_finalidades_nao_se_misturam_com_a_exclusao(session: Session) -> None:
    cred = _conta_ativa(session)
    redefinicao = _token_de(session, cred.user_id, AuthTokenPurpose.PASSWORD_RESET)
    exclusao = _token_de(session, cred.user_id)
    for token in (redefinicao, "token-desconhecido"):
        with pytest.raises(errors.InvalidAuthTokenError):
            service.lock_deletion_target(session, token=token, clock=lambda: AGORA)
    with pytest.raises(errors.InvalidAuthTokenError):
        service.reset_password(
            session,
            token=exclusao,
            password="NovaCredencialForte!2",
            clock=lambda: AGORA,
        )
    with pytest.raises(errors.InvalidAuthTokenError):
        service.confirm_email(session, token=exclusao, clock=lambda: AGORA)
    assert cred.security_generation == 1


@pytest.mark.parametrize("caminho", ["troca", "redefinicao"])
def test_mudar_a_senha_invalida_o_link_de_exclusao(
    session: Session, caminho: str
) -> None:
    cred = _conta_ativa(session)
    exclusao = _token_de(session, cred.user_id)
    if caminho == "troca":
        sessao = AuthSession(
            user_id=cred.user_id,
            auth_secret_hash="a" * 64,
            revocation_secret_hash="b" * 64,
            credential_generation=1,
            created_at=AGORA,
            last_seen_at=AGORA,
            idle_expires_at=AGORA + timedelta(days=7),
            expires_at=AGORA + timedelta(days=30),
        )
        session.add(sessao)
        session.flush()
        service.change_password(
            session,
            account=AuthenticatedAccount(
                user_id=cred.user_id,
                account_id=session.get_one(User, cred.user_id).account_id,
                session_id=sessao.id,
                offline_until=AGORA,
            ),
            current_password=SENHA,
            new_password="NovaCredencialForte!2",
            clock=lambda: AGORA,
        )
    else:
        service.reset_password(
            session,
            token=_token_de(session, cred.user_id, AuthTokenPurpose.PASSWORD_RESET),
            password="NovaCredencialForte!2",
            clock=lambda: AGORA,
        )
    with pytest.raises(errors.InvalidAuthTokenError):
        service.lock_deletion_target(session, token=exclusao, clock=lambda: AGORA)


def test_pedido_novo_nao_invalida_o_link_anterior(session: Session) -> None:
    cred = _conta_ativa(session)
    primeiro = _token_de(session, cred.user_id)
    segundo = _token_de(session, cred.user_id)
    for token in (primeiro, segundo):
        alvo = service.lock_deletion_target(session, token=token, clock=lambda: AGORA)
        assert alvo.user_id == cred.user_id
