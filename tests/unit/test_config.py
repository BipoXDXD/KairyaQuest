"""A configuracao vem do ambiente, sem valor embutido para credencial."""

import os
import re
import uuid
from pathlib import Path

import pytest
from pydantic import SecretStr, ValidationError

from kairyaquest.core.config import (
    ConfiguracaoDeAuth,
    ConfiguracaoDeEmail,
    ConfiguracaoDeOperacao,
    Settings,
)
from kairyaquest.core.configuracao_de_teste import ConfiguracaoDeTeste

# A raiz do repositorio, onde mora o `.env.example`.
RAIZ = Path(__file__).resolve().parents[2]


def test_le_a_url_do_banco_do_ambiente(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_DATABASE_URL", "postgresql+psycopg://u:p@h:55432/d")
    monkeypatch.delenv("KAIRYAQUEST_TEST_DATABASE_URL", raising=False)
    # Sem o chdir, este teste le o .env real do repositorio: com
    # extra="forbid" ativo, qualquer chave KAIRYAQUEST_* que alguem acrescente
    # la derruba este teste por um motivo que ele nao afirma testar.
    monkeypatch.chdir(tmp_path)
    settings = Settings()
    assert settings.database_url == "postgresql+psycopg://u:p@h:55432/d"


def test_falha_quando_a_url_do_banco_nao_esta_no_ambiente(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("KAIRYAQUEST_DATABASE_URL", raising=False)
    monkeypatch.delenv("KAIRYAQUEST_TEST_DATABASE_URL", raising=False)
    # O Settings le ".env" (caminho relativo) do diretorio de trabalho. Sem
    # o chdir, o .env real do repositorio (README s4) esconderia a
    # falta de configuracao e o teste pararia de testar o que promete.
    monkeypatch.chdir(tmp_path)
    with pytest.raises(ValidationError) as erro:
        Settings()
    assert [(e["loc"], e["type"]) for e in erro.value.errors()] == [
        (("database_url",), "missing")
    ]


def test_runtime_aceita_dotenv_compartilhado_sem_validar_chaves_de_teste(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("KAIRYAQUEST_DATABASE_URL", raising=False)
    monkeypatch.chdir(tmp_path)
    (tmp_path / ".env").write_text(
        "KAIRYAQUEST_DATABASE_URL=postgresql+psycopg://u:p@h:55432/d\n"
        "KAIRYAQUEST_TEST_DATABASE_URL=valor-que-o-runtime-ignora\n"
        "KAIRYAQUEST_E2E_PORT_OFFSET=fora-da-faixa\n"
    )
    assert Settings().database_url.endswith("/d")


def test_configuracao_de_teste_exige_sua_propria_url(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("KAIRYAQUEST_DATABASE_URL", "postgresql+psycopg://u:p@h:55432/d")
    monkeypatch.delenv("KAIRYAQUEST_TEST_DATABASE_URL", raising=False)
    monkeypatch.chdir(tmp_path)

    with pytest.raises(ValidationError) as erro:
        ConfiguracaoDeTeste()
    assert [(e["loc"], e["type"]) for e in erro.value.errors()] == [
        (("test_database_url",), "missing")
    ]


def test_falha_quando_ha_variavel_desconhecida_no_env(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Variavel desconhecida no .env e erro, nao e ignorada em silencio.

    Sem essa politica, digitar "KAIRYAQUEST_DATABSE_URL" (sem o "E") no .env
    faria o pydantic engolir a variavel desconhecida e reportar a de sempre
    como ausente -- apontando para o lugar errado do defeito real.

    O arquivo .env precisa existir de verdade neste teste (nao basta
    monkeypatch.setenv): a fonte que le variaveis do os.environ diretamente
    descarta em silencio qualquer chave com o prefixo que nao bate com um
    campo declarado, sem chegar a validacao. So a fonte que le o arquivo
    .env repassa chaves desconhecidas como "extra", que e o que o
    extra="forbid" (padrao do pydantic, sem extra="ignore" aqui) rejeita.
    Isso foi confirmado rodando os dois casos manualmente antes de escrever
    este teste.
    """
    monkeypatch.chdir(tmp_path)
    (tmp_path / ".env").write_text(
        "KAIRYAQUEST_DATABASE_URL=postgresql+psycopg://u:p@h:55432/d\n"
        "KAIRYAQUEST_TEST_DATABASE_URL=postgresql+psycopg://u:p@h:55432/t\n"
        "KAIRYAQUEST_VARIAVEL_INEXISTENTE=qualquer-coisa\n"
    )
    with pytest.raises(ValueError):
        Settings()


_BANCOS = (
    "KAIRYAQUEST_DATABASE_URL=postgresql+psycopg://u:p@h:55432/d\n"
    "KAIRYAQUEST_TEST_DATABASE_URL=postgresql+psycopg://u:p@h:55432/t\n"
)


def test_variavel_desconhecida_so_no_ambiente_do_processo_e_ignorada(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Limite conhecido (pendencia 12/151): o `extra="forbid"` so vale para arquivo.

    O caso do arquivo esta em `test_falha_quando_ha_variavel_desconhecida_no_env`.
    Este teste FIXA o outro lado: se um dia a variavel solta no ambiente passar
    a ser erro, ele falha e o limite se reavalia.
    """
    for chave in list(os.environ):
        if chave.startswith("KAIRYAQUEST_"):
            monkeypatch.delenv(chave, raising=False)
    monkeypatch.chdir(tmp_path)
    arquivo = tmp_path / "teste.env"
    arquivo.write_text(_BANCOS)
    monkeypatch.setenv("KAIRYAQUEST_ALGO_ERRADO", "qualquer-coisa")
    configuracao = Settings(_env_file=arquivo)
    assert configuracao.database_url.endswith("/d")


def _settings_do_arquivo(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, conteudo: str
) -> Settings:
    """Um `Settings` lido SO de um .env escrito pelo teste.

    Tira do ambiente TODA variavel `KAIRYAQUEST_*` presente no processo, nao
    so as de banco e a chave do Groq: no pydantic-settings a variavel de
    AMBIENTE vence o arquivo, entao qualquer `KAIRYAQUEST_*` que sobrevivesse
    aqui leria o valor do processo, nao o do .env que este teste acabou de
    escrever. O `pre-push` (scripts/check-push.sh + scripts/push-env.sh)
    exporta para o ambiente do gate toda `KAIRYAQUEST_*` do .env do clone -- e
    o `.env` copiado do `.env.example` tem `KAIRYAQUEST_TUTOR_MAX_TOKENS=2048`
    etc., nao zero. Sem este delenv, `test_limites_da_tutoria_recusam_zero`
    passava em `make check` isolado e reprovava so sob o `pre-push`: o .env
    de teste escrevia "=0", mas a variavel de ambiente exportada (nao-zero)
    vencia, e o `Settings()` nao recusava. Medido em 2026-09-25: com as tres
    variaveis exportadas (valores do `.env.example`), as tres reprovacoes do
    `pre-push` foram reproduzidas fora dele, e o delenv abaixo as fez passar.
    O `chdir` continua tirando o .env real do repositorio da jogada; o
    delenv tira o ambiente.
    """
    for chave in list(os.environ):
        if chave.startswith("KAIRYAQUEST_"):
            monkeypatch.delenv(chave, raising=False)
    monkeypatch.chdir(tmp_path)
    (tmp_path / ".env").write_text(_BANCOS + conteudo)
    return Settings()


def test_a_chave_do_groq_e_opcional(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Sem chave, o Settings carrega: a ausencia e um estado do produto
    (a Kairya indisponivel, README s14), nao configuracao esquecida."""
    assert _settings_do_arquivo(monkeypatch, tmp_path, "").groq_api_key is None


def test_chave_vazia_no_env_conta_como_ausente(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A linha do .env.example e `KAIRYAQUEST_GROQ_API_KEY=`, vazia.

    Sem `env_ignore_empty`, ela viraria `SecretStr("")`, e a tela diria que a
    Kairya esta disponivel ate a primeira mensagem receber 401.
    """
    settings = _settings_do_arquivo(
        monkeypatch, tmp_path, "KAIRYAQUEST_GROQ_API_KEY=\n"
    )
    assert settings.groq_api_key is None


def test_a_chave_nao_aparece_na_representacao(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    settings = _settings_do_arquivo(
        monkeypatch, tmp_path, "KAIRYAQUEST_GROQ_API_KEY=gsk_segredo_teste\n"
    )
    assert settings.groq_api_key == SecretStr("gsk_segredo_teste")
    assert "gsk_segredo_teste" not in repr(settings)
    assert "gsk_segredo_teste" not in str(settings)


def test_o_nivel_de_log_e_campo_declarado_do_settings(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """`KAIRYAQUEST_LOG_LEVEL` no .env nao pode derrubar o `Settings` com
    `extra_forbidden`: o campo vem de `ConfiguracaoDeLog`, que o `Settings`
    herda -- um lugar so onde o nivel e declarado e validado."""
    settings = _settings_do_arquivo(
        monkeypatch, tmp_path, "KAIRYAQUEST_LOG_LEVEL=warning\n"
    )
    assert settings.log_level == "WARNING"


def test_padroes_da_tutoria(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Os padroes da spec, sem override de modelo, endpoint ou fallback."""
    settings = _settings_do_arquivo(monkeypatch, tmp_path, "")
    assert settings.tutor_max_tokens == 2048
    assert settings.tutor_timeout_seconds == 54
    assert settings.tutor_history_messages == 20
    assert settings.tutor_daily_turn_limit == 60
    assert "anthropic_api_key" not in Settings.model_fields
    assert "anthropic_base_url" not in Settings.model_fields
    assert not any(
        nome.startswith(("groq_", "anthropic_")) and nome != "groq_api_key"
        for nome in Settings.model_fields
    )


@pytest.mark.parametrize(
    "linha",
    [
        "KAIRYAQUEST_ANTHROPIC_API_KEY=qualquer",
        "KAIRYAQUEST_TUTOR_MODEL=qualquer",
        "KAIRYAQUEST_TUTOR_FALLBACK=false",
        "KAIRYAQUEST_GROQ_ENDPOINT=http://127.0.0.1:9",
    ],
)
def test_variavel_do_provedor_antigo_impede_a_partida(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, linha: str
) -> None:
    """Um .env que traga chave do provedor antigo ou override de modelo/endpoint
    nao sobe: o `extra="forbid"` obriga a limpar o .env antes do deploy."""
    with pytest.raises(ValidationError) as erro:
        _settings_do_arquivo(monkeypatch, tmp_path, f"{linha}\n")
    assert [e["type"] for e in erro.value.errors()] == ["extra_forbidden"]


def test_o_env_example_traz_os_padroes_da_tutoria() -> None:
    """O `.env` nasce copiado do `.env.example`, e o arquivo VENCE o padrao do
    `Settings`: um numero velho no exemplo anularia a mudanca do padrao para
    quem copiar. Por isso os dois andam juntos."""
    linhas = dict(
        linha.split("=", 1)
        for linha in (RAIZ / ".env.example").read_text().splitlines()
        if linha.startswith("KAIRYAQUEST_TUTOR_")
    )
    campos = Settings.model_fields
    assert linhas == {
        "KAIRYAQUEST_TUTOR_MAX_TOKENS": str(campos["tutor_max_tokens"].default),
        "KAIRYAQUEST_TUTOR_TIMEOUT_SECONDS": str(
            int(campos["tutor_timeout_seconds"].default)
        ),
        "KAIRYAQUEST_TUTOR_HISTORY_MESSAGES": str(
            campos["tutor_history_messages"].default
        ),
        "KAIRYAQUEST_TUTOR_DAILY_TURN_LIMIT": str(
            campos["tutor_daily_turn_limit"].default
        ),
    }


@pytest.mark.parametrize(
    "linha",
    [
        "KAIRYAQUEST_TUTOR_MAX_TOKENS=0",
        "KAIRYAQUEST_TUTOR_TIMEOUT_SECONDS=0",
        "KAIRYAQUEST_TUTOR_HISTORY_MESSAGES=0",
        "KAIRYAQUEST_TUTOR_DAILY_TURN_LIMIT=0",
    ],
)
def test_limites_da_tutoria_recusam_zero(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, linha: str
) -> None:
    """Zero tokens, zero segundos ou zero mensagens de historico nao sao uma
    configuracao: sao um defeito que so apareceria na primeira conversa."""
    with pytest.raises(ValueError):
        _settings_do_arquivo(monkeypatch, tmp_path, linha + "\n")


def test_a_suite_nunca_alcanca_o_endpoint_real_do_groq(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A guarda de `tests/conftest.py` vale para todo teste."""
    from kairyaquest.modules.tutoring import groq_provider

    _ambiente_minimo(monkeypatch, tmp_path)
    assert groq_provider.ENDPOINT_GROQ == "http://127.0.0.1:9"


def test_a_guarda_vale_com_a_chave_exportada_no_ambiente(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Um `make check` rodado num shell que exportou a chave herda a
    variavel: o provedor da suite tem de continuar numa porta fechada."""
    from kairyaquest.modules.tutoring import groq_provider

    monkeypatch.setenv("KAIRYAQUEST_GROQ_API_KEY", "gsk_fake_parece_de_verdade")
    _ambiente_minimo(monkeypatch, tmp_path)
    settings = Settings(_env_file=None)
    assert settings.groq_api_key is not None
    assert groq_provider.ENDPOINT_GROQ == "http://127.0.0.1:9"


# ---------------------------------------------------------------------------
# Deslocamento das portas do E2E (pendencia 19)
# ---------------------------------------------------------------------------

SERVERS_TS = (
    Path(__file__).resolve().parents[2] / "frontend" / "tests" / "e2e" / "servers.ts"
)
PUSH_ENV = Path(__file__).resolve().parents[2] / "scripts" / "push-env.sh"


def test_o_deslocamento_das_portas_do_e2e_e_zero_por_padrao(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Quem nao configura nada ve as portas de sempre (8100, 5273, 8150)."""
    _settings_do_arquivo(monkeypatch, tmp_path, "")
    assert ConfiguracaoDeTeste().e2e_port_offset == 0


def test_o_deslocamento_das_portas_do_e2e_vem_do_env(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _settings_do_arquivo(monkeypatch, tmp_path, "KAIRYAQUEST_E2E_PORT_OFFSET=7\n")
    assert ConfiguracaoDeTeste().e2e_port_offset == 7
    monkeypatch.setenv("KAIRYAQUEST_E2E_PORT_OFFSET", "11")
    assert ConfiguracaoDeTeste().e2e_port_offset == 11


@pytest.mark.parametrize("valor", ["-1", "50", "abc", "1.5"])
def test_o_deslocamento_das_portas_do_e2e_recusa_fora_da_faixa(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, valor: str
) -> None:
    """Fora de 0..49 as faixas das portas se sobrepoem: com 50, a API
    (8100 + 50) cairia na porta do falso de quem usa 0 (8150).

    O TIPO do erro e conferido, e nao so o nome do campo: sem o campo
    declarado, a mesma linha tambem reprova -- por `extra_forbidden`, que cita
    o mesmo nome. Afirmar so o nome deixaria este teste verde sem a validacao.
    """
    _settings_do_arquivo(
        monkeypatch, tmp_path, f"KAIRYAQUEST_E2E_PORT_OFFSET={valor}\n"
    )
    with pytest.raises(ValidationError) as erro:
        ConfiguracaoDeTeste()
    assert [(e["loc"], e["type"]) for e in erro.value.errors()] == [
        (
            ("e2e_port_offset",),
            {"-1": "greater_than_equal", "50": "less_than_equal"}.get(
                valor, "int_parsing"
            ),
        )
    ]


def test_o_limite_do_deslocamento_e_o_mesmo_do_servers_ts() -> None:
    """Duas linguagens, um limite: o `servers.ts` o DERIVA das portas-base (o
    deslocamento maximo e o vao entre a API e o falso, menos um), e o
    `Settings` o declara. Se alguem mudar uma porta-base no TypeScript, este
    teste acusa o limite do Python que ficou para tras."""
    fonte = SERVERS_TS.read_text()

    def porta(nome: str) -> int:
        achado = re.search(rf"^const {nome} = (\d+)$", fonte, re.MULTILINE)
        assert achado is not None, nome
        return int(achado.group(1))

    maximo_do_ts = porta("PORTA_DO_FALSO") - porta("PORTA_DA_API") - 1
    limites = ConfiguracaoDeTeste.model_fields["e2e_port_offset"].metadata
    assert [getattr(m, "ge", None) for m in limites if hasattr(m, "ge")] == [0]
    assert [getattr(m, "le", None) for m in limites if hasattr(m, "le")] == [
        maximo_do_ts
    ]
    assert "DESLOCAMENTO_MAXIMO = PORTA_DO_FALSO - PORTA_DA_API - 1" in fonte


def test_a_reserva_do_push_divide_a_faixa_ao_meio() -> None:
    """A faixa de 0 ao limite da `ConfiguracaoDeTeste` se divide em duas metades iguais:
    0..24 para worktrees e 25..49 para o pre-push, que soma a reserva ao
    deslocamento do worktree (`scripts/push-env.sh`). Se o limite mudar e a
    reserva nao, o push de um worktree alto sairia da faixa -- ou a faixa dos
    worktrees invadiria a do push."""
    achado = re.search(r"^FQ_RESERVA_DO_PUSH=(\d+)$", PUSH_ENV.read_text(), re.M)
    assert achado is not None
    reserva = int(achado.group(1))
    limites = ConfiguracaoDeTeste.model_fields["e2e_port_offset"].metadata
    teto = next(m.le for m in limites if hasattr(m, "le"))
    assert 2 * reserva - 1 == teto


def _ambiente_minimo(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("KAIRYAQUEST_DATABASE_URL", "postgresql+psycopg://u:p@h:55432/d")
    monkeypatch.setenv(
        "KAIRYAQUEST_TEST_DATABASE_URL", "postgresql+psycopg://u:p@h:55432/t"
    )
    monkeypatch.chdir(tmp_path)


def test_o_erro_de_variavel_desconhecida_nao_imprime_o_valor(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """O valor pode ser um segredo: ele nao pode ir parar no terminal nem no log."""
    canario = f"CANARY-{uuid.uuid4()}"
    _ambiente_minimo(monkeypatch, tmp_path)
    # O pydantic-settings so trata chave extra vinda de um arquivo dotenv; o
    # `os.environ` nao a produz. Por isso o canario vai num .env temporario.
    arquivo = tmp_path / "canario.env"
    arquivo.write_text(f"KAIRYAQUEST_VARIAVEL_INEXISTENTE={canario}\n")
    with pytest.raises(ValidationError) as erro:
        Settings(_env_file=arquivo)
    assert "extra_forbidden" in str(erro.value)
    assert canario not in str(erro.value)


def test_o_erro_de_valor_invalido_nao_imprime_o_valor(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    canario = f"CANARY-{uuid.uuid4()}"
    _ambiente_minimo(monkeypatch, tmp_path)
    monkeypatch.setenv("KAIRYAQUEST_DB_PORT", canario)
    with pytest.raises(ValidationError) as erro:
        Settings(_env_file=None)
    assert "db_port" in str(erro.value)
    assert canario not in str(erro.value)


def test_padroes_dos_tetos_do_banco(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Os tetos da sessao do banco (ADR 0001): 5 s de trava, 15 s de comando e
    60 s de transacao ociosa, em milissegundos, como o PostgreSQL os le."""
    settings = _settings_do_arquivo(monkeypatch, tmp_path, "")
    assert settings.db_lock_timeout_ms == 5_000
    assert settings.db_statement_timeout_ms == 15_000
    assert settings.db_idle_in_transaction_timeout_ms == 60_000


@pytest.mark.parametrize("valor", ["0", "-1"])
@pytest.mark.parametrize(
    ("variavel", "campo"),
    [
        ("KAIRYAQUEST_DB_LOCK_TIMEOUT_MS", "db_lock_timeout_ms"),
        ("KAIRYAQUEST_DB_STATEMENT_TIMEOUT_MS", "db_statement_timeout_ms"),
        (
            "KAIRYAQUEST_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS",
            "db_idle_in_transaction_timeout_ms",
        ),
    ],
)
def test_tetos_do_banco_recusam_zero_e_negativo(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    variavel: str,
    campo: str,
    valor: str,
) -> None:
    """Zero DESLIGA o teto no PostgreSQL: a regra e nunca ficar sem teto. O erro
    nomeia o campo e nao imprime o valor recebido."""
    with pytest.raises(ValidationError) as erro:
        _settings_do_arquivo(monkeypatch, tmp_path, f"{variavel}={valor}\n")
    (falha,) = erro.value.errors()
    assert falha["loc"] == (campo,)
    assert "input_value" not in str(erro.value)


def test_padroes_smtp_de_configuracao_de_email(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    settings = _settings_do_arquivo(monkeypatch, tmp_path, "")
    assert settings.email_provider == "resend"
    assert settings.email_smtp_host is None
    assert settings.email_smtp_port == 465
    assert settings.email_smtp_username is None
    assert settings.email_smtp_password is None
    assert settings.email_smtp_security == "ssl"


def test_configuracao_smtp_valida_faz_trim_e_oculta_senha(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    settings = _settings_do_arquivo(
        monkeypatch,
        tmp_path,
        "KAIRYAQUEST_EMAIL_PROVIDER=smtp\n"
        "KAIRYAQUEST_EMAIL_SMTP_HOST=  smtp.zoho.com  \n"
        "KAIRYAQUEST_EMAIL_SMTP_PORT=587\n"
        "KAIRYAQUEST_EMAIL_SMTP_USERNAME=  noreply@kairyaquest.com  \n"
        "KAIRYAQUEST_EMAIL_SMTP_PASSWORD=segredo_smtp_teste\n"
        "KAIRYAQUEST_EMAIL_SMTP_SECURITY=starttls\n",
    )
    assert settings.email_provider == "smtp"
    assert settings.email_smtp_host == "smtp.zoho.com"
    assert settings.email_smtp_port == 587
    assert settings.email_smtp_username == "noreply@kairyaquest.com"
    assert settings.email_smtp_password is not None
    assert settings.email_smtp_password.get_secret_value() == "segredo_smtp_teste"
    assert settings.email_smtp_security == "starttls"
    assert "segredo_smtp_teste" not in repr(settings)
    assert "segredo_smtp_teste" not in str(settings)


@pytest.mark.parametrize(
    ("variavel", "campo", "valor"),
    [
        ("KAIRYAQUEST_EMAIL_PROVIDER", "email_provider", "mailgun"),
        ("KAIRYAQUEST_EMAIL_SMTP_SECURITY", "email_smtp_security", "plain"),
        ("KAIRYAQUEST_EMAIL_SMTP_PORT", "email_smtp_port", "0"),
        ("KAIRYAQUEST_EMAIL_SMTP_PORT", "email_smtp_port", "65536"),
        ("KAIRYAQUEST_EMAIL_SMTP_PORT", "email_smtp_port", "-1"),
        ("KAIRYAQUEST_EMAIL_SMTP_PORT", "email_smtp_port", "abc"),
        ("KAIRYAQUEST_EMAIL_SMTP_HOST", "email_smtp_host", '"   "'),
        ("KAIRYAQUEST_EMAIL_SMTP_USERNAME", "email_smtp_username", '"   "'),
        ("KAIRYAQUEST_EMAIL_SMTP_PASSWORD", "email_smtp_password", '"   "'),
    ],
)
def test_configuracao_smtp_recusa_valores_invalidos_do_env(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    variavel: str,
    campo: str,
    valor: str,
) -> None:
    with pytest.raises(ValidationError) as erro:
        _settings_do_arquivo(monkeypatch, tmp_path, f"{variavel}={valor}\n")
    (falha,) = erro.value.errors()
    assert falha["loc"] == (campo,)
    assert "input_value" not in str(erro.value)


def test_configuracao_smtp_vazia_no_env_conta_como_ausente(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    settings = _settings_do_arquivo(
        monkeypatch,
        tmp_path,
        "KAIRYAQUEST_EMAIL_SMTP_HOST=\n"
        "KAIRYAQUEST_EMAIL_SMTP_USERNAME=\n"
        "KAIRYAQUEST_EMAIL_SMTP_PASSWORD=\n",
    )
    assert settings.email_smtp_host is None
    assert settings.email_smtp_username is None
    assert settings.email_smtp_password is None


@pytest.mark.parametrize(
    ("campo", "valor"),
    [
        ("email_smtp_port", True),
        ("email_smtp_port", False),
        ("email_smtp_port", 0),
        ("email_smtp_port", 65536),
        ("email_smtp_host", ""),
        ("email_smtp_host", "   "),
        ("email_smtp_host", "smtp.zoho.com\r\nevil"),
        ("email_smtp_host", "smtp.zoho.com\nevil"),
        ("email_smtp_host", "smtp.zoho.com\x00evil"),
        ("email_smtp_username", ""),
        ("email_smtp_username", "   "),
        ("email_smtp_username", "user\r\nevil"),
        ("email_smtp_username", "user\nevil"),
        ("email_smtp_username", "user\x00evil"),
        ("email_smtp_password", SecretStr("   ")),
    ],
)
def test_configuracao_smtp_recusa_booleano_branco_e_controle(
    campo: str, valor: object
) -> None:
    with pytest.raises(ValidationError) as erro:
        ConfiguracaoDeEmail.model_validate({campo: valor})
    (falha,) = erro.value.errors()
    assert falha["loc"] == (campo,)
    assert "input_value" not in str(erro.value)


def test_configuracao_google_oauth_faz_trim_e_oculta_secret(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    settings = _settings_do_arquivo(
        monkeypatch,
        tmp_path,
        "KAIRYAQUEST_AUTH_GOOGLE_ENABLED=true\n"
        "KAIRYAQUEST_AUTH_GOOGLE_CLIENT_ID=  123-abc.apps.googleusercontent.com  \n"
        "KAIRYAQUEST_AUTH_GOOGLE_CLIENT_SECRET=google-oauth-secret-teste\n",
    )
    assert settings.auth_google_enabled is True
    assert settings.auth_google_client_id == "123-abc.apps.googleusercontent.com"
    assert settings.auth_google_client_secret is not None
    assert (
        settings.auth_google_client_secret.get_secret_value()
        == "google-oauth-secret-teste"
    )
    assert "google-oauth-secret-teste" not in repr(settings)
    assert "google-oauth-secret-teste" not in str(settings)


@pytest.mark.parametrize(
    ("variavel", "campo", "valor"),
    [
        ("KAIRYAQUEST_AUTH_GOOGLE_CLIENT_ID", "auth_google_client_id", '"   "'),
        ("KAIRYAQUEST_AUTH_GOOGLE_CLIENT_SECRET", "auth_google_client_secret", '"   "'),
    ],
)
def test_configuracao_google_oauth_recusa_valores_em_branco(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    variavel: str,
    campo: str,
    valor: str,
) -> None:
    with pytest.raises(ValidationError) as erro:
        _settings_do_arquivo(monkeypatch, tmp_path, f"{variavel}={valor}\n")
    (falha,) = erro.value.errors()
    assert falha["loc"] == (campo,)
    assert "input_value" not in str(erro.value)


def test_push_vem_desligado_e_sem_chaves(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    settings = _settings_do_arquivo(
        monkeypatch,
        tmp_path,
        "KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY=\nKAIRYAQUEST_PUSH_CONTACT_URL=\n",
    )
    assert settings.push_enabled is False
    assert settings.push_vapid_private_key is None
    assert settings.push_contact_url is None


def test_variaveis_de_push_no_env_nao_impedem_a_partida_e_a_chave_fica_oculta(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    settings = _settings_do_arquivo(
        monkeypatch,
        tmp_path,
        "KAIRYAQUEST_PUSH_ENABLED=true\n"
        "KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY=chave_vapid_teste\n"
        "KAIRYAQUEST_PUSH_CONTACT_URL=https://study.example.org\n",
    )
    assert settings.push_enabled is True
    assert settings.push_vapid_private_key is not None
    assert settings.push_vapid_private_key.get_secret_value() == "chave_vapid_teste"
    assert str(settings.push_contact_url) == "https://study.example.org/"
    assert "chave_vapid_teste" not in repr(settings) + str(settings)


def test_o_env_example_traz_o_push_desligado() -> None:
    declaradas = dict(
        linha.split("=", 1)
        for linha in (RAIZ / ".env.example").read_text(encoding="utf-8").splitlines()
        if linha.startswith("KAIRYAQUEST_PUSH_")
    )
    assert declaradas == {
        "KAIRYAQUEST_PUSH_ENABLED": "false",
        "KAIRYAQUEST_PUSH_VAPID_PRIVATE_KEY": "",
        "KAIRYAQUEST_PUSH_CONTACT_URL": "",
    }


def test_operacao_vem_desligada_e_sem_contato(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    settings = _settings_do_arquivo(
        monkeypatch, tmp_path, "KAIRYAQUEST_CONTACT_EMAIL=\n"
    )
    assert settings.contact_email is None
    assert settings.alerts_enabled is False
    assert settings.retention_enabled is False
    assert settings.auth_require_trusted_proxy is False


def test_alertas_ligados_exigem_contato() -> None:
    with pytest.raises(ValidationError, match="contact_email"):
        ConfiguracaoDeOperacao(_env_file=None, alerts_enabled=True)


def test_alertas_ligados_com_contato_sao_aceitos() -> None:
    config = ConfiguracaoDeOperacao(
        _env_file=None, alerts_enabled=True, contact_email="avisos@example.org"
    )
    assert config.contact_email == "avisos@example.org"


@pytest.mark.parametrize(
    "contato",
    [
        "sem-arroba.example.org",
        "avisos@example.org\n",
        "avisos@example.org\r\nBcc: outra@example.org",
        "avi\x00sos@example.org",
    ],
)
def test_contato_invalido_e_recusado_sem_expor_o_valor(contato: str) -> None:
    with pytest.raises(ValidationError) as erro:
        ConfiguracaoDeOperacao(_env_file=None, contact_email=contato)
    assert erro.value.errors()[0]["loc"] == ("contact_email",)
    assert "input_value" not in str(erro.value)


@pytest.mark.parametrize("ips", [(), ("127.0.0.1",), ("::1",), ("127.0.0.1", "::1")])
def test_proxy_obrigatorio_recusa_lista_que_nao_serve(ips: tuple[str, ...]) -> None:
    with pytest.raises(ValidationError, match="auth_trusted_proxy_ips"):
        ConfiguracaoDeAuth(
            _env_file=None,
            auth_require_trusted_proxy=True,
            auth_trusted_proxy_ips=ips,
        )


def test_proxy_obrigatorio_aceita_endereco_fora_do_loopback() -> None:
    config = ConfiguracaoDeAuth(
        _env_file=None,
        auth_require_trusted_proxy=True,
        auth_trusted_proxy_ips=("127.0.0.1", "172.30.0.2"),
    )
    assert config.auth_trusted_proxy_ips == ("127.0.0.1", "172.30.0.2")


def test_prazo_de_conexao_do_banco(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    padrao = _settings_do_arquivo(monkeypatch, tmp_path, "")
    assert padrao.db_connect_timeout_seconds == 3
    # Zero desliga o prazo na libpq.
    with pytest.raises(ValidationError) as erro:
        _settings_do_arquivo(
            monkeypatch, tmp_path, "KAIRYAQUEST_DB_CONNECT_TIMEOUT_SECONDS=0\n"
        )
    assert erro.value.errors()[0]["loc"] == ("db_connect_timeout_seconds",)


def test_o_env_example_traz_a_operacao_desligada() -> None:
    nomes = {
        "KAIRYAQUEST_CONTACT_EMAIL": "",
        "KAIRYAQUEST_ALERTS_ENABLED": "false",
        "KAIRYAQUEST_RETENTION_ENABLED": "false",
        "KAIRYAQUEST_DB_CONNECT_TIMEOUT_SECONDS": "3",
    }
    declaradas = dict(
        linha.split("=", 1)
        for linha in (RAIZ / ".env.example").read_text(encoding="utf-8").splitlines()
        if linha.split("=", 1)[0] in nomes
    )
    assert declaradas == nomes


def test_a_suite_roda_com_alertas_e_retencao_desligados() -> None:
    config = ConfiguracaoDeOperacao()
    assert config.alerts_enabled is False
    assert config.retention_enabled is False


def test_o_env_example_traz_o_turnstile_desligado() -> None:
    nomes = {
        "KAIRYAQUEST_AUTH_TURNSTILE_ENABLED": "false",
        "KAIRYAQUEST_AUTH_TURNSTILE_SITE_KEY": "",
        "KAIRYAQUEST_AUTH_TURNSTILE_SECRET_KEY": "",
        "KAIRYAQUEST_AUTH_TURNSTILE_TIMEOUT_SECONDS": "5",
    }
    declaradas = dict(
        linha.split("=", 1)
        for linha in (RAIZ / ".env.example").read_text(encoding="utf-8").splitlines()
        if linha.split("=", 1)[0] in nomes
    )
    assert declaradas == nomes


def test_turnstile_vem_desligado_por_padrao(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    settings = _settings_do_arquivo(
        monkeypatch,
        tmp_path,
        "KAIRYAQUEST_AUTH_TURNSTILE_SITE_KEY=\n"
        "KAIRYAQUEST_AUTH_TURNSTILE_SECRET_KEY=\n",
    )
    assert settings.auth_turnstile_enabled is False
    assert settings.auth_turnstile_site_key is None
    assert settings.auth_turnstile_secret_key is None
    assert settings.auth_turnstile_timeout_seconds == 5.0


def test_turnstile_ligado_faz_trim_e_oculta_segredo(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    settings = _settings_do_arquivo(
        monkeypatch,
        tmp_path,
        "KAIRYAQUEST_AUTH_PUBLIC_ORIGIN=https://study.example.org\n"
        "KAIRYAQUEST_AUTH_TURNSTILE_ENABLED=true\n"
        "KAIRYAQUEST_AUTH_TURNSTILE_SITE_KEY=  sitekey-teste-01  \n"
        "KAIRYAQUEST_AUTH_TURNSTILE_SECRET_KEY=turnstile-secret-nao-vaza\n"
        "KAIRYAQUEST_AUTH_TURNSTILE_TIMEOUT_SECONDS=4.5\n",
    )
    assert settings.auth_turnstile_enabled is True
    assert settings.auth_turnstile_site_key == "sitekey-teste-01"
    assert settings.auth_turnstile_secret_key is not None
    assert (
        settings.auth_turnstile_secret_key.get_secret_value()
        == "turnstile-secret-nao-vaza"
    )
    assert settings.auth_turnstile_timeout_seconds == 4.5
    assert "turnstile-secret-nao-vaza" not in repr(settings) + str(settings)


@pytest.mark.parametrize(
    ("kwargs", "campo"),
    [
        (
            {
                "auth_turnstile_enabled": True,
                "auth_turnstile_secret_key": SecretStr("segredo"),
                "auth_public_origin": "https://study.example.org",
            },
            "auth_turnstile_site_key",
        ),
        (
            {
                "auth_turnstile_enabled": True,
                "auth_turnstile_site_key": "sitekey",
                "auth_public_origin": "https://study.example.org",
            },
            "auth_turnstile_secret_key",
        ),
        (
            {
                "auth_turnstile_enabled": True,
                "auth_turnstile_site_key": "sitekey",
                "auth_turnstile_secret_key": SecretStr("segredo"),
            },
            "auth_public_origin",
        ),
    ],
)
def test_turnstile_ligado_exige_sitekey_secret_e_origem(
    kwargs: dict[str, object], campo: str
) -> None:
    with pytest.raises(ValidationError, match=campo):
        ConfiguracaoDeAuth.model_validate(kwargs)


@pytest.mark.parametrize(
    ("campo", "valor"),
    [
        ("auth_turnstile_site_key", ""),
        ("auth_turnstile_site_key", "   "),
        ("auth_turnstile_site_key", "site\r\nkey"),
        ("auth_turnstile_site_key", "site\x00key"),
        ("auth_turnstile_secret_key", SecretStr("   ")),
        ("auth_turnstile_timeout_seconds", 0),
        ("auth_turnstile_timeout_seconds", -1),
        ("auth_turnstile_timeout_seconds", 10.1),
        ("auth_turnstile_timeout_seconds", True),
    ],
)
def test_turnstile_recusa_valores_invalidos_sem_expor_entrada(
    campo: str, valor: object
) -> None:
    with pytest.raises(ValidationError) as erro:
        ConfiguracaoDeAuth.model_validate({campo: valor})
    assert erro.value.errors()[0]["loc"] == (campo,)
    assert "input_value" not in str(erro.value)
