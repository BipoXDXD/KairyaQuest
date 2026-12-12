"""A cota diaria visivel: o que conta, o que volta e quando vira o dia."""

import json
from collections.abc import Callable, Generator, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

from integration.provedor_falso import ChamadaDeFerramenta, Roteiro, ServidorGroqFalso
from integration.test_ai_consumers import _Harness
from kairyaquest.main import app
from kairyaquest.modules.ai_usage import service
from kairyaquest.modules.ai_usage.dependencies import get_quota_policy
from kairyaquest.modules.ai_usage.domain import (
    TYPICAL_REQUEST_TOKENS,
    AIObservedUsage,
    AIOutcome,
    AIPolicy,
    AIRequestKind,
)
from kairyaquest.modules.ai_usage.schemas import QuotaRead
from kairyaquest.modules.ai_usage.service import (
    finalize_ai_request,
    mark_ai_dispatched,
    read_quota,
    reserve_ai_request,
)
from kairyaquest.modules.flashcards.dependencies import (
    get_ai_policy,
    get_flashcards_provider,
)
from kairyaquest.modules.tutoring.groq_provider import ProvedorGroq
from kairyaquest.modules.tutoring.provider import (
    Comecou,
    ConsumoDoProvedor,
    Delta,
    EventoDoProvedor,
    Ferramenta,
    Fim,
    ProvedorIndisponivelError,
    SaidaEstruturada,
    TempoEsgotadoError,
    Turno,
)
from kairyaquest.modules.tutoring.service import (
    ParaGerar,
    PerguntaGravada,
    Trecho,
    preparar_turno,
    transmitir,
)

RAIZ = Path(__file__).resolve().parents[2]
POLITICA = AIPolicy(
    user_daily_requests=6,
    global_daily_requests=1000,
    user_daily_tokens=200_000,
    global_daily_tokens=200_000,
    global_requests_per_minute=100,
    global_tokens_per_minute=200_000,
    user_concurrency=2,
    global_concurrency=20,
    reserved_ttl_seconds=120,
)
VIRADA = datetime(2026, 12, 13, 3, tzinfo=UTC)


@dataclass
class _Provedor:
    """Responde, ou falha do jeito que o teste mandar."""

    falha: Exception | None = None
    antes_da_falha: tuple[EventoDoProvedor, ...] = ()
    consumo: ConsumoDoProvedor | None = None
    chamadas: int = field(default=0)

    def responder(self, turno: Turno) -> Generator[EventoDoProvedor]:
        self.chamadas += 1
        if self.falha is not None:
            yield from self.antes_da_falha
            raise self.falha
        yield Delta("Ola.")
        yield Fim(consumo=self.consumo)

    def _saida(self, entrada: dict[str, object]) -> SaidaEstruturada:
        self.chamadas += 1
        if self.falha is not None:
            raise self.falha
        return SaidaEstruturada(entrada, self.consumo)

    def avaliar(self, turno: Turno, ferramenta: Ferramenta) -> SaidaEstruturada:
        return self._saida({"verdict": "atende", "feedback": "Entrega completa."})

    def generate_structured(
        self, turno: Turno, ferramenta: Ferramenta, *, max_tokens: int, label: str
    ) -> SaidaEstruturada:
        cartao = {"question": "Q", "answer": "A", "subject": "Grafos"}
        return self._saida({"candidates": [cartao]})


def missao_concluida(
    http: Any, harness: _Harness, evidencia: str = "Resolvidas."
) -> int:
    criada = http.post(
        "/api/missions",
        json={
            "instructions": "Resolver lista",
            "completion_criterion": "Cinco questoes",
            "difficulty": 3,
            "estimated_minutes": 45,
            "deadline": (harness.clock_now + timedelta(days=2)).isoformat(),
        },
    )
    assert criada.status_code == 201, criada.text
    missao: int = criada.json()["id"]
    concluida = http.post(
        f"/api/missions/{missao}/complete",
        json={"operation_id": uuid4().hex, "evidence": {"text": evidencia}},
    )
    assert concluida.status_code == 200, concluida.text
    return missao


