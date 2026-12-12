"""Integracao das ferramentas da Fase 5: DAG no contexto, split, envio e avaliacao."""

import json
from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, select
from sqlalchemy.orm import Session, sessionmaker

from integration.authenticated_client import authenticated_client
from integration.conftest import limpar_guarda_ia
from integration.provedor_falso import (
    ChamadaDeFerramenta,
    Roteiro,
    ServidorGroqFalso,
    Texto,
)
from kairyaquest.core.clock import get_clock
from kairyaquest.core.database import get_engine
from kairyaquest.core.errors import (
    AvaliacaoDaTutoriaFalhouError,
    MissaoNaoEncontradaError,
    NaoPertenceAoUsuarioError,
    OperacaoReutilizadaError,
)
from kairyaquest.main import CodigoDeErro, app
from kairyaquest.modules.missions.cycle_service import (
    NovaDiaria,
    NovaEspecial,
    criar_plano,
)
from kairyaquest.modules.missions.domain import (
    EstadoDaAvaliacao,
    FalhaDaAvaliacao,
    MissionState,
    MissionType,
    TransicaoIlegalError,
    Veredito,
)
from kairyaquest.modules.missions.models import (
    Mission,
    MissionEvaluation,
    MissionEvidence,
    MissionOperation,
    WeeklyPlan,
)
from kairyaquest.modules.missions.service import (
    ParteDaDivisao,
    criar_missao,
    dividir_missao,
    iniciar_missao,
)
from kairyaquest.modules.progression.models import XpEntry
from kairyaquest.modules.subjects.models import Subject, SubjectPrerequisite
from kairyaquest.modules.tutoring.dependencies import (
    get_avaliador_de_entrega,
    get_tutoria,
)
from kairyaquest.modules.tutoring.domain import (
    AVALIACAO_JA_CONCLUIDA,
    DIVISAO_INVALIDA,
    ENVIO_INVALIDO,
    MISSAO_EXPIRADA,
    PRAZO_EXPIRADO,
    PROPOSTA_INVALIDA,
    SEM_EVIDENCIA,
    CodigoDoStream,
    EstadoDaAcao,
    Papel,
    StatusDaMensagem,
    TipoDeAcao,
)
from kairyaquest.modules.tutoring.models import TutorAction, TutorMessage
from kairyaquest.modules.tutoring.service import (
    AvaliacaoExecutada,
    AvaliacaoFalhou,
    ParaGerar,
    Tutoria,
    finalizar_avaliacao_executada,
    finalizar_avaliacao_falhou,
    ler_materias_para_contexto,
    preparar_turno,
    transmitir,
)
from kairyaquest.modules.users.models import User

ESTUDANTE = 1
AGORA = datetime(2031, 4, 14, 12, 0, tzinfo=UTC)
SEGUNDA = date(2031, 4, 14)


class RegistroFase5:
    """Rastreia registros commitados para limpeza segura na ordem das FKs."""

    def __init__(self) -> None:
        self.cids: list[str] = []
        self.missoes: list[int] = []
        self.planos: list[int] = []
        self.materias: list[int] = []
        self.usuarios: list[int] = []

    def cid(self, sufixo: str) -> str:
        valor = f"p5-{sufixo}"
        self.cids.append(valor)
        return valor


@pytest.fixture
def registro(banco_migrado: Engine) -> Iterator[RegistroFase5]:
    reg = RegistroFase5()
    try:
        yield reg
    finally:
        with Session(bind=banco_migrado) as limpeza:
            if reg.cids:
                limpeza.execute(
                    delete(TutorMessage).where(
                        TutorMessage.client_message_id.in_(reg.cids)
                    )
                )
            if reg.missoes:
                limpeza.execute(
                    delete(TutorAction).where(TutorAction.mission_id.in_(reg.missoes))
                )
                limpeza.execute(
                    delete(XpEntry).where(XpEntry.mission_id.in_(reg.missoes))
                )
                limpeza.execute(delete(Mission).where(Mission.id.in_(reg.missoes)))
            if reg.planos:
                ids_plano = select(Mission.id).where(Mission.plan_id.in_(reg.planos))
                limpeza.execute(
                    delete(TutorAction).where(TutorAction.mission_id.in_(ids_plano))
                )
                limpeza.execute(
                    delete(XpEntry).where(XpEntry.mission_id.in_(ids_plano))
                )
                limpeza.execute(delete(Mission).where(Mission.plan_id.in_(reg.planos)))
                limpeza.execute(delete(WeeklyPlan).where(WeeklyPlan.id.in_(reg.planos)))
            if reg.materias:
                limpeza.execute(
                    delete(SubjectPrerequisite).where(
                        SubjectPrerequisite.subject_id.in_(reg.materias)
                        | SubjectPrerequisite.prerequisite_id.in_(reg.materias)
                    )
                )
                limpeza.execute(delete(Subject).where(Subject.id.in_(reg.materias)))
            if reg.usuarios:
                limpeza.execute(delete(User).where(User.id.in_(reg.usuarios)))
            limpeza.commit()
        limpar_guarda_ia(banco_migrado)


@pytest.fixture
def api(
    legacy_account: None, banco_migrado: Engine, tutoria: Tutoria
) -> Iterator[TestClient]:
    sobrepostos: dict[Callable[..., Any], Callable[..., Any]] = {
        get_engine: lambda: banco_migrado,
        get_tutoria: lambda: tutoria,
        get_clock: lambda: lambda: AGORA,
    }
    app.dependency_overrides.update(sobrepostos)
    with authenticated_client(app) as cliente:
        yield cliente
    for chave in sobrepostos:
        app.dependency_overrides.pop(chave, None)


def _partes(base: datetime = AGORA, quantidade: int = 2) -> list[dict[str, Any]]:
    return [
        {
            "instructions": f"Passo {i}",
            "completion_criterion": f"Criterio {i}",
            "difficulty": 2,
            "estimated_minutes": 20,
            "deadline": (base + timedelta(days=i)).isoformat(),
        }
        for i in range(1, quantidade + 1)
    ]


def _criar_avulsa(
    engine: Engine,
    registro: RegistroFase5,
    *,
    user_id: int = ESTUDANTE,
    instructions: str = "Missao original",
) -> int:
    with Session(bind=engine) as sessao:
        missao = criar_missao(
            sessao,
            user_id=user_id,
            instructions=instructions,
            completion_criterion="Entregar resumo",
            difficulty=4,
            estimated_minutes=60,
            deadline=AGORA + timedelta(days=2),
        )
        sessao.commit()
        mid = missao.id
    registro.missoes.append(mid)
    return mid


