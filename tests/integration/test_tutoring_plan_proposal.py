"""Fluxo ponta a ponta da ferramenta `propose_plan` contra PostgreSQL e falso Groq."""

from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from integration.authenticated_client import authenticated_client
from integration.provedor_falso import (
    ChamadaDeFerramenta,
    Roteiro,
    ServidorGroqFalso,
    Texto,
)
from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_engine
from kairyaquest.main import CodigoDeErro, app
from kairyaquest.modules.missions.cycle_service import (
    NovaDiaria,
    NovaEspecial,
    criar_plano,
)
from kairyaquest.modules.missions.domain import MissionType
from kairyaquest.modules.missions.models import Mission, WeeklyPlan
from kairyaquest.modules.missions.service import (
    NovaEvidencia,
    concluir_missao,
    iniciar_missao,
)
from kairyaquest.modules.progression.models import XpEntry
from kairyaquest.modules.tutoring.dependencies import get_tutoria
from kairyaquest.modules.tutoring.domain import (
    PLANO_NAO_REPLANEJAVEL,
    PROPOSTA_INVALIDA,
    SEMANA_DISTANTE,
    SEMANA_ENCERRADA,
    EstadoDaAcao,
    Papel,
    StatusDaMensagem,
    TipoDeAcao,
)
from kairyaquest.modules.tutoring.models import TutorAction, TutorMessage
from kairyaquest.modules.tutoring.service import (
    PlanoExecutado,
    Tutoria,
    confirmar_acao,
    preparar_turno,
)

ESTUDANTE = 1
SEGUNDA = date(2026, 9, 21)
QUARTA = SEGUNDA + timedelta(days=2)


def _ao_meio_dia(dia: date) -> datetime:
    return datetime(dia.year, dia.month, dia.day, 15, tzinfo=UTC)


def _relogio(dia: date) -> Callable[[], datetime]:
    return lambda: _ao_meio_dia(dia)


def _entrada_do_plano(
    semana: date = SEGUNDA, prefixo: str = "Modelo"
) -> dict[str, Any]:
    return {
        "week_start": semana.isoformat(),
        "days": [
            {
                "instructions": f"{prefixo} dia {i}",
                "completion_criterion": f"{prefixo} criterio {i}",
                "difficulty": 3,
                "estimated_minutes": 40,
            }
            for i in range(7)
        ],
        "bonus": {
            "instructions": f"{prefixo} bonus",
            "completion_criterion": f"{prefixo} criterio bonus",
            "estimated_minutes": 90,
        },
    }


def _limpar_tudo(engine: Engine) -> None:
    with Session(bind=engine) as sessao:
        sessao.execute(delete(TutorMessage))
        sessao.execute(delete(Mission))
        sessao.execute(delete(WeeklyPlan))
        sessao.commit()


@pytest.fixture
def ambiente(
    legacy_account: None, banco_migrado: Engine, tutoria: Tutoria
) -> Iterator[tuple[TestClient, list[datetime]]]:
    instante = [_ao_meio_dia(QUARTA)]
    sobrepostos: dict[Callable[..., Any], Callable[..., Any]] = {
        get_engine: lambda: banco_migrado,
        get_tutoria: lambda: tutoria,
        get_clock: lambda: lambda: instante[0],
    }
    app.dependency_overrides.update(sobrepostos)
    try:
        with authenticated_client(app) as cliente:
            yield cliente, instante
    finally:
        for chave in sobrepostos:
            app.dependency_overrides.pop(chave, None)
        _limpar_tudo(banco_migrado)


def _enviar(
    cliente: TestClient, cid: str, texto: str = "Replaneje minha semana"
) -> None:
    with cliente.stream(
        "POST",
        "/api/tutoring/messages",
        json={"client_message_id": cid, "content": texto},
    ) as resposta:
        assert resposta.status_code == 200
        resposta.read()


def _diaria(session: Session, dia: date) -> Mission:
    return session.scalars(
        select(Mission).where(
            Mission.mission_type == MissionType.DIARIA, Mission.day == dia
        )
    ).one()


