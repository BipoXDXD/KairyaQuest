"""`core/` e a camada de baixo: nao importa nenhum modulo de funcionalidade."""

import ast
from pathlib import Path

import pytest

import kairyaquest.core

NUCLEO = Path(kairyaquest.core.__file__).parent
PROIBIDO = "kairyaquest.modules"


def _e_proibido(nome: str) -> bool:
    return nome == PROIBIDO or nome.startswith(f"{PROIBIDO}.")


def imports_proibidos(fonte: str, pacote: str = "kairyaquest.core") -> set[str]:
    """Nomes absolutos sob `kairyaquest.modules` que `fonte` importa.

    `pacote` e o pacote do proprio arquivo, para resolver o import relativo.
    Cobre `import a.b`, `from a import b` (o `b` pode ser um submodulo, entao
    `a.b` tambem conta) e `from ..x import y`. A prova e de imports estaticos:
    chamadas a `importlib.import_module` e `__import__` ficam fora deste AST.
    """
    achados: set[str] = set()
    for no in ast.walk(ast.parse(fonte)):
        if isinstance(no, ast.Import):
            achados.update(a.name for a in no.names if _e_proibido(a.name))
        elif isinstance(no, ast.ImportFrom):
            base = no.module or ""
            if no.level:
                partes = pacote.split(".")
                raiz = ".".join(partes[: len(partes) - (no.level - 1)])
                base = f"{raiz}.{base}" if base else raiz
            candidatos = {base, *(f"{base}.{a.name}" for a in no.names)}
            achados.update(c for c in candidatos if _e_proibido(c))
    return achados


@pytest.mark.parametrize(
    ("fonte", "esperado"),
    [
        ("import kairyaquest.modules.missions", {"kairyaquest.modules.missions"}),
        (
            "from kairyaquest.modules.missions import x",
            {"kairyaquest.modules.missions", "kairyaquest.modules.missions.x"},
        ),
        ("from kairyaquest import modules", {"kairyaquest.modules"}),
        ("from kairyaquest import modules as m", {"kairyaquest.modules"}),
        ("from .. import modules", {"kairyaquest.modules"}),
        (
            "from ..modules import missions",
            {"kairyaquest.modules", "kairyaquest.modules.missions"},
        ),
        (
            "from ..modules.missions import x",
            {"kairyaquest.modules.missions", "kairyaquest.modules.missions.x"},
        ),
        ("from kairyaquest.core import erros", set()),
        ("from . import erros", set()),
        ("import kairyaquest.modulesx", set()),
        ("import os", set()),
        (
            "import os, kairyaquest.modules.missions as m, "
            "kairyaquest.modules.tutoring as t",
            {"kairyaquest.modules.missions", "kairyaquest.modules.tutoring"},
        ),
        (
            "from kairyaquest import modules as m, core as c, modulesx as x",
            {"kairyaquest.modules"},
        ),
        (
            "from kairyaquest.modules import missions as m, tutoring as t",
            {
                "kairyaquest.modules",
                "kairyaquest.modules.missions",
                "kairyaquest.modules.tutoring",
            },
        ),
        (
            "from .. import modules as m, core as c",
            {"kairyaquest.modules"},
        ),
        ("import kairyaquest.modulesx.missions as m", set()),
        ("from kairyaquest.modulesx import missions", set()),
        ("from kairyaquest import modules_extra", set()),
    ],
)
def test_imports_proibidos_pega_cada_forma(fonte: str, esperado: set[str]) -> None:
    # Um conjunto maior tambem e defeito: acusaria uma dependencia inexistente.
    assert imports_proibidos(fonte) == esperado


def test_import_relativo_num_subpacote_sobe_do_pacote_do_arquivo() -> None:
    """`..` a partir de `kairyaquest.core.sub` e `kairyaquest.core`, nao a raiz."""
    assert imports_proibidos("from .. import modules", "kairyaquest.core.sub") == set()
    assert imports_proibidos("from ... import modules", "kairyaquest.core.sub") == {
        "kairyaquest.modules"
    }


def test_nenhum_arquivo_de_core_importa_um_modulo() -> None:
    """A direcao e `modules -> core`, nunca o contrario (ARCHITECTURE,
    `core/`). Um erro que depende de tipo de um modulo mora nesse modulo, como
    `AvaliacaoFalhouError` (usa `FalhaDaAvaliacao`) em `evaluation/`."""
    arquivos = sorted(NUCLEO.rglob("*.py"))
    assert arquivos
    for arquivo in arquivos:
        relativo = arquivo.relative_to(NUCLEO).parent.parts
        pacote = ".".join(("kairyaquest", "core", *relativo))
        proibidos = imports_proibidos(arquivo.read_text(), pacote)
        assert proibidos == set(), f"{arquivo.relative_to(NUCLEO)} importa {proibidos}"
