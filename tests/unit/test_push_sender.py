"""O envio de um aviso, com transporte falso: nenhum servico de push real."""

import logging
from base64 import urlsafe_b64encode
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta

import httpx2
import pytest
from py_vapid import Vapid02
from py_vapid.jwt import decode

from aparelho_de_teste import CHAVE_VAPID as CHAVE
from aparelho_de_teste import ENDERECO, AparelhoDeTeste
from kairyaquest.core.config import ConfiguracaoDePush
from kairyaquest.modules.reminders import push_sender
from kairyaquest.modules.reminders.push_sender import (
    PushConfigurationError,
    PushOutcome,
    PushResult,
    PushSender,
    PushTarget,
    default_transport,
    is_allowed_endpoint,
    load_push_sender,
)

AGORA = datetime(2026, 12, 11, 22, tzinfo=UTC)
CHAVE_DE_31_BYTES = urlsafe_b64encode(b"\x07" * 31).decode().rstrip("=")
CONTATO = "https://study.example.org/"

Responder = Callable[[httpx2.Request], httpx2.Response]


def _sender(responder: Responder) -> PushSender:
    return PushSender(
        private_key=CHAVE,
        contact=CONTATO,
        clock=lambda: AGORA,
        transport=httpx2.MockTransport(responder),
    )


def _enviar(responder: Responder, alvo: PushTarget | None = None) -> PushResult:
    return _sender(responder).send(
        alvo or AparelhoDeTeste().alvo, b"{}", ttl=600, topic="kairya-reminder"
    )


@pytest.mark.parametrize(
    ("url", "aceito"),
    [
        ("https://fcm.googleapis.com/fcm/send/abc", True),
        ("https://fcm.googleapis.com:443/fcm/send/abc", True),
        ("https://web.push.apple.com/abc", True),
        ("https://updates.push.services.mozilla.com/wpush/v2/abc", True),
        ("https://wns2-bl2p.notify.windows.com/w/?token=abc", True),
        # O DNS ignora a caixa, e o leitor de URL a normaliza.
        ("https://FCM.GoogleAPIs.com/x", True),
        (f"https://{'a' * 63}.push.apple.com/x", True),
        (f"https://{'a' * 64}.push.apple.com/x", False),
        (f"https://{'a.' * 119}push.apple.com/x", True),
        (f"https://{'a.' * 120}push.apple.com/x", False),
        ("https://-a.push.apple.com/x", False),
        ("https://a-.push.apple.com/x", False),
        ("https://a..push.apple.com/x", False),
        ("https://a_b.push.apple.com/x", False),
        ("https://xn--bcher-kva.push.apple.com/x", False),
        ("https://xn--a.push.apple.com/x", False),
        ("https://web.push.apple.com./x", False),
        ("https://fcm.googleapis.com./x", False),
        ("http://fcm.googleapis.com/x", False),
        ("https://fcm.googleapis.com:8443/x", False),
        ("https://user@fcm.googleapis.com/x", False),
        ("https://fcm.googleapis.com.evil.example/x", False),
        ("https://fcm.googleapis.com%2eevil.example/x", False),
        ("https://evilpush.apple.com/x", False),
        ("https://push.apple.com/x", False),
        ("https://.push.apple.com/x", False),
        ("https://127.0.0.1/x", False),
        ("https://[::1/x", False),
        ("https://fcm.googleapis.com\\@evil.example/x", False),
        ("https://fcm.googleapis.com/com espaco", False),
        ("https://fcm.googleapis.com/linha\n", False),
        ("https://fcm.googleapis.com/€", False),
        ("fcm.googleapis.com/x", False),
        ("", False),
    ],
)
def test_hosts_aceitos(url: str, aceito: bool) -> None:
    assert is_allowed_endpoint(url) is aceito


def test_aparelho_descriptografa_a_mensagem() -> None:
    aparelho = AparelhoDeTeste()
    pedidos: list[httpx2.Request] = []

    def responder(pedido: httpx2.Request) -> httpx2.Response:
        pedidos.append(pedido)
        return httpx2.Response(201)

    resultado = _sender(responder).send(
        aparelho.alvo, b'{"body":"oi"}', ttl=600, topic="kairya-reminder"
    )

    assert resultado == PushResult(PushOutcome.DELIVERED, 201)
    [pedido] = pedidos
    assert (pedido.method, str(pedido.url)) == ("POST", aparelho.endpoint)
    assert aparelho.abrir(pedido.content) == b'{"body":"oi"}'
    assert b"oi" not in pedido.content
    assert pedido.headers["ttl"] == "600"
    assert pedido.headers["topic"] == "kairya-reminder"
    assert pedido.headers["content-encoding"] == "aes128gcm"
    assert set(pedido.extensions["timeout"].values()) == {10.0}