def test_preparar_turno_leva_ciclo_e_planos_sem_vazar_evidencia(
    session: Session, tutoria: Tutoria
) -> None:
    criado_em = _ao_meio_dia(SEGUNDA)
    criar_plano(
        session,
        user_id=ESTUDANTE,
        semana=SEGUNDA,
        diarias=[NovaDiaria(f"Real {i}", f"Crit {i}", 2, 30) for i in range(7)],
        especial=NovaEspecial("Prova real", "Nota >= 7", 120),
        clock=lambda: criado_em,
    )
    concluir_missao(
        session,
        ESTUDANTE,
        _diaria(session, SEGUNDA).id,
        "op-ctx-seg",
        clock=lambda: _ao_meio_dia(SEGUNDA),
        evidencia=NovaEvidencia("Texto privado extenso da entrega", None),
    )
    preparo = preparar_turno(
        session,
        user_id=ESTUDANTE,
        client_message_id="cid-ctx-ciclo",
        conteudo="Como estou hoje?",
        tutoria=tutoria,
        clock=lambda: _ao_meio_dia(SEGUNDA + timedelta(days=1)),
    )
    assert hasattr(preparo, "turno")
    assert "Texto privado extenso da entrega" not in preparo.turno.contexto
    assert '"daily_today"' in preparo.turno.contexto
    assert '"weekly_plans"' in preparo.turno.contexto
    assert '"streak": 1' in preparo.turno.contexto


def test_propor_e_confirmar_plano_novo_com_idempotencia(
    ambiente: tuple[TestClient, list[datetime]],
    falso: ServidorGroqFalso,
    fabrica: sessionmaker[Session],
) -> None:
    cliente, _ = ambiente
    entrada = _entrada_do_plano(SEGUNDA)
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Montei um plano equilibrado para a semana.",)),
            ChamadaDeFerramenta(entrada, nome=TipoDeAcao.PROPOR_PLANO.value),
        )
    )
    _enviar(cliente, "cid-plano-novo", "Monte meu plano desta semana")

    mensagens = cliente.get("/api/tutoring/messages").json()
    acao = mensagens[-1]["actions"][0]
    assert acao["kind"] == "propose_plan"
    assert acao["state"] == "proposta"
    assert acao["plan_id"] is None
    assert acao["mission_id"] is None
    assert acao["payload"]["mode"] == "create"
    assert acao["payload"]["preserved_days"] == []
    assert acao["payload"]["special_preserved"] is False

    confirm = cliente.post(
        f"/api/tutoring/actions/{acao['id']}/confirm",
        json={"operation_id": "op-plan-create-1"},
    )
    assert confirm.status_code == 200, confirm.text
    corpo = confirm.json()
    assert corpo["mission"] is None
    assert corpo["plan"]["week_start"] == SEGUNDA.isoformat()
    assert corpo["action"]["state"] == "executada"
    assert corpo["action"]["mission_id"] is None
    assert corpo["action"]["plan_id"] is not None

    # Idempotencia no reenvio com o mesmo operation_id.
    replay = cliente.post(
        f"/api/tutoring/actions/{acao['id']}/confirm",
        json={"operation_id": "op-plan-create-1"},
    )
    assert replay.status_code == 200
    assert replay.json() == corpo

    # O WeeklyPlan referenciado nao pode ser apagado por baixo (nem sem missoes).
    with fabrica() as sessao:
        sessao.execute(
            delete(Mission).where(Mission.plan_id == corpo["action"]["plan_id"])
        )
        with pytest.raises(IntegrityError) as recusa:
            sessao.execute(
                delete(WeeklyPlan).where(WeeklyPlan.id == corpo["action"]["plan_id"])
            )
            sessao.flush()
    assert "fk_tutor_actions_plan_owner" in str(recusa.value.orig)


