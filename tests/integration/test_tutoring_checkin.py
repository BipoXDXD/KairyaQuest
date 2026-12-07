"""Integracao de `/api/tutoring/check-in` e `/api/tutoring/check-in/dismiss`."""

from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_session
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.main import app
from kairyaquest.modules.ai_usage.models import AIReservationRecord, AIUsageBucket
from kairyaquest.modules.flashcards.models import Flashcard, FlashcardDeck
from kairyaquest.modules.missions.cycle_domain import dia_de, segunda_da_semana
from kairyaquest.modules.missions.cycle_service import (
    NovaDiaria,
    NovaEspecial,
    criar_plano,
    ler_ciclo,
)
from kairyaquest.modules.missions.domain import MissionState
from kairyaquest.modules.missions.service import concluir_missao, criar_missao
from kairyaquest.modules.tutoring.dependencies import get_tutoria
from kairyaquest.modules.tutoring.models import TutorMessage, UserCheckinDismissal
from kairyaquest.modules.users.auth_crypto import hash_password
from kairyaquest.modules.users.auth_dependencies import get_auth_configuration
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import UserCredential
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.models import User
from kairyaquest.modules.users.preferences_domain import (
    FUSO_PREFERENCIAS,
    CoachingIntensity,
)
from kairyaquest.modules.users.preferences_service import atualizar_preferencias

# 2026-12-06 15:00 UTC == 12:00 -03:00 (America/Sao_Paulo)
MEIO_DIA_SP = datetime(2026, 12, 6, 15, 0, tzinfo=UTC)


class _RelogioMutavel:
    def __init__(self, inicial: datetime) -> None:
        self.atual = inicial

    def __call__(self) -> datetime:
        return self.atual


@pytest.fixture
def relogio() -> _RelogioMutavel:
    return _RelogioMutavel(MEIO_DIA_SP)


@pytest.fixture
def auth_config() -> ConfiguracaoDeAuth:
    return ConfiguracaoDeAuth(
        _env_file=None,
        auth_public_origin="https://study.example.org",
        auth_csrf_secret="c" * 32,
        auth_abuse_secret="a" * 32,
    )


def _autenticar_usuario(
    session: Session,
    *,
    user: User,
    email: str,
    auth_config: ConfiguracaoDeAuth,
    relogio: _RelogioMutavel,
) -> TestClient:
    user.state = AccountState.ACTIVE
    session.add(
        UserCredential(
            user_id=user.id,
            canonical_email=email,
            delivery_email=email,
            password_hash=hash_password("frase longa de check-in proativo"),
            email_verified_at=MEIO_DIA_SP,
            security_generation=1,
            created_at=MEIO_DIA_SP,
            updated_at=MEIO_DIA_SP,
        )
    )
    session.flush()
    _row, raw, _rev = create_session(
        session,
        email=email,
        password="frase longa de check-in proativo",
        config=auth_config,
        clock=relogio,
    )
    client = TestClient(app, base_url="https://study.example.org")
    client.cookies.set(
        "__Host-kairyaquest-session", raw, domain="study.example.org", path="/"
    )
    client.headers.update(
        {
            "Origin": "https://study.example.org",
            "X-CSRF-Token": client.get("/api/auth/csrf").json()["csrf_token"],
        }
    )
    return client


@pytest.fixture
def client(
    session: Session,
    relogio: _RelogioMutavel,
    auth_config: ConfiguracaoDeAuth,
) -> Iterator[TestClient]:
    anteriores = app.dependency_overrides.copy()
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_auth_configuration] = lambda: auth_config
    app.dependency_overrides[get_clock] = lambda: relogio
    # Prova que o check-in nao depende de ProvedorGroq configurado.
    app.dependency_overrides[get_tutoria] = lambda: None

    user = session.get(User, USUARIO_UNICO)
    assert user is not None
    c = _autenticar_usuario(
        session,
        user=user,
        email="checkin@example.org",
        auth_config=auth_config,
        relogio=relogio,
    )
    try:
        with c:
            yield c
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)


def _criar_plano_semana(session: Session, user_id: int, agora: datetime) -> None:
    diarias = [
        NovaDiaria(
            instructions=f"Diaria {idx}",
            completion_criterion="Feito",
            difficulty=2,
            estimated_minutes=20,
        )
        for idx in range(7)
    ]
    criar_plano(
        session,
        user_id=user_id,
        semana=segunda_da_semana(dia_de(agora)),
        diarias=diarias,
        especial=NovaEspecial(
            instructions="Especial",
            completion_criterion="Feito",
            estimated_minutes=45,
        ),
        clock=lambda: agora,
    )


