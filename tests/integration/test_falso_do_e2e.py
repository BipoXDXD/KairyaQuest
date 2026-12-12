"""O servidor falso do E2E: o controle HTTP e o processo."""

import http.client
import json
import queue
import re
import socket
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from integration import provedor_falso
from integration.falso_do_e2e import (
    LINHA_DE_PRONTO,
    TratadorComControle,
    roteiro_do_json,
)
from integration.provedor_falso import (
    APOS_O_PRIMEIRO_PEDACO,
    MODELO_DO_FALSO,
    ChamadaDeFerramenta,
    MotivoDeParada,
    Roteiro,
    ServidorGroqFalso,
    Texto,
)
from kairyaquest.modules.tutoring.groq_provider import ProvedorGroq
from kairyaquest.modules.tutoring.provider import (
    Delta,
    MensagemDoTurno,
    Proposta,
    ProvedorIndisponivelError,
    Turno,
)

RAIZ = Path(__file__).resolve().parents[2]
TURNO = Turno(
    sistema="Sistema",
    mensagens=(MensagemDoTurno("user", "oi"),),
)


@pytest.fixture
def controlado() -> Iterator[ServidorGroqFalso]:
    with ServidorGroqFalso(tratador=TratadorComControle) as falso:
        yield falso


def _provedor(falso: ServidorGroqFalso) -> ProvedorGroq:
    return ProvedorGroq(
        chave="e2e-chave-ficticia",
        max_tokens=10,
        timeout_segundos=5.0,
        endpoint=falso.endpoint,
    )


def test_roteiro_do_json_monta_texto_ferramenta_e_opcoes() -> None:
    roteiro = roteiro_do_json(
        {
            "blocks": [{"text": ["a", "b"]}, {"tool_input": {"difficulty": 2}}],
            "cut_after_events": 3,
            "hold_after_events": 2,
            "http_status": 200,
        }
    )
    assert roteiro == Roteiro(
        blocos=(Texto(("a", "b")), ChamadaDeFerramenta({"difficulty": 2})),
        cortar_apos_eventos=3,
        segurar_apos_eventos=2,
        status_http=200,
    )


@pytest.mark.parametrize(
    "stop_reason", ["stop", "tool_calls", "length", "content_filter"]
)
def test_stop_reason_escolhe_a_parada(stop_reason: MotivoDeParada) -> None:
    roteiro = roteiro_do_json({"blocks": [], "stop_reason": stop_reason})
    assert roteiro == Roteiro(stop_reason=stop_reason)


@pytest.mark.parametrize("recusar", [True, False])
def test_refusal_escolhe_a_recusa(recusar: bool) -> None:
    roteiro = roteiro_do_json({"blocks": [], "refusal": recusar})
    assert roteiro == Roteiro(refusal=recusar)


def test_usage_chega_ao_roteiro() -> None:
    uso = {"prompt_tokens": 10, "completion_tokens": 5}
    assert roteiro_do_json({"blocks": [], "usage": uso}) == Roteiro(usage=uso)


def test_tool_name_escolhe_a_ferramenta_e_o_padrao_e_create_mission() -> None:
    roteiro = roteiro_do_json(
        {
            "blocks": [
                {"tool_input": {"verdict": "atende"}, "tool_name": "record_evaluation"},
                {"tool_input": {"difficulty": 2}},
            ]
        }
    )
    assert roteiro.blocos == (
        ChamadaDeFerramenta({"verdict": "atende"}, nome="record_evaluation"),
        ChamadaDeFerramenta({"difficulty": 2}, nome="create_mission"),
    )


@pytest.mark.parametrize(
    ("dados", "roteiro"),
    [
        (
            {"http_status": 100, "cut_after_events": 0, "hold_after_events": 1000},
            Roteiro(status_http=100, cortar_apos_eventos=0, segurar_apos_eventos=1000),
        ),
        (
            {"http_status": 599, "cut_after_events": 1000, "hold_after_events": 0},
            Roteiro(status_http=599, cortar_apos_eventos=1000, segurar_apos_eventos=0),
        ),
    ],
)
def test_as_bordas_da_faixa_sao_aceitas(dados: object, roteiro: Roteiro) -> None:
    assert roteiro_do_json(dados) == roteiro