def test_replanejamento_sobrescreve_preservados_com_banco_real(
    ambiente: tuple[TestClient, list[datetime]],
    falso: ServidorGroqFalso,
    fabrica: sessionmaker[Session],
) -> None:
    cliente, _ = ambiente
    anterior = SEGUNDA - timedelta(days=7)
    with fabrica() as sessao:
        criar_plano(
            sessao,
            user_id=ESTUDANTE,
            semana=anterior,
            diarias=[NovaDiaria(f"Ant {i}", f"Crit {i}", 1, 20) for i in range(7)],
            especial=NovaEspecial("Esp ant", "Crit ant", 60),
            clock=lambda: _ao_meio_dia(anterior + timedelta(days=2)),
        )
        for indice in range(2, 7):
            concluir_missao(
                sessao,
                ESTUDANTE,
                _diaria(sessao, anterior + timedelta(days=indice)).id,
                f"op-ant-{indice}",
                clock=_relogio(anterior + timedelta(days=indice)),
            )
        criado_em = _ao_meio_dia(SEGUNDA)
        criar_plano(
            sessao,
            user_id=ESTUDANTE,
            semana=SEGUNDA,
            diarias=[
                NovaDiaria(f"Real {i}", f"Real crit {i}", 2, 30) for i in range(7)
            ],
            especial=NovaEspecial("Prova real intacta", "Nota real", 120),
            clock=lambda: criado_em,
        )
        concluir_missao(
            sessao,
            ESTUDANTE,
            _diaria(sessao, SEGUNDA).id,
            "op-seg-replan",
            clock=lambda: _ao_meio_dia(SEGUNDA),
        )
        concluir_missao(
            sessao,
            ESTUDANTE,
            _diaria(sessao, SEGUNDA + timedelta(days=1)).id,
            "op-ter-replan",
            clock=lambda: _ao_meio_dia(SEGUNDA + timedelta(days=1)),
        )
        especial = sessao.scalars(
            select(Mission)
            .join(WeeklyPlan, Mission.plan_id == WeeklyPlan.id)
            .where(
                Mission.mission_type == MissionType.ESPECIAL,
                WeeklyPlan.week_start == SEGUNDA,
            )
        ).one()
        iniciar_missao(
            sessao,
            ESTUDANTE,
            especial.id,
            "op-iniciar-esp-replan",
            clock=lambda: _ao_meio_dia(QUARTA),
        )
        xp_antes = [(x.source, x.amount) for x in sessao.scalars(select(XpEntry)).all()]
        sessao.commit()

    # Modelo envia texto inventado inclusive para os dias preservados e especial.
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Ajustei os próximos dias para caber na sua semana.",)),
            ChamadaDeFerramenta(
                _entrada_do_plano(SEGUNDA, prefixo="Alucinado"),
                nome=TipoDeAcao.PROPOR_PLANO.value,
            ),
        )
    )
    _enviar(cliente, "cid-replan-fiel")

    acao = cliente.get("/api/tutoring/messages").json()[-1]["actions"][0]
    payload = acao["payload"]
    assert payload["mode"] == "replan"
    assert payload["preserved_days"] == [
        SEGUNDA.isoformat(),
        (SEGUNDA + timedelta(days=1)).isoformat(),
        QUARTA.isoformat(),
    ]
    assert payload["special_preserved"] is True
    # Snapshot fiel gravado com os dados reais do banco para dias <= hoje e especial.
    for indice in range(3):
        assert payload["days"][indice]["instructions"] == f"Real {indice}"
        assert payload["days"][indice]["difficulty"] == 2
    for indice in range(3, 7):
        assert payload["days"][indice]["instructions"] == f"Alucinado dia {indice}"
    assert payload["bonus"]["instructions"] == "Prova real intacta"

    confirm = cliente.post(
        f"/api/tutoring/actions/{acao['id']}/confirm",
        json={"operation_id": "op-replan-fiel-1"},
    )
    assert confirm.status_code == 200, confirm.text
    with fabrica() as sessao:
        plano = sessao.scalars(
            select(WeeklyPlan).where(WeeklyPlan.week_start == SEGUNDA)
        ).one()
        assert plano.created_at == criado_em
        assert [
            (x.source, x.amount) for x in sessao.scalars(select(XpEntry)).all()
        ] == xp_antes
        for indice in range(7):
            m = _diaria(sessao, SEGUNDA + timedelta(days=indice))
            esperado = f"Real {indice}" if indice <= 2 else f"Alucinado dia {indice}"
            assert m.instructions == esperado
        esp_atual = sessao.get(Mission, especial.id)
        assert esp_atual is not None and esp_atual.instructions == "Prova real intacta"


