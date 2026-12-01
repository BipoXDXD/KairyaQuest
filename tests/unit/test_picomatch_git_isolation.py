"""As fixtures Git do backport nao podem modificar o repositorio do hook.

Executa as duas fixtures reais em processos com GIT_DIR e GIT_INDEX_FILE
apontando para uma sentinela descartavel. Remover o isolamento de qualquer
fixture deve reprovar por alteracao de config, HEAD ou indice da sentinela,
ou por falha da propria fixture. Nenhum comando aponta ao Git do projeto.
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest

FIXTURES = Path(__file__).with_name("test_picomatch_backport.py")
EXECUTAR_FIXTURE = """
import runpy
import sys
import unittest

namespace = runpy.run_path(sys.argv[1])
suite = unittest.defaultTestLoader.loadTestsFromTestCase(namespace[sys.argv[2]])
if suite.countTestCases() == 0:
    raise RuntimeError("a fixture selecionada nao executou testes")
result = unittest.TextTestRunner().run(suite)
sys.exit(0 if result.wasSuccessful() else 1)
"""


def _ambiente_isolado() -> dict[str, str]:
    ambiente = {
        chave: valor
        for chave, valor in os.environ.items()
        if not chave.startswith("GIT_")
    }
    ambiente.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
    return ambiente


def _git(repo: Path, *args: str) -> str:
    return subprocess.check_output(
        ["git", "-C", str(repo), *args],
        env=_ambiente_isolado(),
        text=True,
        stderr=subprocess.PIPE,
        timeout=20,
    ).strip()


def _criar_sentinela(repo: Path) -> None:
    repo.mkdir()
    _git(repo, "init", "--quiet", "--initial-branch=main")
    arquivo = repo / "sentinela.txt"
    arquivo.write_text("conteudo commitado\n")
    _git(repo, "add", "--", arquivo.name)
    arvore = _git(repo, "write-tree")
    head = _git(
        repo,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit-tree",
        arvore,
        "-m",
        "sentinela",
    )
    _git(repo, "update-ref", "HEAD", head)
    # O indice tem uma edicao legitima ainda nao commitada: nao basta
    # preservar o commit e substitui-lo por um indice limpo.
    arquivo.write_text("conteudo staged preservado\n")
    _git(repo, "add", "--", arquivo.name)


def _estado(git_dir: Path, git_comum: Path) -> dict[str, bytes]:
    return {
        "config": (git_comum / "config").read_bytes(),
        "HEAD": (git_dir / "HEAD").read_bytes(),
        "ref-main": (git_comum / "refs/heads/main").read_bytes(),
        "index": (git_dir / "index").read_bytes(),
    }


@pytest.mark.parametrize("classe", ["IndiceGit", "IdentidadeLocalECI"])
@pytest.mark.parametrize("tipo", ["principal", "linked-worktree"])
def test_fixtures_git_preservam_o_repositorio_externo_do_hook(
    tmp_path: Path, classe: str, tipo: str
) -> None:
    sentinela = tmp_path / "sentinela"
    _criar_sentinela(sentinela)
    git_comum = sentinela / ".git"
    git_dir = git_comum
    if tipo == "linked-worktree":
        linked = tmp_path / "linked"
        _git(sentinela, "worktree", "add", "--quiet", "--detach", str(linked))
        git_dir = Path(_git(linked, "rev-parse", "--absolute-git-dir"))
        (linked / "sentinela.txt").write_text("conteudo staged preservado\n")
        _git(linked, "add", "--", "sentinela.txt")
    antes = _estado(git_dir, git_comum)
    ambiente = _ambiente_isolado()
    ambiente.update(
        GIT_DIR=str(git_dir),
        GIT_INDEX_FILE=str(git_dir / "index"),
    )

    resultado = subprocess.run(
        [sys.executable, "-c", EXECUTAR_FIXTURE, str(FIXTURES), classe],
        cwd=tmp_path,
        env=ambiente,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )

    assert _estado(git_dir, git_comum) == antes, resultado.stdout + resultado.stderr
    assert resultado.returncode == 0, resultado.stdout + resultado.stderr