@pytest.mark.parametrize("sobrecarregar", [True, False])
def test_roteiro_do_json_seleciona_erro_sse(sobrecarregar: bool) -> None:
    roteiro = roteiro_do_json({"overload_after_first_text": sobrecarregar})
    assert roteiro.sobrecarregar_apos_primeiro_texto is sobrecarregar


@pytest.mark.parametrize(
    ("dados", "motivo"),
    [
        ([], "o roteiro precisa ser um objeto"),
        ({"blocks": "x"}, "blocks precisa ser uma lista"),
        ({"blocks": [{"imagem": 1}]}, "bloco desconhecido"),
        ({"blocks": [{"text": "nao e lista"}]}, "text precisa ser uma lista de textos"),
        ({"blocks": [{"text": [1]}]}, "text precisa ser uma lista de textos"),
        ({"blocks": [{"tool_input": []}]}, "tool_input precisa ser um objeto"),
        (
            {"blocks": [{"tool_input": {}, "tool_name": 3}]},
            "tool_name precisa ser um texto nao vazio",
        ),
        (
            {"blocks": [{"tool_input": {}, "tool_name": ""}]},
            "tool_name precisa ser um texto nao vazio",
        ),
        (
            {"blocks": [], "cut_after_events": "3"},
            "cut_after_events precisa ser inteiro",
        ),
        (
            {"blocks": [], "hold_after_events": True},
            "hold_after_events precisa ser inteiro",
        ),
        (
            {"overload_after_first_text": 1},
            "overload_after_first_text precisa ser booleano",
        ),
        ({"refusal": "sim"}, "refusal precisa ser booleano"),
        ({"usage": 3}, "usage precisa ser um objeto"),
        ({"retry_after": 5}, "retry_after exige um http_status de erro"),
        (
            {"http_status": 302, "retry_after": 5},
            "retry_after exige um http_status de erro",
        ),
        ({"blocks": [], "fantasia": 1}, "chave desconhecida: fantasia"),
        ({"blocks": [], "fallback": {}}, "chave desconhecida: fallback"),
        (
            {"blocks": [], "stop_reason": "fim_do_mundo"},
            "stop_reason precisa ser um de",
        ),
        ({"blocks": [], "stop_reason": 1}, "stop_reason precisa ser um de"),
        (
            {"blocks": [], "cut_after_events": -1},
            "cut_after_events precisa ser inteiro entre 0 e",
        ),
        (
            {"blocks": [], "hold_after_events": -1},
            "hold_after_events precisa ser inteiro entre 0 e",
        ),
        (
            {"blocks": [], "hold_after_events": 1001},
            "hold_after_events precisa ser inteiro entre 0 e 1000",
        ),
        (
            {"blocks": [], "http_status": 99},
            "http_status precisa ser inteiro entre 100 e 599",
        ),
        (
            {"blocks": [], "http_status": 600},
            "http_status precisa ser inteiro entre 100 e 599",
        ),
    ],
)
def test_roteiro_invalido_e_recusado_com_o_motivo(dados: object, motivo: str) -> None:
    with pytest.raises(ValueError, match=motivo):
        roteiro_do_json(dados)


@pytest.mark.parametrize("valor", [None, True, "3", -1, float("nan"), float("inf")])
def test_retry_after_recusa_valor_invalido(valor: object) -> None:
    with pytest.raises(ValueError, match="retry_after precisa ser um numero finito"):
        roteiro_do_json({"http_status": 429, "retry_after": valor})


