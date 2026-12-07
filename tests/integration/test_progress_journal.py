"""`GET /api/progress/journal`: fontes, janela, filtros, cursor e isolamento."""

import base64
import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from integration.authenticated_client import ORIGIN, authenticated_client
from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_session
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.main import app
from kairyaquest.modules.flashcards.domain import ReviewResult
from kairyaquest.modules.flashcards.models import (
    Flashcard,
    FlashcardDeck,
    FlashcardReview,
)
from kairyaquest.modules.missions.domain import (
    EstadoDaAvaliacao,
    FalhaDaAvaliacao,
    MissionType,
    MotivoDoReagendamento,
    OrigemDoReagendamento,
    TipoDeOperacao,
    Veredito,
)
from kairyaquest.modules.missions.models import (
    Mission,
    MissionEvaluation,
    MissionEvidence,
    MissionFocusSession,
    MissionOperation,
    MissionReschedule,
)
from kairyaquest.modules.missions.service import (
    concluir_missao,
    criar_missao,
    iniciar_missao,
)
from kairyaquest.modules.progression.domain import Codigo
from kairyaquest.modules.progression.journal import encode_journal_cursor
from kairyaquest.modules.progression.models import (
    FONTE_CONCLUSAO,
    UserAchievement,
    XpEntry,
)
from kairyaquest.modules.users.auth_dependencies import get_auth_configuration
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


def test_diario_requer_autenticacao(session: Session) -> None:
    anteriores = app.dependency_overrides.copy()
    auth_config = ConfiguracaoDeAuth(
        _env_file=None,
        auth_public_origin=ORIGIN,
        auth_csrf_secret="c" * 32,
        auth_abuse_secret="a" * 32,
    )
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: lambda: AGORA
    app.dependency_overrides[get_auth_configuration] = lambda: auth_config
    try:
        with TestClient(app) as anon:
            resp = anon.get("/api/progress/journal")
            assert resp.status_code == 401
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)


def test_diario_vazio_defaults_e_cache_control(client: TestClient) -> None:
    resp = client.get("/api/progress/journal")
    assert resp.status_code == 200, resp.text
    assert resp.headers.get_list("cache-control") == ["private, no-store"]
    assert resp.json() == {
        "timezone": "America/Sao_Paulo",
        "days": 30,
        "kind": "all",
        "items": [],
        "next_cursor": None,
    }


@pytest.mark.parametrize(
    "query",
    [
        "days=1",
        "days=14",
        "days=31",
        "days=abc",
        "limit=0",
        "limit=51",
        "kind=invalido",
    ],
)
def test_parametros_invalidos_retornam_422(client: TestClient, query: str) -> None:
    resp = client.get(f"/api/progress/journal?{query}")
    assert resp.status_code == 422


@pytest.mark.parametrize(
    "bad_cursor",
    [
        "invalido!!!",
        base64.urlsafe_b64encode(b'{"a":1}').decode("ascii"),
        base64.urlsafe_b64encode(
            json.dumps(["2026-12-06T12:00:00", 1, 1]).encode("utf-8")
        ).decode("ascii"),
        base64.urlsafe_b64encode(
            json.dumps(["2026-12-06T12:00:00Z", 99, 1]).encode("utf-8")
        ).decode("ascii"),
        base64.urlsafe_b64encode(
            json.dumps(["2026-12-06T12:00:00Z", 1, 0]).encode("utf-8")
        ).decode("ascii"),
    ],
)
def test_cursor_malformado_retorna_400_cursor_invalido(
    client: TestClient, bad_cursor: str
) -> None:
    resp = client.get(f"/api/progress/journal?cursor={bad_cursor}")
    assert resp.status_code == 400
    assert resp.json()["code"] == "cursor_invalido"