def _criar_plano(
    engine: Engine, registro: RegistroFase5, *, semana: date = SEGUNDA
) -> tuple[int, int]:
    with Session(bind=engine) as sessao:
        diarias = [
            NovaDiaria(
                instructions=f"Diaria {i}",
                completion_criterion="Concluir exercicios",
                difficulty=2,
                estimated_minutes=25,
            )
            for i in range(7)
        ]
        especial = NovaEspecial(
            instructions="Prova semanal",
            completion_criterion="Nota minima",
            estimated_minutes=60,
        )
        criar_plano(
            sessao,
            user_id=ESTUDANTE,
            semana=semana,
            diarias=diarias,
            especial=especial,
            clock=lambda: AGORA,
        )
        plano = sessao.scalars(
            select(WeeklyPlan).where(
                WeeklyPlan.user_id == ESTUDANTE, WeeklyPlan.week_start == semana
            )
        ).one()
        diaria_hoje = sessao.scalars(
            select(Mission).where(
                Mission.plan_id == plano.id,
                Mission.mission_type == MissionType.DIARIA,
                Mission.day == semana,
            )
        ).one()
        sessao.commit()
        pid, did = plano.id, diaria_hoje.id
    registro.planos.append(pid)
    return pid, did


def _gravar_acao(
    engine: Engine,
    registro: RegistroFase5,
    *,
    cid: str,
    kind: TipoDeAcao,
    payload: dict[str, Any],
) -> int:
    with Session(bind=engine) as sessao:
        pergunta = TutorMessage(
            user_id=ESTUDANTE,
            role=Papel.USUARIO,
            content="pede acao",
            status=StatusDaMensagem.COMPLETA,
            client_message_id=registro.cid(cid),
            created_at=AGORA,
        )
        sessao.add(pergunta)
        sessao.flush()
        resposta = TutorMessage(
            user_id=ESTUDANTE,
            role=Papel.TUTORA,
            content="Aqui esta a proposta.",
            status=StatusDaMensagem.COMPLETA,
            reply_to_id=pergunta.id,
            created_at=AGORA,
        )
        sessao.add(resposta)
        sessao.flush()
        acao = TutorAction(
            user_id=ESTUDANTE,
            message_id=resposta.id,
            kind=kind,
            payload=payload,
            state=EstadoDaAcao.PROPOSTA,
            created_at=AGORA,
        )
        sessao.add(acao)
        sessao.commit()
        return acao.id


def _eventos(corpo: str) -> list[tuple[str, dict[str, Any]]]:
    saida: list[tuple[str, dict[str, Any]]] = []
    for bloco in corpo.strip().split("\n\n"):
        nome, dados = bloco.split("\n")
        saida.append((nome.removeprefix("event: "), json.loads(dados[6:])))
    return saida


def _enviar_e_propor(
    api: TestClient,
    falso: ServidorGroqFalso,
    cid: str,
    nome: str,
    entrada: dict[str, Any],
) -> tuple[str, dict[str, Any]]:
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Proposta pronta.",)),
            ChamadaDeFerramenta(entrada, nome=nome),
        )
    )
    resp = api.post(
        "/api/tutoring/messages", json={"client_message_id": cid, "content": "ok"}
    )
    assert resp.status_code == 200, resp.text
    eventos = _eventos(resp.text)
    ultimo_nome, ultimo_dados = eventos[-1]
    return ultimo_nome, ultimo_dados


def _acao_da_mensagem(api: TestClient, action_id: int) -> dict[str, Any]:
    for msg in api.get("/api/tutoring/messages").json():
        for acao in msg["actions"]:
            if acao["id"] == action_id:
                dados: dict[str, Any] = acao
                return dados
    raise AssertionError(f"acao {action_id} nao encontrada")


# --- Contexto DAG ("subjects") -----------------------------------------------


def test_contexto_carrega_ate_20_materias_ativas_com_bloqueios_e_isola_dono(
    legacy_account: None,
    banco_migrado: Engine,
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    falso: ServidorGroqFalso,
    registro: RegistroFase5,
) -> None:
    with Session(bind=banco_migrado) as sessao:
        outro = User(display_name="Outro")
        sessao.add(outro)
        sessao.flush()
        registro.usuarios.append(outro.id)

        assert ler_materias_para_contexto(sessao, ESTUDANTE) == ()

        base_dom = Subject(
            user_id=ESTUDANTE,
            title="Aritmetica",
            mastery_state="mastered",
        )
        base_pend = Subject(
            user_id=ESTUDANTE,
            title="Algebra",
            mastery_state="studying",
        )
        dependente = Subject(
            user_id=ESTUDANTE,
            title="Calculo",
            mastery_state="not_started",
        )
        arquivada = Subject(
            user_id=ESTUDANTE,
            title="Arquivada",
            mastery_state="not_started",
            archived_at=AGORA,
        )
        alheia = Subject(
            user_id=outro.id,
            title="Segredo do outro",
            mastery_state="not_started",
        )
        extras = [
            Subject(
                user_id=ESTUDANTE,
                title=f"Materia extra {i:02d}",
                mastery_state="not_started",
            )
            for i in range(17)
        ]
        corte = Subject(
            user_id=ESTUDANTE,
            title="Fora do corte",
            mastery_state="not_started",
        )
        sessao.add_all(
            [base_dom, base_pend, dependente, arquivada, alheia, *extras, corte]
        )
        sessao.flush()
        registro.materias.extend(
            [
                base_dom.id,
                base_pend.id,
                dependente.id,
                arquivada.id,
                alheia.id,
                corte.id,
            ]
            + [e.id for e in extras]
        )
        sessao.add_all(
            [
                SubjectPrerequisite(
                    user_id=ESTUDANTE,
                    subject_id=dependente.id,
                    prerequisite_id=base_dom.id,
                ),
                SubjectPrerequisite(
                    user_id=ESTUDANTE,
                    subject_id=dependente.id,
                    prerequisite_id=base_pend.id,
                ),
                SubjectPrerequisite(
                    user_id=ESTUDANTE,
                    subject_id=corte.id,
                    prerequisite_id=dependente.id,
                ),
                # Aresta apontando para materia arquivada deve ser ignorada.
                SubjectPrerequisite(
                    user_id=ESTUDANTE,
                    subject_id=dependente.id,
                    prerequisite_id=arquivada.id,
                ),
            ]
        )
        sessao.commit()
        calc_id = dependente.id

    falso.roteiro = Roteiro(blocos=(Texto(("Certo.",)),))
    cid = registro.cid("dag-ctx")
    with fabrica() as sessao:
        preparo = preparar_turno(
            sessao,
            user_id=ESTUDANTE,
            client_message_id=cid,
            conteudo="O que estudo agora?",
            tutoria=tutoria,
            clock=lambda: AGORA,
        )
        sessao.commit()
    assert isinstance(preparo, ParaGerar)
    list(transmitir(fabrica, preparo, tutoria, clock=lambda: AGORA))

    ctx = falso.recebidas[-1].dados_do_contexto
    materias = ctx["subjects"]
    assert len(materias) == 20
    titulos = [m["title"] for m in materias]
    assert "Arquivada" not in titulos
    assert "Segredo do outro" not in titulos
    assert "Fora do corte" not in titulos
    calc = next(m for m in materias if m["id"] == calc_id)
    assert calc["blocked_by_titles"] == ["Algebra"]