@pytest.fixture
def controlado_com_erro_sse(
    controlado: ServidorGroqFalso,
) -> ServidorGroqFalso:
    resposta = httpx.put(
        f"{controlado.url}/_control/script",
        json={
            "blocks": [{"text": ["parcial", "não deve chegar"]}],
            "overload_after_first_text": True,
        },
    )
    assert resposta.status_code == 204
    return controlado


def test_erro_sse_depois_do_primeiro_texto_chega_ao_provedor(
    controlado_com_erro_sse: ServidorGroqFalso,
) -> None:
    gen = _provedor(controlado_com_erro_sse).responder(TURNO)
    assert next(gen) == Delta("parcial")
    with pytest.raises(ProvedorIndisponivelError):
        next(gen)
    assert len(controlado_com_erro_sse.recebidas) == 1


def test_erro_sse_e_o_ultimo_quadro_no_fio(
    controlado_com_erro_sse: ServidorGroqFalso,
) -> None:
    resposta = httpx.post(
        controlado_com_erro_sse.endpoint,
        json={"messages": [{"role": "user", "content": "oi"}]},
    )

    assert resposta.status_code == 200
    assert resposta.headers["content-type"] == "text/event-stream"
    quadros = [
        json.loads(linha.removeprefix("data: "))
        for linha in resposta.text.splitlines()
        if linha.startswith("data: ") and linha != "data: [DONE]"
    ]
    assert "data: [DONE]" not in resposta.text
    assert quadros[-1] == {
        "model": MODELO_DO_FALSO,
        "choices": [],
        "x_groq": {"error": "overloaded_error"},
    }


@pytest.mark.parametrize(
    ("status", "tipo", "retry_after", "cabecalho"),
    [
        (429, "rate_limit_error", 0, "0"),
        (429, "rate_limit_error", 1.5, "1.5"),
        (529, "overloaded_error", None, None),
        (500, "api_error", None, None),
    ],
)
def test_erro_http_roteirizado_preserva_tipo_e_retry_after(
    controlado: ServidorGroqFalso,
    status: int,
    tipo: str,
    retry_after: float | None,
    cabecalho: str | None,
) -> None:
    roteiro: dict[str, object] = {"http_status": status}
    if retry_after is not None:
        roteiro["retry_after"] = retry_after
    controle = httpx.put(f"{controlado.url}/_control/script", json=roteiro)
    assert controle.status_code == 204

    resposta = httpx.post(controlado.endpoint, json={})

    assert resposta.status_code == status
    assert resposta.headers["content-type"] == "application/json"
    assert resposta.headers.get("retry-after") == cabecalho
    assert resposta.json() == {"error": {"type": tipo, "message": "falso"}}


def test_o_roteiro_definido_pelo_controle_chega_ao_provedor(
    controlado: ServidorGroqFalso,
) -> None:
    resposta = httpx.put(
        f"{controlado.url}/_control/script",
        json={
            "blocks": [
                {"text": ["Bora, ", "vamos!"]},
                {"tool_input": {"difficulty": 2}},
            ]
        },
    )
    assert resposta.status_code == 204

    eventos = list(_provedor(controlado).responder(TURNO))

    assert eventos[0] == Delta("Bora, ")
    assert eventos[1] == Delta("vamos!")
    assert eventos[2] == Proposta("create_mission", {"difficulty": 2})


def test_roteiro_invalido_responde_400_com_o_motivo(
    controlado: ServidorGroqFalso,
) -> None:
    resposta = httpx.put(
        f"{controlado.url}/_control/script", json={"blocks": [{"x": 1}]}
    )
    assert resposta.status_code == 400
    assert "bloco desconhecido" in resposta.json()["error"]


def test_put_sem_content_length_responde_400_com_o_motivo(
    controlado: ServidorGroqFalso,
) -> None:
    conexao = http.client.HTTPConnection(
        "127.0.0.1", int(controlado.url.rsplit(":", 1)[1])
    )
    try:
        conexao.putrequest("PUT", "/_control/script")
        conexao.endheaders()
        resposta = conexao.getresponse()
        assert resposta.status == 400
        assert "content-length" in json.loads(resposta.read())["error"]
    finally:
        conexao.close()
    assert controlado.roteiro == Roteiro()


