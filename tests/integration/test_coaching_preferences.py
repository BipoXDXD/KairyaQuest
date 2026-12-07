"""Integracao de `/api/me/preferences`, servico e contexto da tutoria."""

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from integration.conftest import Conversa
from integration.provedor_falso import ServidorGroqFalso, dados_do_contexto
from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_session
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.main import app
from kairyaquest.modules.tutoring.context import montar_turno
from kairyaquest.modules.tutoring.provider import Turno
from kairyaquest.modules.tutoring.service import ParaGerar, Tutoria, preparar_turno
from kairyaquest.modules.users.auth_crypto import hash_password
from kairyaquest.modules.users.auth_dependencies import get_auth_configuration
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import UserCredential
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.models import User, UserCoachingPreference
from kairyaquest.modules.users.preferences_domain import (
    CoachingIntensity,
    CoachingPreferences,
)
from kairyaquest.modules.users.preferences_service import (
    atualizar_preferencias,
    ler_preferencias,
)

# 15:00 UTC == 12:00 America/Sao_Paulo (fora de 22..07)
MEIO_DIA_SP_EM_UTC = datetime(2026, 12, 6, 15, 0, tzinfo=UTC)
# 02:00 UTC do dia seguinte == 23:00 America/Sao_Paulo do mesmo dia (dentro de 22..07)
NOITE_SP_EM_UTC = datetime(2026, 12, 7, 2, 0, tzinfo=UTC)


class RelogioMutavel:
    """Relogio controlavel para validar `is_quiet_now` na mesma sessao."""

    def __init__(self, inicial: datetime) -> None:
        self.atual = inicial

    def __call__(self) -> datetime:
        return self.atual


@pytest.fixture
def relogio() -> RelogioMutavel:
    return RelogioMutavel(MEIO_DIA_SP_EM_UTC)


@pytest.fixture
def auth_config() -> ConfiguracaoDeAuth:
    return ConfiguracaoDeAuth(
        _env_file=None,
        auth_public_origin="https://study.example.org",
        auth_csrf_secret="c" * 32,
        auth_abuse_secret="a" * 32,
    )


@pytest.fixture
def client(
    session: Session,
    relogio: RelogioMutavel,
    auth_config: ConfiguracaoDeAuth,
) -> Iterator[TestClient]:
    """Cliente autenticado ligado a sessao com savepoint/rollback do teste."""
    anteriores = app.dependency_overrides.copy()
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_auth_configuration] = lambda: auth_config
    app.dependency_overrides[get_clock] = lambda: relogio

    user = session.get(User, USUARIO_UNICO)
    assert user is not None
    user.state = AccountState.ACTIVE
    session.add(
        UserCredential(
            user_id=user.id,
            canonical_email="prefs@example.org",
            delivery_email="prefs@example.org",
            password_hash=hash_password("frase longa de preferencias"),
            email_verified_at=MEIO_DIA_SP_EM_UTC,
            security_generation=1,
            created_at=MEIO_DIA_SP_EM_UTC,
            updated_at=MEIO_DIA_SP_EM_UTC,
        )
    )
    session.flush()
    _row, raw, _revocation = create_session(
        session,
        email="prefs@example.org",
        password="frase longa de preferencias",
        config=auth_config,
        clock=relogio,
    )
    try:
        with TestClient(app, base_url="https://study.example.org") as c:
            c.cookies.set(
                "__Host-kairyaquest-session", raw, domain="study.example.org", path="/"
            )
            c.headers.update(
                {
                    "Origin": "https://study.example.org",
                    "X-CSRF-Token": c.get("/api/auth/csrf").json()["csrf_token"],
                }
            )
            yield c
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)


def _linha_salva(session: Session) -> UserCoachingPreference | None:
    return session.scalar(
        select(UserCoachingPreference).where(
            UserCoachingPreference.user_id == USUARIO_UNICO
        )
    )


def test_get_e_patch_exigem_autenticacao_e_csrf(
    client: TestClient,
) -> None:
    with TestClient(app, base_url="https://study.example.org") as anonimo:
        r_get = anonimo.get("/api/me/preferences")
        assert r_get.status_code == 401
        assert r_get.headers.get_list("cache-control") == ["private, no-store"]

        r_patch = anonimo.patch("/api/me/preferences", json={"intensity": "firm"})
        assert r_patch.status_code == 401
        assert r_patch.headers.get_list("cache-control") == ["private, no-store"]

    with TestClient(app, base_url="https://study.example.org") as sem_csrf:
        sem_csrf.cookies.update(client.cookies)
        r_sem_csrf = sem_csrf.patch(
            "/api/me/preferences",
            json={"intensity": "firm"},
            headers={"Origin": "https://study.example.org"},
        )
        assert r_sem_csrf.status_code == 403
        assert r_sem_csrf.json()["code"] == "csrf_rejected"