# --- split_mission -----------------------------------------------------------


def test_split_mission_fluxo_completo_idempotencia_e_em_andamento(
    api: TestClient,
    banco_migrado: Engine,
    falso: ServidorGroqFalso,
    registro: RegistroFase5,
) -> None:
    mission_id = _criar_avulsa(
        banco_migrado, registro, instructions="Ler livro completo"
    )
    with Session(bind=banco_migrado) as sessao:
        iniciar_missao(
            sessao, ESTUDANTE, mission_id, "op-start-split", clock=lambda: AGORA
        )
        sessao.commit()

    partes = _partes(quantidade=3)
    nome, dados = _enviar_e_propor(
        api,
        falso,
        registro.cid("split-ok"),
        "split_mission",
        {"mission_id": mission_id, "parts": partes},
    )
    assert nome == "done"
    (acao,) = dados["actions"]
    assert acao["kind"] == "split_mission"
    assert acao["payload"]["mission_instructions"] == "Ler livro completo"

    conf = api.post(
        f"/api/tutoring/actions/{acao['id']}/confirm",
        json={"operation_id": "op-split-1"},
    )
    assert conf.status_code == 200, conf.text
    corpo = conf.json()
    assert corpo["action"]["state"] == "executada"
    assert corpo["action"]["mission_id"] == mission_id
    assert corpo["mission"]["id"] == mission_id
    assert corpo["mission"]["instructions"] == "Passo 1"
    assert corpo["mission"]["state"] == "em_andamento"
    assert corpo["mission"]["started_at"] == "2031-04-14T12:00:00Z"
    assert [m["instructions"] for m in corpo["created_missions"]] == [
        "Passo 2",
        "Passo 3",
    ]
    assert all(m["state"] == "pendente" for m in corpo["created_missions"])
    registro.missoes.extend(m["id"] for m in corpo["created_missions"])

    # Idempotencia: mesmo operation_id devolve exatamente o mesmo corpo.
    repetida = api.post(
        f"/api/tutoring/actions/{acao['id']}/confirm",
        json={"operation_id": "op-split-1"},
    )
    assert repetida.status_code == 200
    assert repetida.json() == corpo

    # Chave nova sobre acao ja executada e 409 transicao_ilegal.
    nova = api.post(
        f"/api/tutoring/actions/{acao['id']}/confirm",
        json={"operation_id": "op-split-2"},
    )
    assert (nova.status_code, nova.json()["code"]) == (409, "transicao_ilegal")


@pytest.mark.parametrize(("abertas", "cabe"), [(49, False), (48, True)])
def test_split_mission_respeita_o_teto_de_missoes_abertas(
    api: TestClient,
    banco_migrado: Engine,
    registro: RegistroFase5,
    abertas: int,
    cabe: bool,
) -> None:
    """Sem vaga, nada muda: a original segue igual e a proposta continua
    disponivel para confirmar depois."""
    mission_id = _criar_avulsa(banco_migrado, registro)
    for _ in range(abertas - 1):
        _criar_avulsa(banco_migrado, registro, instructions="Outra aberta")
    antes = {m["id"]: m for m in api.get("/api/missions").json()}
    action_id = _gravar_acao(
        banco_migrado,
        registro,
        cid=f"split-teto-{abertas}",
        kind=TipoDeAcao.DIVIDIR_MISSAO,
        payload={"mission_id": mission_id, "parts": _partes(quantidade=3)},
    )
    rota = f"/api/tutoring/actions/{action_id}/confirm"

    resposta = api.post(rota, json={"operation_id": "op-split-teto"})

    if not cabe:
        assert (resposta.status_code, resposta.json()["code"]) == (
            422,
            "limite_de_missoes",
        )
        assert {m["id"]: m for m in api.get("/api/missions").json()} == antes
        assert _acao_da_mensagem(api, action_id)["state"] == "proposta"
        api.post(
            f"/api/missions/{registro.missoes[-1]}/complete",
            json={"operation_id": "op-abre-vaga"},
        )
        resposta = api.post(rota, json={"operation_id": "op-split-teto"})
    assert resposta.status_code == 200, resposta.text
    registro.missoes.extend(m["id"] for m in resposta.json()["created_missions"])


