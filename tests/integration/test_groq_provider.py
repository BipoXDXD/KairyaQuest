"""O adaptador `ProvedorGroq` de producao, inteiro, contra `ServidorGroqFalso`."""

import logging
import time
from typing import Any

import pytest

from integration.provedor_falso import (
    APOS_O_PRIMEIRO_PEDACO,
    ChamadaDeFerramenta,
    MotivoDeParada,
    Roteiro,
    ServidorGroqFalso,
    Texto,
)
from kairyaquest.modules.tutoring.groq_provider import (
    MODELO_GROQ,
    TENTATIVAS,
    ProvedorGroq,
)
from kairyaquest.modules.tutoring.provider import (
    Delta,
    EventoDoProvedor,
    Ferramenta,
    Fim,
    MensagemDoTurno,
    Parada,
    Proposta,
    ProvedorIndisponivelError,
    TempoEsgotadoError,
    Turno,
)

TURNO = Turno(
    sistema="SISTEMA",
    contexto="CONTEXTO",
    mensagens=(MensagemDoTurno("user", "oi"),),
)
ENTRADA: dict[str, Any] = {"instructions": "Ler", "difficulty": 2}
ENTRADA_DO_REAGENDAMENTO: dict[str, Any] = {
    "mission_id": 12,
    "new_deadline": "2026-10-05T18:00:00-03:00",
    "reason": "falta_de_tempo",
}
FERRAMENTA = Ferramenta(
    nome="record_evaluation",
    descricao="Registra o veredito.",
    esquema={
        "type": "object",
        "properties": {"verdict": {"type": "string"}},
        "required": ["verdict"],
        "additionalProperties": False,
    },
)
TIMEOUT_DA_DEMORA = 0.3
TIMEOUT_FOLGADO = 30.0


def _provedor(
    falso: ServidorGroqFalso,
    chave: str = "gsk-teste",
    *,
    timeout: float = TIMEOUT_FOLGADO,
) -> ProvedorGroq:
    return ProvedorGroq(
        chave=chave,
        max_tokens=256,
        timeout_segundos=timeout,
        endpoint=falso.endpoint,
    )


def _todos(falso: ServidorGroqFalso) -> list[EventoDoProvedor]:
    return list(_provedor(falso).responder(TURNO))


def test_texto_em_pedacos_e_fim(falso: ServidorGroqFalso) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("Bora, ", "estudar!")),))
    assert _todos(falso) == [Delta("Bora, "), Delta("estudar!"), Fim()]


def test_a_ferramenta_vira_proposta_antes_do_fim(falso: ServidorGroqFalso) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("Toma:",)), ChamadaDeFerramenta(ENTRADA)))
    assert _todos(falso) == [
        Delta("Toma:"),
        Proposta("create_mission", ENTRADA),
        Fim(),
    ]


@pytest.mark.parametrize(
    ("stop_reason", "parada"),
    [
        ("stop", Parada.TERMINOU),
        ("length", Parada.CORTADA),
        ("content_filter", Parada.RECUSADA),
    ],
)
def test_o_fim_diz_por_que_a_resposta_parou(
    falso: ServidorGroqFalso, stop_reason: MotivoDeParada, parada: Parada
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("Bora",)),), stop_reason=stop_reason)
    assert _todos(falso) == [Delta("Bora"), Fim(parada)]


def test_tool_calls_termina_como_terminou(falso: ServidorGroqFalso) -> None:
    falso.roteiro = Roteiro(
        blocos=(Texto(("Bora",)), ChamadaDeFerramenta(ENTRADA)),
        stop_reason="tool_calls",
    )
    assert _todos(falso) == [
        Delta("Bora"),
        Proposta("create_mission", ENTRADA),
        Fim(Parada.TERMINOU),
    ]


def test_refusal_no_delta_para_como_recusada(falso: ServidorGroqFalso) -> None:
    falso.roteiro = Roteiro(
        blocos=(Texto(("parcial",)),),
        refusal=True,
        stop_reason="stop",
    )
    assert _todos(falso) == [Delta("parcial"), Fim(Parada.RECUSADA)]


def test_a_requisicao_leva_o_que_a_spec_manda(falso: ServidorGroqFalso) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("ok",)),))
    _todos(falso)
    corpo = falso.recebidas[0].corpo
    assert corpo["model"] == MODELO_GROQ
    assert corpo["max_completion_tokens"] == 256
    assert corpo["reasoning_effort"] == "low"
    assert corpo["stream"] is True
    assert corpo["parallel_tool_calls"] is False
    assert corpo["tool_choice"] == "auto"
    assert corpo["messages"] == [
        {"role": "system", "content": "SISTEMA"},
        {
            "role": "assistant",
            "tool_calls": [
                {
                    "id": "study_context",
                    "type": "function",
                    "function": {"name": "study_context", "arguments": "{}"},
                }
            ],
        },
        {
            "role": "tool",
            "tool_call_id": "study_context",
            "name": "study_context",
            "content": "CONTEXTO",
        },
        {"role": "user", "content": "oi"},
    ]
    criar, reagendar, propor, dividir, enviar, avaliar = corpo["tools"]
    assert [
        criar["function"]["name"],
        reagendar["function"]["name"],
        propor["function"]["name"],
        dividir["function"]["name"],
        enviar["function"]["name"],
        avaliar["function"]["name"],
    ] == [
        "create_mission",
        "reschedule_mission",
        "propose_plan",
        "split_mission",
        "submit_activity",
        "request_reward_evaluation",
    ]
    esquema = criar["function"]["parameters"]
    assert "description" not in esquema
    assert "title" not in esquema
    assert set(esquema["required"]) == {
        "instructions",
        "completion_criterion",
        "difficulty",
        "estimated_minutes",
        "deadline",
    }


