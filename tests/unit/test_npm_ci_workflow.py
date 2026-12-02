"""Os dois preparos npm do CI usam um comando estatico sem lifecycle automatico.

O contrato e estreito: somente os passos nominais de check-web/check-e2e,
comando simples npm ci e as tres flags previstas. Nao interpreta Bash geral,
scripts indiretos ou outros jobs; mudar essa forma exige revisar o contrato.
O YAML e lido pelo loader seguro do pre-commit ja pinado no grupo dev.
"""

import json
import re
import shlex
from collections.abc import Callable
from importlib import import_module
from pathlib import Path

import pytest

# pre-commit nao publica stubs: a fronteira do loader pinado e um objeto
# desconhecido, validado abaixo antes de qualquer acesso ao workflow.
yaml_load: Callable[[str], object] = import_module("pre_commit.yaml").yaml_load

RAIZ = Path(__file__).resolve().parents[2]
WORKFLOW = RAIZ / ".github/workflows/quality.yml"
PASSO = "Instalar dependencias do frontend"
JOBS = ("check-web", "check-e2e")
FLAGS = frozenset({"--ignore-scripts", "--no-audit", "--no-fund"})
COMANDO_ESTATICO = re.compile(
    r"[ \t]*npm[ \t]+ci"
    r"""(?:[ \t]+(?:--[a-z-]+|'--[a-z-]+'|"--[a-z-]+"))*"""
    r"(?:[ \t]+#.*)?[ \t]*"
)


def argv_da_instalacao(texto: str, job: str) -> tuple[str, ...]:
    """Retorna o argv estatico ou recusa com o job/passo e a causa."""
    onde = f".github/workflows/quality.yml:{job}/{PASSO}"
    try:
        documento: object = yaml_load(texto)
    except Exception as erro:
        raise ValueError(f"{onde}: YAML invalido: {erro}") from erro
    if not isinstance(documento, dict):
        raise ValueError(f"{onde}: workflow precisa ser um objeto")
    jobs = documento.get("jobs")
    if not isinstance(jobs, dict) or not isinstance(jobs.get(job), dict):
        raise ValueError(f"{onde}: job ausente ou invalido")
    passos = jobs[job].get("steps")
    if not isinstance(passos, list) or any(not isinstance(p, dict) for p in passos):
        raise ValueError(f"{onde}: steps precisa ser uma lista de objetos")
    encontrados = [p for p in passos if p.get("name") == PASSO]
    if len(encontrados) != 1:
        raise ValueError(
            f"{onde}: esperado um passo nominal, encontrados {len(encontrados)}"
        )
    passo = encontrados[0]
    if passo.get("working-directory") != "frontend":
        raise ValueError(f"{onde}: working-directory precisa ser frontend")
    comando = passo.get("run")
    if not isinstance(comando, str):
        raise ValueError(f"{onde}: run precisa ser texto")
    if "\r" in comando:
        raise ValueError(f"{onde}: CR decodificado no run fora do contrato estatico")

    # Aceita continuacao apenas entre argumentos estaticos; nao une aspas ou
    # comentarios. Validar a forma antes do shlex evita tratar # colado a um
    # argumento como comentario, sem construir um interpretador de Bash.
    if any(linha.endswith("\\") and "#" in linha for linha in comando.split("\n")):
        raise ValueError(f"{onde}: continuacao com comentario fora do contrato")
    comando = re.sub(r"[ \t]+\\\n[ \t]*", " ", comando)
    instrucoes = [
        linha
        for linha in comando.split("\n")
        if linha.strip(" \t") and not linha.lstrip(" \t").startswith("#")
    ]
    if len(instrucoes) != 1 or not COMANDO_ESTATICO.fullmatch(instrucoes[0]):
        raise ValueError(f"{onde}: esperado um unico comando estatico npm ci")
    argv = shlex.split(instrucoes[0], comments=True)
    invalidos = [arg for arg in argv[2:] if arg not in FLAGS]
    if invalidos:
        raise ValueError(f"{onde}: argumento/forma nao suportada: {invalidos!r}")
    if "--ignore-scripts" not in argv[2:]:
        raise ValueError(f"{onde}: falta --ignore-scripts no comando npm ci")
    return tuple(argv)


def _workflow(run: str) -> str:
    return (
        "jobs:\n"
        "  check-web:\n"
        "    steps:\n"
        f"      - name: {PASSO}\n"
        "        working-directory: frontend\n"
        f"        run: {run}\n"
    )


@pytest.mark.parametrize("job", JOBS)
def test_instalacao_real_do_ci_nao_executa_scripts_automaticos(job: str) -> None:
    argv = argv_da_instalacao(WORKFLOW.read_text(encoding="utf-8"), job)
    assert argv == ("npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund")


@pytest.mark.parametrize(
    ("run", "esperado"),
    [
        (
            "npm ci --ignore-scripts --no-audit --no-fund",
            ("npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"),
        ),
        (
            "npm ci '--ignore-scripts'",
            ("npm", "ci", "--ignore-scripts"),
        ),
        (
            '"npm ci --ignore-scripts"',
            ("npm", "ci", "--ignore-scripts"),
        ),
        (
            ">-\n          npm ci\n"
            "          --no-audit --ignore-scripts\n          --no-fund",
            ("npm", "ci", "--no-audit", "--ignore-scripts", "--no-fund"),
        ),
        (
            "|\n          npm ci \\\n          --ignore-scripts",
            ("npm", "ci", "--ignore-scripts"),
        ),
        (
            "|\n          # npm ci sem flags e apenas comentario\n"
            "          npm ci --ignore-scripts # --ignore-scripts=false\n"
            "          # echo nao e executado aqui",
            ("npm", "ci", "--ignore-scripts"),
        ),
    ],
    ids=[
        "canonico",
        "aspas-shell",
        "aspas-yaml",
        "folded",
        "continuacao",
        "comentarios",
    ],
)
def test_argv_efetivo_do_comando_estatico(run: str, esperado: tuple[str, ...]) -> None:
    assert argv_da_instalacao(_workflow(run), "check-web") == esperado


