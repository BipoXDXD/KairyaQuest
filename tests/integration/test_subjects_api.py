"""Testes de integracao HTTP, isolamento multi-tenant e concorrencia de materias."""

import threading
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import Depends, FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, select
from sqlalchemy.orm import Session

from kairyaquest.core.clock import get_clock
from kairyaquest.core.config import ConfiguracaoDeAuth
from kairyaquest.core.database import get_session
from kairyaquest.core.errors import (
    CicloDePrerequisitosError,
    LimiteDeMateriasError,
    MateriaNaoEncontradaError,
    MissaoNaoEncontradaError,
    PrerequisitoPendenteError,
    VinculoDeMateriaDuplicadoError,
)
from kairyaquest.core.json_mutacao import exigir_json_na_mutacao
from kairyaquest.main import (
    _auth_rate_limited,
    _auth_required,
    _auth_unavailable,
    _ciclo_de_prerequisitos,
    _csrf_rejected,
    _invalid_auth_token,
    _limite_de_materias,
    _materia_nao_encontrada,
    _nao_encontrada,
    _prerequisito_pendente,
    _session_changed,
    _session_not_found,
    _validacao_da_requisicao,
    _vinculo_duplicado,
)
from kairyaquest.modules.flashcards.models import FlashcardDeck
from kairyaquest.modules.missions.domain import MissionState, MissionType
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.subjects import service as subjects_service
from kairyaquest.modules.subjects.models import (
    Subject,
    SubjectPrerequisite,
)
from kairyaquest.modules.subjects.router import router as subjects_router
from kairyaquest.modules.subjects.schemas import PrerequisitesUpdate
from kairyaquest.modules.subjects.service import definir_prerequisitos
from kairyaquest.modules.users import auth_errors
from kairyaquest.modules.users.auth_crypto import hash_password
from kairyaquest.modules.users.auth_csrf import SESSION_COOKIE
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import AuthSession, UserCredential
from kairyaquest.modules.users.auth_router import router as auth_router
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.models import User

ORIGIN = "https://study.example.org"
PASSWORD = "frase longa exclusiva para testes de materias"
NOW = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)


def _build_test_app() -> FastAPI:
    app = FastAPI(dependencies=[Depends(exigir_json_na_mutacao)])
    app.include_router(auth_router)
    app.include_router(subjects_router)
    app.exception_handler(RequestValidationError)(_validacao_da_requisicao)
    app.exception_handler(MateriaNaoEncontradaError)(_materia_nao_encontrada)
    app.exception_handler(CicloDePrerequisitosError)(_ciclo_de_prerequisitos)
    app.exception_handler(LimiteDeMateriasError)(_limite_de_materias)
    app.exception_handler(PrerequisitoPendenteError)(_prerequisito_pendente)
    app.exception_handler(VinculoDeMateriaDuplicadoError)(_vinculo_duplicado)
    app.exception_handler(MissaoNaoEncontradaError)(_nao_encontrada)
    app.exception_handler(auth_errors.AuthenticationRequiredError)(_auth_required)
    app.exception_handler(auth_errors.AuthUnavailableError)(_auth_unavailable)
    app.exception_handler(auth_errors.CsrfRejectedError)(_csrf_rejected)
    app.exception_handler(auth_errors.SessionChangedError)(_session_changed)
    app.exception_handler(auth_errors.SessionNotFoundError)(_session_not_found)
    app.exception_handler(auth_errors.InvalidAuthTokenError)(_invalid_auth_token)
    app.exception_handler(auth_errors.AuthenticationRateLimitError)(_auth_rate_limited)
    return app


subjects_app = _build_test_app()


def _criar_conta(
    session: Session, *, label: str, now: datetime
) -> tuple[User, AuthSession, str]:
    user = User(display_name=label, state=AccountState.ACTIVE)
    session.add(user)
    session.flush()
    canonical = f"{label}-{uuid4()}@example.org"
    session.add(
        UserCredential(
            user_id=user.id,
            canonical_email=canonical,
            delivery_email=f"{label}@example.org",
            password_hash=hash_password(PASSWORD),
            email_verified_at=now,
            security_generation=1,
            created_at=now,
            updated_at=now,
        )
    )
    session.flush()
    row, raw, _ = create_session(
        session,
        email=canonical,
        password=PASSWORD,
        config=ConfiguracaoDeAuth(),
        clock=lambda: now,
    )
    return user, row, raw