def test_split_mission_recusa_pre_condicao_no_stream_e_na_confirmacao(
    api: TestClient,
    banco_migrado: Engine,
    falso: ServidorGroqFalso,
    registro: RegistroFase5,
) -> None:
    _, diaria_id = _criar_plano(banco_migrado, registro)
    avulsa_id = _criar_avulsa(banco_migrado, registro)

    # No stream: tentar dividir diaria falha como proposta_invalida sem criar acao.
    nome, dados = _enviar_e_propor(
        api,
        falso,
        registro.cid("split-diaria-stream"),
        "split_mission",
        {"mission_id": diaria_id, "parts": _partes()},
    )
    assert nome == "error" and dados["code"] == CodigoDoStream.PROPOSTA_INVALIDA.value

    # Confirmacao de acao historica com payload invalido -> 422 proposta_invalida.
    acao_hist = _gravar_acao(
        banco_migrado,
        registro,
        cid="split-hist",
        kind=TipoDeAcao.DIVIDIR_MISSAO,
        payload={"mission_id": avulsa_id, "parts": [_partes()[0]]},
    )
    resp_hist = api.post(
        f"/api/tutoring/actions/{acao_hist}/confirm",
        json={"operation_id": "op-split-hist"},
    )
    assert (resp_hist.status_code, resp_hist.json()["code"]) == (
        422,
        PROPOSTA_INVALIDA,
    )

    # Prazo vencido na parte 2 -> 422 prazo_expirado, sem alterar nem criar missoes.
    partes_vencidas = _partes()
    partes_vencidas[1]["deadline"] = (AGORA - timedelta(minutes=1)).isoformat()
    acao_vencida = _gravar_acao(
        banco_migrado,
        registro,
        cid="split-exp",
        kind=TipoDeAcao.DIVIDIR_MISSAO,
        payload={"mission_id": avulsa_id, "parts": partes_vencidas},
    )
    resp_venc = api.post(
        f"/api/tutoring/actions/{acao_vencida}/confirm",
        json={"operation_id": "op-split-exp"},
    )
    assert (resp_venc.status_code, resp_venc.json()["code"]) == (422, PRAZO_EXPIRADO)

    # Estimativa fora do limite -> 422 estimativa_fora_do_limite.
    partes_limite = _partes()
    partes_limite[1]["estimated_minutes"] = 1441
    acao_lim = _gravar_acao(
        banco_migrado,
        registro,
        cid="split-lim",
        kind=TipoDeAcao.DIVIDIR_MISSAO,
        payload={"mission_id": avulsa_id, "parts": partes_limite},
    )
    resp_lim = api.post(
        f"/api/tutoring/actions/{acao_lim}/confirm",
        json={"operation_id": "op-split-lim"},
    )
    assert (resp_lim.status_code, resp_lim.json()["code"]) == (
        422,
        CodigoDeErro.ESTIMATIVA_FORA_DO_LIMITE.value,
    )

    # Missao diaria na confirmacao -> 409 divisao_invalida gravado em FALHOU.
    acao_diaria = _gravar_acao(
        banco_migrado,
        registro,
        cid="split-diaria-conf",
        kind=TipoDeAcao.DIVIDIR_MISSAO,
        payload={"mission_id": diaria_id, "parts": _partes()},
    )
    resp_diaria = api.post(
        f"/api/tutoring/actions/{acao_diaria}/confirm",
        json={"operation_id": "op-split-diaria"},
    )
    assert (resp_diaria.status_code, resp_diaria.json()["code"]) == (
        409,
        DIVISAO_INVALIDA,
    )
    assert _acao_da_mensagem(api, acao_diaria)["state"] == "falhou"
    assert (
        api.post(
            f"/api/tutoring/actions/{acao_diaria}/confirm",
            json={"operation_id": "op-split-diaria"},
        ).json()["code"]
        == DIVISAO_INVALIDA
    )

    # Missao concluida apos proposta -> 409 divisao_invalida sem criar parciais.
    with Session(bind=banco_migrado) as sessao:
        m = sessao.get_one(Mission, avulsa_id)
        m.state = MissionState.CONCLUIDA
        m.completed_at = AGORA
        sessao.commit()
    acao_concl = _gravar_acao(
        banco_migrado,
        registro,
        cid="split-concl",
        kind=TipoDeAcao.DIVIDIR_MISSAO,
        payload={"mission_id": avulsa_id, "parts": _partes()},
    )
    resp_concl = api.post(
        f"/api/tutoring/actions/{acao_concl}/confirm",
        json={"operation_id": "op-split-concl"},
    )
    assert (resp_concl.status_code, resp_concl.json()["code"]) == (
        409,
        DIVISAO_INVALIDA,
    )

    # Missao ausente ou de outro usuario -> 404 identico.
    with Session(bind=banco_migrado) as sessao:
        outro = User(display_name="Dono alheio")
        sessao.add(outro)
        sessao.flush()
        registro.usuarios.append(outro.id)
        alheia_id = criar_missao(
            sessao,
            user_id=outro.id,
            instructions="Alheia",
            completion_criterion="ok",
            difficulty=1,
            estimated_minutes=15,
            deadline=AGORA + timedelta(days=1),
        ).id
        sessao.commit()
    registro.missoes.append(alheia_id)

    acao_alheia = _gravar_acao(
        banco_migrado,
        registro,
        cid="split-alheia",
        kind=TipoDeAcao.DIVIDIR_MISSAO,
        payload={"mission_id": alheia_id, "parts": _partes()},
    )
    acao_ausente = _gravar_acao(
        banco_migrado,
        registro,
        cid="split-ausente",
        kind=TipoDeAcao.DIVIDIR_MISSAO,
        payload={"mission_id": 9999999, "parts": _partes()},
    )
    r_alheia = api.post(
        f"/api/tutoring/actions/{acao_alheia}/confirm",
        json={"operation_id": "op-split-alheia"},
    )
    r_ausente = api.post(
        f"/api/tutoring/actions/{acao_ausente}/confirm",
        json={"operation_id": "op-split-ausente"},
    )
    assert r_alheia.status_code == r_ausente.status_code == 404
    assert r_alheia.json() == r_ausente.json()

    # Servico direto garante NaoPertenceAoUsuarioError e MissaoNaoEncontradaError.
    with Session(bind=banco_migrado) as sessao:
        partes_serv = [
            ParteDaDivisao(
                instructions="P1",
                completion_criterion="c",
                difficulty=1,
                estimated_minutes=10,
                deadline=AGORA + timedelta(days=1),
            ),
            ParteDaDivisao(
                instructions="P2",
                completion_criterion="c",
                difficulty=1,
                estimated_minutes=10,
                deadline=AGORA + timedelta(days=2),
            ),
        ]
        with pytest.raises(NaoPertenceAoUsuarioError):
            dividir_missao(
                sessao, ESTUDANTE, alheia_id, partes=partes_serv, clock=lambda: AGORA
            )
        with pytest.raises(MissaoNaoEncontradaError):
            dividir_missao(
                sessao, ESTUDANTE, 9999999, partes=partes_serv, clock=lambda: AGORA
            )


# --- submit_activity ---------------------------------------------------------