def test_auth_csrf_validacao_e_cache_control(client: TestClient) -> None:
    with TestClient(app, base_url="https://study.example.org") as anonimo:
        r_get = anonimo.get("/api/tutoring/check-in")
        assert r_get.status_code == 401
        assert r_get.headers.get_list("cache-control") == ["private, no-store"]

        r_post = anonimo.post("/api/tutoring/check-in/dismiss", json={})
        assert r_post.status_code == 401
        assert r_post.headers.get_list("cache-control") == ["private, no-store"]

    with TestClient(app, base_url="https://study.example.org") as sem_csrf:
        sem_csrf.cookies.update(client.cookies)
        r_sem_csrf = sem_csrf.post(
            "/api/tutoring/check-in/dismiss",
            json={},
            headers={"Origin": "https://study.example.org"},
        )
        assert r_sem_csrf.status_code == 403
        assert r_sem_csrf.json()["code"] == "csrf_rejected"

    r_extra = client.post("/api/tutoring/check-in/dismiss", json={"extra": True})
    assert r_extra.status_code == 422


def test_usuario_limpo_retorna_clear_sem_chamar_llm(
    client: TestClient, session: Session
) -> None:
    resp = client.get("/api/tutoring/check-in")
    assert resp.status_code == 200, resp.text
    assert resp.headers.get_list("cache-control") == ["private, no-store"]
    assert resp.json() == {
        "status": "clear",
        "intensity": "balanced",
        "civil_date": "2026-12-06",
        "reason_codes": [],
        "pending_daily": False,
        "overdue_missions_count": 0,
        "upcoming_missions_count": 0,
        "due_flashcards_count": 0,
        "next_mission_id": None,
        "suggested_action": None,
    }
    assert session.scalar(select(func.count()).select_from(TutorMessage)) == 0
    assert session.scalar(select(func.count()).select_from(AIReservationRecord)) == 0
    assert session.scalar(select(func.count()).select_from(AIUsageBucket)) == 0


