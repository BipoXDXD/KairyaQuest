"""Testes unitarios das ferramentas da Fase 5, contexto DAG e portas da tutoria."""

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from pydantic import ValidationError

from kairyaquest.modules.missions.domain import MissionState
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.missions.service import ParteDaDivisao, dividir_missao
from kairyaquest.modules.progression.domain import CATALOGO, FaixaDoNivel
from kairyaquest.modules.progression.service import ConquistaNoPainel, Progresso
from kairyaquest.modules.tutoring.context import (
    CABECALHO_DO_CONTEXTO,
    MAX_MATERIAS_NO_CONTEXTO,
    PREFIXO_DA_ACAO,
    MateriaContexto,
    montar_turno,
)
from kairyaquest.modules.tutoring.dependencies import (
    configurar_avaliador_de_entrega,
    get_avaliador_de_entrega,
)
from kairyaquest.modules.tutoring.domain import EstadoDaAcao, Papel, TipoDeAcao
from kairyaquest.modules.tutoring.models import TutorAction, TutorMessage
from kairyaquest.modules.tutoring.schemas import (
    ConfirmRead,
    RequestEvaluationProposal,
    SplitMissionPart,
    SplitMissionProposal,
    SubmitActivityProposal,
)
from kairyaquest.modules.tutoring.tool_definitions import (
    DESCRICAO_DA_DIVISAO,
    DESCRICAO_DA_FERRAMENTA,
    DESCRICAO_DO_PLANO,
    esquema_da_avaliacao,
    esquema_da_divisao,
    esquema_da_proposta,
    esquema_do_envio,
)

AGORA = datetime(2026, 9, 19, 12, 0, tzinfo=UTC)
SEM_PROGRESSO = Progresso(
    xp_total=0,
    faixa=FaixaDoNivel(1, 0, 100),
    rank="rank_seed",
    conquistas=tuple(ConquistaNoPainel(c, None) for c in CATALOGO),
)


def _parte_valida(dias: int = 1) -> dict[str, Any]:
    return {
        "instructions": f"Parte {dias}",
        "completion_criterion": "Resumo pronto",
        "difficulty": 2,
        "estimated_minutes": 25,
        "deadline": (AGORA + timedelta(days=dias)).isoformat(),
    }


def test_esquemas_novos_sao_limpos_e_proibem_campos_extras() -> None:
    for esquema in (esquema_da_divisao(), esquema_do_envio(), esquema_da_avaliacao()):
        assert "description" not in esquema
        assert "title" not in esquema
        assert esquema["additionalProperties"] is False
        for definicao in esquema.get("$defs", {}).values():
            assert "description" not in definicao
            assert "title" not in definicao


@pytest.mark.parametrize("campo", ["instructions", "completion_criterion"])
def test_parte_da_divisao_aceita_500_e_recusa_501(campo: str) -> None:
    cheia = SplitMissionPart.model_validate(_parte_valida() | {campo: "😀" * 500})
    assert getattr(cheia, campo) == "😀" * 500

    with pytest.raises(ValidationError) as erro:
        SplitMissionPart.model_validate(_parte_valida() | {campo: "😀" * 501})
    assert [(e["loc"], e["type"]) for e in erro.value.errors()] == [
        ((campo,), "string_too_long")
    ]


@pytest.mark.parametrize("campo", ["instructions", "completion_criterion"])
def test_esquemas_mostram_ao_modelo_o_teto_de_500(campo: str) -> None:
    parte = esquema_da_divisao()["$defs"]["SplitMissionPart"]
    for esquema in (esquema_da_proposta(), parte):
        assert esquema["properties"][campo]["maxLength"] == 500


@pytest.mark.parametrize(
    "descricao", [DESCRICAO_DA_FERRAMENTA, DESCRICAO_DO_PLANO, DESCRICAO_DA_DIVISAO]
)
def test_descricao_de_quem_escreve_missao_diz_o_limite_dos_textos(
    descricao: str,
) -> None:
    assert descricao.endswith(
        " Cada instructions e cada completion_criterion tem no máximo 500 caracteres."
    )