def test_submit_activity_conclui_aberta_anexa_autodeclarada_e_valida_bloqueios(
    api: TestClient,
    banco_migrado: Engine,
    falso: ServidorGroqFalso,
    registro: RegistroFase5,
) -> None:
    aberta_id = _criar_avulsa(banco_migrado, registro, instructions="Escrever redacao")
    autodecl_id = _criar_avulsa(banco_migrado, registro, instructions="Ja concluida")
    _, diaria_id = _criar_plano(banco_migrado, registro)
    with Session(bind=banco_migrado) as sessao:
        m = sessao.get_one(Mission, autodecl_id)
        m.state = MissionState.CONCLUIDA
        m.completed_at = AGORA
        sessao.commit()

    # 1) Aberta -> conclui com evidencia.
    nome, dados = _enviar_e_propor(
        api,
        falso,
        registro.cid("sub-aberta"),
        "submit_activity",
        {"mission_id": aberta_id, "evidence_text": "Redacao completa."},
    )
    assert nome == "done"
    acao_aberta = dados["actions"][0]
    assert acao_aberta["payload"]["mission_instructions"] == "Escrever redacao"
    conf = api.post(
        f"/api/tutoring/actions/{acao_aberta['id']}/confirm",
        json={"operation_id": "op-sub-1"},
    )
    assert conf.status_code == 200, conf.text
    c_json = conf.json()
    assert c_json["mission"]["state"] == "concluida"
    assert c_json["mission"]["verification"] == "com_evidencia"
    assert c_json["mission"]["evidence"] == {
        "text": "Redacao completa.",
        "link": None,
    }
    assert (
        api.post(
            f"/api/tutoring/actions/{acao_aberta['id']}/confirm",
            json={"operation_id": "op-sub-1"},
        ).json()
        == c_json
    )

    # 2) Tentar propor novamente em missao que ja tem evidencia e recusado no stream.
    nome_dup, dados_dup = _enviar_e_propor(
        api,
        falso,
        registro.cid("sub-dup"),
        "submit_activity",
        {"mission_id": aberta_id, "evidence_text": "Outro texto"},
    )
    assert nome_dup == "error" and dados_dup["code"] == "proposta_invalida"

    # 3) Autodeclarada -> stream aceita propor e confirmacao anexa evidencia.
    nome_auto, dados_auto = _enviar_e_propor(
        api,
        falso,
        registro.cid("sub-auto-stream"),
        "submit_activity",
        {"mission_id": autodecl_id, "evidence_text": "Evidencia tardia"},
    )
    assert nome_auto == "done"
    acao_auto = dados_auto["actions"][0]["id"]
    r_auto = api.post(
        f"/api/tutoring/actions/{acao_auto}/confirm",
        json={"operation_id": "op-sub-auto"},
    )
    assert r_auto.status_code == 200
    assert r_auto.json()["mission"]["verification"] == "com_evidencia"

    # Reutilizar operation_id de MissionOperation em concluida -> operacao_reutilizada.
    acao_reuso = _gravar_acao(
        banco_migrado,
        registro,
        cid="sub-reuso",
        kind=TipoDeAcao.ENVIAR_ATIVIDADE,
        payload={"mission_id": aberta_id, "evidence_text": "Outro"},
    )
    r_reuso = api.post(
        f"/api/tutoring/actions/{acao_reuso}/confirm",
        json={"operation_id": "op-sub-1"},
    )
    assert (r_reuso.status_code, r_reuso.json()["code"]) == (
        409,
        CodigoDeErro.OPERACAO_REUTILIZADA.value,
    )

    # Missao ja tem evidencia com nova operacao -> 409 envio_invalido gravado.
    r_env_inv = api.post(
        f"/api/tutoring/actions/{acao_reuso}/confirm",
        json={"operation_id": "op-sub-inv"},
    )
    assert (r_env_inv.status_code, r_env_inv.json()["code"]) == (409, ENVIO_INVALIDO)
    assert (
        api.post(
            f"/api/tutoring/actions/{acao_reuso}/confirm",
            json={"operation_id": "op-sub-inv"},
        ).json()["code"]
        == ENVIO_INVALIDO
    )

    # Payload invalido -> 422 proposta_invalida.
    acao_invalida = _gravar_acao(
        banco_migrado,
        registro,
        cid="sub-hist",
        kind=TipoDeAcao.ENVIAR_ATIVIDADE,
        payload={"mission_id": aberta_id, "evidence_text": "   "},
    )
    assert (
        api.post(
            f"/api/tutoring/actions/{acao_invalida}/confirm",
            json={"operation_id": "op-sub-hist"},
        ).status_code
        == 422
    )

    # Diaria aberta -> conclui via ler_missao (sem crash de deadline=None).
    acao_diaria = _gravar_acao(
        banco_migrado,
        registro,
        cid="sub-diaria",
        kind=TipoDeAcao.ENVIAR_ATIVIDADE,
        payload={"mission_id": diaria_id, "evidence_text": "Diaria feita"},
    )
    r_diaria = api.post(
        f"/api/tutoring/actions/{acao_diaria}/confirm",
        json={"operation_id": "op-sub-diaria"},
    )
    assert r_diaria.status_code == 200, r_diaria.text
    assert r_diaria.json()["mission"]["mission_type"] == "diaria"

    # Diaria expirada -> stream recusa e confirmacao grava missao_expirada.
    with Session(bind=banco_migrado) as sessao:
        sub_plano = select(Mission.plan_id).where(Mission.id == diaria_id)
        diaria_amanha = sessao.scalars(
            select(Mission).where(
                Mission.plan_id == sub_plano.scalar_subquery(),
                Mission.day == SEGUNDA + timedelta(days=1),
            )
        ).one()
        diaria_amanha_id = diaria_amanha.id
    # Diaria de dia passado (religio no dia seguinte ao de hoje) esta expirada.
    app.dependency_overrides[get_clock] = lambda: lambda: AGORA + timedelta(days=2)
    nome_exp, dados_exp = _enviar_e_propor(
        api,
        falso,
        registro.cid("sub-exp-stream"),
        "submit_activity",
        {"mission_id": diaria_amanha_id, "evidence_text": "Tarde"},
    )
    assert nome_exp == "error" and dados_exp["code"] == "proposta_invalida"

    acao_exp = _gravar_acao(
        banco_migrado,
        registro,
        cid="sub-exp-conf",
        kind=TipoDeAcao.ENVIAR_ATIVIDADE,
        payload={"mission_id": diaria_amanha_id, "evidence_text": "Tarde"},
    )
    r_exp = api.post(
        f"/api/tutoring/actions/{acao_exp}/confirm",
        json={"operation_id": "op-sub-exp"},
    )
    assert (r_exp.status_code, r_exp.json()["code"]) == (409, MISSAO_EXPIRADA)
    assert (
        api.post(
            f"/api/tutoring/actions/{acao_exp}/confirm",
            json={"operation_id": "op-sub-exp"},
        ).json()["code"]
        == MISSAO_EXPIRADA
    )

    # Diaria futura oculta no stream -> proposta_invalida.
    app.dependency_overrides[get_clock] = lambda: lambda: AGORA
    nome_fut, dados_fut = _enviar_e_propor(
        api,
        falso,
        registro.cid("sub-fut"),
        "submit_activity",
        {"mission_id": diaria_amanha_id, "evidence_text": "Adiantada"},
    )
    assert nome_fut == "error" and dados_fut["code"] == "proposta_invalida"

    # Ausente no stream -> proposta_invalida.
    nome_aus, dados_aus = _enviar_e_propor(
        api,
        falso,
        registro.cid("sub-aus"),
        "submit_activity",
        {"mission_id": 9999998, "evidence_text": "Nao existe"},
    )
    assert nome_aus == "error" and dados_aus["code"] == "proposta_invalida"


# --- request_reward_evaluation ----------------------------------------------