def _configurar_cliente(client: TestClient, raw_cookie: str) -> None:
    client.cookies.set(SESSION_COOKIE, raw_cookie, domain="study.example.org", path="/")
    csrf = client.get("/api/auth/csrf")
    assert csrf.status_code == 200
    token = csrf.json()["csrf_token"]
    client.headers.update(
        {
            "Origin": ORIGIN,
            "X-CSRF-Token": token,
            "Content-Type": "application/json",
        }
    )


@pytest.fixture
def env_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("KAIRYAQUEST_AUTH_PUBLIC_ORIGIN", ORIGIN)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_CSRF_SECRET", "c" * 32)
    monkeypatch.setenv("KAIRYAQUEST_AUTH_ABUSE_SECRET", "a" * 32)


@pytest.fixture
def client(session: Session, env_auth: None) -> Iterator[TestClient]:
    def _get_session() -> Iterator[Session]:
        yield session

    subjects_app.dependency_overrides[get_session] = _get_session
    subjects_app.dependency_overrides[get_clock] = lambda: lambda: NOW
    try:
        with TestClient(subjects_app, base_url=ORIGIN) as test_client:
            yield test_client
    finally:
        subjects_app.dependency_overrides.clear()


def test_exige_autenticacao_e_csrf(session: Session, client: TestClient) -> None:
    unauth = client.get("/api/subjects")
    assert unauth.status_code == 401

    _, _, raw_cookie = _criar_conta(session, label="csrf", now=NOW)
    client.cookies.set(SESSION_COOKIE, raw_cookie, domain="study.example.org", path="/")
    no_csrf = client.post("/api/subjects", json={"title": "Algebra"})
    assert no_csrf.status_code == 403


def test_crud_dag_bloqueios_e_soft_archive(
    session: Session, client: TestClient
) -> None:
    _, _, raw_cookie = _criar_conta(session, label="dag", now=NOW)
    _configurar_cliente(client, raw_cookie)

    vazio = client.get("/api/subjects")
    assert vazio.status_code == 200
    assert vazio.headers["Cache-Control"] == "private, no-store"
    assert vazio.json() == []

    a = client.post("/api/subjects", json={"title": "Calculo I", "description": "Base"})
    b = client.post("/api/subjects", json={"title": "Calculo II"})
    c = client.post("/api/subjects", json={"title": "EDOs"})
    assert a.status_code == 201
    assert b.status_code == 201
    assert c.status_code == 201
    aid, bid, cid = a.json()["id"], b.json()["id"], c.json()["id"]

    # Define B <- [A] e C <- [B]
    put_b = client.put(
        f"/api/subjects/{bid}/prerequisites", json={"prerequisite_ids": [aid]}
    )
    assert put_b.status_code == 200
    assert put_b.json()["depth"] == 1
    assert put_b.json()["is_unlocked"] is False
    assert put_b.json()["blocked_by"] == [{"id": aid, "title": "Calculo I"}]

    put_c = client.put(
        f"/api/subjects/{cid}/prerequisites", json={"prerequisite_ids": [bid]}
    )
    assert put_c.status_code == 200
    assert put_c.json()["depth"] == 2

    # Autorreferencia -> 422
    self_ref = client.put(
        f"/api/subjects/{aid}/prerequisites", json={"prerequisite_ids": [aid]}
    )
    assert self_ref.status_code == 422

    # Ciclo indireto A <- [C] -> 409 ciclo_de_prerequisitos
    ciclo = client.put(
        f"/api/subjects/{aid}/prerequisites", json={"prerequisite_ids": [cid]}
    )
    assert ciclo.status_code == 409
    assert ciclo.json()["code"] == "ciclo_de_prerequisitos"

    # Pre-requisito inexistente -> 404
    missing_prereq = client.put(
        f"/api/subjects/{aid}/prerequisites", json={"prerequisite_ids": [999999]}
    )
    assert missing_prereq.status_code == 404
    assert missing_prereq.json()["code"] == "materia_nao_encontrada"

    # Tentar dominar B antes de A -> 409 prerequisito_pendente
    blocked_master = client.patch(
        f"/api/subjects/{bid}", json={"mastery_state": "mastered"}
    )
    assert blocked_master.status_code == 409
    assert blocked_master.json()["code"] == "prerequisito_pendente"

    # Atualiza titulo/descricao sem mudar mastery_state
    patch_desc = client.patch(
        f"/api/subjects/{bid}",
        json={"title": "Calculo II+", "description": "Integrais"},
    )
    assert patch_desc.status_code == 200
    assert patch_desc.json()["title"] == "Calculo II+"
    assert patch_desc.json()["description"] == "Integrais"

    # Dominar A libera B, mas C continua bloqueada por B
    master_a = client.patch(f"/api/subjects/{aid}", json={"mastery_state": "mastered"})
    assert master_a.status_code == 200

    listagem = client.get("/api/subjects").json()
    assert [(item["id"], item["depth"]) for item in listagem] == [
        (aid, 0),
        (bid, 1),
        (cid, 2),
    ]
    assert listagem[1]["is_unlocked"] is True
    assert listagem[1]["blocked_by"] == []
    assert listagem[2]["is_unlocked"] is False

    # Soft-archive de B libera C imediatamente e reduz depth de C para 0
    arquivar_b = client.delete(f"/api/subjects/{bid}")
    assert arquivar_b.status_code == 200
    assert arquivar_b.json()["id"] == bid

    apos_arquivo = client.get("/api/subjects").json()
    assert [item["id"] for item in apos_arquivo] == [aid, cid]
    assert apos_arquivo[1]["prerequisites"] == []
    assert apos_arquivo[1]["blocked_by"] == []
    assert apos_arquivo[1]["is_unlocked"] is True
    assert apos_arquivo[1]["depth"] == 0

    master_c = client.patch(f"/api/subjects/{cid}", json={"mastery_state": "mastered"})
    assert master_c.status_code == 200

    # Operacoes em materia arquivada retornam 404
    assert client.patch(f"/api/subjects/{bid}", json={"title": "X"}).status_code == 404
    assert client.delete(f"/api/subjects/{bid}").status_code == 404
    assert (
        client.put(
            f"/api/subjects/{bid}/prerequisites", json={"prerequisite_ids": []}
        ).status_code
        == 404
    )