def test_assinatura_vapid_identifica_o_servidor_para_aquele_servico() -> None:
    pedidos: list[httpx2.Request] = []

    def responder(pedido: httpx2.Request) -> httpx2.Response:
        pedidos.append(pedido)
        return httpx2.Response(201)

    sender = _sender(responder)
    sender.send(AparelhoDeTeste().alvo, b"{}", ttl=1, topic="t")

    autorizacao = pedidos[0].headers["authorization"]
    assert Vapid02.verify(autorizacao)
    token, chave = autorizacao.removeprefix("vapid t=").split(",k=")
    assert chave == sender.public_key
    assert len(chave) == 87 and "=" not in chave
    dados = decode(token, chave)
    assert dados["aud"] == "https://fcm.googleapis.com"
    assert dados["sub"] == "https://study.example.org"
    validade = datetime.fromtimestamp(dados["exp"], UTC) - AGORA
    assert timedelta(0) < validade <= timedelta(hours=24)


@pytest.mark.parametrize(
    ("status", "desfecho"),
    [
        (200, PushOutcome.DELIVERED),
        (201, PushOutcome.DELIVERED),
        (404, PushOutcome.GONE),
        (410, PushOutcome.GONE),
        (429, PushOutcome.RETRY),
        (500, PushOutcome.RETRY),
        (503, PushOutcome.RETRY),
        (302, PushOutcome.REJECTED),
        (400, PushOutcome.REJECTED),
        (403, PushOutcome.REJECTED),
    ],
)
def test_desfecho_de_cada_status_com_um_so_pedido(
    status: int, desfecho: PushOutcome
) -> None:
    pedidos: list[str] = []

    def responder(pedido: httpx2.Request) -> httpx2.Response:
        pedidos.append(str(pedido.url))
        return httpx2.Response(status, headers={"location": "https://127.0.0.1/"})

    assert _enviar(responder) == PushResult(desfecho, status)
    assert pedidos == [ENDERECO]


@pytest.mark.parametrize(
    ("cabecalho", "segundos"),
    [("120", 120), ("Fri, 11 Dec 2026 23:00:00 GMT", None), ("-1", None), ("", None)],
)
def test_espera_pedida_pelo_servico(cabecalho: str, segundos: int | None) -> None:
    resultado = _enviar(
        lambda _p: httpx2.Response(429, headers={"retry-after": cabecalho})
    )
    assert resultado.retry_after == segundos


@pytest.mark.parametrize("erro", [httpx2.ConnectError, httpx2.ReadTimeout])
def test_queda_de_rede_pode_ser_tentada_de_novo(
    erro: type[httpx2.TransportError],
) -> None:
    def responder(_pedido: httpx2.Request) -> httpx2.Response:
        raise erro("CANARIO")

    assert _enviar(responder) == PushResult(PushOutcome.RETRY, None)


class _CorpoQueTrava(httpx2.SyncByteStream):
    """O servico responde os cabecalhos e o corpo nunca chega."""

    def __init__(self) -> None:
        self.lido = False
        self.fechado = False

    def __iter__(self) -> Iterator[bytes]:
        self.lido = True
        raise httpx2.ReadTimeout("CANARIO")
        yield b""

    def close(self) -> None:
        self.fechado = True


def test_o_corpo_da_resposta_nunca_e_lido() -> None:
    """Ler o corpo faria um aviso ja aceito parecer falha, e sair de novo."""
    corpo = _CorpoQueTrava()
    resultado = _enviar(lambda _p: httpx2.Response(201, stream=corpo))
    assert resultado == PushResult(PushOutcome.DELIVERED, 201)
    assert (corpo.lido, corpo.fechado) == (False, True)


@pytest.mark.parametrize(
    "erro",
    [
        UnicodeEncodeError("idna", "CANARIO", 0, 1, "label too long"),
        httpx2.InvalidURL("CANARIO"),
    ],
)
def test_endereco_que_o_cliente_http_nao_aceita_e_recusado(erro: Exception) -> None:
    def responder(_pedido: httpx2.Request) -> httpx2.Response:
        raise erro

    assert _enviar(responder) == PushResult(PushOutcome.REJECTED, None)