def test_request_reward_evaluation_sem_transacao_aberta_sucesso_e_idempotencia(
    api: TestClient,
    banco_migrado: Engine,
    falso: ServidorGroqFalso,
    registro: RegistroFase5,
) -> None:
    mid = _criar_avulsa(banco_migrado, registro, instructions="Resolver lista 2")
    with Session(bind=banco_migrado) as sessao:
        m = sessao.get_one(Mission, mid)
        m.state = MissionState.CONCLUIDA
        m.completed_at = AGORA
        m.evidence = MissionEvidence(
            text="Resolvi todos os 10 itens", link=None, submitted_at=AGORA
        )
        sessao.commit()

    nome, dados = _enviar_e_propor(
        api,
        falso,
        registro.cid("eval-ok"),
        "request_reward_evaluation",
        {"mission_id": mid},
    )
    assert nome == "done"
    acao = dados["actions"][0]
    assert acao["payload"]["mission_instructions"] == "Resolver lista 2"

    # Prova que nenhuma transacao esta ativa na sessao HTTP durante a chamada LLM.
    avaliador_real = get_avaliador_de_entrega()
    assert avaliador_real is not None
    conexoes_ativas_durante_llm: list[int] = []

    def avaliador_espiado(
        fabrica: sessionmaker[Session],
        tutoria_arg: Tutoria,
        *,
        user_id: int,
        mission_id: int,
        clock: Callable[[], datetime],
    ) -> Any:
        with banco_migrado.connect() as conn:
            row = conn.exec_driver_sql(
                "SELECT count(*) FROM pg_stat_activity "
                "WHERE datname = current_database() "
                "AND pid <> pg_backend_pid() "
                "AND state IN ('idle in transaction', 'idle in transaction (aborted)')"
            ).scalar_one()
            conexoes_ativas_durante_llm.append(int(row))
        return avaliador_real(
            fabrica, tutoria_arg, user_id=user_id, mission_id=mission_id, clock=clock
        )

    app.dependency_overrides[get_avaliador_de_entrega] = lambda: avaliador_espiado
    try:
        falso.roteiro = Roteiro(
            blocos=(
                ChamadaDeFerramenta(
                    {"verdict": "atende", "feedback": "Excelente entrega!"},
                    nome="record_evaluation",
                ),
            )
        )
        chamadas_antes = len(falso.recebidas)
        resp = api.post(
            f"/api/tutoring/actions/{acao['id']}/confirm",
            json={"operation_id": "op-eval-1"},
        )
        assert resp.status_code == 200, resp.text
        corpo = resp.json()
        assert conexoes_ativas_durante_llm == [0]
        assert corpo["action"]["state"] == "executada"
        assert corpo["action"]["mission_id"] == mid
        assert corpo["mission"]["id"] == mid
        assert corpo["evaluation"]["verdict"] == "atende"
        assert corpo["evaluation"]["feedback"] == "Excelente entrega!"
        assert corpo["reward"]["xp_awarded"] > 0
        assert len(falso.recebidas) == chamadas_antes + 1

        # Retry idempotente nao chama avaliador nem provedor de novo.
        repetida = api.post(
            f"/api/tutoring/actions/{acao['id']}/confirm",
            json={"operation_id": "op-eval-1"},
        )
        assert repetida.status_code == 200
        assert repetida.json() == corpo
        assert len(falso.recebidas) == chamadas_antes + 1
    finally:
        app.dependency_overrides.pop(get_avaliador_de_entrega, None)


def test_request_reward_evaluation_parcial_e_diaria_sem_reward(
    api: TestClient,
    banco_migrado: Engine,
    falso: ServidorGroqFalso,
    registro: RegistroFase5,
) -> None:
    _, diaria_id = _criar_plano(banco_migrado, registro)
    with Session(bind=banco_migrado) as sessao:
        m = sessao.get_one(Mission, diaria_id)
        m.state = MissionState.CONCLUIDA
        m.completed_at = AGORA
        m.evidence = MissionEvidence(text="Fiz a diaria", link=None, submitted_at=AGORA)
        sessao.commit()

    acao_id = _gravar_acao(
        banco_migrado,
        registro,
        cid="eval-diaria",
        kind=TipoDeAcao.PEDIR_AVALIACAO,
        payload={"mission_id": diaria_id, "mission_instructions": "Diaria 0"},
    )
    falso.roteiro = Roteiro(
        blocos=(
            ChamadaDeFerramenta(
                {"verdict": "parcial", "feedback": "Faltou um detalhe."},
                nome="record_evaluation",
            ),
        )
    )
    resp = api.post(
        f"/api/tutoring/actions/{acao_id}/confirm",
        json={"operation_id": "op-eval-diaria"},
    )
    assert resp.status_code == 200, resp.text
    corpo = resp.json()
    assert corpo["mission"]["mission_type"] == "diaria"
    assert corpo["evaluation"]["verdict"] == "parcial"
    assert corpo["reward"] is None


def test_request_reward_evaluation_falhas_e_precondicoes(
    api: TestClient,
    banco_migrado: Engine,
    falso: ServidorGroqFalso,
    registro: RegistroFase5,
) -> None:
    sem_ev_id = _criar_avulsa(banco_migrado, registro, instructions="Sem evidencia")
    com_ev_id = _criar_avulsa(banco_migrado, registro, instructions="Com evidencia")
    with Session(bind=banco_migrado) as sessao:
        m = sessao.get_one(Mission, com_ev_id)
        m.state = MissionState.CONCLUIDA
        m.completed_at = AGORA
        m.evidence = MissionEvidence(text="Feito", link=None, submitted_at=AGORA)
        sessao.commit()

    # Stream recusa propor avaliacao sem evidencia ou em missao inexistente.
    n1, d1 = _enviar_e_propor(
        api,
        falso,
        registro.cid("eval-stream-sem-ev"),
        "request_reward_evaluation",
        {"mission_id": sem_ev_id},
    )
    assert n1 == "error" and d1["code"] == "proposta_invalida"
    n2, d2 = _enviar_e_propor(
        api,
        falso,
        registro.cid("eval-stream-aus"),
        "request_reward_evaluation",
        {"mission_id": 9999997},
    )
    assert n2 == "error" and d2["code"] == "proposta_invalida"

    # Diaria futura oculta no stream tambem e recusada como proposta_invalida.
    _, diaria_id = _criar_plano(banco_migrado, registro)
    with Session(bind=banco_migrado) as sessao:
        sub_p = select(Mission.plan_id).where(Mission.id == diaria_id)
        fut_id = sessao.scalars(
            select(Mission.id).where(
                Mission.plan_id == sub_p.scalar_subquery(),
                Mission.day == SEGUNDA + timedelta(days=1),
            )
        ).one()
    n3, d3 = _enviar_e_propor(
        api,
        falso,
        registro.cid("eval-stream-fut"),
        "request_reward_evaluation",
        {"mission_id": fut_id},
    )
    assert n3 == "error" and d3["code"] == "proposta_invalida"

    # Confirmar sem evidencia -> 409 sem_evidencia gravado.
    acao_sem_ev = _gravar_acao(
        banco_migrado,
        registro,
        cid="eval-sem-ev",
        kind=TipoDeAcao.PEDIR_AVALIACAO,
        payload={"mission_id": sem_ev_id},
    )
    r_sem = api.post(
        f"/api/tutoring/actions/{acao_sem_ev}/confirm",
        json={"operation_id": "op-eval-sem"},
    )
    assert (r_sem.status_code, r_sem.json()["code"]) == (409, SEM_EVIDENCIA)
    assert (
        api.post(
            f"/api/tutoring/actions/{acao_sem_ev}/confirm",
            json={"operation_id": "op-eval-sem"},
        ).json()["code"]
        == SEM_EVIDENCIA
    )

    # Confirmar com payload invalido -> 422 proposta_invalida.
    acao_inv = _gravar_acao(
        banco_migrado,
        registro,
        cid="eval-hist",
        kind=TipoDeAcao.PEDIR_AVALIACAO,
        payload={"mission_id": "nao-int"},
    )
    assert (
        api.post(
            f"/api/tutoring/actions/{acao_inv}/confirm",
            json={"operation_id": "op-eval-hist"},
        ).status_code
        == 422
    )

    # Sem provedor configurado -> 503 sem gravar FALHOU.
    acao_503 = _gravar_acao(
        banco_migrado,
        registro,
        cid="eval-503",
        kind=TipoDeAcao.PEDIR_AVALIACAO,
        payload={"mission_id": com_ev_id},
    )
    app.dependency_overrides[get_tutoria] = lambda: None
    r_503 = api.post(
        f"/api/tutoring/actions/{acao_503}/confirm",
        json={"operation_id": "op-eval-503"},
    )
    assert (r_503.status_code, r_503.json()["code"]) == (
        503,
        CodigoDeErro.PROVEDOR_NAO_CONFIGURADO.value,
    )
    assert _acao_da_mensagem(api, acao_503)["state"] == "proposta"

    # Restaura tutoria para nao afetar testes seguintes.
    app.dependency_overrides.pop(get_tutoria, None)