def _criar_cenario_completo(session: Session) -> dict[str, int]:
    # 1. Missao concluida ha 2 dias com avaliacao 'atende', evidencia (nao vaza),
    #    foco fechado, foco aberto (ignorado) e reagendamento.
    m1 = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Revisar arvores binarias e algoritmos de busca em largura",
        completion_criterion="Resolver 5 exercicios",
        difficulty=3,
        estimated_minutes=45,
        deadline=AGORA + timedelta(days=5),
    )
    # Foco fechado: 25 minutos (1500s), encerrado ha 2 dias
    t_foco = AGORA - timedelta(days=2)
    foco_fechado = MissionFocusSession(
        mission_id=m1.id,
        user_id=USUARIO_UNICO,
        started_at=t_foco - timedelta(minutes=25),
        ended_at=t_foco,
    )
    session.add(foco_fechado)

    # Reagendamento ha 3 dias
    t_reschedule = AGORA - timedelta(days=3)
    op_reschedule = MissionOperation(
        operation_id="op-reschedule-1",
        user_id=USUARIO_UNICO,
        mission_id=m1.id,
        kind=TipoDeOperacao.REAGENDAMENTO.value,
        created_at=t_reschedule,
    )
    session.add(op_reschedule)
    session.flush()
    reschedule = MissionReschedule(
        user_id=USUARIO_UNICO,
        mission_id=m1.id,
        operation_id="op-reschedule-1",
        previous_deadline=AGORA + timedelta(days=2),
        new_deadline=AGORA + timedelta(days=5),
        reason=MotivoDoReagendamento.FALTA_DE_TEMPO,
        origin=OrigemDoReagendamento.USUARIO,
        rescheduled_at=t_reschedule,
    )
    session.add(reschedule)

    # Conclusao de m1 ha 1 dia
    t_m1 = AGORA - timedelta(days=1)
    concluir_missao(session, USUARIO_UNICO, m1.id, "op-concluir-m1", clock=lambda: t_m1)
    session.add(
        MissionEvidence(
            mission_id=m1.id,
            text="Texto privado de evidencia com email secreto@example.com",
            link=None,
            submitted_at=t_m1,
        )
    )
    # Avaliacao concluida com veredito 'atende' (gera bonus XP)
    t_eval = AGORA - timedelta(hours=12)
    eval_atende = MissionEvaluation(
        mission_id=m1.id,
        state=EstadoDaAvaliacao.CONCLUIDA,
        attempt=1,
        verdict=Veredito.ATENDE,
        feedback="Feedback privado da Kairya",
        error_code=None,
        model="fake-model",
        requested_at=t_eval - timedelta(seconds=10),
        finished_at=t_eval,
    )
    session.add(eval_atende)

    # 2. Missao 2: concluida em 2026-12-06 02:30 UTC (23:30 BRT -> 2026-12-05)
    #    com avaliacao 'parcial' (sem bonus XP) e mais um foco aberto (ignorado).
    m2 = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Praticar consultas SQL com janelas e agregacoes",
        completion_criterion="OK",
        difficulty=2,
        estimated_minutes=30,
        deadline=AGORA + timedelta(days=3),
    )
    t_m2 = datetime(2026, 12, 6, 2, 30, tzinfo=UTC)
    concluir_missao(session, USUARIO_UNICO, m2.id, "op-concluir-m2", clock=lambda: t_m2)
    eval_parcial = MissionEvaluation(
        mission_id=m2.id,
        state=EstadoDaAvaliacao.CONCLUIDA,
        attempt=1,
        verdict=Veredito.PARCIAL,
        feedback="Parcial",
        error_code=None,
        model="fake-model",
        requested_at=t_m2 + timedelta(minutes=1),
        finished_at=t_m2 + timedelta(minutes=2),
    )
    session.add(eval_parcial)

    # Missao pendente com foco aberto (nem missao nem foco aberto entram)
    m_aberta = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Missao em aberto",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=15,
        deadline=AGORA + timedelta(days=4),
    )
    iniciar_missao(
        session, USUARIO_UNICO, m_aberta.id, "op-iniciar-aberta", clock=lambda: AGORA
    )
    # Avaliacao falhou (ignorada)
    session.add(
        MissionEvaluation(
            mission_id=m_aberta.id,
            state=EstadoDaAvaliacao.FALHOU,
            attempt=1,
            verdict=None,
            feedback=None,
            error_code=FalhaDaAvaliacao.PROVEDOR_INDISPONIVEL,
            model="fake-model",
            requested_at=AGORA - timedelta(minutes=5),
            finished_at=AGORA - timedelta(minutes=4),
        )
    )

    # 3. Missao fora da janela de 7 dias (ha 15 dias) e outra ha 40 dias (so 90d)
    m_15d = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Missao ha 15 dias",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=20,
        deadline=AGORA + timedelta(days=1),
    )
    concluir_missao(
        session,
        USUARIO_UNICO,
        m_15d.id,
        "op-concluir-15d",
        clock=lambda: AGORA - timedelta(days=15),
    )
    m_40d = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Missao ha 40 dias",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=20,
        deadline=AGORA + timedelta(days=1),
    )
    concluir_missao(
        session,
        USUARIO_UNICO,
        m_40d.id,
        "op-concluir-40d",
        clock=lambda: AGORA - timedelta(days=40),
    )

    # 4. Flashcards: baralho + cartao + 1 review applied + 1 conflict (ignorado)
    deck = FlashcardDeck(user_id=USUARIO_UNICO, title="Estruturas de Dados")
    session.add(deck)
    session.flush()
    card = Flashcard(
        user_id=USUARIO_UNICO,
        deck_id=deck.id,
        question="O que e uma arvore AVL?",
        answer="Arvore binaria balanceada",
        subject="Algoritmos",
        due_at=AGORA,
        created_at=AGORA - timedelta(days=10),
    )
    session.add(card)
    session.flush()
    t_fc = AGORA - timedelta(hours=6)
    review_applied = FlashcardReview(
        user_id=USUARIO_UNICO,
        operation_id=uuid4(),
        card_id=card.id,
        fingerprint="a" * 64,
        expected_content_version=1,
        expected_review_version=0,
        result=ReviewResult.REMEMBERED,
        reviewed_at=t_fc,
        effective_at=t_fc,
        received_at=t_fc,
        status="applied",
        reason=None,
    )
    review_conflict = FlashcardReview(
        user_id=USUARIO_UNICO,
        operation_id=uuid4(),
        card_id=card.id,
        fingerprint="a" * 64,
        expected_content_version=1,
        expected_review_version=0,
        result=ReviewResult.AGAIN,
        reviewed_at=t_fc,
        effective_at=None,
        received_at=t_fc,
        status="conflict",
        reason="content_changed",
    )
    session.add_all([review_applied, review_conflict])

    # 5. Outro usuario: nao pode vazar nada
    outro = User(display_name="Segredo PII", state=AccountState.ACTIVE)
    session.add(outro)
    session.flush()
    m_outro = criar_missao(
        session,
        user_id=outro.id,
        instructions="Missao secreta de outro usuario",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=15,
        deadline=AGORA + timedelta(days=1),
    )
    concluir_missao(session, outro.id, m_outro.id, "op-outro", clock=lambda: AGORA)
    session.flush()

    return {
        "m1_id": m1.id,
        "m2_id": m2.id,
        "foco_id": foco_fechado.id,
        "eval_atende_id": eval_atende.id,
        "eval_parcial_id": eval_parcial.id,
        "reschedule_id": reschedule.id,
        "deck_id": deck.id,
        "card_id": card.id,
        "review_id": review_applied.id,
    }