def test_get_sem_registro_devolve_padroes_sem_gravar(
    client: TestClient, session: Session
) -> None:
    resp = client.get("/api/me/preferences")
    assert resp.status_code == 200
    assert resp.headers.get_list("cache-control") == ["private, no-store"]
    assert resp.json() == {
        "intensity": "balanced",
        "reminders_paused": False,
        "quiet_start_hour": None,
        "quiet_end_hour": None,
        "is_quiet_now": False,
        "updated_at": None,
    }
    assert _linha_salva(session) is None


def test_patch_parcial_atualiza_preserva_e_limpa_janela_silenciosa(
    client: TestClient, session: Session, relogio: RelogioMutavel
) -> None:
    # 1. Atualiza apenas intensity
    r1 = client.patch("/api/me/preferences", json={"intensity": "gentle"})
    assert r1.status_code == 200, r1.text
    assert r1.headers.get_list("cache-control") == ["private, no-store"]
    assert r1.json() == {
        "intensity": "gentle",
        "reminders_paused": False,
        "quiet_start_hour": None,
        "quiet_end_hour": None,
        "is_quiet_now": False,
        "updated_at": MEIO_DIA_SP_EM_UTC.isoformat().replace("+00:00", "Z"),
    }

    # 2. Atualiza apenas reminders_paused
    r2 = client.patch("/api/me/preferences", json={"reminders_paused": True})
    assert r2.status_code == 200, r2.text
    assert r2.json()["intensity"] == "gentle"
    assert r2.json()["reminders_paused"] is True
    assert r2.json()["quiet_start_hour"] is None

    # 3. Define janela silenciosa noturna (22..07 SP) fora do horario
    r3 = client.patch(
        "/api/me/preferences",
        json={"quiet_start_hour": 22, "quiet_end_hour": 7},
    )
    assert r3.status_code == 200, r3.text
    assert r3.json()["intensity"] == "gentle"
    assert r3.json()["reminders_paused"] is True
    assert r3.json()["quiet_start_hour"] == 22
    assert r3.json()["quiet_end_hour"] == 7
    assert r3.json()["is_quiet_now"] is False

    # 4. Quando o relogio entra na janela (23:00 SP), GET reflete is_quiet_now
    relogio.atual = NOITE_SP_EM_UTC
    r_noite = client.get("/api/me/preferences")
    assert r_noite.status_code == 200
    assert r_noite.json()["is_quiet_now"] is True

    # 5. Limpa a janela silenciosa enviando ambos como null
    r4 = client.patch(
        "/api/me/preferences",
        json={"quiet_start_hour": None, "quiet_end_hour": None},
    )
    assert r4.status_code == 200, r4.text
    assert r4.json()["quiet_start_hour"] is None
    assert r4.json()["quiet_end_hour"] is None
    assert r4.json()["is_quiet_now"] is False
    assert r4.json()["intensity"] == "gentle"
    assert r4.json()["reminders_paused"] is True

    # 6. Atualizacao completa e idempotente
    corpo_completo = {
        "intensity": "firm",
        "reminders_paused": False,
        "quiet_start_hour": 9,
        "quiet_end_hour": 12,
    }
    r5 = client.patch("/api/me/preferences", json=corpo_completo)
    assert r5.status_code == 200
    r6 = client.patch("/api/me/preferences", json=corpo_completo)
    assert r6.status_code == 200
    assert r6.json() == r5.json()

    salvo = _linha_salva(session)
    assert salvo is not None
    assert salvo.intensity == "firm"
    assert salvo.reminders_paused is False
    assert salvo.quiet_start_hour == 9
    assert salvo.quiet_end_hour == 12


@pytest.mark.parametrize(
    "corpo",
    [
        {"intensity": "firm", "extra": 1},
        {"intensity": "invalida", "role": "admin"},
    ],
)
def test_campo_extra_devolve_400_e_nao_grava(
    client: TestClient, session: Session, corpo: dict[str, Any]
) -> None:
    resp = client.patch("/api/me/preferences", json=corpo)
    assert resp.status_code == 400
    assert resp.json() == {
        "detail": "campo desconhecido no corpo",
        "code": "campo_desconhecido",
    }
    assert _linha_salva(session) is None