def test_propose_plan_sem_slots_editaveis_recusa_no_turno_e_na_confirmacao(
    ambiente: tuple[TestClient, list[datetime]],
    falso: ServidorGroqFalso,
    fabrica: sessionmaker[Session],
) -> None:
    cliente, instante = ambiente
    domingo = SEGUNDA + timedelta(days=6)
    with fabrica() as sessao:
        criar_plano(
            sessao,
            user_id=ESTUDANTE,
            semana=SEGUNDA,
            diarias=[NovaDiaria(f"D{i}", f"C{i}", 2, 30) for i in range(7)],
            especial=NovaEspecial("Esp", "Crit", 60),
            clock=lambda: _ao_meio_dia(SEGUNDA),
        )
        for indice in range(7):
            concluir_missao(
                sessao,
                ESTUDANTE,
                _diaria(sessao, SEGUNDA + timedelta(days=indice)).id,
                f"op-dom-{indice}",
                clock=_relogio(SEGUNDA + timedelta(days=indice)),
            )
        especial = sessao.scalars(
            select(Mission).where(Mission.mission_type == MissionType.ESPECIAL)
        ).one()
        iniciar_missao(
            sessao,
            ESTUDANTE,
            especial.id,
            "op-dom-esp",
            clock=lambda: _ao_meio_dia(domingo),
        )
        sessao.commit()

    # No domingo, especial em_andamento deixa 0 slots editaveis -> `proposta_invalida`.
    instante[0] = _ao_meio_dia(domingo)
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Tentando ajustar domingo.",)),
            ChamadaDeFerramenta(
                _entrada_do_plano(SEGUNDA), nome=TipoDeAcao.PROPOR_PLANO.value
            ),
        )
    )
    _enviar(cliente, "cid-domingo-vazio")
    msg = cliente.get("/api/tutoring/messages").json()[-1]
    assert msg["status"] == StatusDaMensagem.FALHOU.value
    assert msg["error_code"] == PROPOSTA_INVALIDA
    assert msg["actions"] == []

    # Agora propomos para a proxima semana enquanto tudo e editavel, e depois
    # avanca o relogio + inicia tudo antes de confirmar -> 409 plano_nao_replanejavel.
    proxima = SEGUNDA + timedelta(days=7)
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Plano da proxima semana.",)),
            ChamadaDeFerramenta(
                _entrada_do_plano(proxima), nome=TipoDeAcao.PROPOR_PLANO.value
            ),
        )
    )
    _enviar(cliente, "cid-vira-nao-replanejavel")
    acao_id = cliente.get("/api/tutoring/messages").json()[-1]["actions"][0]["id"]

    domingo_prox = proxima + timedelta(days=6)
    with fabrica() as sessao:
        criar_plano(
            sessao,
            user_id=ESTUDANTE,
            semana=proxima,
            diarias=[NovaDiaria(f"M{i}", f"C{i}", 2, 30) for i in range(7)],
            especial=NovaEspecial("Esp prox", "Crit", 60),
            clock=lambda: _ao_meio_dia(proxima),
        )
        for indice in range(7):
            concluir_missao(
                sessao,
                ESTUDANTE,
                _diaria(sessao, proxima + timedelta(days=indice)).id,
                f"op-p-{indice}",
                clock=_relogio(proxima + timedelta(days=indice)),
            )
        esp_prox = sessao.scalars(
            select(Mission)
            .join(WeeklyPlan, Mission.plan_id == WeeklyPlan.id)
            .where(
                Mission.mission_type == MissionType.ESPECIAL,
                WeeklyPlan.week_start == proxima,
            )
        ).one()
        iniciar_missao(
            sessao,
            ESTUDANTE,
            esp_prox.id,
            "op-p-esp",
            clock=lambda: _ao_meio_dia(domingo_prox),
        )
        sessao.commit()

    instante[0] = _ao_meio_dia(domingo_prox)
    recusa = cliente.post(
        f"/api/tutoring/actions/{acao_id}/confirm",
        json={"operation_id": "op-recusa-nao-rep"},
    )
    assert recusa.status_code == 409
    assert recusa.json()["code"] == CodigoDeErro.PLANO_NAO_REPLANEJAVEL.value
    with fabrica() as sessao:
        gravada = sessao.get(TutorAction, acao_id)
        assert gravada is not None
        assert gravada.state is EstadoDaAcao.FALHOU
        assert gravada.error_code == PLANO_NAO_REPLANEJAVEL
    replay = cliente.post(
        f"/api/tutoring/actions/{acao_id}/confirm",
        json={"operation_id": "op-recusa-nao-rep"},
    )
    assert replay.status_code == 409
    assert replay.json()["code"] == PLANO_NAO_REPLANEJAVEL