class _Aluno:
    def __init__(
        self, harness: _Harness, http: TestClient, user_id: int, provedor: _Provedor
    ) -> None:
        self.harness = harness
        self.http = http
        self.user_id = user_id
        self.provedor = provedor

    def conversar(
        self, conteudo: str = "Oi", client_message_id: str | None = None
    ) -> Any:
        return self.http.post(
            "/api/tutoring/messages",
            json={
                "client_message_id": client_message_id or uuid4().hex,
                "content": conteudo,
            },
        )

    def avaliar(self, evidencia: str = "Resolvidas.") -> Any:
        missao = missao_concluida(self.http, self.harness, evidencia)
        return self.http.post(f"/api/missions/{missao}/evaluation", json={})

    def sugerir(self, fonte: str = "BFS usa fila.") -> Any:
        return self.http.post(
            "/api/flashcards/suggestions",
            json={
                "operation_id": str(uuid4()),
                "subject": "Grafos",
                "source_text": fonte,
                "count": 1,
            },
        )

    def cota(self) -> dict[str, Any]:
        resposta = self.http.get("/api/ai/quota")
        assert resposta.status_code == 200, resposta.text
        corpo: dict[str, Any] = resposta.json()
        return corpo

    def balde(self, chave: str) -> tuple[int, int]:
        with self.harness.fabrica() as s:
            linha = s.execute(
                text("SELECT requests, tokens FROM ai_usage_buckets WHERE key = :k"),
                {"k": chave},
            ).one()
        return linha.requests, linha.tokens


Entrar = Callable[..., Any]


@pytest.fixture
def harness(banco_migrado: Engine, falso: ServidorGroqFalso) -> Iterator[_Harness]:
    item = _Harness(banco_migrado, falso)
    item.clock_now = datetime(2026, 12, 12, 15, 0, tzinfo=UTC)
    try:
        yield item
    finally:
        item.cleanup()


@pytest.fixture
def entrar(harness: _Harness) -> Entrar:
    @contextmanager
    def abrir(politica: AIPolicy = POLITICA, provedor: Any = None) -> Iterator[_Aluno]:
        user_id, email = harness.create_user("cota")
        provedor = provedor or _Provedor()
        tutoria = harness.tutoria(politica, provedor=provedor)
        with harness.client_for(email, tutoria=tutoria) as http:
            app.dependency_overrides[get_quota_policy] = lambda: politica
            app.dependency_overrides[get_ai_policy] = lambda: politica
            app.dependency_overrides[get_flashcards_provider] = lambda: provedor
            yield _Aluno(harness, http, user_id, provedor)

    return abrir


def test_os_tres_usos_dividem_seis(entrar: Entrar) -> None:
    with entrar() as ana:
        assert [ana.conversar().status_code for _ in range(3)] == [200] * 3
        assert [ana.avaliar().status_code for _ in range(2)] == [200] * 2
        assert ana.sugerir().status_code == 200
        assert ana.cota() == {
            "limit": 6,
            "used": 6,
            "remaining": 0,
            "resets_at": "2026-12-13T03:00:00Z",
            "service_exhausted": False,
        }
        recusada = ana.conversar()
        assert recusada.status_code == 429
        assert recusada.json()["code"] == "ai_limit_exceeded"
        assert ana.cota()["used"] == 6


def test_a_cota_de_um_aluno_nao_gasta_a_do_outro(
    entrar: Entrar, harness: _Harness
) -> None:
    with entrar() as ana:
        for _ in range(6):
            ana.conversar()
        assert ana.conversar().status_code == 429
    with entrar() as bia:
        assert (bia.cota()["used"], bia.cota()["remaining"]) == (0, 6)
        assert "event: done" in bia.conversar().text
        assert bia.cota()["used"] == 1
        assert bia.balde("global:day:2026-12-12")[0] == 7
        assert bia.balde(f"user:{ana.user_id}:day:2026-12-12")[0] == 6


@pytest.mark.parametrize(("quadros", "gasto"), [(0, 0), (1, 1)])
@pytest.mark.parametrize("uso", ["conversar", "avaliar", "sugerir"])
def test_queda_da_groq_so_devolve_antes_do_primeiro_fragmento(
    entrar: Entrar, falso: ServidorGroqFalso, uso: str, quadros: int, gasto: int
) -> None:
    """O fragmento e de uma chamada de ferramenta, que o adaptador so junta."""
    falso.roteiro = Roteiro(
        blocos=(ChamadaDeFerramenta({"a": 1}),), cortar_apos_eventos=quadros
    )
    provedor = ProvedorGroq(
        chave="gsk-teste", max_tokens=64, timeout_segundos=5, endpoint=falso.endpoint
    )
    with entrar(provedor=provedor) as ana:
        getattr(ana, uso)()
        assert len(falso.recebidas) == 1
        assert ana.cota()["used"] == gasto
        assert ana.balde("global:day:2026-12-12")[0] == 1