def test_crlf_do_arquivo_yaml_nao_e_cr_decodificado_no_run() -> None:
    texto = _workflow("npm ci --ignore-scripts").replace("\n", "\r\n")
    assert argv_da_instalacao(texto, "check-web") == ("npm", "ci", "--ignore-scripts")


@pytest.mark.parametrize(
    "run",
    [
        "npm ci",
        "npm ci # --ignore-scripts",
        "|\n          npm ci # --ignore-scripts",
        "npm ci --ignore-scripts=false",
        "npm ci --ignore-scripts --ignore-scripts=false",
        "npm ci -- --ignore-scripts",
        "echo 'npm ci --ignore-scripts'",
        "npm ci; echo --ignore-scripts",
        "npm ci && echo --ignore-scripts",
        "|\n          npm ci\n          echo --ignore-scripts",
        "|\n          cat <<'EOF'\n          npm ci --ignore-scripts\n          EOF",
        "|\n          # npm ci --ignore-scripts",
        'npm ci "--ignore-scripts$(echo surpresa)"',
        "npm ci '--ignore-scripts",
        "npm ci --ignore-scripts#literal",
        "|\n          npm ci '--ignore-\\\n          scripts'",
        "|\n          npm ci --ignore-scripts # comentario \\\n          npm ci",
        json.dumps("npm ci " + chr(92) + "\r\n --ignore-scripts"),
        json.dumps("npm ci --ignore-scripts\u0085# literal"),
        json.dumps("npm ci --ignore-scripts\n\u0085# literal"),
    ],
    ids=[
        "sem-flag",
        "flag-comentario-yaml",
        "flag-comentario-shell",
        "flag-falsa",
        "flag-contraditoria",
        "flag-depois-delimitador",
        "echo-nao-e-npm",
        "flag-de-outro-comando",
        "flag-depois-and",
        "sem-continuacao",
        "heredoc-nao-e-npm",
        "somente-comentario",
        "substituicao-dinamica",
        "aspas-incompletas",
        "hash-colado-nao-e-comentario",
        "continuacao-dentro-de-aspas",
        "comentario-nao-continua-segundo-comando",
        "crlf-decodificado-nao-e-continuacao",
        "nel-decodificado-nao-e-quebra-shell",
        "nel-antes-do-hash-nao-e-comentario",
    ],
)
def test_texto_nao_pode_simular_instalacao_segura(run: str) -> None:
    with pytest.raises(ValueError, match="check-web/Instalar dependencias do frontend"):
        argv_da_instalacao(_workflow(run), "check-web")


@pytest.mark.parametrize(
    ("texto", "motivo"),
    [
        ("jobs: [", "YAML invalido"),
        ("[]", "workflow precisa ser um objeto"),
        ("{}", "job ausente ou invalido"),
        ("jobs: {check-web: []}", "job ausente ou invalido"),
        ("jobs: {check-web: {steps: {}}}", "steps precisa ser uma lista"),
        ("jobs: {check-web: {steps: [1]}}", "steps precisa ser uma lista"),
        ("jobs: {check-web: {steps: []}}", "encontrados 0"),
        (
            _workflow("npm ci --ignore-scripts").replace(
                "working-directory: frontend", "working-directory: outro"
            ),
            "working-directory precisa ser frontend",
        ),
        (_workflow("false"), "run precisa ser texto"),
        (
            _workflow("npm ci --ignore-scripts").replace(
                "        run: npm ci --ignore-scripts\n", ""
            ),
            "run precisa ser texto",
        ),
    ],
    ids=[
        "yaml-invalido",
        "raiz-invalida",
        "jobs-ausentes",
        "job-invalido",
        "steps-invalido",
        "step-nao-objeto",
        "passo-ausente",
        "diretorio-alterado",
        "run-nao-texto",
        "run-ausente",
    ],
)
def test_estrutura_invalida_nao_aprova_por_ausencia(texto: str, motivo: str) -> None:
    with pytest.raises(ValueError, match=motivo) as erro:
        argv_da_instalacao(texto, "check-web")
    assert "check-web/Instalar dependencias do frontend" in str(erro.value)


def test_passo_nominal_duplicado_precisa_de_diagnostico() -> None:
    texto = _workflow("npm ci --ignore-scripts")
    texto += f"      - name: {PASSO}\n        run: npm ci --ignore-scripts\n"
    with pytest.raises(ValueError, match="encontrados 2"):
        argv_da_instalacao(texto, "check-web")


def test_comentario_e_string_de_outro_campo_nao_suprem_passo_ausente() -> None:
    texto = (
        "# npm ci --ignore-scripts\n"
        "jobs:\n  check-web:\n    steps:\n"
        "      - name: Mensagem\n"
        f"        with: {{exemplo: '{PASSO}; npm ci --ignore-scripts'}}\n"
        "        run: echo 'npm ci --ignore-scripts'\n"
    )
    with pytest.raises(ValueError, match="encontrados 0"):
        argv_da_instalacao(texto, "check-web")