def test_criacao_manual_concorrente_entre_proposta_e_confirmacao_replaneja(
    ambiente: tuple[TestClient, list[datetime]],
    falso: ServidorGroqFalso,
    fabrica: sessionmaker[Session],
) -> None:
    cliente, _ = ambiente
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Plano sugerido pela Kairya.",)),
            ChamadaDeFerramenta(
                _entrada_do_plano(SEGUNDA, prefixo="Kairya"),
                nome=TipoDeAcao.PROPOR_PLANO.value,
            ),
        )
    )
    _enviar(cliente, "cid-q20-manual")
    acao_id = cliente.get("/api/tutoring/messages").json()[-1]["actions"][0]["id"]

    # Antes de confirmar, o estudante cria manualmente um plano pela tela.
    manual = cliente.post(
        "/api/plans", json=_entrada_do_plano(SEGUNDA, prefixo="Manual")
    )
    assert manual.status_code == 201

    confirm = cliente.post(
        f"/api/tutoring/actions/{acao_id}/confirm",
        json={"operation_id": "op-q20-confirm"},
    )
    assert confirm.status_code == 200, confirm.text
    with fabrica() as sessao:
        # Quarta (hoje) ficou intacta com texto manual; quinta..domingo viraram Kairya.
        assert _diaria(sessao, QUARTA).instructions == "Manual dia 2"
        assert (
            _diaria(sessao, SEGUNDA + timedelta(days=3)).instructions == "Kairya dia 3"
        )

    # Replanejamento subsequente com especial pendente -> `special_preserved=False`.
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Segundo ajuste da semana.",)),
            ChamadaDeFerramenta(
                _entrada_do_plano(SEGUNDA, prefixo="Kairya2"),
                nome=TipoDeAcao.PROPOR_PLANO.value,
            ),
        )
    )
    _enviar(cliente, "cid-q20-replan-bonus-pendente")
    acao2 = cliente.get("/api/tutoring/messages").json()[-1]["actions"][0]
    assert acao2["payload"]["mode"] == "replan"
    assert acao2["payload"]["special_preserved"] is False
    assert acao2["payload"]["bonus"]["instructions"] == "Kairya2 bonus"


def test_meia_noite_e_janela_distante_e_recusa_e_payload_corrompido(
    ambiente: tuple[TestClient, list[datetime]],
    falso: ServidorGroqFalso,
    fabrica: sessionmaker[Session],
) -> None:
    cliente, instante = ambiente

    # 1. Semana fora da janela na hora do turno -> falha no turno (`proposta_invalida`).
    distante = SEGUNDA + timedelta(days=14)
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Semana longe.",)),
            ChamadaDeFerramenta(
                _entrada_do_plano(distante), nome=TipoDeAcao.PROPOR_PLANO.value
            ),
        )
    )
    _enviar(cliente, "cid-distante-turno")
    assert (
        cliente.get("/api/tutoring/messages").json()[-1]["error_code"]
        == PROPOSTA_INVALIDA
    )

    # 1b. Semana encerrada na hora do turno -> falha no turno (`proposta_invalida`).
    passada = SEGUNDA - timedelta(days=7)
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Semana passada.",)),
            ChamadaDeFerramenta(
                _entrada_do_plano(passada), nome=TipoDeAcao.PROPOR_PLANO.value
            ),
        )
    )
    _enviar(cliente, "cid-passada-turno")
    assert (
        cliente.get("/api/tutoring/messages").json()[-1]["error_code"]
        == PROPOSTA_INVALIDA
    )

    # 2. Proposta valida para SEGUNDA -> vira segunda seguinte -> `semana_encerrada`.
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Plano para esta semana.",)),
            ChamadaDeFerramenta(
                _entrada_do_plano(SEGUNDA), nome=TipoDeAcao.PROPOR_PLANO.value
            ),
        )
    )
    _enviar(cliente, "cid-vira-encerrada")
    acao_encerrada = cliente.get("/api/tutoring/messages").json()[-1]["actions"][0][
        "id"
    ]

    instante[0] = _ao_meio_dia(SEGUNDA + timedelta(days=7))
    resp_enc = cliente.post(
        f"/api/tutoring/actions/{acao_encerrada}/confirm",
        json={"operation_id": "op-encerrada"},
    )
    assert resp_enc.status_code == 409
    assert resp_enc.json()["code"] == SEMANA_ENCERRADA
    assert (
        cliente.post(
            f"/api/tutoring/actions/{acao_encerrada}/confirm",
            json={"operation_id": "op-encerrada"},
        ).json()["code"]
        == SEMANA_ENCERRADA
    )

    # 3. Proposta para semana futura distante na confirmacao -> `semana_distante` 409.
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Plano da semana seguinte.",)),
            ChamadaDeFerramenta(
                _entrada_do_plano(SEGUNDA + timedelta(days=14)),
                nome=TipoDeAcao.PROPOR_PLANO.value,
            ),
        )
    )
    _enviar(cliente, "cid-vira-distante")
    acao_distante = cliente.get("/api/tutoring/messages").json()[-1]["actions"][0]["id"]

    # Testa tambem rejeicao de proposta de plano e ausencia de plano criado.
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Outra proposta de plano.",)),
            ChamadaDeFerramenta(
                _entrada_do_plano(SEGUNDA + timedelta(days=14)),
                nome=TipoDeAcao.PROPOR_PLANO.value,
            ),
        )
    )
    _enviar(cliente, "cid-rejeitar-plano")
    acao_recusada = cliente.get("/api/tutoring/messages").json()[-1]["actions"][0]["id"]
    recusada = cliente.post(f"/api/tutoring/actions/{acao_recusada}/reject", json={})
    assert recusada.status_code == 200
    assert recusada.json()["action"]["state"] == EstadoDaAcao.RECUSADA.value
    assert recusada.json()["action"]["plan_id"] is None

    instante[0] = _ao_meio_dia(SEGUNDA)
    resp_dist = cliente.post(
        f"/api/tutoring/actions/{acao_distante}/confirm",
        json={"operation_id": "op-distante"},
    )
    assert resp_dist.status_code == 409
    assert resp_dist.json()["code"] == SEMANA_DISTANTE
    assert (
        cliente.post(
            f"/api/tutoring/actions/{acao_distante}/confirm",
            json={"operation_id": "op-distante"},
        ).json()["code"]
        == SEMANA_DISTANTE
    )

    # 4. Payload corrompido no banco -> 422 `proposta_invalida` gravado.
    with fabrica() as sessao:
        msg = sessao.scalars(
            select(TutorMessage).where(TutorMessage.role == Papel.TUTORA).limit(1)
        ).one()
        acao_ruim = TutorAction(
            user_id=ESTUDANTE,
            message_id=msg.id,
            kind=TipoDeAcao.PROPOR_PLANO,
            payload={"week_start": "2026-09-21", "days": []},
            state=EstadoDaAcao.PROPOSTA,
            created_at=instante[0],
        )
        sessao.add(acao_ruim)
        sessao.commit()
        ruim_id = acao_ruim.id

    resp_ruim = cliente.post(
        f"/api/tutoring/actions/{ruim_id}/confirm",
        json={"operation_id": "op-ruim"},
    )
    assert resp_ruim.status_code == 422
    assert resp_ruim.json()["code"] == PROPOSTA_INVALIDA