def _queda() -> ProvedorIndisponivelError:
    return ProvedorIndisponivelError("caiu", culpa_do_provedor=True)


def _demora() -> TempoEsgotadoError:
    return TempoEsgotadoError("demorou")


@pytest.mark.parametrize("falha", [_queda, _demora])
def test_conversa_que_so_comecou_nao_devolve(
    entrar: Entrar, falha: Callable[[], Exception]
) -> None:
    with entrar() as ana:
        ana.provedor.falha = falha()
        ana.provedor.antes_da_falha = (Comecou(),)
        assert "event: error" in ana.conversar().text
        assert ana.cota()["used"] == 1


@pytest.mark.parametrize("falha", [_queda, _demora])
@pytest.mark.parametrize("uso", ["avaliar", "sugerir"])
def test_chamada_que_recebeu_conteudo_nao_devolve(
    entrar: Entrar,
    falha: Callable[[], ProvedorIndisponivelError | TempoEsgotadoError],
    uso: str,
) -> None:
    with entrar() as ana:
        erro = falha()
        erro.recebeu = True
        ana.provedor.falha = erro
        assert getattr(ana, uso)().status_code in {502, 503, 504}
        assert ana.cota()["used"] == 1


def test_as_chaves_sao_as_da_fixture_do_front(entrar: Entrar) -> None:
    fixture = json.loads(
        (RAIZ / "frontend/src/shared/ai/quota.fixture.json").read_text()
    )
    with entrar() as ana:
        assert ana.cota().keys() == fixture.keys()


def test_reenvio_de_pergunta_respondida_nao_gasta(entrar: Entrar) -> None:
    with entrar() as ana:
        for _ in range(2):
            assert "event: done" in ana.conversar(client_message_id="mesma").text
        assert ana.cota()["used"] == 1
        assert ana.provedor.chamadas == 1


def test_reserva_da_vespera_nao_gasta_o_dia_novo(
    entrar: Entrar, harness: _Harness
) -> None:
    harness.clock_now = VIRADA - timedelta(seconds=10)
    with entrar() as ana:
        with harness.fabrica() as s:
            pedido = _reservar(s, ana.user_id, harness.clock_now)
            mark_ai_dispatched(
                s,
                reservation_id=pedido,
                clock=harness.clock,
                response_window=timedelta(seconds=84),
            )
            s.commit()
        assert ana.cota()["used"] == 1
        harness.clock_now = VIRADA + timedelta(seconds=10)
        with harness.fabrica() as s:
            finalize_ai_request(
                s,
                reservation_id=pedido,
                outcome=AIOutcome.SUCCEEDED,
                observed_usage=None,
                clock=harness.clock,
            )
            s.commit()
        cota = ana.cota()
        assert (cota["used"], cota["remaining"]) == (0, 6)
        assert cota["resets_at"] == "2026-12-14T03:00:00Z"


def _reservar(session: Any, user_id: int, agora: datetime, tokens: int = 50) -> Any:
    return reserve_ai_request(
        session,
        user_id=user_id,
        kind=AIRequestKind.CHAT,
        operation_id=uuid4().hex,
        fingerprint="corpo",
        estimated_input_tokens=tokens,
        max_output_tokens=0,
        policy=POLITICA,
        clock=lambda: agora,
    ).id


def _preparar(harness: _Harness, user_id: int, provedor: _Provedor) -> Any:
    tutoria = harness.tutoria(POLITICA, provedor=provedor)
    with harness.fabrica() as s:
        preparo = preparar_turno(
            s,
            user_id=user_id,
            client_message_id=uuid4().hex,
            conteudo="Oi",
            tutoria=tutoria,
            clock=harness.clock,
        )
        s.commit()
    assert isinstance(preparo, ParaGerar)
    return transmitir(harness.fabrica, preparo, tutoria, clock=harness.clock)


def test_pergunta_nao_despachada_devolve(entrar: Entrar, harness: _Harness) -> None:
    with entrar() as ana:
        eventos = _preparar(harness, ana.user_id, ana.provedor)
        assert isinstance(next(eventos), PerguntaGravada)
        assert ana.cota()["used"] == 1
        eventos.close()
        assert ana.cota()["used"] == 0