def test_request_reward_evaluation_provedor_falha_e_conclusao_previa(
    api: TestClient,
    banco_migrado: Engine,
    falso: ServidorGroqFalso,
    registro: RegistroFase5,
) -> None:
    mid = _criar_avulsa(banco_migrado, registro, instructions="Avaliar falha")
    with Session(bind=banco_migrado) as sessao:
        m = sessao.get_one(Mission, mid)
        m.state = MissionState.CONCLUIDA
        m.completed_at = AGORA
        m.evidence = MissionEvidence(text="Texto", link=None, submitted_at=AGORA)
        sessao.commit()

    # 1) Provedor retorna HTTP 500 -> 502 provedor_indisponivel, acao FALHOU.
    acao_502 = _gravar_acao(
        banco_migrado,
        registro,
        cid="eval-502",
        kind=TipoDeAcao.PEDIR_AVALIACAO,
        payload={"mission_id": mid},
    )
    falso.roteiro = Roteiro(status_http=500)
    r_502 = api.post(
        f"/api/tutoring/actions/{acao_502}/confirm",
        json={"operation_id": "op-eval-502"},
    )
    assert (r_502.status_code, r_502.json()["code"]) == (
        502,
        FalhaDaAvaliacao.PROVEDOR_INDISPONIVEL.value,
    )
    assert _acao_da_mensagem(api, acao_502)["state"] == "falhou"
    # Retry idempotente devolve mesmo 502 sem chamar provedor.
    chamadas = len(falso.recebidas)
    r_502_dup = api.post(
        f"/api/tutoring/actions/{acao_502}/confirm",
        json={"operation_id": "op-eval-502"},
    )
    assert (r_502_dup.status_code, r_502_dup.json()["code"]) == (
        502,
        FalhaDaAvaliacao.PROVEDOR_INDISPONIVEL.value,
    )
    assert len(falso.recebidas) == chamadas

    # 2) Avaliacao em andamento -> 409 avaliacao_em_andamento sem gravar FALHOU.
    with Session(bind=banco_migrado) as sessao:
        ev = sessao.scalars(
            select(MissionEvaluation).where(MissionEvaluation.mission_id == mid)
        ).one()
        ev.state = EstadoDaAvaliacao.AVALIANDO
        ev.attempt += 1
        ev.requested_at = AGORA
        ev.error_code = None
        ev.finished_at = None
        sessao.commit()
    acao_and = _gravar_acao(
        banco_migrado,
        registro,
        cid="eval-and",
        kind=TipoDeAcao.PEDIR_AVALIACAO,
        payload={"mission_id": mid},
    )
    r_and = api.post(
        f"/api/tutoring/actions/{acao_and}/confirm",
        json={"operation_id": "op-eval-and"},
    )
    assert (r_and.status_code, r_and.json()["code"]) == (
        409,
        CodigoDeErro.AVALIACAO_EM_ANDAMENTO.value,
    )
    assert _acao_da_mensagem(api, acao_and)["state"] == "proposta"

    # 3) Avaliacao ja concluida -> stream recusa e confirmacao grava falha.
    with Session(bind=banco_migrado) as sessao:
        ev = sessao.scalars(
            select(MissionEvaluation).where(MissionEvaluation.mission_id == mid)
        ).one()
        ev.state = EstadoDaAvaliacao.CONCLUIDA
        ev.verdict = Veredito.ATENDE
        ev.feedback = "Bom"
        ev.finished_at = AGORA
        sessao.commit()
    n_concl, d_concl = _enviar_e_propor(
        api,
        falso,
        registro.cid("eval-stream-concl"),
        "request_reward_evaluation",
        {"mission_id": mid},
    )
    assert n_concl == "error" and d_concl["code"] == "proposta_invalida"

    r_ja = api.post(
        f"/api/tutoring/actions/{acao_and}/confirm",
        json={"operation_id": "op-eval-ja"},
    )
    assert (r_ja.status_code, r_ja.json()["code"]) == (409, AVALIACAO_JA_CONCLUIDA)
    assert (
        api.post(
            f"/api/tutoring/actions/{acao_and}/confirm",
            json={"operation_id": "op-eval-ja"},
        ).json()["code"]
        == AVALIACAO_JA_CONCLUIDA
    )


