"""Os alvos reais de banco não podem alcançar Docker por linked worktree.

Git e Make são reais, em repositórios descartáveis. Só o Docker externo é
substituído: o registro comprova argumentos, ambiente e qualquer efeito tentado.
"""

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

RAIZ = Path(__file__).resolve().parents[2]
DOCKER_FALSO = """#!/usr/bin/env python3
import json
import os
import sys
from pathlib import Path

arguments = sys.argv[1:]
with Path(os.environ['FAKE_DB_DOCKER_LOG']).open('a') as output:
    output.write(json.dumps({
        'args': arguments,
        'platform': os.environ.get('DOCKER_DEFAULT_PLATFORM'),
        **({'git_index': os.environ['GIT_INDEX_FILE']}
           if 'GIT_INDEX_FILE' in os.environ else {}),
    }) + '\\n')
if arguments == ['info', '--format', '{{.OSType}}/{{.Architecture}}']:
    failure = int(os.environ.get('FAKE_DB_DOCKER_INFO_EXIT', '0'))
    if failure:
        sys.exit(failure)
    print(os.environ.get('FAKE_DB_DOCKER_ARCH', 'linux/arm64'))
elif arguments and arguments[0] == 'compose':
    sys.exit(int(os.environ.get('FAKE_DB_DOCKER_EXIT', '0')))
else:
    print('Docker falso: chamada inesperada', file=sys.stderr)
    sys.exit(73)
"""


class RepositorioCanario:
    def __init__(self, base: Path, *, git_separado: bool = False) -> None:
        base.mkdir(parents=True, exist_ok=True)
        self.base = base
        self.principal = base / "principal com espaço"
        self.linked = base / "linked com espaço"
        self.registro = base / "docker.jsonl"
        self.git_dir = (
            base / "metadados separados" if git_separado else self.principal / ".git"
        )
        self.bin = base / "bin"
        self.bin.mkdir()
        docker = self.bin / "docker"
        docker.write_text(DOCKER_FALSO)
        docker.chmod(0o755)
        self.ambiente = {
            chave: valor
            for chave, valor in os.environ.items()
            if not chave.startswith(
                ("GIT_", "KAIRYAQUEST_", "COMPOSE_", "DOCKER_", "FAKE_DB_")
            )
        } | {
            "PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}",
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_SYSTEM": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CEILING_DIRECTORIES": str(base),
            "GIT_OPTIONAL_LOCKS": "0",
            "GIT_TERMINAL_PROMPT": "0",
            "GIT_AUTHOR_NAME": "canario",
            "GIT_AUTHOR_EMAIL": "canario@example.invalid",
            "GIT_COMMITTER_NAME": "canario",
            "GIT_COMMITTER_EMAIL": "canario@example.invalid",
            "FAKE_DB_DOCKER_LOG": str(self.registro),
            "DOCKER_DEFAULT_PLATFORM": "linux/amd64",
            "MAKEFLAGS": "",
        }
        for chave in (
            "MAKEFILES",
            "MFLAGS",
            "BASH_ENV",
            "ENV",
            "PYTHONPATH",
            "PYTHONHOME",
        ):
            self.ambiente.pop(chave, None)
        self.principal.mkdir()
        inicio = ["init", "-q", "-b", "main"]
        if git_separado:
            inicio.extend(["--separate-git-dir", str(self.git_dir)])
        self.git(*inicio)
        self.copiar_runtime(self.principal)
        (self.principal / "volume-sentinela").write_text("volume preservado\n")
        self.git("add", ".")
        self.git("commit", "-qm", "canário de banco")
        self.git("worktree", "add", "-q", "-b", "linked", str(self.linked))

    def git(self, *args: str) -> str:
        return subprocess.check_output(
            ["git", *args],
            cwd=self.principal,
            env=self.ambiente,
            text=True,
            stderr=subprocess.PIPE,
        ).strip()

    def copiar_runtime(self, destino: Path) -> None:
        shutil.copy2(RAIZ / "Makefile", destino / "Makefile")
        scripts = destino / "scripts"
        scripts.mkdir(exist_ok=True)
        for nome in ("docker-build.sh", "check-db-worktree.sh"):
            fonte = RAIZ / "scripts" / nome
            if fonte.exists():
                shutil.copy2(fonte, scripts / nome)

    def executar(
        self,
        alvo: str,
        diretorio: Path,
        extra: dict[str, str] | None = None,
    ) -> subprocess.CompletedProcess[str]:
        self.registro.unlink(missing_ok=True)
        return subprocess.run(
            ["make", "--no-print-directory", alvo],
            cwd=diretorio,
            env=self.ambiente | (extra or {}),
            text=True,
            capture_output=True,
            check=False,
        )

    def chamadas(self) -> list[dict[str, object]]:
        if not self.registro.exists():
            return []
        return [json.loads(linha) for linha in self.registro.read_text().splitlines()]

    def guarda(self, diretorio: Path, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [str(diretorio / "scripts/check-db-worktree.sh"), *args],
            cwd=diretorio,
            env=self.ambiente,
            text=True,
            capture_output=True,
            check=False,
        )

    def sentinelas(self) -> dict[str, bytes]:
        git = self.git_dir
        git_file = self.principal / ".git"
        return {
            str(arquivo.relative_to(self.base)): arquivo.read_bytes()
            for arquivo in [
                *(item for item in git.rglob("*") if item.is_file()),
                self.principal / "volume-sentinela",
                self.linked / "volume-sentinela",
                self.linked / ".git",
                *([git_file] if git_file.is_file() else []),
            ]
        }