@pytest.mark.parametrize("falha", [_queda, _demora])
@pytest.mark.parametrize("uso", ["conversar", "avaliar", "sugerir"])
def test_falha_sem_conteudo_devolve_ao_aluno_e_mantem_o_global(
    entrar: Entrar, falha: Callable[[], Exception], uso: str
) -> None:
    with entrar() as ana:
        ana.provedor.falha = falha()
        getattr(ana, uso)()
        assert ana.provedor.chamadas == 1
        assert ana.cota()["used"] == 0
        assert ana.balde(f"user:{ana.user_id}:day:2026-12-12") == (0, 0)
        pedidos, tokens = ana.balde("global:day:2026-12-12")
        assert pedidos == 1 and tokens > 0


@pytest.mark.parametrize(
    ("status", "gasto"),
    [(400, 1), (404, 1), (413, 1), (422, 1), (429, 0), (500, 0), (503, 0)],
)
@pytest.mark.parametrize("uso", ["conversar", "avaliar", "sugerir"])
def test_so_a_falha_do_provedor_devolve(
    entrar: Entrar, falso: ServidorGroqFalso, uso: str, status: int, gasto: int
) -> None:
    """O 413 vem do texto do aluno: devolvido, ele o repetiria ate gastar o dia
    de todos."""
    falso.roteiro = Roteiro(status_http=status)
    provedor = ProvedorGroq(
        chave="gsk-teste", max_tokens=64, timeout_segundos=5, endpoint=falso.endpoint
    )
    with entrar(provedor=provedor) as ana:
        getattr(ana, uso)()
        assert len(falso.recebidas) == 1
        assert ana.cota()["used"] == gasto
        assert ana.balde("global:day:2026-12-12")[0] == 1


def test_cada_conta_recebe_tres_devolucoes_por_dia(
    entrar: Entrar, harness: _Harness
) -> None:
    """O que foi gasto, liberado ou recusado sem devolucao nao conta no teto."""
    with entrar() as ana:
        assert ana.conversar().status_code == 200
        eventos = _preparar(harness, ana.user_id, ana.provedor)
        next(eventos)
        eventos.close()
        ana.provedor.falha = ProvedorIndisponivelError("413")
        ana.conversar()
        gastos = []
        ana.provedor.falha = _queda()
        for uso in ("conversar", "avaliar", "sugerir", "conversar", "avaliar"):
            getattr(ana, uso)()
            gastos.append(ana.cota()["used"])
        assert gastos == [2, 2, 2, 3, 4]
        harness.clock_now += timedelta(days=1)
        ana.conversar()
        assert ana.cota()["used"] == 0
    with entrar() as bia:
        bia.provedor.falha = _queda()
        bia.conversar()
        assert bia.cota()["used"] == 0


GRANDE = "\x01" * 4_000
MINUTO_DA_GROQ = replace(POLITICA, global_tokens_per_minute=8_000)


@pytest.mark.parametrize("uso", ["sugerir", "avaliar", "conversar"])
def test_pedido_que_nunca_cabe_no_minuto_e_recusado_sem_gastar(
    entrar: Entrar, harness: _Harness, caplog: pytest.LogCaptureFixture, uso: str
) -> None:
    politica = MINUTO_DA_GROQ
    if uso != "sugerir":
        # A conversa tem teto proprio, e a tutoria dos testes reserva pouca saida.
        politica = replace(POLITICA, global_tokens_per_minute=2_000)
    with entrar(politica) as ana:
        resposta = getattr(ana, uso)(GRANDE)
        assert resposta.status_code == 422, resposta.text
        assert resposta.json()["code"] == "ai_request_too_large"
        assert "retry-after" not in resposta.headers
        assert ana.provedor.chamadas == 0
        assert ana.cota()["used"] == 0
        with harness.fabrica() as s:
            assert s.scalar(text("SELECT count(*) FROM ai_reservations")) == 0
        (aviso,) = [
            r
            for r in caplog.records
            if getattr(r, "event", None) == "ai_request_too_large"
        ]
        assert aviso.levelname == "WARNING"
        assert "\x01" not in caplog.text


@pytest.mark.parametrize("uso", ["sugerir", "avaliar", "conversar"])
def test_o_maior_texto_comum_passa_no_minuto_da_groq(entrar: Entrar, uso: str) -> None:
    comum = ('"Visite cada vértice; não repita."\n' * 200)[:3_999] + "."
    with entrar(MINUTO_DA_GROQ) as ana:
        assert getattr(ana, uso)(comum).status_code == 200
        assert ana.cota()["used"] == 1