def test_vinculos_com_missoes_e_baralhos_e_arquivamento_de_baralho(
    session: Session, client: TestClient
) -> None:
    user, _, raw_cookie = _criar_conta(session, label="links", now=NOW)
    _configurar_cliente(client, raw_cookie)

    missao = Mission(
        user_id=user.id,
        instructions="Resolver lista 1",
        completion_criterion="Todas corretas",
        difficulty=2,
        estimated_minutes=30,
        deadline=NOW + timedelta(days=2),
        mission_type=MissionType.AVULSA,
        state=MissionState.PENDENTE,
    )
    deck = FlashcardDeck(
        user_id=user.id, title="Baralho Calculo", created_at=NOW, updated_at=NOW
    )
    deck_arquivado = FlashcardDeck(
        user_id=user.id,
        title="Baralho Arquivado",
        created_at=NOW,
        updated_at=NOW,
        archived_at=NOW,
    )
    session.add_all([missao, deck, deck_arquivado])
    session.flush()

    subj = client.post("/api/subjects", json={"title": "Calculo"}).json()
    sid = subj["id"]

    # Vinculo com missao
    link_m = client.post(f"/api/subjects/{sid}/links", json={"mission_id": missao.id})
    assert link_m.status_code == 201
    assert link_m.json()["title"] == "Resolver lista 1"

    # Duplicata de missao -> 409 vinculo_duplicado
    dup_m = client.post(f"/api/subjects/{sid}/links", json={"mission_id": missao.id})
    assert dup_m.status_code == 409
    assert dup_m.json()["code"] == "vinculo_duplicado"

    # Vinculo com baralho ativo
    link_d = client.post(f"/api/subjects/{sid}/links", json={"deck_id": deck.id})
    assert link_d.status_code == 201
    assert link_d.json()["title"] == "Baralho Calculo"

    # Duplicata de baralho -> 409 vinculo_duplicado
    dup_d = client.post(f"/api/subjects/{sid}/links", json={"deck_id": deck.id})
    assert dup_d.status_code == 409
    assert dup_d.json()["code"] == "vinculo_duplicado"

    # Baralho arquivado ou missao inexistente -> 404
    assert (
        client.post(
            f"/api/subjects/{sid}/links", json={"deck_id": deck_arquivado.id}
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/subjects/{sid}/links", json={"mission_id": 999999}
        ).status_code
        == 404
    )

    # Leitura contabiliza ambos os vinculos
    lida = client.get("/api/subjects").json()[0]
    assert lida["linked_missions_count"] == 1
    assert lida["linked_decks_count"] == 1
    assert len(lida["links"]) == 2

    # Arquivar o baralho posteriormente oculta o vinculo da leitura ativa
    deck.archived_at = NOW
    session.flush()
    lida_pos_deck = client.get("/api/subjects").json()[0]
    assert lida_pos_deck["linked_missions_count"] == 1
    assert lida_pos_deck["linked_decks_count"] == 0
    assert len(lida_pos_deck["links"]) == 1

    # Remocao de vinculo e 404 na repeticao
    lid = link_m.json()["id"]
    rem = client.delete(f"/api/subjects/{sid}/links/{lid}")
    assert rem.status_code == 200
    assert rem.json() == {"id": lid, "subject_id": sid, "deleted": True}
    assert client.delete(f"/api/subjects/{sid}/links/{lid}").status_code == 404