def test_pendencias_ordenadas_filtros_de_flashcards_e_proxima_missao(
    client: TestClient, session: Session, relogio: _RelogioMutavel
) -> None:
    # 1. Missoes avulsas: 2 atrasadas, 1 proxima (<=24h), 1 distante (>24h), 1 concluida
    atrasada_antiga = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Atrasada mais antiga",
        completion_criterion="OK",
        difficulty=2,
        estimated_minutes=20,
        deadline=MEIO_DIA_SP - timedelta(hours=5),
    )
    atrasada_recente = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Atrasada recente",
        completion_criterion="OK",
        difficulty=2,
        estimated_minutes=20,
        deadline=MEIO_DIA_SP - timedelta(hours=1),
    )
    proxima = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Proxima 6h",
        completion_criterion="OK",
        difficulty=2,
        estimated_minutes=20,
        deadline=MEIO_DIA_SP + timedelta(hours=6),
    )
    criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Distante 48h",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=15,
        deadline=MEIO_DIA_SP + timedelta(hours=48),
    )
    concluida = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Ja concluida",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=15,
        deadline=MEIO_DIA_SP - timedelta(hours=8),
    )
    concluir_missao(
        session,
        user_id=USUARIO_UNICO,
        mission_id=concluida.id,
        operation_id="op-concluir-antes",
        clock=relogio,
    )

    # 2. Plano semanal com diaria de hoje pendente
    _criar_plano_semana(session, USUARIO_UNICO, MEIO_DIA_SP)

    # 3. Flashcards: 2 vencidos em baralho ativo; exclui futuro, arquivado e
    # baralho arquivado.
    baralho_ativo = FlashcardDeck(
        user_id=USUARIO_UNICO,
        title="Baralho ativo",
        created_at=MEIO_DIA_SP - timedelta(days=1),
        updated_at=MEIO_DIA_SP - timedelta(days=1),
    )
    baralho_arquivado = FlashcardDeck(
        user_id=USUARIO_UNICO,
        title="Baralho arquivado",
        created_at=MEIO_DIA_SP - timedelta(days=1),
        updated_at=MEIO_DIA_SP - timedelta(days=1),
        archived_at=MEIO_DIA_SP - timedelta(hours=2),
    )
    session.add_all([baralho_ativo, baralho_arquivado])
    session.flush()
    session.add_all(
        [
            Flashcard(
                user_id=USUARIO_UNICO,
                deck_id=baralho_ativo.id,
                question="Q1",
                answer="A1",
                subject="Tema",
                due_at=MEIO_DIA_SP - timedelta(minutes=10),
                created_at=MEIO_DIA_SP - timedelta(days=1),
            ),
            Flashcard(
                user_id=USUARIO_UNICO,
                deck_id=baralho_ativo.id,
                question="Q2",
                answer="A2",
                subject="Tema",
                due_at=MEIO_DIA_SP,
                created_at=MEIO_DIA_SP - timedelta(days=1),
            ),
            Flashcard(
                user_id=USUARIO_UNICO,
                deck_id=baralho_ativo.id,
                question="Futura",
                answer="A3",
                subject="Tema",
                due_at=MEIO_DIA_SP + timedelta(hours=1),
                created_at=MEIO_DIA_SP - timedelta(days=1),
            ),
            Flashcard(
                user_id=USUARIO_UNICO,
                deck_id=baralho_ativo.id,
                question="Arquivado",
                answer="A4",
                subject="Tema",
                due_at=MEIO_DIA_SP - timedelta(hours=1),
                created_at=MEIO_DIA_SP - timedelta(days=1),
                archived_at=MEIO_DIA_SP - timedelta(minutes=30),
            ),
            Flashcard(
                user_id=USUARIO_UNICO,
                deck_id=baralho_arquivado.id,
                question="Em baralho arquivado",
                answer="A5",
                subject="Tema",
                due_at=MEIO_DIA_SP - timedelta(hours=1),
                created_at=MEIO_DIA_SP - timedelta(days=1),
            ),
        ]
    )
    session.flush()

    resp = client.get("/api/tutoring/check-in")
    assert resp.status_code == 200
    assert resp.json() == {
        "status": "active",
        "intensity": "balanced",
        "civil_date": "2026-12-06",
        "reason_codes": [
            "overdue_missions",
            "pending_daily",
            "upcoming_missions",
            "due_flashcards",
        ],
        "pending_daily": True,
        "overdue_missions_count": 2,
        "upcoming_missions_count": 1,
        "due_flashcards_count": 2,
        "next_mission_id": atrasada_antiga.id,
        "suggested_action": "resume_mission",
    }

    # Ao concluir as atrasadas, a diaria assume prioridade; next_mission_id
    # aponta para a proxima.
    for idx, m_id in enumerate((atrasada_antiga.id, atrasada_recente.id)):
        concluir_missao(
            session,
            user_id=USUARIO_UNICO,
            mission_id=m_id,
            operation_id=f"op-atrasada-{idx}",
            clock=relogio,
        )
    resp_diaria = client.get("/api/tutoring/check-in").json()
    assert resp_diaria["reason_codes"] == [
        "pending_daily",
        "upcoming_missions",
        "due_flashcards",
    ]
    assert resp_diaria["suggested_action"] == "start_daily"
    assert resp_diaria["next_mission_id"] == proxima.id

    # Concluindo a diaria, fica a missao proxima como acao principal.
    diaria = ler_ciclo(session, USUARIO_UNICO, clock=relogio).missao
    assert diaria is not None and diaria.missao.state is MissionState.PENDENTE
    concluir_missao(
        session,
        user_id=USUARIO_UNICO,
        mission_id=diaria.missao.id,
        operation_id="op-diaria",
        clock=relogio,
    )
    resp_proxima = client.get("/api/tutoring/check-in").json()
    assert resp_proxima["reason_codes"] == ["upcoming_missions", "due_flashcards"]
    assert resp_proxima["suggested_action"] == "resume_mission"
    assert resp_proxima["next_mission_id"] == proxima.id