def test_corrida_de_plano_existente_na_confirmacao_cai_no_replanejamento(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    agora = _ao_meio_dia(QUARTA)
    criar_plano(
        session,
        user_id=ESTUDANTE,
        semana=SEGUNDA,
        diarias=[NovaDiaria(f"Init {i}", f"Crit {i}", 2, 30) for i in range(7)],
        especial=NovaEspecial("Esp init", "Crit init", 60),
        clock=lambda: agora,
    )
    pergunta = TutorMessage(
        user_id=ESTUDANTE,
        role=Papel.USUARIO,
        content="oi",
        status=StatusDaMensagem.COMPLETA,
        client_message_id="cid-race-plan",
        created_at=agora,
    )
    session.add(pergunta)
    session.flush()
    resposta = TutorMessage(
        user_id=ESTUDANTE,
        role=Papel.TUTORA,
        content="Proposta",
        status=StatusDaMensagem.COMPLETA,
        reply_to_id=pergunta.id,
        created_at=agora,
    )
    session.add(resposta)
    session.flush()
    acao = TutorAction(
        user_id=ESTUDANTE,
        message_id=resposta.id,
        kind=TipoDeAcao.PROPOR_PLANO,
        payload=_entrada_do_plano(SEGUNDA, prefixo="Corrida")
        | {"mode": "create", "preserved_days": [], "special_preserved": False},
        state=EstadoDaAcao.PROPOSTA,
        created_at=agora,
    )
    session.add(acao)
    session.flush()

    # Simula `SELECT WeeklyPlan` devolvendo None antes do `criar_plano` bater na UNIQUE.
    original_scalar = session.scalar
    chamadas = [0]

    def scalar_falso(stmt: Any, *args: Any, **kwargs: Any) -> Any:
        if chamadas[0] == 0 and "weekly_plans" in str(stmt):
            chamadas[0] += 1
            return None
        return original_scalar(stmt, *args, **kwargs)

    monkeypatch.setattr(session, "scalar", scalar_falso)
    resultado = confirmar_acao(
        session, ESTUDANTE, acao.id, "op-corrida-plan", clock=lambda: agora
    )
    assert isinstance(resultado, PlanoExecutado)
    assert _diaria(session, SEGUNDA + timedelta(days=3)).instructions == "Corrida dia 3"
