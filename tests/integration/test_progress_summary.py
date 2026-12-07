"""`GET /api/progress/summary`: janelas, foco ativo, retencao e isolamento."""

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
from kairyaquest.modules.missions.cycle_domain import dia_de, segunda_da_semana
from kairyaquest.modules.missions.cycle_service import (
    NovaDiaria,
    NovaEspecial,
    criar_plano,
    ler_plano_atual,
)
from kairyaquest.modules.missions.models import MissionFocusSession
from kairyaquest.modules.missions.service import (
    concluir_missao,
    criar_missao,
    iniciar_missao,
)
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.models import User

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


def test_usuario_vazio_e_cabecalho_cache_control(client: TestClient) -> None:
    resp = client.get("/api/progress/summary")
    assert resp.status_code == 200, resp.text
    assert resp.headers.get_list("cache-control") == ["private, no-store"]
    assert resp.json() == {
        "focus_seconds_7d": 0,
        "focus_seconds_30d": 0,
        "missions_completed_7d": 0,
        "missions_completed_30d": 0,
        "streak": 0,
        "flashcards_due": 0,
        "flashcards_reviewed_7d": 0,
        "flashcards_retention_rate": None,
    }


def test_fronteiras_7d_30d_foco_ativo_streak_e_retencao(
    client: TestClient, session: Session
) -> None:
    inicio_7d = AGORA - timedelta(days=7)
    inicio_30d = AGORA - timedelta(days=30)

    # 1. Missoes concluidas nas fronteiras exatas
    # - 1 exatamente em inicio_7d (entra em 7d e 30d)
    # - 1 em inicio_7d - 1s (entra so em 30d)
    # - 1 exatamente em inicio_30d (entra so em 30d)
    # - 1 em inicio_30d - 1s (nao entra em nenhuma)
    instantes_conclusao = [
        inicio_7d,
        inicio_7d - timedelta(seconds=1),
        inicio_30d,
        inicio_30d - timedelta(seconds=1),
    ]
    for idx, t in enumerate(instantes_conclusao):
        m = criar_missao(
            session,
            user_id=USUARIO_UNICO,
            instructions=f"M{idx}",
            completion_criterion="OK",
            difficulty=1,
            estimated_minutes=15,
            deadline=AGORA + timedelta(days=1),
        )

        def relogio_conclusao(instante: datetime = t) -> datetime:
            return instante

        concluir_missao(
            session, USUARIO_UNICO, m.id, f"op-c-{idx}", clock=relogio_conclusao
        )

    # 2. Foco:
    # - segmento fechado ha 20 dias de 120s (entra so em 30d)
    # - segmento aberto que iniciou 8 dias atras (cruza inicio_7d):
    #   7d recebe 7*86400s, 30d recebe 8*86400s + 120s
    m_foco = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Foco longo",
        completion_criterion="OK",
        difficulty=2,
        estimated_minutes=60,
        deadline=AGORA + timedelta(days=5),
    )
    iniciar_missao(
        session,
        USUARIO_UNICO,
        m_foco.id,
        "op-f-start",
        clock=lambda: AGORA - timedelta(days=8),
    )
    # Segmento historico ja fechado ha 20 dias noutra missao
    m_hist = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Historica",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=15,
        deadline=AGORA + timedelta(days=2),
    )
    session.add(
        MissionFocusSession(
            mission_id=m_hist.id,
            user_id=USUARIO_UNICO,
            started_at=AGORA - timedelta(days=20, seconds=120),
            ended_at=AGORA - timedelta(days=20),
        )
    )

    # 3. Streak: plano da semana com diaria de hoje concluida -> streak = 1
    hoje_sp = dia_de(AGORA)
    segunda_sp = segunda_da_semana(hoje_sp)
    segunda_instante = datetime.combine(segunda_sp, AGORA.timetz())
    diaria = NovaDiaria("Diaria", "OK", 1, 20)
    criar_plano(
        session,
        user_id=USUARIO_UNICO,
        semana=segunda_sp,
        diarias=[diaria] * 7,
        especial=NovaEspecial("Especial", "OK", 40),
        clock=lambda: segunda_instante,
    )
    plano_hoje = ler_plano_atual(session, USUARIO_UNICO, clock=lambda: AGORA)
    assert plano_hoje is not None
    hoje_missao = next(d.missao for d in plano_hoje.dias if d.dia == hoje_sp)
    assert hoje_missao is not None
    concluir_missao(
        session, USUARIO_UNICO, hoje_missao.missao.id, "op-diaria", clock=lambda: AGORA
    )

    # 4. Flashcards: 2 vencidos (<= AGORA), 1 futuro (> AGORA)
    baralho = FlashcardDeck(user_id=USUARIO_UNICO, title="Baralho")
    session.add(baralho)
    session.flush()
    cards: list[Flashcard] = []
    for i, venc in enumerate(
        [AGORA - timedelta(minutes=5), AGORA, AGORA + timedelta(minutes=1)]
    ):
        c = Flashcard(
            user_id=USUARIO_UNICO,
            deck_id=baralho.id,
            question=f"P{i}",
            answer=f"R{i}",
            subject="Tema",
            due_at=venc,
            created_at=inicio_30d - timedelta(days=5),
        )
        session.add(c)
        cards.append(c)
    session.flush()

    # Revisoes:
    # - 1 applied REMEMBERED em inicio_7d (entra em 7d e 30d)
    # - 1 applied AGAIN em AGORA - 1 dia (entra em 7d e 30d)
    # - 1 applied REMEMBERED em inicio_7d - 1s (nao entra 7d; entra 30d)
    # - 1 applied REMEMBERED em inicio_30d (entra 30d)
    # - 1 applied AGAIN em inicio_30d - 1s (fora de 30d)
    # - 1 conflict (effective_at=None) em AGORA (nao entra em nenhuma)
    fp = "a" * 64
    revisoes = [
        (ReviewResult.REMEMBERED, inicio_7d, "applied"),
        (ReviewResult.AGAIN, AGORA - timedelta(days=1), "applied"),
        (ReviewResult.REMEMBERED, inicio_7d - timedelta(seconds=1), "applied"),
        (ReviewResult.REMEMBERED, inicio_30d, "applied"),
        (ReviewResult.AGAIN, inicio_30d - timedelta(seconds=1), "applied"),
        (ReviewResult.AGAIN, None, "conflict"),
    ]
    for idx, (res, eff, st) in enumerate(revisoes):
        session.add(
            FlashcardReview(
                user_id=USUARIO_UNICO,
                operation_id=uuid4(),
                card_id=cards[0].id,
                fingerprint=fp,
                expected_content_version=1,
                expected_review_version=idx,
                result=res,
                reviewed_at=AGORA,
                effective_at=eff,
                received_at=AGORA,
                status=st,
                reason=None if st == "applied" else "review_changed",
            )
        )

    # 5. Dados de OUTRO usuario nao podem vazar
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
    baralho_outro = FlashcardDeck(user_id=outro.id, title="Alheio")
    session.add(baralho_outro)
    session.flush()
    card_outro = Flashcard(
        user_id=outro.id,
        deck_id=baralho_outro.id,
        question="Q",
        answer="A",
        subject="S",
        due_at=AGORA - timedelta(hours=1),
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

    resp = client.get("/api/progress/summary")
    assert resp.status_code == 200, resp.text
    corpo = resp.json()
    assert corpo["focus_seconds_7d"] == 7 * 86400
    assert corpo["focus_seconds_30d"] == 8 * 86400 + 120
    # 1 conclusao em inicio_7d + 1 diaria de hoje = 2 em 7d; + 2 em 30d = 4 em 30d
    assert corpo["missions_completed_7d"] == 2
    assert corpo["missions_completed_30d"] == 4
    assert corpo["streak"] == 1
    assert corpo["flashcards_due"] == 2
    assert corpo["flashcards_reviewed_7d"] == 2
    # 30d applied: 3 remembered, 1 again -> 0.75
    assert corpo["flashcards_retention_rate"] == pytest.approx(0.75)


def test_retencao_zero_quando_todas_revisoes_foram_again(
    client: TestClient, session: Session
) -> None:
    baralho = FlashcardDeck(user_id=USUARIO_UNICO, title="Baralho")
    session.add(baralho)
    session.flush()
    card = Flashcard(
        user_id=USUARIO_UNICO,
        deck_id=baralho.id,
        question="Q",
        answer="A",
        subject="S",
        due_at=AGORA + timedelta(days=1),
        created_at=AGORA - timedelta(days=2),
    )
    session.add(card)
    session.flush()
    session.add(
        FlashcardReview(
            user_id=USUARIO_UNICO,
            operation_id=uuid4(),
            card_id=card.id,
            fingerprint="b" * 64,
            expected_content_version=1,
            expected_review_version=0,
            result=ReviewResult.AGAIN,
            reviewed_at=AGORA - timedelta(days=1),
            effective_at=AGORA - timedelta(days=1),
            received_at=AGORA - timedelta(days=1),
            status="applied",
            reason=None,
        )
    )
    session.flush()

    resp = client.get("/api/progress/summary")
    assert resp.status_code == 200
    assert resp.json()["flashcards_retention_rate"] == 0.0
    assert resp.json()["flashcards_reviewed_7d"] == 1


def test_arquivados_excluidos_de_flashcards_due_preservando_retencao(
    client: TestClient, session: Session
) -> None:
    """Cartoes/baralhos arquivados nao contam em `flashcards_due`, mas revisoes
    historicas continuam compondo a retencao."""
    baralho_ativo = FlashcardDeck(user_id=USUARIO_UNICO, title="Ativo")
    baralho_arquivado = FlashcardDeck(
        user_id=USUARIO_UNICO,
        title="Arquivado",
        archived_at=AGORA - timedelta(days=1),
    )
    session.add_all([baralho_ativo, baralho_arquivado])
    session.flush()

    cartao_ativo_vencido = Flashcard(
        user_id=USUARIO_UNICO,
        deck_id=baralho_ativo.id,
        question="Q ativo",
        answer="A ativo",
        subject="S",
        due_at=AGORA - timedelta(hours=2),
        created_at=AGORA - timedelta(days=5),
    )
    cartao_arquivado_vencido = Flashcard(
        user_id=USUARIO_UNICO,
        deck_id=baralho_ativo.id,
        question="Q arq",
        answer="A arq",
        subject="S",
        due_at=AGORA - timedelta(hours=3),
        created_at=AGORA - timedelta(days=5),
        archived_at=AGORA - timedelta(hours=1),
    )
    cartao_de_baralho_arquivado = Flashcard(
        user_id=USUARIO_UNICO,
        deck_id=baralho_arquivado.id,
        question="Q baralho arq",
        answer="A baralho arq",
        subject="S",
        due_at=AGORA - timedelta(hours=4),
        created_at=AGORA - timedelta(days=5),
    )
    session.add_all(
        [
            cartao_ativo_vencido,
            cartao_arquivado_vencido,
            cartao_de_baralho_arquivado,
        ]
    )
    session.flush()

    for idx, (card, res) in enumerate(
        [
            (cartao_ativo_vencido, ReviewResult.REMEMBERED),
            (cartao_arquivado_vencido, ReviewResult.AGAIN),
            (cartao_de_baralho_arquivado, ReviewResult.REMEMBERED),
        ]
    ):
        session.add(
            FlashcardReview(
                user_id=USUARIO_UNICO,
                operation_id=uuid4(),
                card_id=card.id,
                fingerprint="c" * 64,
                expected_content_version=1,
                expected_review_version=idx,
                result=res,
                reviewed_at=AGORA - timedelta(days=2),
                effective_at=AGORA - timedelta(days=2),
                received_at=AGORA - timedelta(days=2),
                status="applied",
                reason=None,
            )
        )
    session.flush()

    resp = client.get("/api/progress/summary")
    assert resp.status_code == 200, resp.text
    corpo = resp.json()
    assert corpo["flashcards_due"] == 1
    assert corpo["flashcards_reviewed_7d"] == 3
    assert corpo["flashcards_retention_rate"] == pytest.approx(2 / 3)