def test_put_em_rota_errada_responde_404_e_nao_troca_o_roteiro(
    controlado: ServidorGroqFalso,
) -> None:
    resposta = httpx.put(
        f"{controlado.url}/_control/scripts", json={"blocks": [{"text": ["x"]}]}
    )
    assert resposta.status_code == 404
    assert controlado.roteiro == Roteiro()


def test_as_requisicoes_recebidas_sao_lidas_pelo_controle_com_a_chave(
    controlado: ServidorGroqFalso,
) -> None:
    list(_provedor(controlado).responder(TURNO))

    corpo = httpx.get(f"{controlado.url}/_control/requests").json()
    assert len(corpo["requests"]) == 1
    assert corpo["requests"][0]["api_key"] == "e2e-chave-ficticia"
    assert corpo["requests"][0]["body"]["max_completion_tokens"] == 10


def test_reset_apaga_as_requisicoes_e_o_roteiro(
    controlado: ServidorGroqFalso,
) -> None:
    httpx.put(f"{controlado.url}/_control/script", json={"blocks": [{"text": ["x"]}]})
    list(_provedor(controlado).responder(TURNO))

    assert httpx.post(f"{controlado.url}/_control/reset").status_code == 204
    assert httpx.get(f"{controlado.url}/_control/requests").json() == {"requests": []}
    assert controlado.roteiro == Roteiro()
    assert not controlado.liberar.is_set()


def test_reset_solta_uma_resposta_presa(controlado: ServidorGroqFalso) -> None:
    httpx.put(
        f"{controlado.url}/_control/script",
        json={
            "blocks": [{"text": ["um", "dois"]}],
            "hold_after_events": APOS_O_PRIMEIRO_PEDACO,
        },
    )
    primeiro = threading.Event()
    terminou = threading.Event()

    def consumir() -> None:
        gen = _provedor(controlado).responder(TURNO)
        assert next(gen) == Delta("um")
        primeiro.set()
        for _ in gen:
            pass
        terminou.set()

    threading.Thread(target=consumir, daemon=True).start()
    assert primeiro.wait(timeout=5)

    httpx.post(f"{controlado.url}/_control/reset")

    assert terminou.wait(timeout=5)
    assert not controlado.liberar.is_set()


def test_reset_entre_o_registro_e_a_espera_solta_o_tratador(
    controlado: ServidorGroqFalso, monkeypatch: pytest.MonkeyPatch
) -> None:
    na_janela = threading.Event()
    seguir = threading.Event()

    def segurar(_segundos: float) -> None:
        na_janela.set()
        assert seguir.wait(timeout=5)

    monkeypatch.setattr(provedor_falso, "time", SimpleNamespace(sleep=segurar))
    controlado.roteiro = Roteiro(
        blocos=(Texto(("um", "dois")),),
        segurar_apos_eventos=APOS_O_PRIMEIRO_PEDACO,
        atrasar_cabecalhos=1.0,
    )
    terminou = threading.Event()

    def consumir() -> None:
        list(_provedor(controlado).responder(TURNO))
        terminou.set()

    threading.Thread(target=consumir, daemon=True).start()
    assert na_janela.wait(timeout=5)
    httpx.post(f"{controlado.url}/_control/reset")
    seguir.set()

    assert terminou.wait(timeout=5)


def test_segurar_e_liberar_pelo_controle(controlado: ServidorGroqFalso) -> None:
    httpx.put(
        f"{controlado.url}/_control/script",
        json={
            "blocks": [{"text": ["um", "dois"]}],
            "hold_after_events": APOS_O_PRIMEIRO_PEDACO,
        },
    )
    gen = _provedor(controlado).responder(TURNO)
    assert next(gen) == Delta("um")
    proximo: queue.Queue[object] = queue.Queue()
    threading.Thread(target=lambda: proximo.put(next(gen)), daemon=True).start()
    with pytest.raises(queue.Empty):
        proximo.get(timeout=0.5)
    antes = time.monotonic()
    httpx.post(f"{controlado.url}/_control/release")
    assert proximo.get(timeout=5) == Delta("dois")
    assert time.monotonic() - antes < 5