def test_diario_reune_todas_as_fontes_janelas_filtros_e_sem_pii(
    client: TestClient, session: Session
) -> None:
    ids = _criar_cenario_completo(session)

    resp = client.get("/api/progress/journal?days=30&limit=50")
    assert resp.status_code == 200, resp.text
    corpo = resp.json()
    assert corpo["timezone"] == "America/Sao_Paulo"
    assert corpo["days"] == 30
    assert corpo["kind"] == "all"
    assert corpo["next_cursor"] is None

    itens = corpo["items"]
    tipos = {item["kind"] for item in itens}
    assert tipos == {
        "focus",
        "mission",
        "evaluation",
        "reschedule",
        "achievement",
        "flashcards",
    }

    # Nenhuma PII nem dado de outro usuario nem texto privado de evidencia/feedback
    serializado = json.dumps(corpo)
    assert "secreto@example.com" not in serializado
    assert "Feedback privado da Kairya" not in serializado
    assert "Missao secreta de outro usuario" not in serializado
    assert "Segredo PII" not in serializado
    assert "Missao em aberto" not in serializado

    por_id = {item["id"]: item for item in itens}

    # Focus
    foco = por_id[f"focus:{ids['foco_id']}"]
    assert foco["metadata"]["duration_seconds"] == 1500
    assert foco["metadata"]["mission_id"] == ids["m1_id"]
    assert foco["xp_delta"] is None

    # Mission com BRT boundary (02:30 UTC -> 2026-12-05 BRT)
    m2 = por_id[f"mission:{ids['m2_id']}"]
    assert m2["civil_date"] == "2026-12-05"
    assert m2["xp_delta"] == 40  # dificuldade 2

    # Evaluation atende (bonus = 80 // 2 = 40) vs parcial (None)
    ev_atende = por_id[f"evaluation:{ids['eval_atende_id']}"]
    assert ev_atende["subtitle"] == "atende"
    assert ev_atende["xp_delta"] == 40
    assert ev_atende["metadata"]["verdict"] == "atende"

    ev_parcial = por_id[f"evaluation:{ids['eval_parcial_id']}"]
    assert ev_parcial["subtitle"] == "parcial"
    assert ev_parcial["xp_delta"] is None

    # Reschedule
    resch = por_id[f"reschedule:{ids['reschedule_id']}"]
    assert resch["metadata"]["reason"] == "falta_de_tempo"
    assert "new_deadline" in resch["metadata"]

    # Achievement
    ach = por_id["achievement:first_steps"]
    assert ach["title"] == "Primeiros passos"
    assert ach["metadata"]["code"] == "first_steps"

    # Flashcards
    fc = por_id[f"flashcards:{ids['review_id']}"]
    assert fc["title"] == "Estruturas de Dados"
    assert fc["metadata"]["result"] == "remembered"
    assert fc["metadata"]["deck_id"] == ids["deck_id"]

    # Janela de 7d exclui m_15d, mas 30d inclui m_15d e exclui m_40d, e 90d inclui m_40d
    resp_7d = client.get("/api/progress/journal?kind=mission&days=7&limit=50")
    titulos_7d = [item["title"] for item in resp_7d.json()["items"]]
    assert "Missao ha 15 dias" not in titulos_7d

    r_30d = client.get("/api/progress/journal?kind=mission&days=30&limit=50")
    titulos_30d = [item["title"] for item in r_30d.json()["items"]]
    assert "Missao ha 15 dias" in titulos_30d
    assert "Missao ha 40 dias" not in titulos_30d

    r_90d = client.get("/api/progress/journal?kind=mission&days=90&limit=50")
    titulos_90d = [item["title"] for item in r_90d.json()["items"]]
    assert "Missao ha 40 dias" in titulos_90d

    # Filtros por categoria isolam apenas o tipo pedido
    filtros = (
        "focus",
        "mission",
        "evaluation",
        "reschedule",
        "achievement",
        "flashcards",
    )
    for filtro in filtros:
        r_filtro = client.get(f"/api/progress/journal?kind={filtro}&days=30")
        assert r_filtro.status_code == 200
        filtrados = r_filtro.json()["items"]
        assert len(filtrados) >= 1
        assert all(item["kind"] == filtro for item in filtrados)

    # Paginacao no cenario completo com limit=2 cobre todas as 6 fontes com cursor
    coletados: list[str] = []
    cursor_cenario: str | None = None
    for _ in range(15):
        url = "/api/progress/journal?days=30&limit=2"
        if cursor_cenario is not None:
            url += f"&cursor={cursor_cenario}"
        pag = client.get(url).json()
        coletados.extend(item["id"] for item in pag["items"])
        cursor_cenario = pag["next_cursor"]
        if cursor_cenario is None:
            break
    assert cursor_cenario is None
    assert coletados == [item["id"] for item in itens]