class GuardaDoBancoTest(unittest.TestCase):
    def setUp(self) -> None:
        raiz_checkout = RAIZ.resolve()
        raiz_temporaria = (raiz_checkout / ".superpowers/db-guard-tmp").resolve()
        if tmpdir := os.environ.get("TMPDIR"):
            candidata = Path(tmpdir).resolve()
            if candidata.is_relative_to(raiz_checkout):
                raiz_temporaria = candidata
        if not raiz_temporaria.is_relative_to(raiz_checkout):
            raise RuntimeError("temporários fora do checkout")
        raiz_temporaria.mkdir(parents=True, exist_ok=True)
        temporario = tempfile.TemporaryDirectory(
            prefix="db-guard-", dir=raiz_temporaria
        )
        self.addCleanup(temporario.cleanup)
        self.repo = RepositorioCanario(Path(temporario.name))

    def recusa_sem_docker(
        self,
        alvo: str,
        diretorio: Path,
        extra: dict[str, str] | None = None,
    ) -> None:
        antes = self.repo.sentinelas()
        resultado = self.repo.executar(alvo, diretorio, extra)
        self.assertEqual(
            self.repo.chamadas(),
            [],
            f"{alvo} alcançou Docker no checkout recusado: {resultado.stdout}",
        )
        self.assertNotEqual(resultado.returncode, 0, resultado.stdout)
        self.assertTrue(resultado.stderr.strip(), "A recusa precisa explicar o erro")
        self.assertRegex(resultado.stderr, r"(?i)git|worktree|principal")
        self.assertEqual(self.repo.sentinelas(), antes)

    def test_db_up_recusa_linked_antes_ate_da_consulta_ao_daemon(self) -> None:
        self.recusa_sem_docker("db-up", self.repo.linked)

    def test_db_down_recusa_linked_sem_derrubar_o_banco_compartilhado(self) -> None:
        self.recusa_sem_docker("db-down", self.repo.linked)

    def test_guarda_direta_recusa_linked_com_exit_2_e_orientacao(self) -> None:
        antes = self.repo.sentinelas()
        resultado = self.repo.guarda(self.repo.linked)
        self.assertEqual(resultado.returncode, 2)
        self.assertIn("principal", resultado.stderr)
        self.assertEqual(resultado.stdout, "")
        self.assertEqual(self.repo.chamadas(), [])
        self.assertEqual(self.repo.sentinelas(), antes)

    def test_guarda_recusa_argumentos_em_vez_de_ignorar_erro_de_uso(self) -> None:
        antes = self.repo.sentinelas()
        resultado = self.repo.guarda(self.repo.principal, "db-up")
        self.assertEqual(resultado.returncode, 2)
        self.assertIn("argumentos", resultado.stderr)
        self.assertEqual(self.repo.chamadas(), [])
        self.assertEqual(self.repo.sentinelas(), antes)

    def test_principal_preserva_argumentos_arquitetura_e_volume(self) -> None:
        antes = self.repo.sentinelas()
        resultado = self.repo.executar("db-up", self.repo.principal)
        self.assertEqual(resultado.returncode, 0, resultado.stderr)
        self.assertEqual(
            self.repo.chamadas(),
            [
                {
                    "args": ["info", "--format", "{{.OSType}}/{{.Architecture}}"],
                    "platform": "linux/amd64",
                },
                {
                    "args": ["compose", "up", "-d", "--wait", "postgres"],
                    "platform": "linux/arm64",
                },
            ],
        )
        resultado = self.repo.executar("db-down", self.repo.principal)
        self.assertEqual(resultado.returncode, 0, resultado.stderr)
        self.assertEqual(
            self.repo.chamadas(),
            [{"args": ["compose", "down"], "platform": "linux/amd64"}],
        )
        self.assertEqual(self.repo.sentinelas(), antes)

    def test_daemon_amd64_substitui_uma_plataforma_arm64_herdada(self) -> None:
        resultado = self.repo.executar(
            "db-up",
            self.repo.principal,
            {
                "DOCKER_DEFAULT_PLATFORM": "linux/arm64",
                "FAKE_DB_DOCKER_ARCH": "linux/x86_64",
            },
        )
        self.assertEqual(resultado.returncode, 0, resultado.stderr)
        self.assertEqual(
            self.repo.chamadas()[-1],
            {
                "args": ["compose", "up", "-d", "--wait", "postgres"],
                "platform": "linux/amd64",
            },
        )

    def test_erro_docker_nao_vira_sucesso_apos_a_guarda(self) -> None:
        for alvo in ("db-up", "db-down"):
            with self.subTest(alvo=alvo):
                resultado = self.repo.executar(
                    alvo, self.repo.principal, {"FAKE_DB_DOCKER_EXIT": "37"}
                )
                self.assertNotEqual(resultado.returncode, 0)
                self.assertIn("37", resultado.stderr)
                self.assertEqual(
                    self.repo.chamadas()[-1]["args"],
                    ["compose", "up", "-d", "--wait", "postgres"]
                    if alvo == "db-up"
                    else ["compose", "down"],
                )

    def test_falha_na_consulta_ao_daemon_impede_compose(self) -> None:
        resultado = self.repo.executar(
            "db-up", self.repo.principal, {"FAKE_DB_DOCKER_INFO_EXIT": "29"}
        )
        self.assertNotEqual(resultado.returncode, 0)
        self.assertEqual(
            self.repo.chamadas(),
            [
                {
                    "args": ["info", "--format", "{{.OSType}}/{{.Architecture}}"],
                    "platform": "linux/amd64",
                }
            ],
        )

    def test_alias_canonico_do_principal_permite_os_dois_alvos(self) -> None:
        alias = self.repo.base / "atalho com espaço"
        alias.symlink_to(self.repo.principal, target_is_directory=True)
        for alvo in ("db-up", "db-down"):
            with self.subTest(alvo=alvo):
                resultado = self.repo.executar(alvo, alias)
                self.assertEqual(resultado.returncode, 0, resultado.stderr)
                self.assertTrue(self.repo.chamadas())

    def test_alias_do_linked_nao_transforma_o_checkout_em_principal(self) -> None:
        alias = self.repo.base / "atalho linked"
        alias.symlink_to(self.repo.linked, target_is_directory=True)
        for alvo in ("db-up", "db-down"):
            with self.subTest(alvo=alvo):
                self.recusa_sem_docker(alvo, alias)

    def test_git_file_legitimo_permite_principal_e_recusa_linked(self) -> None:
        self.repo = RepositorioCanario(self.repo.base / "separado", git_separado=True)
        self.assertTrue((self.repo.principal / ".git").is_file())
        for alvo in ("db-up", "db-down"):
            with self.subTest(alvo=alvo):
                antes = self.repo.sentinelas()
                resultado = self.repo.executar(alvo, self.repo.principal)
                self.assertEqual(resultado.returncode, 0, resultado.stderr)
                self.assertTrue(self.repo.chamadas())
                self.assertEqual(self.repo.sentinelas(), antes)
                self.recusa_sem_docker(alvo, self.repo.linked)

    def test_metadados_ausentes_recusam_antes_de_docker(self) -> None:
        destino = self.repo.base / "sem repositório"
        destino.mkdir()
        self.repo.copiar_runtime(destino)
        # Todo scratch local está dentro do projeto real. A fronteira inválida
        # impede que Git suba até ele, inclusive se a guarda isolar GIT_CEILING_*.
        (destino / ".git").write_text("gitdir: metadados-inexistentes\n")
        for alvo in ("db-up", "db-down"):
            with self.subTest(alvo=alvo):
                self.recusa_sem_docker(alvo, destino)

    def test_bare_nao_e_um_checkout_principal_permitido(self) -> None:
        destino = self.repo.base / "bare.git"
        self.repo.git("init", "-q", "--bare", str(destino))
        self.repo.copiar_runtime(destino)
        antes = {str(p): p.read_bytes() for p in destino.rglob("*") if p.is_file()}
        for alvo in ("db-up", "db-down"):
            with self.subTest(alvo=alvo):
                self.recusa_sem_docker(alvo, destino)
        self.assertEqual(
            {str(p): p.read_bytes() for p in destino.rglob("*") if p.is_file()}, antes
        )

    def test_falha_git_nao_libera_os_comandos(self) -> None:
        git = self.repo.bin / "git"
        git.write_text(
            "#!/bin/sh\nprintf 'consulta Git indisponível\\n' >&2\nexit 42\n"
        )
        git.chmod(0o755)
        for alvo in ("db-up", "db-down"):
            with self.subTest(alvo=alvo):
                self.recusa_sem_docker(alvo, self.repo.principal)

    def test_git_ausente_recusa_com_erro_util_sem_docker(self) -> None:
        for nome in (
            "make",
            "python3",
            "env",
            "bash",
            "dirname",
            "pwd",
            "readlink",
            "realpath",
        ):
            executavel = shutil.which(nome)
            if executavel is not None:
                (self.repo.bin / nome).symlink_to(executavel)
        for alvo in ("db-up", "db-down"):
            with self.subTest(alvo=alvo):
                self.recusa_sem_docker(
                    alvo, self.repo.principal, {"PATH": str(self.repo.bin)}
                )

    def test_descoberta_do_principal_em_subdiretorio_nao_exige_cwd_na_raiz(
        self,
    ) -> None:
        subdir = self.repo.principal / "pasta interna"
        subdir.mkdir()
        antes = self.repo.sentinelas()
        resultado = subprocess.run(
            [str(self.repo.principal / "scripts/check-db-worktree.sh")],
            cwd=subdir,
            env=self.repo.ambiente,
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(resultado.returncode, 0, resultado.stderr)
        self.assertEqual(resultado.stdout, "")
        self.assertEqual(self.repo.chamadas(), [])
        self.assertEqual(self.repo.sentinelas(), antes)

    def test_contexto_git_de_hook_nao_troca_repositorio_e_chega_ao_docker(self) -> None:
        alheio = self.repo.base / "canário alheio"
        self.repo.git("init", "-q", "-b", "main", str(alheio))
        (alheio / "sentinela").write_text("canário alheio intacto\n")
        self.repo.git("-C", str(alheio), "add", ".")
        self.repo.git("-C", str(alheio), "commit", "-qm", "canário alheio")
        config = self.repo.base / "config-externa"
        config.write_text("[core]\n\tbare = true\n")
        index = str(self.repo.base / "índice alternativo")
        extra = {
            "GIT_DIR": str(alheio / ".git"),
            "GIT_COMMON_DIR": str(alheio / ".git"),
            "GIT_WORK_TREE": str(alheio),
            "GIT_INDEX_FILE": index,
            "GIT_CONFIG_GLOBAL": str(config),
            "GIT_CONFIG_SYSTEM": str(config),
            "GIT_CONFIG_COUNT": "1",
            "GIT_CONFIG_KEY_0": "core.bare",
            "GIT_CONFIG_VALUE_0": "true",
        }
        antes = {str(p): p.read_bytes() for p in alheio.rglob("*") if p.is_file()}
        for alvo in ("db-up", "db-down"):
            with self.subTest(alvo=alvo):
                resultado = self.repo.executar(alvo, self.repo.principal, extra)
                self.assertEqual(resultado.returncode, 0, resultado.stderr)
                self.assertEqual(self.repo.chamadas()[-1]["git_index"], index)
                self.recusa_sem_docker(alvo, self.repo.linked, extra)
        self.assertEqual(
            {str(p): p.read_bytes() for p in alheio.rglob("*") if p.is_file()}, antes
        )
        self.assertFalse(Path(index).exists())

    def test_a_fixture_isola_git_herdado_sem_alterar_o_canario_alheio(self) -> None:
        antes = self.repo.sentinelas()
        index = self.repo.base / "indice-da-fixture-alheia"
        contexto = {
            "GIT_DIR": str(self.repo.git_dir),
            "GIT_COMMON_DIR": str(self.repo.git_dir),
            "GIT_WORK_TREE": str(self.repo.principal),
            "GIT_INDEX_FILE": str(index),
            "GIT_CONFIG_COUNT": "1",
            "GIT_CONFIG_KEY_0": "core.bare",
            "GIT_CONFIG_VALUE_0": "true",
        }
        with patch.dict(os.environ, contexto):
            novo = RepositorioCanario(self.repo.base / "fixture independente")
            resultado = novo.executar("db-up", novo.principal)
            self.assertEqual(resultado.returncode, 0, resultado.stderr)
            self.assertEqual(novo.ambiente.get("HOME"), os.environ.get("HOME"))
            self.assertNotIn("git_index", novo.chamadas()[-1])
        self.assertEqual(self.repo.sentinelas(), antes)
        self.assertFalse(index.exists())


class TemporariosDaFixtureTest(unittest.TestCase):
    def setUp(self) -> None:
        temporario = tempfile.TemporaryDirectory(
            prefix=".db-guard-confinamento-", dir=RAIZ
        )
        self.addCleanup(temporario.cleanup)
        self.base = Path(temporario.name)
        self.projeto = RepositorioCanario(self.base / "projeto").principal
        self.alheio = self.base / "scratch alheio"
        self.alheio.mkdir()
        (self.alheio / "sentinela").write_text("scratch alheio preservado\n")

    def arquivos_alheios(self) -> dict[str, bytes | None]:
        return {
            str(arquivo.relative_to(self.alheio)): (
                arquivo.read_bytes() if arquivo.is_file() else None
            )
            for arquivo in self.alheio.rglob("*")
        }

    def criar_fixture(self, tmpdir: Path) -> GuardaDoBancoTest:
        caso = GuardaDoBancoTest()
        self.addCleanup(caso.doCleanups)
        with (
            patch(f"{__name__}.RAIZ", self.projeto),
            patch.dict(os.environ, {"TMPDIR": str(tmpdir)}),
        ):
            caso.setUp()
        return caso

    def test_tmpdir_alheio_nao_recebe_canarios_nem_altera_arquivos(self) -> None:
        antes = self.arquivos_alheios()
        caso = self.criar_fixture(self.alheio)
        self.assertTrue(
            caso.repo.base.resolve().is_relative_to(self.projeto.resolve()),
            f"canário escapou do checkout simulado: {caso.repo.base}",
        )
        self.assertEqual(self.arquivos_alheios(), antes)

    def test_override_tmpdir_interno_continua_sendo_usado(self) -> None:
        interno = self.projeto / "scratch próprio"
        caso = self.criar_fixture(interno)
        self.assertEqual(caso.repo.base.parent.resolve(), interno.resolve())

    def test_scratch_padrao_por_symlink_alheio_recusa_antes_de_criar(self) -> None:
        interno = self.projeto / ".superpowers"
        interno.symlink_to(self.alheio, target_is_directory=True)
        antes = self.arquivos_alheios()
        with self.assertRaisesRegex(RuntimeError, "fora do checkout"):
            self.criar_fixture(self.alheio)
        self.assertEqual(self.arquivos_alheios(), antes)

    def test_ledger_compartilhado_nao_impede_scratch_proprio(self) -> None:
        interno = self.projeto / ".superpowers"
        interno.mkdir()
        (interno / "sdd").symlink_to(self.alheio, target_is_directory=True)
        antes = self.arquivos_alheios()
        try:
            caso = self.criar_fixture(self.alheio)
        except RuntimeError as erro:
            self.fail(f"ledger compartilhado legítimo bloqueou a fixture: {erro}")
        self.assertTrue(caso.repo.base.resolve().is_relative_to(self.projeto.resolve()))
        self.assertEqual(self.arquivos_alheios(), antes)


if __name__ == "__main__":
    unittest.main()