def test_rota_desconhecida_responde_404(controlado: ServidorGroqFalso) -> None:
    assert httpx.post(f"{controlado.url}/v1/complete", json={}).status_code == 404
    assert httpx.get(f"{controlado.url}/qualquer").status_code == 404


@pytest.mark.parametrize("metodo", ["DELETE", "PATCH"])
def test_metodo_sem_tratador_responde_501(
    controlado: ServidorGroqFalso, metodo: str
) -> None:
    resposta = httpx.request(metodo, f"{controlado.url}/_control/script")
    assert resposta.status_code == 501


def _porta_livre() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


TETO_DA_SUBIDA_SEGUNDOS = 120


def _primeira_linha(processo: subprocess.Popen[str]) -> str:
    linhas: queue.Queue[str] = queue.Queue()
    assert processo.stdout is not None
    saida = processo.stdout
    threading.Thread(target=lambda: linhas.put(saida.readline()), daemon=True).start()
    try:
        return linhas.get(timeout=TETO_DA_SUBIDA_SEGUNDOS)
    except queue.Empty:
        pytest.fail(f"o falso nao disse que subiu em {TETO_DA_SUBIDA_SEGUNDOS} s")


def test_o_processo_sobe_na_porta_pedida_e_responde_o_controle() -> None:
    porta = _porta_livre()
    with subprocess.Popen(
        [sys.executable, "-m", "integration.falso_do_e2e", "--porta", str(porta)],
        cwd=RAIZ,
        env={"PYTHONPATH": str(RAIZ / "tests"), "PATH": ""},
        stdout=subprocess.PIPE,
        text=True,
    ) as processo:
        try:
            url = f"http://127.0.0.1:{porta}"
            assert _primeira_linha(processo) == f"{LINHA_DE_PRONTO} {url}\n"
            resposta = httpx.get(f"{url}/_control/requests")
            assert resposta.json() == {"requests": []}
        finally:
            processo.terminate()
            try:
                processo.wait(timeout=10)
            except subprocess.TimeoutExpired:
                processo.kill()
                raise


def test_o_processo_exige_a_porta() -> None:
    resultado = subprocess.run(
        [sys.executable, "-m", "integration.falso_do_e2e"],
        cwd=RAIZ,
        env={"PYTHONPATH": str(RAIZ / "tests"), "PATH": ""},
        capture_output=True,
        text=True,
        check=False,
    )
    assert resultado.returncode != 0
    assert "--porta" in resultado.stderr


def test_o_e2e_segura_e_corta_no_mesmo_ponto_que_o_pytest() -> None:
    """O cenario TypeScript usa `APOS_O_PRIMEIRO_PEDACO` de `falso.ts` (ou o
    literal igual a `APOS_O_PRIMEIRO_PEDACO`)."""
    falso_ts = (RAIZ / "frontend" / "tests" / "e2e" / "falso.ts").read_text()
    fonte = (RAIZ / "frontend" / "tests" / "e2e" / "tutoring.spec.ts").read_text()
    if "APOS_O_PRIMEIRO_PEDACO" in fonte:
        assert f"APOS_O_PRIMEIRO_PEDACO = {APOS_O_PRIMEIRO_PEDACO}" in falso_ts
    assert re.search(
        rf"hold_after_events:\s*(?:{APOS_O_PRIMEIRO_PEDACO}|APOS_O_PRIMEIRO_PEDACO),",
        fonte,
    )
    assert re.search(
        rf"cut_after_events:\s*(?:{APOS_O_PRIMEIRO_PEDACO}|APOS_O_PRIMEIRO_PEDACO),",
        fonte,
    )