def test_janela_silenciosa_cruzando_meia_noite_e_pausa_de_lembretes(
    client: TestClient, session: Session, relogio: _RelogioMutavel
) -> None:
    criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Missao pendente",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=20,
        deadline=MEIO_DIA_SP + timedelta(hours=3),
    )
    atualizar_preferencias(
        session,
        USUARIO_UNICO,
        intensity=CoachingIntensity.FIRM,
        reminders_paused=False,
        update_quiet_hours=True,
        quiet_start_hour=22,
        quiet_end_hour=7,
        now=MEIO_DIA_SP,
    )
    session.flush()

    relogio.atual = datetime(2026, 12, 6, 21, 59, tzinfo=FUSO_PREFERENCIAS)
    r_antes = client.get("/api/tutoring/check-in").json()
    assert r_antes["status"] == "active"
    assert r_antes["intensity"] == "firm"

    relogio.atual = datetime(2026, 12, 6, 22, 0, tzinfo=FUSO_PREFERENCIAS)
    r_inicio_silencio = client.get("/api/tutoring/check-in").json()
    assert r_inicio_silencio["status"] == "suppressed_quiet_hours"
    assert r_inicio_silencio["reason_codes"] == []
    assert r_inicio_silencio["suggested_action"] is None

    relogio.atual = datetime(2026, 12, 7, 6, 59, tzinfo=FUSO_PREFERENCIAS)
    resp_fim_silencio = client.get("/api/tutoring/check-in").json()
    assert resp_fim_silencio["status"] == "suppressed_quiet_hours"

    relogio.atual = datetime(2026, 12, 7, 7, 0, tzinfo=FUSO_PREFERENCIAS)
    assert client.get("/api/tutoring/check-in").json()["status"] == "active"

    # reminders_paused vence ate o horario silencioso (precedencia 1 > 2)
    atualizar_preferencias(
        session,
        USUARIO_UNICO,
        reminders_paused=True,
        now=MEIO_DIA_SP,
    )
    session.flush()
    relogio.atual = datetime(2026, 12, 6, 23, 30, tzinfo=FUSO_PREFERENCIAS)
    assert client.get("/api/tutoring/check-in").json()["status"] == "suppressed_paused"


def test_dispensa_idempotente_e_virada_de_dia_civil_em_sao_paulo(
    client: TestClient, session: Session, relogio: _RelogioMutavel
) -> None:
    criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Missao da virada",
        completion_criterion="OK",
        difficulty=2,
        estimated_minutes=20,
        deadline=MEIO_DIA_SP + timedelta(hours=20),
    )

    # 23:59 -03:00 do dia 06/12 (02:59 UTC do dia 07/12)
    relogio.atual = datetime(2026, 12, 7, 2, 59, tzinfo=UTC)
    ativo = client.get("/api/tutoring/check-in")
    assert ativo.status_code == 200
    assert ativo.json()["status"] == "active"
    assert ativo.json()["civil_date"] == "2026-12-06"

    dispensa_1 = client.post("/api/tutoring/check-in/dismiss", json={})
    assert dispensa_1.status_code == 200, dispensa_1.text
    assert dispensa_1.headers.get_list("cache-control") == ["private, no-store"]
    assert dispensa_1.json()["status"] == "dismissed_today"
    assert dispensa_1.json()["civil_date"] == "2026-12-06"
    assert dispensa_1.json()["reason_codes"] == []
    assert dispensa_1.json()["suggested_action"] is None

    # Segunda dispensa no mesmo dia e idempotente
    dispensa_2 = client.post("/api/tutoring/check-in/dismiss", json={})
    assert dispensa_2.status_code == 200
    assert dispensa_2.json()["status"] == "dismissed_today"

    registros = session.scalars(
        select(UserCheckinDismissal).where(
            UserCheckinDismissal.user_id == USUARIO_UNICO
        )
    ).all()
    assert len(registros) == 1
    assert registros[0].civil_date == date(2026, 12, 6)

    # Virada de dia civil em America/Sao_Paulo: 00:01 -03:00 do dia 07/12
    relogio.atual = datetime(2026, 12, 7, 3, 1, tzinfo=UTC)
    reativado = client.get("/api/tutoring/check-in")
    assert reativado.status_code == 200
    assert reativado.json()["status"] == "active"
    assert reativado.json()["civil_date"] == "2026-12-07"
    assert reativado.json()["reason_codes"] == ["upcoming_missions"]


def test_isolamento_entre_usuarios(
    client: TestClient,
    session: Session,
    relogio: _RelogioMutavel,
    auth_config: ConfiguracaoDeAuth,
) -> None:
    criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Missao usuario 1",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=15,
        deadline=MEIO_DIA_SP - timedelta(hours=2),
    )
    outro = User(
        state=AccountState.ACTIVE, display_name="Outro Usuario", locale="pt-BR"
    )
    session.add(outro)
    session.flush()
    criar_missao(
        session,
        user_id=outro.id,
        instructions="Missao usuario 2",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=15,
        deadline=MEIO_DIA_SP + timedelta(hours=2),
    )

    assert client.post("/api/tutoring/check-in/dismiss", json={}).status_code == 200

    with _autenticar_usuario(
        session,
        user=outro,
        email="outro-checkin@example.org",
        auth_config=auth_config,
        relogio=relogio,
    ) as client_outro:
        resp = client_outro.get("/api/tutoring/check-in")
        assert resp.status_code == 200
        dados = resp.json()
        assert dados["status"] == "active"
        assert dados["overdue_missions_count"] == 0
        assert dados["upcoming_missions_count"] == 1