def test_sugestao_com_defeito_inesperado_nao_devolve(entrar: Entrar) -> None:
    with entrar() as ana:
        ana.provedor.falha = RuntimeError("defeito")
        assert ana.sugerir().status_code == 503
        assert ana.cota()["used"] == 1


def test_avaliacao_com_defeito_inesperado_nao_devolve(entrar: Entrar) -> None:
    with entrar() as ana:
        ana.provedor.falha = RuntimeError("defeito")
        assert ana.avaliar().status_code == 502
        assert ana.cota()["used"] == 1


def test_avaliacao_respondida_fora_do_formato_nao_devolve(entrar: Entrar) -> None:
    with entrar() as ana:
        ana.provedor._saida = lambda _: SaidaEstruturada(None, None)
        assert ana.avaliar().status_code == 502
        assert ana.cota()["used"] == 1


def test_falha_depois_do_primeiro_pedaco_nao_devolve(entrar: Entrar) -> None:
    with entrar() as ana:
        ana.provedor.falha = _queda()
        ana.provedor.antes_da_falha = (Delta("Ol"),)
        assert "event: error" in ana.conversar().text
        assert ana.cota()["used"] == 1


def test_cancelar_depois_de_enviada_nao_devolve(
    entrar: Entrar, harness: _Harness
) -> None:
    with entrar() as ana:
        eventos = _preparar(harness, ana.user_id, ana.provedor)
        assert isinstance(next(eventos), PerguntaGravada)
        assert isinstance(next(eventos), Trecho)
        eventos.close()
        assert ana.cota()["used"] == 1


def test_desfecho_desconhecido_da_conversa_nao_devolve(
    entrar: Entrar, harness: _Harness
) -> None:
    with entrar() as ana:
        ana.provedor.falha = RuntimeError("defeito")
        with pytest.raises(RuntimeError):
            list(_preparar(harness, ana.user_id, ana.provedor))
        assert ana.cota()["used"] == 1


def test_liquidar_duas_vezes_nao_devolve_duas(
    entrar: Entrar, harness: _Harness
) -> None:
    with entrar() as ana:
        assert ana.conversar().status_code == 200
        with harness.fabrica() as s:
            pedido = _reservar(s, ana.user_id, harness.clock_now)
            mark_ai_dispatched(
                s,
                reservation_id=pedido,
                clock=harness.clock,
                response_window=timedelta(seconds=84),
            )
            s.commit()
        for _ in range(2):
            with harness.fabrica() as s:
                finalize_ai_request(
                    s,
                    reservation_id=pedido,
                    outcome=AIOutcome.FAILED,
                    observed_usage=AIObservedUsage(0, 0),
                    clock=harness.clock,
                    refund_user_request=True,
                )
                s.commit()
        assert ana.cota()["used"] == 1


@pytest.mark.parametrize(
    ("outcome", "consumo"),
    [
        (AIOutcome.SUCCEEDED, None),
        (AIOutcome.UNKNOWN, None),
        (AIOutcome.NOT_DISPATCHED, None),
        (AIOutcome.FAILED, AIObservedUsage(0, 1)),
    ],
)
def test_devolucao_fora_da_falha_sem_consumo_e_recusada(
    entrar: Entrar,
    harness: _Harness,
    outcome: AIOutcome,
    consumo: AIObservedUsage | None,
) -> None:
    with entrar() as ana:
        with harness.fabrica() as s:
            pedido = _reservar(s, ana.user_id, harness.clock_now)
            s.commit()
        with harness.fabrica() as s, pytest.raises(ValueError, match="devolucao"):
            finalize_ai_request(
                s,
                reservation_id=pedido,
                outcome=outcome,
                observed_usage=consumo,
                clock=harness.clock,
                refund_user_request=True,
            )
        assert ana.cota()["used"] == 1


@pytest.mark.parametrize(
    ("sobra", "esgotado"),
    [(TYPICAL_REQUEST_TOKENS, False), (TYPICAL_REQUEST_TOKENS - 1, True)],
)
def test_servico_esgota_quando_uma_pergunta_tipica_nao_cabe(
    entrar: Entrar, harness: _Harness, sobra: int, esgotado: bool
) -> None:
    politica = replace(POLITICA, global_daily_tokens=50 + sobra)
    with entrar(politica) as ana:
        with harness.fabrica() as s:
            _reservar(s, ana.user_id, harness.clock_now)
            s.commit()
        cota = ana.cota()
        assert (cota["service_exhausted"], cota["remaining"]) == (esgotado, 5)