def test_paginacao_deterministica_sob_empates_exatos_de_timestamp(
    client: TestClient, session: Session
) -> None:
    empate = AGORA - timedelta(hours=3)

    # Cria 2 missoes no mesmo timestamp, 2 focos no mesmo timestamp,
    # 1 review de flashcard e 2 conquistas com mesmo xp_entry_id e timestamp.
    m_a = Mission(
        user_id=USUARIO_UNICO,
        instructions="Missao empate A",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=15,
        deadline=AGORA + timedelta(days=1),
        mission_type=MissionType.AVULSA,
        completed_at=empate,
        started_at=empate - timedelta(minutes=10),
    )
    m_b = Mission(
        user_id=USUARIO_UNICO,
        instructions="Missao empate B",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=15,
        deadline=AGORA + timedelta(days=1),
        mission_type=MissionType.AVULSA,
        completed_at=empate,
        started_at=empate - timedelta(minutes=10),
    )
    session.add_all([m_a, m_b])
    session.flush()
    m_a.state = m_a.state.CONCLUIDA
    m_b.state = m_b.state.CONCLUIDA

    f_1 = MissionFocusSession(
        mission_id=m_a.id,
        user_id=USUARIO_UNICO,
        started_at=empate - timedelta(minutes=15),
        ended_at=empate,
    )
    f_2 = MissionFocusSession(
        mission_id=m_b.id,
        user_id=USUARIO_UNICO,
        started_at=empate - timedelta(minutes=20),
        ended_at=empate,
    )
    session.add_all([f_1, f_2])

    xp = XpEntry(
        user_id=USUARIO_UNICO,
        mission_id=m_a.id,
        amount=20,
        source=FONTE_CONCLUSAO,
        credited_at=empate,
    )
    session.add(xp)
    session.flush()
    session.add_all(
        [
            UserAchievement(
                user_id=USUARIO_UNICO,
                code=Codigo.FIRST_STEPS,
                unlocked_at=empate,
                xp_entry_id=xp.id,
            ),
            UserAchievement(
                user_id=USUARIO_UNICO,
                code=Codigo.KAIRYA_PARTNERSHIP,
                unlocked_at=empate,
                xp_entry_id=xp.id,
            ),
        ]
    )

    deck = FlashcardDeck(user_id=USUARIO_UNICO, title="Baralho Empate")
    session.add(deck)
    session.flush()
    card = Flashcard(
        user_id=USUARIO_UNICO,
        deck_id=deck.id,
        question="Q",
        answer="A",
        subject="S",
        due_at=AGORA,
        created_at=empate - timedelta(days=1),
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
            result=ReviewResult.REMEMBERED,
            reviewed_at=empate,
            effective_at=empate,
            received_at=empate,
            status="applied",
            reason=None,
        )
    )
    session.flush()

    # Lista completa em 1 chamada
    completo = client.get("/api/progress/journal?days=30&limit=50").json()["items"]
    assert len(completo) == 7

    # Paginando com limit=1 deve reproduzir a mesma sequencia sem duplicatas
    paginados: list[dict[str, object]] = []
    cursor: str | None = None
    for _ in range(10):
        url = "/api/progress/journal?days=30&limit=1"
        if cursor is not None:
            url += f"&cursor={cursor}"
        pagina = client.get(url).json()
        paginados.extend(pagina["items"])
        cursor = pagina["next_cursor"]
        if cursor is None:
            break

    assert cursor is None
    assert [item["id"] for item in paginados] == [item["id"] for item in completo]

    # Cursor com source_id acima de int32 nao causa overflow no PostgreSQL
    cursor_grande = encode_journal_cursor(empate, 2, 2**40)
    resp_grande = client.get(
        f"/api/progress/journal?days=30&limit=20&cursor={cursor_grande}"
    )
    assert resp_grande.status_code == 200
    assert len(resp_grande.json()["items"]) > 0

    # Cursor com overflow de UTC ou acima do limite e rejeitado com 400/422 (nunca 500)
    import base64 as _base64
    import json as _json

    overflow_cursor = _base64.urlsafe_b64encode(
        _json.dumps(["9999-12-31T23:59:59-03:00", 1, 1]).encode("utf-8")
    ).decode("ascii")
    resp_overflow = client.get(f"/api/progress/journal?cursor={overflow_cursor}")
    assert resp_overflow.status_code == 400
    assert resp_overflow.json()["code"] == "cursor_invalido"

    resp_longo = client.get(f"/api/progress/journal?cursor={'a' * 257}")
    assert resp_longo.status_code == 422