def test_isolamento_cross_tenant_retorna_404(
    session: Session, client: TestClient
) -> None:
    dono, _, raw_dono = _criar_conta(session, label="dono", now=NOW)
    outro, _, raw_outro = _criar_conta(session, label="outro", now=NOW)

    missao_dono = Mission(
        user_id=dono.id,
        instructions="Missao privada",
        completion_criterion="Feita",
        difficulty=1,
        estimated_minutes=15,
        deadline=NOW + timedelta(days=1),
        mission_type=MissionType.AVULSA,
        state=MissionState.PENDENTE,
    )
    deck_dono = FlashcardDeck(
        user_id=dono.id, title="Deck privado", created_at=NOW, updated_at=NOW
    )
    session.add_all([missao_dono, deck_dono])
    session.flush()

    _configurar_cliente(client, raw_dono)
    s_dono = client.post("/api/subjects", json={"title": "Privada"}).json()
    l_dono = client.post(
        f"/api/subjects/{s_dono['id']}/links", json={"mission_id": missao_dono.id}
    ).json()

    # Troca para outro usuario
    _configurar_cliente(client, raw_outro)
    assert client.get("/api/subjects").json() == []
    s_outro = client.post("/api/subjects", json={"title": "Minha"}).json()

    assert (
        client.patch(
            f"/api/subjects/{s_dono['id']}", json={"title": "Invasao"}
        ).status_code
        == 404
    )
    assert client.delete(f"/api/subjects/{s_dono['id']}").status_code == 404
    assert (
        client.put(
            f"/api/subjects/{s_dono['id']}/prerequisites",
            json={"prerequisite_ids": []},
        ).status_code
        == 404
    )
    assert (
        client.put(
            f"/api/subjects/{s_outro['id']}/prerequisites",
            json={"prerequisite_ids": [s_dono["id"]]},
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/subjects/{s_dono['id']}/links", json={"mission_id": missao_dono.id}
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/subjects/{s_outro['id']}/links", json={"mission_id": missao_dono.id}
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/subjects/{s_outro['id']}/links", json={"deck_id": deck_dono.id}
        ).status_code
        == 404
    )
    assert (
        client.delete(f"/api/subjects/{s_dono['id']}/links/{l_dono['id']}").status_code
        == 404
    )
    assert (
        client.delete(f"/api/subjects/{s_outro['id']}/links/{l_dono['id']}").status_code
        == 404
    )
    assert outro.id != dono.id