def _proibido(_pedido: httpx2.Request) -> httpx2.Response:
    pytest.fail("o pedido chegou ao transporte")


def test_host_recusado_nunca_chega_ao_transporte() -> None:
    alvo = AparelhoDeTeste(endpoint="https://127.0.0.1/x").alvo
    assert _enviar(_proibido, alvo) == PushResult(PushOutcome.REJECTED, None)


def test_chave_de_aparelho_fora_da_curva_e_recusada_sem_envio() -> None:
    certo = AparelhoDeTeste().alvo
    alvo = PushTarget(certo.id, certo.endpoint, b"\x04" * 65, certo.auth_secret)
    assert _enviar(_proibido, alvo) == PushResult(PushOutcome.REJECTED, None)


def test_nem_log_nem_repr_mostram_endereco_ou_chaves(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG, logger="kairyaquest")
    aparelho = AparelhoDeTeste()
    sender = _sender(lambda _p: httpx2.Response(503))
    resultado = sender.send(aparelho.alvo, b"CANARIO-TEXTO", ttl=1, topic="t")
    tudo = caplog.text + repr(aparelho.alvo) + repr(sender) + repr(resultado)
    assert str(aparelho.id) in tudo
    assert "CANARIO" not in tudo
    assert CHAVE not in tudo
    assert repr(aparelho.p256dh) not in tudo
    assert repr(aparelho.auth) not in tudo


def _config(**campos: object) -> ConfiguracaoDePush:
    return ConfiguracaoDePush.model_validate(
        {
            "push_enabled": True,
            "push_vapid_private_key": CHAVE,
            "push_contact_url": CONTATO,
            **campos,
        }
    )


def test_ligado_e_completo_monta_o_envio_com_a_chave_publica_do_par() -> None:
    sender = load_push_sender(_config())
    assert sender is not None
    assert sender.public_key == _sender(_proibido).public_key


def test_desligado_nao_monta_nada_mesmo_com_chave_ruim() -> None:
    assert (
        load_push_sender(_config(push_enabled=False, push_vapid_private_key="ruim"))
        is None
    )


@pytest.mark.parametrize(
    ("campos", "variavel"),
    [
        ({"push_vapid_private_key": None}, "VAPID_PRIVATE_KEY"),
        ({"push_vapid_private_key": "CANARIO"}, "VAPID_PRIVATE_KEY"),
        ({"push_vapid_private_key": CHAVE + "="}, "VAPID_PRIVATE_KEY"),
        ({"push_vapid_private_key": CHAVE_DE_31_BYTES}, "VAPID_PRIVATE_KEY"),
        ({"push_vapid_private_key": "A" * 43}, "VAPID_PRIVATE_KEY"),
        ({"push_contact_url": None}, "CONTACT_URL"),
        ({"push_contact_url": "http://study.example.org"}, "CONTACT_URL"),
        ({"push_contact_url": "https://study.example.org/CANARIO"}, "CONTACT_URL"),
        ({"push_contact_url": "https://study.example.org:8443"}, "CONTACT_URL"),
    ],
)
def test_ligado_pela_metade_nao_sobe_e_o_erro_nao_mostra_o_valor(
    campos: dict[str, object], variavel: str
) -> None:
    with pytest.raises(PushConfigurationError, match=variavel) as erro:
        load_push_sender(_config(**campos))
    assert "CANARIO" not in str(erro.value)
    assert CHAVE not in str(erro.value)
    assert erro.value.__cause__ is None
    assert erro.value.__suppress_context__ or erro.value.__context__ is None


def test_transporte_padrao_nao_repete_nem_le_proxy_do_ambiente(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    criados: list[dict[str, object]] = []
    monkeypatch.setattr(
        httpx2, "HTTPTransport", lambda **opcoes: criados.append(opcoes)
    )
    default_transport()
    assert criados == [{"retries": 0, "trust_env": False}]


def test_a_suite_nunca_alcanca_um_servico_de_push_real() -> None:
    """A guarda de `conftest.py`: esquecer o transporte falso reprova o teste."""
    assert push_sender.default_transport is not default_transport
    sender = PushSender(private_key=CHAVE, contact=CONTATO, clock=lambda: AGORA)
    with pytest.raises(pytest.fail.Exception, match="push real"):
        sender.send(AparelhoDeTeste().alvo, b"{}", ttl=1, topic="t")
    assert load_push_sender(ConfiguracaoDePush()) is None