def test_a_chave_e_a_passada_explicitamente(falso: ServidorGroqFalso) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("ok",)),))
    list(_provedor(falso, chave="gsk-explicita").responder(TURNO))
    assert falso.recebidas[0].cabecalho_autorizacao == "Bearer gsk-explicita"


def test_stream_cortado_sem_done_vira_provedor_indisponivel(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(
        blocos=(Texto(("meio", "resto")),),
        cortar_apos_eventos=APOS_O_PRIMEIRO_PEDACO,
    )
    eventos: list[EventoDoProvedor] = []
    with pytest.raises(ProvedorIndisponivelError):
        for evento in _provedor(falso).responder(TURNO):
            eventos.append(evento)
    assert eventos == [Delta("meio")]


def test_erro_sse_apos_delta_vira_indisponivel(falso: ServidorGroqFalso) -> None:
    falso.roteiro = Roteiro(
        blocos=(Texto(("meio", "resto")),),
        sobrecarregar_apos_primeiro_texto=True,
    )
    eventos: list[EventoDoProvedor] = []
    with pytest.raises(ProvedorIndisponivelError):
        for evento in _provedor(falso).responder(TURNO):
            eventos.append(evento)
    assert eventos == [Delta("meio")]
    assert len(falso.recebidas) == 1


def test_demora_no_meio_vira_tempo_esgotado(falso: ServidorGroqFalso) -> None:
    falso.roteiro = Roteiro(
        blocos=(Texto(("meio", "resto")),),
        atrasar_evento=(APOS_O_PRIMEIRO_PEDACO, TIMEOUT_DA_DEMORA * 4),
    )
    eventos: list[EventoDoProvedor] = []
    with pytest.raises(TempoEsgotadoError):
        for evento in _provedor(falso, timeout=TIMEOUT_DA_DEMORA).responder(TURNO):
            eventos.append(evento)
    assert eventos == [Delta("meio")]


def test_demora_antes_de_responder_vira_tempo_esgotado_numa_chamada_so(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(atrasar_cabecalhos=TIMEOUT_DA_DEMORA * 4)
    with pytest.raises(TempoEsgotadoError):
        list(_provedor(falso, timeout=TIMEOUT_DA_DEMORA).responder(TURNO))
    assert len(falso.recebidas) == 1 + TENTATIVAS


def test_erro_do_servidor_vira_indisponivel_numa_chamada_so(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(status_http=500)
    with pytest.raises(ProvedorIndisponivelError):
        _todos(falso)
    assert len(falso.recebidas) == 1 + TENTATIVAS


def test_limite_de_taxa_com_retry_after_nao_repete_e_nao_vaza_chave(
    falso: ServidorGroqFalso, caplog: pytest.LogCaptureFixture
) -> None:
    chave_secreta = "gsk-canario-super-secreto-429"
    falso.roteiro = Roteiro(status_http=429, retry_after=1.5)
    caplog.set_level(
        logging.WARNING, logger="kairyaquest.modules.tutoring.groq_provider"
    )
    inicio = time.monotonic()
    with pytest.raises(ProvedorIndisponivelError):
        list(_provedor(falso, chave=chave_secreta).responder(TURNO))
    assert len(falso.recebidas) == 1
    assert time.monotonic() - inicio < 1.0
    assert "status=429 tipo=HTTPStatusError retry-after=1.5" in caplog.text
    assert chave_secreta not in caplog.text
    assert "Authorization" not in caplog.text


def test_chave_recusada_vira_indisponivel_sem_nova_tentativa(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(status_http=401)
    with pytest.raises(ProvedorIndisponivelError):
        _todos(falso)
    assert len(falso.recebidas) == 1


def test_provedor_fora_do_ar_vira_indisponivel() -> None:
    provedor = ProvedorGroq(
        chave="gsk-teste",
        max_tokens=8,
        timeout_segundos=TIMEOUT_FOLGADO,
        endpoint="http://127.0.0.1:9/openai/v1/chat/completions",
    )
    with pytest.raises(ProvedorIndisponivelError):
        list(provedor.responder(TURNO))


def test_o_reagendamento_vira_proposta_com_o_nome(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(
        blocos=(
            Texto(("Vamos mover:",)),
            ChamadaDeFerramenta(ENTRADA_DO_REAGENDAMENTO, nome="reschedule_mission"),
        )
    )
    assert _todos(falso) == [
        Delta("Vamos mover:"),
        Proposta("reschedule_mission", ENTRADA_DO_REAGENDAMENTO),
        Fim(),
    ]


def test_o_esquema_do_reagendamento_vai_sem_a_docstring(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(blocos=(Texto(("ok",)),))
    _todos(falso)
    _, reagendar, *_ = falso.recebidas[0].corpo["tools"]
    esquema = reagendar["function"]["parameters"]
    assert "description" not in esquema and "title" not in esquema
    assert set(esquema["required"]) == {"mission_id", "new_deadline", "reason"}
    assert esquema["additionalProperties"] is False
    assert "strict" not in reagendar["function"]


def test_avaliar_contra_falso_com_demora_estoura_no_prazo(
    falso: ServidorGroqFalso,
) -> None:
    falso.roteiro = Roteiro(atrasar_cabecalhos=TIMEOUT_DA_DEMORA * 4)
    with pytest.raises(TempoEsgotadoError):
        _provedor(falso, timeout=TIMEOUT_DA_DEMORA).avaliar(TURNO, FERRAMENTA)