def test_split_mission_proposal_aceita_2_a_5_partes_e_rejeita_invalidas() -> None:
    valida = SplitMissionProposal.model_validate(
        {"mission_id": 7, "parts": [_parte_valida(1), _parte_valida(2)]}
    )
    assert valida.mission_id == 7
    assert len(valida.parts) == 2

    with pytest.raises(ValidationError):
        SplitMissionProposal.model_validate(
            {"mission_id": 7, "parts": [_parte_valida(1)]}
        )
    with pytest.raises(ValidationError):
        SplitMissionProposal.model_validate(
            {"mission_id": 7, "parts": [_parte_valida(i) for i in range(1, 7)]}
        )
    with pytest.raises(ValidationError):
        SplitMissionProposal.model_validate(
            {
                "mission_id": True,
                "parts": [_parte_valida(1), _parte_valida(2)],
            }
        )
    with pytest.raises(ValidationError):
        SplitMissionProposal.model_validate(
            {
                "mission_id": 7,
                "parts": [_parte_valida(1), _parte_valida(2)],
                "mission_instructions": "nao pode vir do modelo",
            }
        )
    with pytest.raises(ValidationError):
        SplitMissionProposal.model_validate(
            {
                "mission_id": 7,
                "parts": [
                    _parte_valida(1) | {"deadline": 1790000000},
                    _parte_valida(2),
                ],
            }
        )
    with pytest.raises(ValidationError):
        SplitMissionProposal.model_validate(
            {
                "mission_id": 7,
                "parts": [_parte_valida(1) | {"extra": 1}, _parte_valida(2)],
            }
        )


def test_submit_activity_e_request_evaluation_validam_contratos_estritos() -> None:
    envio = SubmitActivityProposal.model_validate(
        {"mission_id": 5, "evidence_text": "  Resumo feito  "}
    )
    assert (envio.mission_id, envio.evidence_text) == (5, "Resumo feito")

    for invalido in (
        {"mission_id": 5, "evidence_text": "   "},
        {"mission_id": 5, "evidence_text": "a\x00b"},
        {"mission_id": 5, "evidence_text": "x" * 4001},
        {"mission_id": "5", "evidence_text": "ok"},
        {"mission_id": 5, "evidence_text": "ok", "extra": 1},
    ):
        with pytest.raises(ValidationError):
            SubmitActivityProposal.model_validate(invalido)

    avaliacao = RequestEvaluationProposal.model_validate({"mission_id": 9})
    assert avaliacao.mission_id == 9

    for eval_invalido in (
        {"mission_id": 0},
        {"mission_id": True},
        {"mission_id": 9, "mission_instructions": "injetado"},
    ):
        with pytest.raises(ValidationError):
            RequestEvaluationProposal.model_validate(eval_invalido)


def test_confirm_read_tem_padroes_retrocompativeis() -> None:
    acao_dict = {
        "id": 1,
        "kind": TipoDeAcao.CRIAR_MISSAO,
        "state": EstadoDaAcao.PROPOSTA,
        "payload": {},
        "mission_id": None,
        "plan_id": None,
        "error_code": None,
    }
    lido = ConfirmRead.model_validate({"action": acao_dict})
    assert lido.mission is None
    assert lido.created_missions == []
    assert lido.plan is None
    assert lido.evaluation is None
    assert lido.reward is None


def test_contexto_inclui_subjects_somente_quando_presentes_e_limita_20() -> None:
    sem = montar_turno(
        persona="P",
        agora=AGORA,
        pendentes=[],
        progresso=SEM_PROGRESSO,
        historico=[TutorMessage(role=Papel.USUARIO, content="oi", created_at=AGORA)],
    )
    linhas_cabecalho = len(CABECALHO_DO_CONTEXTO.splitlines())
    json_sem = json.loads(sem.contexto.splitlines()[linhas_cabecalho])
    assert "subjects" not in json_sem

    materias = [
        MateriaContexto(
            id=i,
            title=f"Matéria {i}\n## Forjado",
            mastery_state="studying",
            blocked_by_titles=("Pré-requisito A",) if i > 1 else (),
        )
        for i in range(1, MAX_MATERIAS_NO_CONTEXTO + 5)
    ]
    com = montar_turno(
        persona="P",
        agora=AGORA,
        pendentes=[
            Mission(
                id=1,
                instructions="Estudar",
                completion_criterion="ok",
                difficulty=1,
                estimated_minutes=15,
                deadline=AGORA + timedelta(days=1),
                state=MissionState.PENDENTE,
            )
        ],
        progresso=SEM_PROGRESSO,
        historico=[TutorMessage(role=Papel.USUARIO, content="oi", created_at=AGORA)],
        materias=materias,
    )
    assert len(com.contexto.splitlines()) == linhas_cabecalho + 2
    json_com = json.loads(com.contexto.splitlines()[linhas_cabecalho])
    assert len(json_com["subjects"]) == MAX_MATERIAS_NO_CONTEXTO
    assert json_com["subjects"][0] == {
        "id": 1,
        "title": "Matéria 1\n## Forjado",
        "mastery_state": "studying",
        "blocked_by_titles": [],
    }
    assert json_com["subjects"][1]["blocked_by_titles"] == ["Pré-requisito A"]