@pytest.mark.parametrize(
    "corpo",
    [
        {},
        [],
        "gentle",
        None,
        {"intensity": None},
        {"reminders_paused": None},
        {"intensity": "agressiva"},
        {"intensity": "FIRM"},
        {"reminders_paused": "true"},
        {"reminders_paused": 1},
        {"quiet_start_hour": 22},
        {"quiet_end_hour": 7},
        {"quiet_start_hour": 22, "quiet_end_hour": None},
        {"quiet_start_hour": None, "quiet_end_hour": 7},
        {"quiet_start_hour": 22, "quiet_end_hour": 22},
        {"quiet_start_hour": -1, "quiet_end_hour": 7},
        {"quiet_start_hour": 24, "quiet_end_hour": 7},
        {"quiet_start_hour": True, "quiet_end_hour": 7},
        {"quiet_start_hour": 22, "quiet_end_hour": False},
        {"quiet_start_hour": 22.5, "quiet_end_hour": 7},
        {"quiet_start_hour": "22", "quiet_end_hour": 7},
    ],
)
def test_payload_invalido_devolve_422_e_preserva_estado(
    client: TestClient, session: Session, corpo: Any
) -> None:
    resp = client.patch(
        "/api/me/preferences",
        json=corpo,
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 422
    assert _linha_salva(session) is None
    for proibido in ("Traceback", "sqlalchemy", "kairyaquest.", "SELECT"):
        assert proibido not in resp.text


def test_servico_recusa_chamada_sem_campos_e_nao_commita(session: Session) -> None:
    with pytest.raises(ValueError, match="ao menos um campo"):
        atualizar_preferencias(
            session,
            USUARIO_UNICO,
            intensity=None,
            reminders_paused=None,
            update_quiet_hours=False,
            quiet_start_hour=None,
            quiet_end_hour=None,
            now=MEIO_DIA_SP_EM_UTC,
        )

    prefs = ler_preferencias(session, USUARIO_UNICO)
    assert prefs == CoachingPreferences(
        intensity=CoachingIntensity.BALANCED,
        reminders_paused=False,
        quiet_start_hour=None,
        quiet_end_hour=None,
        updated_at=None,
    )


def test_contexto_da_tutoria_recebe_preferencias_do_usuario(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    conversa: Conversa,
) -> None:
    with fabrica() as s:
        atualizar_preferencias(
            s,
            USUARIO_UNICO,
            intensity=CoachingIntensity.FIRM,
            reminders_paused=True,
            update_quiet_hours=True,
            quiet_start_hour=22,
            quiet_end_hour=7,
            now=NOITE_SP_EM_UTC,
        )
        s.commit()

    try:
        with fabrica() as s:
            preparo = preparar_turno(
                s,
                user_id=USUARIO_UNICO,
                client_message_id=conversa.id("prefs-contexto"),
                conteudo="Como devo estudar hoje?",
                tutoria=tutoria,
                clock=lambda: NOITE_SP_EM_UTC,
            )
            s.commit()
        assert isinstance(preparo, ParaGerar)
        contexto = dados_do_contexto(preparo.turno.contexto)
        assert contexto["coaching_preferences"] == {
            "intensity": "firm",
            "reminders_paused": True,
            "quiet_hours_active": True,
        }
    finally:
        with fabrica() as s:
            s.query(UserCoachingPreference).filter(
                UserCoachingPreference.user_id == USUARIO_UNICO
            ).delete()
            s.commit()


def test_montar_turno_com_preferencias_calcula_quiet_hours() -> None:
    from kairyaquest.modules.progression.domain import CATALOGO, FaixaDoNivel
    from kairyaquest.modules.progression.service import ConquistaNoPainel, Progresso

    progresso = Progresso(
        xp_total=0,
        faixa=FaixaDoNivel(1, 0, 100),
        rank="rank_seed",
        conquistas=tuple(ConquistaNoPainel(c, None) for c in CATALOGO),
    )
    prefs = CoachingPreferences(
        intensity=CoachingIntensity.GENTLE,
        reminders_paused=False,
        quiet_start_hour=22,
        quiet_end_hour=7,
        updated_at=MEIO_DIA_SP_EM_UTC,
    )
    turno: Turno = montar_turno(
        persona="P",
        agora=MEIO_DIA_SP_EM_UTC,
        pendentes=[],
        progresso=progresso,
        historico=[],
        preferencias=prefs,
    )
    contexto = dados_do_contexto(turno.contexto)
    assert contexto["coaching_preferences"] == {
        "intensity": "gentle",
        "reminders_paused": False,
        "quiet_hours_active": False,
    }
