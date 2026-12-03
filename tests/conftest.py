"""Guardas que valem para a suite inteira, unidade e integracao."""

from collections.abc import Iterator

import pytest

from kairyaquest.modules.tutoring import groq_provider

# A porta 9 e a do servico "discard", fechada em qualquer maquina de
# desenvolvimento e no runner do CI: uma conexao ali e recusada na hora.
GROQ_INALCANCAVEL = "http://127.0.0.1:9"


@pytest.fixture(autouse=True, scope="session")
def _nenhum_teste_alcanca_a_api_real_do_groq() -> Iterator[None]:
    """Aponta `groq_provider.ENDPOINT_GROQ` para uma porta fechada na suite inteira.

    Protege contra uma chave posta por engano no ambiente ou no .env local, e
    contra o `pre-push`, que exporta toda `KAIRYAQUEST_*` do .env para o
    worktree do gate (docs/QUALITY.md s6). Sem esta guarda, um teste que
    esquecesse de trocar o provedor pelo servidor falso faria uma chamada real
    a `api.groq.com` -- e passaria, o que e pior. Com ela, o esquecimento vira
    erro de conexao.
    """
    with pytest.MonkeyPatch.context() as guarda:
        guarda.setattr(groq_provider, "ENDPOINT_GROQ", GROQ_INALCANCAVEL)
        yield