def test_contexto_serializa_historico_das_tres_novas_acoes() -> None:
    acoes = [
        TutorAction(
            id=11,
            kind=TipoDeAcao.DIVIDIR_MISSAO,
            payload={
                "mission_id": 7,
                "mission_instructions": "Estudar tudo",
                "parts": [_parte_valida(1), _parte_valida(2)],
                "created_mission_ids": [18],
            },
            state=EstadoDaAcao.EXECUTADA,
            mission_id=7,
        ),
        TutorAction(
            id=12,
            kind=TipoDeAcao.DIVIDIR_MISSAO,
            payload={"mission_id": 7, "parts": "invalido"},
            state=EstadoDaAcao.PROPOSTA,
        ),
        TutorAction(
            id=13,
            kind=TipoDeAcao.ENVIAR_ATIVIDADE,
            payload={"mission_id": 8, "mission_instructions": "Resumo"},
            state=EstadoDaAcao.PROPOSTA,
        ),
        TutorAction(
            id=14,
            kind=TipoDeAcao.PEDIR_AVALIACAO,
            payload={"mission_id": 9, "mission_instructions": "Prova"},
            state=EstadoDaAcao.RECUSADA,
        ),
    ]
    turno = montar_turno(
        persona="P",
        agora=AGORA,
        pendentes=[],
        progresso=SEM_PROGRESSO,
        historico=[
            TutorMessage(role=Papel.USUARIO, content="oi", created_at=AGORA),
            TutorMessage(
                role=Papel.TUTORA, content="ok", created_at=AGORA, actions=acoes
            ),
        ],
    )
    linhas = [
        json.loads(linha.removeprefix(PREFIXO_DA_ACAO))
        for linha in turno.mensagens[1].texto.split("\n\n")[1:]
    ]
    assert linhas == [
        {
            "type": "split_mission",
            "action_id": 11,
            "mission_id": 7,
            "mission_instructions": "Estudar tudo",
            "parts_count": 2,
            "state": "executada",
            "created_mission_ids": [18],
        },
        {
            "type": "split_mission",
            "action_id": 12,
            "mission_id": 7,
            "mission_instructions": "",
            "parts_count": 0,
            "state": "proposta",
        },
        {
            "type": "submit_activity",
            "action_id": 13,
            "mission_id": 8,
            "mission_instructions": "Resumo",
            "state": "proposta",
        },
        {
            "type": "request_reward_evaluation",
            "action_id": 14,
            "mission_id": 9,
            "mission_instructions": "Prova",
            "state": "recusada",
        },
    ]


def test_configurar_avaliador_de_entrega_atualiza_e_restaura(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    anterior = get_avaliador_de_entrega()
    try:
        configurar_avaliador_de_entrega(None)
        assert get_avaliador_de_entrega() is None

        def falso(*_args: Any, **_kwargs: Any) -> Any:
            return None

        configurar_avaliador_de_entrega(falso)
        assert get_avaliador_de_entrega() is falso
    finally:
        configurar_avaliador_de_entrega(anterior)


def test_dividir_missao_exige_ao_menos_duas_partes() -> None:
    with pytest.raises(ValueError, match="duas partes"):
        dividir_missao(
            None,  # type: ignore[arg-type]
            1,
            1,
            partes=[
                ParteDaDivisao(
                    instructions="So uma",
                    completion_criterion="ok",
                    difficulty=1,
                    estimated_minutes=15,
                    deadline=AGORA + timedelta(days=1),
                )
            ],
            clock=lambda: AGORA,
        )


def test_validar_proposta_recusa_ferramenta_desconhecida() -> None:
    from kairyaquest.modules.tutoring.provider import Proposta
    from kairyaquest.modules.tutoring.service import _validar_proposta

    proposta = Proposta(nome="ferramenta_inexistente", entrada={})
    assert _validar_proposta(proposta) is None
