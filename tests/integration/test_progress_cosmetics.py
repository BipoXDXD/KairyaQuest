"""Integracao de `GET/PATCH /api/progress/cosmetics` e `cosmetics_service`."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from integration.authenticated_client import ORIGIN, authenticated_client
from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_session
from kairyaquest.core.usuario_unico import USUARIO_UNICO
from kairyaquest.main import app
from kairyaquest.modules.missions.domain import MissionType
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.missions.service import concluir_missao, criar_missao
from kairyaquest.modules.progression.cosmetics_domain import (
    EmblemCode,
    TitleCode,
)
from kairyaquest.modules.progression.cosmetics_service import atualizar_cosmeticos
from kairyaquest.modules.progression.domain import xp_para_o_nivel
from kairyaquest.modules.progression.models import (
    FONTE_CONCLUSAO,
    UserCosmeticLoadout,
    XpEntry,
)
from kairyaquest.modules.users.auth_crypto import hash_password
from kairyaquest.modules.users.auth_dependencies import get_auth_configuration
from kairyaquest.modules.users.auth_domain import AccountState
from kairyaquest.modules.users.auth_models import UserCredential
from kairyaquest.modules.users.auth_sessions import create_session
from kairyaquest.modules.users.models import User

AGORA = datetime(2026, 12, 7, 15, 0, tzinfo=UTC)


@pytest.fixture
def client(
    legacy_account: None,
    session: Session,
) -> Iterator[TestClient]:
    anteriores = app.dependency_overrides.copy()
    app.dependency_overrides[get_session] = lambda: session
    app.dependency_overrides[get_clock] = lambda: lambda: AGORA
    try:
        with authenticated_client(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(anteriores)


def _linha_salva(session: Session, user_id: int) -> UserCosmeticLoadout | None:
    return session.scalar(
        select(UserCosmeticLoadout).where(UserCosmeticLoadout.user_id == user_id)
    )


def test_get_e_patch_exigem_autenticacao_e_csrf(
    client: TestClient,
) -> None:
    with TestClient(app, base_url=ORIGIN) as anonimo:
        r_get = anonimo.get("/api/progress/cosmetics")
        assert r_get.status_code == 401
        assert r_get.headers.get_list("cache-control") == ["private, no-store"]

        r_patch = anonimo.patch(
            "/api/progress/cosmetics",
            json={"equipped_title_code": "title_initiate"},
        )
        assert r_patch.status_code == 401
        assert r_patch.headers.get_list("cache-control") == ["private, no-store"]

    with TestClient(app, base_url=ORIGIN) as sem_csrf:
        sem_csrf.cookies.update(client.cookies)
        r_sem_csrf = sem_csrf.patch(
            "/api/progress/cosmetics",
            json={"equipped_title_code": "title_initiate"},
            headers={"Origin": ORIGIN},
        )
        assert r_sem_csrf.status_code == 403
        assert r_sem_csrf.json()["code"] == "csrf_rejected"


def test_get_sem_loadout_devolve_padroes_sem_gravar(
    client: TestClient, session: Session
) -> None:
    resp = client.get("/api/progress/cosmetics")
    assert resp.status_code == 200, resp.text
    assert resp.headers.get_list("cache-control") == ["private, no-store"]
    body = resp.json()
    assert body["equipped_title_code"] is None
    assert body["equipped_emblem_code"] is None
    assert body["updated_at"] is None
    assert len(body["titles"]) == 6
    assert len(body["emblems"]) == 6
    assert [t["code"] for t in body["titles"] if t["unlocked"]] == ["title_initiate"]
    assert [e["code"] for e in body["emblems"] if e["unlocked"]] == [
        "emblem_lantern_seed"
    ]
    assert _linha_salva(session, USUARIO_UNICO) is None


def test_patch_validacao_e_bloqueio_409_sem_escrita(
    client: TestClient, session: Session
) -> None:
    # Payload vazio -> 422
    r_vazio = client.patch("/api/progress/cosmetics", json={})
    assert r_vazio.status_code == 422

    # Campo extra -> 422
    r_extra = client.patch(
        "/api/progress/cosmetics",
        json={"equipped_title_code": "title_initiate", "unknown": 1},
    )
    assert r_extra.status_code == 422

    # Codigo invalido -> 422
    r_invalido = client.patch(
        "/api/progress/cosmetics",
        json={"equipped_emblem_code": "emblem_nope"},
    )
    assert r_invalido.status_code == 422

    # Titulo bloqueado -> 409 cosmetico_bloqueado
    r_title_lock = client.patch(
        "/api/progress/cosmetics",
        json={"equipped_title_code": "title_scholar"},
    )
    assert r_title_lock.status_code == 409
    assert r_title_lock.json()["code"] == "cosmetico_bloqueado"

    # Emblema bloqueado -> 409 cosmetico_bloqueado
    r_emblem_lock = client.patch(
        "/api/progress/cosmetics",
        json={"equipped_emblem_code": "emblem_star_seal"},
    )
    assert r_emblem_lock.status_code == 409
    assert r_emblem_lock.json()["code"] == "cosmetico_bloqueado"

    assert _linha_salva(session, USUARIO_UNICO) is None


def test_patch_equipar_parcial_e_desequipar_com_upsert_atomico(
    client: TestClient, session: Session
) -> None:
    # 1. Equipa apenas titulo
    r1 = client.patch(
        "/api/progress/cosmetics",
        json={"equipped_title_code": "title_initiate"},
    )
    assert r1.status_code == 200, r1.text
    assert r1.headers.get_list("cache-control") == ["private, no-store"]
    b1 = r1.json()
    assert b1["equipped_title_code"] == "title_initiate"
    assert b1["equipped_emblem_code"] is None
    assert b1["updated_at"] is not None
    assert any(t["code"] == "title_initiate" and t["equipped"] for t in b1["titles"])

    # 2. Equipa emblema sem perder o titulo
    r2 = client.patch(
        "/api/progress/cosmetics",
        json={"equipped_emblem_code": "emblem_lantern_seed"},
    )
    assert r2.status_code == 200, r2.text
    b2 = r2.json()
    assert b2["equipped_title_code"] == "title_initiate"
    assert b2["equipped_emblem_code"] == "emblem_lantern_seed"
    assert any(
        e["code"] == "emblem_lantern_seed" and e["equipped"] for e in b2["emblems"]
    )

    # 3. Desequipa titulo mantendo emblema
    r3 = client.patch(
        "/api/progress/cosmetics",
        json={"equipped_title_code": None},
    )
    assert r3.status_code == 200, r3.text
    b3 = r3.json()
    assert b3["equipped_title_code"] is None
    assert b3["equipped_emblem_code"] == "emblem_lantern_seed"

    # 4. Desequipa emblema tambem
    r4 = client.patch(
        "/api/progress/cosmetics",
        json={"equipped_emblem_code": None},
    )
    assert r4.status_code == 200, r4.text
    b4 = r4.json()
    assert b4["equipped_title_code"] is None
    assert b4["equipped_emblem_code"] is None

    linha = _linha_salva(session, USUARIO_UNICO)
    assert linha is not None
    assert linha.equipped_title_code is None
    assert linha.equipped_emblem_code is None


def test_desbloqueio_real_por_missao_e_nivel_permite_equipar(
    client: TestClient, session: Session
) -> None:
    missao = criar_missao(
        session,
        user_id=USUARIO_UNICO,
        instructions="Primeira entrega",
        completion_criterion="Feita",
        difficulty=1,
        estimated_minutes=15,
        deadline=AGORA + timedelta(days=1),
    )
    concluir_missao(
        session, USUARIO_UNICO, missao.id, str(uuid4()), clock=lambda: AGORA
    )

    # Credita XP suficiente para nivel 20
    missao_xp = Mission(
        user_id=USUARIO_UNICO,
        mission_type=MissionType.AVULSA,
        instructions="Missao extra para XP",
        completion_criterion="OK",
        difficulty=3,
        estimated_minutes=30,
        deadline=AGORA + timedelta(days=2),
    )
    session.add(missao_xp)
    session.flush()
    session.add(
        XpEntry(
            user_id=USUARIO_UNICO,
            mission_id=missao_xp.id,
            amount=xp_para_o_nivel(20),
            source=FONTE_CONCLUSAO,
            credited_at=AGORA,
        )
    )
    session.flush()

    resp = client.patch(
        "/api/progress/cosmetics",
        json={
            "equipped_title_code": TitleCode.TITLE_KEEPER.value,
            "equipped_emblem_code": EmblemCode.EMBLEM_STAR_SEAL.value,
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["equipped_title_code"] == "title_keeper"
    assert body["equipped_emblem_code"] == "emblem_star_seal"


def test_isolamento_entre_usuarios(client: TestClient, session: Session) -> None:
    # Usuario 1 equipa titulo inicial
    r1 = client.patch(
        "/api/progress/cosmetics",
        json={"equipped_title_code": "title_initiate"},
    )
    assert r1.status_code == 200

    # Usuario 2 autenticado nao ve o loadout do usuario 1
    outro = User(
        display_name="Outro Estudante",
        locale="pt-BR",
        state=AccountState.ACTIVE,
    )
    session.add(outro)
    session.flush()
    session.add(
        UserCredential(
            user_id=outro.id,
            canonical_email="outro-cosmetics@example.org",
            delivery_email="outro-cosmetics@example.org",
            password_hash=hash_password("frase longa exclusiva cosmeticos"),
            email_verified_at=AGORA,
            security_generation=1,
            created_at=AGORA,
            updated_at=AGORA,
        )
    )
    session.flush()
    auth_config = app.dependency_overrides[get_auth_configuration]()
    _row, raw, _rev = create_session(
        session,
        email="outro-cosmetics@example.org",
        password="frase longa exclusiva cosmeticos",
        config=auth_config,
        clock=lambda: AGORA,
    )

    with TestClient(app, base_url=ORIGIN) as client_2:
        client_2.cookies.set(
            "__Host-kairyaquest-session", raw, domain="testserver.local", path="/"
        )
        client_2.headers.update(
            {
                "Origin": ORIGIN,
                "X-CSRF-Token": client_2.get("/api/auth/csrf").json()["csrf_token"],
            }
        )
        r2 = client_2.get("/api/progress/cosmetics")
        assert r2.status_code == 200
        assert r2.json()["equipped_title_code"] is None
        assert r2.json()["equipped_emblem_code"] is None


def test_atualizar_cosmeticos_exige_ao_menos_um_campo(
    legacy_account: None, session: Session
) -> None:
    with pytest.raises(ValueError, match="ao menos um campo"):
        atualizar_cosmeticos(session, USUARIO_UNICO, now=AGORA)
