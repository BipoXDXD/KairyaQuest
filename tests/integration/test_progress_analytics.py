"""`GET /api/progress/analytics`: janela 30d/90d, previsao 7d, retencao e isolamento."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from integration.authenticated_client import authenticated_client
from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_session
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.main import app
from kairyaquest.modules.flashcards.domain import ReviewResult
from kairyaquest.modules.flashcards.models import (
    Flashcard,
    FlashcardDeck,
    FlashcardReview,
)
from kairyaquest.modules.missions.cycle_domain import FUSO_DO_CICLO, dia_de
from kairyaquest.modules.missions.models import MissionFocusSession
from kairyaquest.modules.missions.service import (
    concluir_missao,
    criar_missao,
    iniciar_missao,
)
from kairyaquest.modules.progression.analytics import ler_analytics_de_estudo
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.models import User

# 2026-12-06 18:00 UTC = 2026-12-06 15:00 BRT
AGORA = datetime(2026, 12, 6, 18, 0, tzinfo=UTC)


@pytest.fixture
def client(legacy_account: None, session: Session) -> Iterator[TestClient]:
    anteriores = app.dependency_overrides.copy()
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: lambda: AGORA
    try:
        with authenticated_client(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)


def test_usuario_vazio_defaults_e_cache_control(client: TestClient) -> None:
    resp = client.get("/api/progress/analytics")
    assert resp.status_code == 200, resp.text
    assert resp.headers.get_list("cache-control") == ["private, no-store"]
    corpo = resp.json()
    assert corpo["window_days"] == 30
    assert corpo["timezone"] == "America/Sao_Paulo"
    hoje = dia_de(AGORA)
    assert len(corpo["daily_activity"]) == 30
    assert corpo["daily_activity"][0] == {
        "date": (hoje - timedelta(days=29)).isoformat(),
        "focus_seconds": 0,
        "missions_completed": 0,
        "flashcards_reviewed": 0,
        "intensity_level": 0,
    }
    assert corpo["daily_activity"][-1] == {
        "date": hoje.isoformat(),
        "focus_seconds": 0,
        "missions_completed": 0,
        "flashcards_reviewed": 0,
        "intensity_level": 0,
    }
    assert corpo["due_forecast_7d"] == [
        {"date": (hoje + timedelta(days=i)).isoformat(), "due_count": 0}
        for i in range(7)
    ]
    assert corpo["deck_retention"] == []


@pytest.mark.parametrize("param", ["7", "14", "31", "0", "-1", "abc"])
def test_days_invalido_retorna_422(client: TestClient, param: str) -> None:
    resp = client.get(f"/api/progress/analytics?days={param}")
    assert resp.status_code == 422


def test_janela_90_dias_e_recusa_dominio_fora_do_contrato(
    client: TestClient, session: Session
) -> None:
    resp = client.get("/api/progress/analytics?days=90")
    assert resp.status_code == 200
    corpo = resp.json()
    hoje = dia_de(AGORA)
    assert corpo["window_days"] == 90
    assert len(corpo["daily_activity"]) == 90
    assert corpo["daily_activity"][0]["date"] == (hoje - timedelta(days=89)).isoformat()
    assert corpo["daily_activity"][-1]["date"] == hoje.isoformat()

    with pytest.raises(ValueError, match="30 ou 90"):
        ler_analytics_de_estudo(
            session,
            USUARIO_UNICO,
            window_days=15,  # type: ignore[arg-type]
            clock=lambda: AGORA,
        )


def test_analytics_completo_meia_noite_forecast_retencao_arquivados_e_isolamento(
    client: TestClient, session: Session
) -> None:
    hoje = dia_de(AGORA)
    ontem = hoje - timedelta(days=1)

    # 1. Foco cruzando meia-noite BRT entre ontem (23:50) e hoje (00:20)
    #    + segmento aberto iniciado hoje as 14:30 BRT (ate 15:00 BRT = 1800s)
    m_foco = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Foco",
        completion_criterion="OK",
        difficulty=2,
        estimated_minutes=60,
        deadline=AGORA + timedelta(days=2),
    )
    session.add(
        MissionFocusSession(
            mission_id=m_foco.id,
            user_id=USUARIO_UNICO,
            started_at=datetime(
                ontem.year, ontem.month, ontem.day, 23, 50, tzinfo=FUSO_DO_CICLO
            ),
            ended_at=datetime(
                hoje.year, hoje.month, hoje.day, 0, 20, tzinfo=FUSO_DO_CICLO
            ),
        )
    )
    iniciar_missao(
        session,
        USUARIO_UNICO,
        m_foco.id,
        "op-foco-aberto",
        clock=lambda: AGORA - timedelta(minutes=30),
    )

    # 2. Missao concluida em 2026-12-06 02:30 UTC (= 2026-12-05 23:30 BRT -> ontem!)
    m_ontem = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Missao BRT ontem",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=15,
        deadline=AGORA + timedelta(days=1),
    )
    concluir_missao(
        session,
        USUARIO_UNICO,
        m_ontem.id,
        "op-missao-ontem",
        clock=lambda: datetime(2026, 12, 6, 2, 30, tzinfo=UTC),
    )

    # 3. Baralhos e cartoes (ativos, arquivados, vencidos e futuros)
    deck_a = FlashcardDeck(user_id=USUARIO_UNICO, title="Baralho A (0% ret)")
    deck_b = FlashcardDeck(user_id=USUARIO_UNICO, title="Baralho B (50% ret, 2 due)")
    deck_c = FlashcardDeck(user_id=USUARIO_UNICO, title="Baralho C (50% ret, 1 due)")
    deck_vazio = FlashcardDeck(user_id=USUARIO_UNICO, title="Baralho Vazio (None)")
    deck_arquivado = FlashcardDeck(
        user_id=USUARIO_UNICO,
        title="Baralho Arquivado",
        archived_at=AGORA - timedelta(days=1),
    )
    session.add_all([deck_a, deck_b, deck_c, deck_vazio, deck_arquivado])
    session.flush()

    def add_card(
        deck_id: int,
        due_at: datetime,
        *,
        archived_at: datetime | None = None,
        q: str = "Q",
    ) -> Flashcard:
        c = Flashcard(
            user_id=USUARIO_UNICO,
            deck_id=deck_id,
            question=q,
            answer="A",
            subject="Tema",
            due_at=due_at,
            created_at=AGORA - timedelta(days=40),
            archived_at=archived_at,
        )
        session.add(c)
        return c

    # Forecast:
    # Day 0 (hoje):
    #   - atrasado em deck_a (due_at = AGORA - 2d)
    #   - vencido hoje em deck_b (due_at = AGORA)
    #   - vence ainda hoje as 23:59 BRT em deck_b (entra em forecast Day 0,
    #     NAO em deck_retention due_count pois > AGORA)
    # Day 1 (amanha 00:00 BRT exato): 1 cartao em deck_c
    # Day 3: 1 cartao em deck_b
    # Day 6: 1 cartao em deck_a
    # Day 7 (fora da previsao 7d): 1 cartao em deck_a
    # Arquivados (excluidos de forecast e card_count/due_count):
    #   - cartao arquivado em deck_a vencido
    #   - cartao ativo em deck_arquivado vencido
    c_a1 = add_card(deck_a.id, AGORA - timedelta(days=2), q="A1")
    c_b1 = add_card(deck_b.id, AGORA, q="B1")
    add_card(
        deck_b.id,
        datetime(hoje.year, hoje.month, hoje.day, 23, 59, tzinfo=FUSO_DO_CICLO),
        q="B2-fim-hoje",
    )
    # Para deck_b ter due_count=2 (<= AGORA) vs deck_c due_count=1:
    add_card(deck_b.id, AGORA - timedelta(minutes=5), q="B3-atrasado")
    c_c1 = add_card(deck_c.id, AGORA - timedelta(minutes=1), q="C1")
    add_card(
        deck_c.id,
        datetime(
            (hoje + timedelta(days=1)).year,
            (hoje + timedelta(days=1)).month,
            (hoje + timedelta(days=1)).day,
            0,
            0,
            tzinfo=FUSO_DO_CICLO,
        ),
        q="C2-dia1",
    )
    add_card(
        deck_b.id,
        datetime(
            (hoje + timedelta(days=3)).year,
            (hoje + timedelta(days=3)).month,
            (hoje + timedelta(days=3)).day,
            10,
            0,
            tzinfo=FUSO_DO_CICLO,
        ),
        q="B4-dia3",
    )
    add_card(
        deck_a.id,
        datetime(
            (hoje + timedelta(days=6)).year,
            (hoje + timedelta(days=6)).month,
            (hoje + timedelta(days=6)).day,
            23,
            0,
            tzinfo=FUSO_DO_CICLO,
        ),
        q="A2-dia6",
    )
    add_card(
        deck_a.id,
        datetime(
            (hoje + timedelta(days=7)).year,
            (hoje + timedelta(days=7)).month,
            (hoje + timedelta(days=7)).day,
            0,
            0,
            tzinfo=FUSO_DO_CICLO,
        ),
        q="A3-dia7-fora",
    )
    c_arq = add_card(
        deck_a.id,
        AGORA - timedelta(hours=1),
        archived_at=AGORA - timedelta(minutes=10),
        q="A-arq",
    )
    add_card(deck_arquivado.id, AGORA - timedelta(hours=1), q="Deck-arq")
    session.flush()

    # Revisoes nos ultimos 30d e alem:
    # - deck_a: 1 AGAIN ontem (ret 0.0); 1 REMEMBERED ha 31d (fora de 30d)
    # - deck_b: 1 REMEMBERED hoje, 1 AGAIN hoje (ret 0.5)
    # - deck_c: 1 REMEMBERED ha 5d, 1 AGAIN ha 5d, + 1 conflict (ignorado) -> ret 0.5
    # - cartao arquivado c_arq teve 1 conflict (ignorado)
    fp = "d" * 64
    revisoes = [
        (c_a1.id, ReviewResult.AGAIN, AGORA - timedelta(days=1), "applied"),
        (c_a1.id, ReviewResult.REMEMBERED, AGORA - timedelta(days=31), "applied"),
        (c_b1.id, ReviewResult.REMEMBERED, AGORA - timedelta(hours=2), "applied"),
        (c_b1.id, ReviewResult.AGAIN, AGORA - timedelta(hours=1), "applied"),
        (c_c1.id, ReviewResult.REMEMBERED, AGORA - timedelta(days=5), "applied"),
        (c_c1.id, ReviewResult.AGAIN, AGORA - timedelta(days=5), "applied"),
        (c_c1.id, ReviewResult.AGAIN, None, "conflict"),
        (c_arq.id, ReviewResult.AGAIN, None, "conflict"),
    ]
    for idx, (cid, res, eff, st) in enumerate(revisoes):
        session.add(
            FlashcardReview(
                user_id=USUARIO_UNICO,
                operation_id=uuid4(),
                card_id=cid,
                fingerprint=fp,
                expected_content_version=1,
                expected_review_version=idx,
                result=res,
                reviewed_at=AGORA,
                effective_at=eff,
                received_at=AGORA,
                status=st,
                reason=None if st == "applied" else "content_changed",
            )
        )

    # 4. Outro usuario: nada deve vazar
    outro = User(display_name="Outro", state=AccountState.ACTIVE)
    session.add(outro)
    session.flush()
    m_outro = criar_missao(
        session,
        user_id=outro.id,
        instructions="Alheia",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=15,
        deadline=AGORA + timedelta(days=1),
    )
    iniciar_missao(
        session,
        outro.id,
        m_outro.id,
        "op-outro-start",
        clock=lambda: AGORA - timedelta(hours=1),
    )
    concluir_missao(session, outro.id, m_outro.id, "op-outro-done", clock=lambda: AGORA)
    deck_outro = FlashcardDeck(user_id=outro.id, title="Deck Alheio")
    session.add(deck_outro)
    session.flush()
    card_outro = Flashcard(
        user_id=outro.id,
        deck_id=deck_outro.id,
        question="Q",
        answer="A",
        subject="S",
        due_at=AGORA,
        created_at=AGORA - timedelta(days=1),
    )
    session.add(card_outro)
    session.flush()
    session.add(
        FlashcardReview(
            user_id=outro.id,
            operation_id=uuid4(),
            card_id=card_outro.id,
            fingerprint=fp,
            expected_content_version=1,
            expected_review_version=0,
            result=ReviewResult.REMEMBERED,
            reviewed_at=AGORA,
            effective_at=AGORA,
            received_at=AGORA,
            status="applied",
            reason=None,
        )
    )
    session.flush()

    resp = client.get("/api/progress/analytics?days=30")
    assert resp.status_code == 200, resp.text
    corpo = resp.json()

    por_dia = {item["date"]: item for item in corpo["daily_activity"]}
    # Ontem: 600s foco (23:50..00:00), 1 missao (02:30 UTC = 23:30 BRT), 1 revisao
    assert por_dia[ontem.isoformat()] == {
        "date": ontem.isoformat(),
        "focus_seconds": 600,
        "missions_completed": 1,
        "flashcards_reviewed": 1,
        "intensity_level": 2,
    }
    # Hoje: 1200s (00:00..00:20) + 1800s (14:30..15:00 aberto) = 3000s, 2 revisoes
    assert por_dia[hoje.isoformat()] == {
        "date": hoje.isoformat(),
        "focus_seconds": 3000,
        "missions_completed": 0,
        "flashcards_reviewed": 2,
        "intensity_level": 3,
    }
    # 5 dias atras: 2 revisoes
    assert por_dia[(hoje - timedelta(days=5)).isoformat()]["flashcards_reviewed"] == 2

    # Previsao 7d:
    # Day 0: c_a1, c_b1, B2-fim-hoje, B3-atrasado, c_c1 = 5
    # Day 1: C2-dia1 = 1
    # Day 3: B4-dia3 = 1
    # Day 6: A2-dia6 = 1
    assert corpo["due_forecast_7d"] == [
        {"date": hoje.isoformat(), "due_count": 5},
        {"date": (hoje + timedelta(days=1)).isoformat(), "due_count": 1},
        {"date": (hoje + timedelta(days=2)).isoformat(), "due_count": 0},
        {"date": (hoje + timedelta(days=3)).isoformat(), "due_count": 1},
        {"date": (hoje + timedelta(days=4)).isoformat(), "due_count": 0},
        {"date": (hoje + timedelta(days=5)).isoformat(), "due_count": 0},
        {"date": (hoje + timedelta(days=6)).isoformat(), "due_count": 1},
    ]

    # Retencao por baralho (arquivado excluido):
    # Ordem: deck_a (0.0), deck_b (0.5, due=2), deck_c (0.5, due=1), deck_vazio (None)
    assert corpo["deck_retention"] == [
        {
            "deck_id": deck_a.id,
            "deck_title": "Baralho A (0% ret)",
            "card_count": 3,
            "due_count": 1,
            "reviewed_30d": 1,
            "retention_rate_30d": 0.0,
        },
        {
            "deck_id": deck_b.id,
            "deck_title": "Baralho B (50% ret, 2 due)",
            "card_count": 4,
            "due_count": 2,
            "reviewed_30d": 2,
            "retention_rate_30d": 0.5,
        },
        {
            "deck_id": deck_c.id,
            "deck_title": "Baralho C (50% ret, 1 due)",
            "card_count": 2,
            "due_count": 1,
            "reviewed_30d": 2,
            "retention_rate_30d": 0.5,
        },
        {
            "deck_id": deck_vazio.id,
            "deck_title": "Baralho Vazio (None)",
            "card_count": 0,
            "due_count": 0,
            "reviewed_30d": 0,
            "retention_rate_30d": None,
        },
    ]
