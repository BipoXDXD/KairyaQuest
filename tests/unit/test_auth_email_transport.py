"""Contrato Resend por HTTP falso; nenhuma conexão de rede real."""

import json
from pathlib import Path
from uuid import UUID

import httpx2
import pytest

from kairyaquest.core.config import ConfiguracaoDeEmail
from kairyaquest.modules.users import email_delivery as delivery


def _config() -> ConfiguracaoDeEmail:
    return ConfiguracaoDeEmail(
        _env_file=None,
        email_api_key="re_transport_test",
        email_from="noreply@example.org",
    )


def test_transporte_tem_endpoint_fixo_payload_texto_e_timeout_sem_segredo_no_resultado(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(delivery, "ENDPOINT_RESEND", "https://api.resend.com/emails")
    requests: list[httpx2.Request] = []

    def send(request: httpx2.Request) -> httpx2.Response:
        requests.append(request)
        assert request.method == "POST"
        assert str(request.url) == "https://api.resend.com/emails"
        assert request.headers["Authorization"] == "Bearer re_transport_test"
        assert json.loads(request.content) == {
            "from": "noreply@example.org",
            "to": ["student@example.org"],
            "subject": "Confirme seu e-mail",
            "text": "https://study.example.org/account/verify-email#token=bruto",
        }
        assert request.extensions["timeout"] == {
            "connect": 10.0,
            "read": 10.0,
            "write": 10.0,
            "pool": 10.0,
        }
        return httpx2.Response(200, json={"id": "8d355695-bd8e-47b3-b989-e7377fde3333"})

    sender = delivery.ResendEmailSender(_config(), transport=httpx2.MockTransport(send))
    message = delivery.EmailMessage(
        recipient="student@example.org",
        subject="Confirme seu e-mail",
        body="https://study.example.org/account/verify-email#token=bruto",
    )
    result = sender.send(message)
    assert result.state == delivery.DeliveryState.ACCEPTED
    assert result.provider_id == UUID("8d355695-bd8e-47b3-b989-e7377fde3333")
    assert "bruto" not in repr(result) and "student@example.org" not in repr(result)
    assert "bruto" not in repr(message)
    assert len(requests) == 1


@pytest.mark.parametrize(
    ("status", "body", "want"),
    [
        (429, {}, "temporary_failure"),
        (500, {}, "temporary_failure"),
        (400, {}, "permanent_failure"),
        (302, {}, "permanent_failure"),
        (200, {}, "temporary_failure"),
        (200, {"id": "resposta-com-segredo"}, "temporary_failure"),
        (200, ["unexpected"], "temporary_failure"),
        (200, {"id": 123}, "temporary_failure"),
    ],
)
def test_http_falho_ou_resposta_invalida_tem_estado_seguro_sem_retry_de_transporte(
    status: int, body: object, want: str
) -> None:
    calls = 0

    def send(request: httpx2.Request) -> httpx2.Response:
        nonlocal calls
        calls += 1
        return httpx2.Response(status, json=body)

    sender = delivery.ResendEmailSender(_config(), transport=httpx2.MockTransport(send))
    result = sender.send(
        delivery.EmailMessage(recipient="a@example.org", subject="s", body="secret")
    )
    assert result.state.value == want
    assert result.provider_id is None
    assert "resposta-com-segredo" not in repr(result)
    assert calls == 1


@pytest.mark.parametrize("error_type", [httpx2.ReadTimeout, httpx2.ConnectError])
def test_excecao_do_http_vira_falha_temporaria_sem_vazar_dados(
    error_type: type[httpx2.RequestError],
) -> None:
    def send(request: httpx2.Request) -> httpx2.Response:
        raise error_type("canario-privado", request=request)

    sender = delivery.ResendEmailSender(_config(), transport=httpx2.MockTransport(send))
    result = sender.send(
        delivery.EmailMessage(recipient="a@example.org", subject="s", body="secret")
    )
    assert result.state == delivery.DeliveryState.TEMPORARY_FAILURE
    assert "canario-privado" not in repr(result)


def test_json_malformado_tem_resultado_desconhecido_e_seguro() -> None:
    transport = httpx2.MockTransport(
        lambda request: httpx2.Response(200, content=b"{invalid")
    )
    sender = delivery.ResendEmailSender(_config(), transport=transport)
    assert (
        sender.send(
            delivery.EmailMessage(recipient="a@example.org", subject="s", body="secret")
        ).state
        == delivery.DeliveryState.TEMPORARY_FAILURE
    )


def test_transporte_proprio_ignora_ca_de_ambiente_sem_alcancar_rede_externa(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("SSL_CERT_FILE", str(tmp_path / "ca-inexistente.pem"))
    # A guarda de sessão mantém o endpoint em loopback, porta fechada. O erro
    # esperado é somente de conexão: CA de ambiente não deve ser lida.
    sender = delivery.ResendEmailSender(_config())
    result = sender.send(
        delivery.EmailMessage(recipient="a@example.org", subject="s", body="secret")
    )
    assert result.state == delivery.DeliveryState.TEMPORARY_FAILURE