def test_servico_esgota_pelos_pedidos_do_dia(entrar: Entrar) -> None:
    with entrar(replace(POLITICA, global_daily_requests=1)) as ana:
        assert ana.cota()["service_exhausted"] is False
        ana.conversar()
        assert ana.cota()["service_exhausted"] is True


def _avisos_de_esgotada(caplog: pytest.LogCaptureFixture) -> list[str]:
    avisos = [
        r for r in caplog.records if getattr(r, "event", None) == "ai_service_exhausted"
    ]
    assert all(r.__dict__["outcome"] == "limit_exceeded" for r in avisos)
    return [r.levelname for r in avisos]


@pytest.fixture
def aviso_novo(monkeypatch: pytest.MonkeyPatch) -> None:
    """O processo dos testes ja pode ter avisado neste dia."""
    monkeypatch.setattr(service, "_exhausted_warning", service._OncePerDay())


@pytest.mark.usefixtures("aviso_novo")
def test_ia_esgotada_avisa_uma_vez_por_dia(
    entrar: Entrar, harness: _Harness, caplog: pytest.LogCaptureFixture
) -> None:
    with entrar(replace(POLITICA, global_daily_requests=1)) as ana:
        ana.cota()
        assert _avisos_de_esgotada(caplog) == []
        ana.conversar()
        for _ in range(2):
            assert ana.cota()["service_exhausted"] is True
        assert _avisos_de_esgotada(caplog) == ["WARNING"]
        harness.clock_now = VIRADA
        ana.cota()
        assert _avisos_de_esgotada(caplog) == ["WARNING"]
        ana.conversar()
        ana.cota()
        assert _avisos_de_esgotada(caplog) == ["WARNING"] * 2


@pytest.mark.usefixtures("aviso_novo")
def test_ia_desligada_nao_avisa_que_esgotou(
    entrar: Entrar, caplog: pytest.LogCaptureFixture
) -> None:
    with entrar(replace(POLITICA, global_concurrency=0)) as ana:
        assert ana.cota()["service_exhausted"] is True
        assert _avisos_de_esgotada(caplog) == []


def test_ler_nao_grava_linha(entrar: Entrar, harness: _Harness) -> None:
    with entrar() as ana:
        assert ana.cota()["used"] == 0
        with harness.fabrica() as s:
            assert s.scalar(text("SELECT count(*) FROM ai_usage_buckets")) == 0


def test_ia_nao_configurada(entrar: Entrar) -> None:
    with entrar(replace(POLITICA, global_concurrency=0)) as ana:
        cota = ana.cota()
        assert (cota["limit"], cota["remaining"]) == (0, 0)
        assert cota["service_exhausted"] is True


def test_remaining_nunca_e_negativo(entrar: Entrar, harness: _Harness) -> None:
    with entrar() as ana:
        for _ in range(2):
            ana.conversar()
        with harness.fabrica() as s:
            cota = read_quota(
                s,
                user_id=ana.user_id,
                policy=replace(POLITICA, user_daily_requests=1),
                clock=harness.clock,
            )
        assert cota == QuotaRead(
            limit=1, used=2, remaining=0, resets_at=VIRADA, service_exhausted=False
        )


def test_reserva_vencida_sem_envio_nao_prende_o_pedido(
    entrar: Entrar, harness: _Harness
) -> None:
    """So a proxima reserva a recolhe; com o botao travado, ela nunca viria."""
    with entrar() as ana:
        with harness.fabrica() as s:
            for _ in range(2):
                _reservar(s, ana.user_id, harness.clock_now)
            s.commit()
        assert ana.cota()["used"] == 2
        harness.clock_now += timedelta(seconds=POLITICA.reserved_ttl_seconds)
        assert ana.cota()["used"] == 0


def test_cota_exige_sessao_e_nao_vai_para_cache(entrar: Entrar) -> None:
    with entrar() as ana:
        resposta = ana.http.get("/api/ai/quota")
        assert resposta.headers["cache-control"] == "private, no-store"
        ana.http.cookies.clear()
        assert ana.http.get("/api/ai/quota").status_code == 401
