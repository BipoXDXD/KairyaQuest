"""Os textos da tela dizem os mesmos tetos que o backend aplica."""

from pathlib import Path

import pytest

from kairyaquest.modules.flashcards.service import (
    MAX_BARALHOS_ATIVOS,
    MAX_CARTOES_ATIVOS,
)
from kairyaquest.modules.missions.domain import MAX_MISSOES_ABERTAS

MENSAGENS = Path(__file__).resolve().parents[2] / "frontend/src/shared/i18n/messages"


@pytest.mark.parametrize(("idioma", "separador"), [("pt-BR", "."), ("en", ",")])
def test_textos_dizem_os_tetos_do_backend(idioma: str, separador: str) -> None:
    texto = (MENSAGENS / f"phase11Limits.{idioma}.ts").read_text(encoding="utf-8")
    cartoes = f"{MAX_CARTOES_ATIVOS:,}".replace(",", separador)

    for teto in (str(MAX_MISSOES_ABERTAS), str(MAX_BARALHOS_ATIVOS), cartoes):
        assert f" {teto} " in texto