def test_finalizar_avaliacao_cobre_corrida_idempotencia_e_conflito(
    legacy_account: None,
    banco_migrado: Engine,
    registro: RegistroFase5,
) -> None:
    mid = _criar_avulsa(banco_migrado, registro, instructions="Corrida")
    with Session(bind=banco_migrado) as sessao:
        m = sessao.get_one(Mission, mid)
        m.state = MissionState.CONCLUIDA
        m.completed_at = AGORA
        m.evidence = MissionEvidence(text="Texto", link=None, submitted_at=AGORA)
        m.evaluation = MissionEvaluation(
            state=EstadoDaAvaliacao.CONCLUIDA,
            attempt=1,
            verdict=Veredito.PARCIAL,
            feedback="Ok",
            model="openai/gpt-oss-20b",
            requested_at=AGORA,
            finished_at=AGORA,
        )
        sessao.commit()

    acao_ok = _gravar_acao(
        banco_migrado,
        registro,
        cid="fin-ok",
        kind=TipoDeAcao.PEDIR_AVALIACAO,
        payload={"mission_id": mid},
    )
    acao_conflito = _gravar_acao(
        banco_migrado,
        registro,
        cid="fin-conf",
        kind=TipoDeAcao.PEDIR_AVALIACAO,
        payload={"mission_id": mid},
    )
    with Session(bind=banco_migrado) as sessao:
        res1 = finalizar_avaliacao_executada(
            sessao,
            user_id=ESTUDANTE,
            action_id=acao_ok,
            mission_id=mid,
            operation_id="op-fin-1",
            clock=lambda: AGORA,
        )
        assert isinstance(res1, AvaliacaoExecutada)
        res_dup = finalizar_avaliacao_executada(
            sessao,
            user_id=ESTUDANTE,
            action_id=acao_ok,
            mission_id=mid,
            operation_id="op-fin-1",
            clock=lambda: AGORA,
        )
        assert isinstance(res_dup, AvaliacaoExecutada)
        res_falha_dup = finalizar_avaliacao_falhou(
            sessao,
            user_id=ESTUDANTE,
            action_id=acao_ok,
            operation_id="op-fin-1",
            codigo=FalhaDaAvaliacao.PROVEDOR_INDISPONIVEL.value,
            clock=lambda: AGORA,
        )
        assert isinstance(res_falha_dup, AvaliacaoExecutada)
        sessao.commit()

    with Session(bind=banco_migrado) as sessao:
        with pytest.raises(OperacaoReutilizadaError):
            finalizar_avaliacao_executada(
                sessao,
                user_id=ESTUDANTE,
                action_id=acao_conflito,
                mission_id=mid,
                operation_id="op-fin-1",
                clock=lambda: AGORA,
            )
        sessao.rollback()
        with pytest.raises(OperacaoReutilizadaError):
            finalizar_avaliacao_falhou(
                sessao,
                user_id=ESTUDANTE,
                action_id=acao_conflito,
                operation_id="op-fin-1",
                codigo=FalhaDaAvaliacao.TEMPO_ESGOTADO.value,
                clock=lambda: AGORA,
            )
        sessao.rollback()
        res_falha = finalizar_avaliacao_falhou(
            sessao,
            user_id=ESTUDANTE,
            action_id=acao_conflito,
            operation_id="op-fin-2",
            codigo=FalhaDaAvaliacao.TEMPO_ESGOTADO.value,
            clock=lambda: AGORA,
        )
        assert isinstance(res_falha, AvaliacaoFalhou)
        sessao.commit()

    # Cobertura de rota quando falha ja gravada retorna AvaliacaoExecutada (corrida)
    # e quando falha retorna AvaliacaoDaTutoriaFalhouError no endpoint.
    with Session(bind=banco_migrado) as sessao, pytest.raises(TransicaoIlegalError):
        finalizar_avaliacao_falhou(
            sessao,
            user_id=ESTUDANTE,
            action_id=acao_conflito,
            operation_id="op-fin-3",
            codigo=FalhaDaAvaliacao.TEMPO_ESGOTADO.value,
            clock=lambda: AGORA,
        )
    _ = (AvaliacaoDaTutoriaFalhouError, MissionOperation)


def test_registrar_evidencia_em_missao_concluida_recusa_operation_id_reutilizado(
    banco_migrado: Engine, registro: RegistroFase5
) -> None:
    from kairyaquest.modules.missions.service import (
        concluir_missao,
        registrar_evidencia,
    )

    with Session(bind=banco_migrado) as sessao:
        missao = criar_missao(
            sessao,
            user_id=ESTUDANTE,
            instructions="Missao concluida sem evidencia",
            completion_criterion="Resumo",
            difficulty=1,
            estimated_minutes=15,
            deadline=AGORA + timedelta(days=2),
        )
        registro.missoes.append(missao.id)
        concluir_missao(
            sessao,
            ESTUDANTE,
            missao.id,
            "op-ev-concluir-1",
            clock=lambda: AGORA,
        )
        sessao.commit()
        mid = missao.id

    with (
        Session(bind=banco_migrado) as sessao,
        pytest.raises(OperacaoReutilizadaError),
    ):
        registrar_evidencia(
            sessao,
            ESTUDANTE,
            mid,
            "op-ev-concluir-1",
            texto="Evidencia tardia com chave gasta",
            clock=lambda: AGORA,
        )


def test_finalizar_avaliacao_executada_promove_acao_apos_corrida_toctou(
    banco_migrado: Engine, registro: RegistroFase5
) -> None:
    """Se um confirm concorrente marcou `falhou (avaliacao_ja_concluida)` entre o
    commit da avaliacao e a finalizacao, a requisicao vencedora promove a acao."""
    from kairyaquest.modules.missions.domain import EstadoDaAvaliacao, Veredito
    from kairyaquest.modules.missions.models import MissionEvaluation, MissionEvidence
    from kairyaquest.modules.tutoring.domain import AVALIACAO_JA_CONCLUIDA
    from kairyaquest.modules.tutoring.service import AvaliacaoExecutada

    with Session(bind=banco_migrado) as sessao:
        missao = criar_missao(
            sessao,
            user_id=ESTUDANTE,
            instructions="Missao corrida TOCTOU",
            completion_criterion="Resumo",
            difficulty=1,
            estimated_minutes=15,
            deadline=AGORA + timedelta(days=2),
        )
        missao.evidence = MissionEvidence(
            text="Evidencia", link=None, submitted_at=AGORA
        )
        missao.evaluation = MissionEvaluation(
            state=EstadoDaAvaliacao.CONCLUIDA,
            attempt=1,
            verdict=Veredito.ATENDE,
            feedback="Otimo.",
            model="openai/gpt-oss-20b",
            requested_at=AGORA,
            finished_at=AGORA,
        )
        sessao.flush()
        registro.missoes.append(missao.id)
        mid = missao.id
        pergunta = TutorMessage(
            user_id=ESTUDANTE,
            role=Papel.USUARIO,
            content="Avalie",
            status=StatusDaMensagem.COMPLETA,
            client_message_id=registro.cid("toctou-eval"),
            created_at=AGORA,
        )
        sessao.add(pergunta)
        sessao.flush()
        resposta = TutorMessage(
            user_id=ESTUDANTE,
            role=Papel.TUTORA,
            content="Posso avaliar.",
            status=StatusDaMensagem.COMPLETA,
            reply_to_id=pergunta.id,
            created_at=AGORA,
        )
        sessao.add(resposta)
        sessao.flush()
        acao = TutorAction(
            user_id=ESTUDANTE,
            message_id=resposta.id,
            kind=TipoDeAcao.PEDIR_AVALIACAO,
            payload={"mission_id": mid},
            state=EstadoDaAcao.FALHOU,
            operation_id="op-corrida-concorrente",
            error_code=AVALIACAO_JA_CONCLUIDA,
            created_at=AGORA,
            decided_at=AGORA,
        )
        sessao.add(acao)
        sessao.commit()
        aid = acao.id

    with Session(bind=banco_migrado) as sessao:
        resultado = finalizar_avaliacao_executada(
            sessao,
            user_id=ESTUDANTE,
            action_id=aid,
            mission_id=mid,
            operation_id="op-corrida-vencedora",
            clock=lambda: AGORA,
        )
        sessao.commit()
        assert isinstance(resultado, AvaliacaoExecutada)
        assert resultado.acao.state is EstadoDaAcao.EXECUTADA
        assert resultado.acao.error_code is None
        assert resultado.acao.mission_id == mid