def test_ciclo_concorrente_em_duas_conexoes_reais(banco_migrado: Engine) -> None:
    """Duas conexoes concorrentes tentando A->B e B->A nunca gravam ciclo."""
    with Session(bind=banco_migrado) as setup:
        user = User(display_name="concorrente", state=AccountState.ACTIVE)
        setup.add(user)
        setup.flush()
        a = Subject(
            user_id=user.id,
            title="A",
            description="",
            mastery_state="not_started",
            created_at=NOW,
            updated_at=NOW,
        )
        b = Subject(
            user_id=user.id,
            title="B",
            description="",
            mastery_state="not_started",
            created_at=NOW,
            updated_at=NOW,
        )
        setup.add_all([a, b])
        setup.commit()
        uid, aid, bid = user.id, a.id, b.id

    barreira = threading.Barrier(2, timeout=15)
    resultados: dict[str, str] = {}

    def aplicar(nome: str, target_id: int, prereq_id: int) -> None:
        with Session(bind=banco_migrado) as sessao:
            sessao.connection()
            barreira.wait()
            try:
                definir_prerequisitos(
                    sessao,
                    user_id=uid,
                    subject_id=target_id,
                    dados=PrerequisitesUpdate(prerequisite_ids=[prereq_id]),
                    clock=lambda: NOW,
                )
                sessao.commit()
                resultados[nome] = "ok"
            except CicloDePrerequisitosError:
                sessao.rollback()
                resultados[nome] = "ciclo"

    try:
        t1 = threading.Thread(target=aplicar, args=("ab", aid, bid))
        t2 = threading.Thread(target=aplicar, args=("ba", bid, aid))
        t1.start()
        t2.start()
        t1.join(15)
        t2.join(15)
        assert not t1.is_alive() and not t2.is_alive()
        assert sorted(resultados.values()) == ["ciclo", "ok"]

        with Session(bind=banco_migrado) as check:
            arestas = check.execute(
                select(
                    SubjectPrerequisite.subject_id,
                    SubjectPrerequisite.prerequisite_id,
                ).where(SubjectPrerequisite.user_id == uid)
            ).all()
            assert len(arestas) == 1
    finally:
        with Session(bind=banco_migrado) as cleanup:
            cleanup.execute(
                delete(SubjectPrerequisite).where(SubjectPrerequisite.user_id == uid)
            )
            cleanup.execute(delete(Subject).where(Subject.user_id == uid))
            cleanup.execute(delete(User).where(User.id == uid))
            cleanup.commit()


def test_limites_de_materias_vinculos_e_prerequisitos(
    session: Session, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    user, _, raw_cookie = _criar_conta(session, label="caps", now=NOW)
    _configurar_cliente(client, raw_cookie)

    missao_a = Mission(
        user_id=user.id,
        instructions="Missao A",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=20,
        deadline=NOW + timedelta(days=1),
        mission_type=MissionType.AVULSA,
        state=MissionState.PENDENTE,
    )
    missao_b = Mission(
        user_id=user.id,
        instructions="Missao B",
        completion_criterion="OK",
        difficulty=1,
        estimated_minutes=20,
        deadline=NOW + timedelta(days=2),
        mission_type=MissionType.AVULSA,
        state=MissionState.PENDENTE,
    )
    session.add_all([missao_a, missao_b])
    session.flush()

    criada = client.post("/api/subjects", json={"title": "Matematica"})
    assert criada.status_code == 201
    sid = criada.json()["id"]

    # PUT com lista acima de 100 pre-requisitos -> 422
    muitos_prereqs = client.put(
        f"/api/subjects/{sid}/prerequisites",
        json={"prerequisite_ids": list(range(1, 102))},
    )
    assert muitos_prereqs.status_code == 422

    # Limite de materias ativas -> 422 limite_de_materias
    monkeypatch.setattr(subjects_service, "MAX_MATERIAS_ATIVAS", 1)
    excedeu_materias = client.post("/api/subjects", json={"title": "Fisica"})
    assert excedeu_materias.status_code == 422
    assert excedeu_materias.json()["code"] == "limite_de_materias"

    # Limite de vinculos por materia -> 422 limite_de_materias
    monkeypatch.setattr(subjects_service, "MAX_VINCULOS_POR_MATERIA", 1)
    v1 = client.post(f"/api/subjects/{sid}/links", json={"mission_id": missao_a.id})
    assert v1.status_code == 201
    excedeu_vinculos = client.post(
        f"/api/subjects/{sid}/links", json={"mission_id": missao_b.id}
    )
    assert excedeu_vinculos.status_code == 422
    assert excedeu_vinculos.json()["code"] == "limite_de_materias"

    # Remocao repetida de vinculo -> 404 (nunca StaleDataError/500)
    link_id = v1.json()["id"]
    assert client.delete(f"/api/subjects/{sid}/links/{link_id}").status_code == 200
    assert client.delete(f"/api/subjects/{sid}/links/{link_id}").status_code == 404
