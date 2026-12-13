"""Configuracao da aplicacao, lida do ambiente."""

from ipaddress import ip_address
from typing import Annotated, Literal, Self, cast

from pydantic import (
    BeforeValidator,
    EmailStr,
    Field,
    HttpUrl,
    SecretStr,
    field_validator,
    model_validator,
)
from pydantic_settings import (
    BaseSettings,
    DotEnvSettingsSource,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
)

# Os nomes que o `logging` conhece, em caixa alta. `NOTSET` fica de fora: no
# logger do app ele quer dizer "herde da raiz" (so WARNING ou acima), que e o
# estado de antes de haver configuracao, e nao um nivel que se escolhe.
NivelDeLog = Annotated[
    Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"],
    BeforeValidator(lambda valor: valor.upper() if isinstance(valor, str) else valor),
]
FormatoDeLog = Literal["text", "json"]


class ConfiguracaoDeLog(BaseSettings):
    """Nivel e formato de log, lidos SEM exigir o resto da configuracao (pendencia 13).

    Existe separada do `Settings` porque a partida configura o log antes de
    qualquer coisa tocar no banco, e o `/health` responde sem configuracao de
    banco: ler o nivel pelo `Settings` exigiria `KAIRYAQUEST_DATABASE_URL`.

    `extra="ignore"` e so desta classe: o .env tem as outras chaves do
    projeto, e quem as recusa, se forem desconhecidas, e o `Settings` -- que
    HERDA `log_level` e `log_format` daqui, para os campos serem declarados e
    validados num lugar so (e para `KAIRYAQUEST_LOG_*` no .env nao virarem
    `extra_forbidden`).
    """

    model_config = SettingsConfigDict(
        env_prefix="KAIRYAQUEST_",
        env_file=".env",
        env_ignore_empty=True,
        # O valor pode ser segredo: sem isto o erro imprime `input_value=...`.
        hide_input_in_errors=True,
        extra="ignore",
    )

    log_level: NivelDeLog = "INFO"
    log_format: FormatoDeLog = "text"


def _recusar_booleano(valor: object) -> object:
    if isinstance(valor, bool):
        raise ValueError("valor booleano nao permitido para limite numerico")
    return valor


InteiroNaoNegativo = Annotated[int, BeforeValidator(_recusar_booleano), Field(ge=0)]
InteiroPositivo = Annotated[int, BeforeValidator(_recusar_booleano), Field(ge=1)]


class ConfiguracaoDeIA(ConfiguracaoDeLog):
    """Politica da guarda compartilhada de IA; globais/tokens em 0 mantem fechado."""

    ai_user_daily_requests: InteiroNaoNegativo = 6
    ai_global_daily_requests: InteiroNaoNegativo = 0
    ai_user_daily_tokens: InteiroNaoNegativo = 0
    ai_global_daily_tokens: InteiroNaoNegativo = 0
    ai_global_requests_per_minute: InteiroNaoNegativo = 0
    ai_global_tokens_per_minute: InteiroNaoNegativo = 0
    ai_user_concurrency: InteiroNaoNegativo = 1
    ai_global_concurrency: InteiroNaoNegativo = 0
    ai_reserved_ttl_seconds: InteiroNaoNegativo = 120
    # A fila de espera pela vez: quanto cada um espera e quantos cabem nela.
    ai_queue_wait_seconds: InteiroPositivo = 60
    ai_queue_max_waiting: InteiroPositivo = 3


class ConfiguracaoDePush(ConfiguracaoDeLog):
    """Lembretes por Web Push, desligados por padrao.

    Aqui os campos sao so lidos: `load_push_sender` os confere, e so com o push
    ligado. Uma chave ruim com ele desligado nao impede a API de subir.
    """

    push_enabled: bool = False
    push_vapid_private_key: SecretStr | None = None
    push_contact_url: HttpUrl | None = None


class ConfiguracaoDeEmail(ConfiguracaoDeLog):
    """Entrega opt-in (Resend HTTP ou SMTP TLS/STARTTLS); defaults não exigem banco."""

    email_enabled: bool = False
    email_provider: Literal["resend", "smtp"] = "resend"
    email_api_key: SecretStr | None = None
    email_from: EmailStr | None = None
    email_public_base_url: HttpUrl | None = None
    email_smtp_host: str | None = None
    email_smtp_port: Annotated[
        int, BeforeValidator(_recusar_booleano), Field(ge=1, le=65535)
    ] = 465
    email_smtp_username: str | None = None
    email_smtp_password: SecretStr | None = None
    email_smtp_security: Literal["ssl", "starttls"] = "ssl"
    email_daily_limit: InteiroNaoNegativo = 0
    email_monthly_limit: InteiroNaoNegativo = 0
    # O que os avisos deixam livre para cadastro e senha em cada janela.
    email_reserved_daily: InteiroNaoNegativo = 0
    email_reserved_monthly: InteiroNaoNegativo = 0
    email_max_attempts: Annotated[
        int, BeforeValidator(_recusar_booleano), Field(ge=1, le=3)
    ] = 3
    email_timeout_seconds: float = Field(default=10, gt=0, le=10)
    email_lease_seconds: Annotated[
        int, BeforeValidator(_recusar_booleano), Field(ge=60)
    ] = 60

    @field_validator("email_api_key", "email_smtp_password")
    @classmethod
    def _chave_nao_branca(cls, value: SecretStr | None) -> SecretStr | None:
        if value is not None and not value.get_secret_value().strip():
            raise ValueError("chave de e-mail vazia")
        return value

    @staticmethod
    def _validar_texto_sem_controle(value: str | None, mensagem: str) -> str | None:
        if value is None:
            return None
        limpo = value.strip()
        if not limpo or any(ch in limpo for ch in ("\r", "\n", "\x00")):
            raise ValueError(mensagem)
        return limpo

    @field_validator("email_smtp_host", "email_smtp_username")
    @classmethod
    def _smtp_texto_valido(cls, value: str | None) -> str | None:
        return cls._validar_texto_sem_controle(value, "configuracao SMTP invalida")

    @field_validator("email_public_base_url")
    @classmethod
    def _origem_publica_https(cls, value: HttpUrl | None) -> HttpUrl | None:
        if value is not None and (
            value.scheme != "https"
            or value.username is not None
            or value.password is not None
            or value.query is not None
            or value.fragment is not None
            or value.path not in (None, "/")
        ):
            raise ValueError("origem pública deve ser HTTPS sem credenciais ou caminho")
        return value

    @model_validator(mode="after")
    def _reserva_cabe_no_limite(self) -> Self:
        for janela, limite, reserva in (
            ("daily", self.email_daily_limit, self.email_reserved_daily),
            ("monthly", self.email_monthly_limit, self.email_reserved_monthly),
        ):
            # Limite zero ja impede todo envio: nao ha o que reservar.
            if 0 < limite <= reserva:
                raise ValueError(
                    f"email_reserved_{janela} deve ser menor que email_{janela}_limit"
                )
        return self


class ConfiguracaoDeAuth(ConfiguracaoDeEmail):
    """Política de contas; ausências mantêm a autenticação indisponível."""

    auth_public_origin: HttpUrl | None = None
    auth_csrf_secret: SecretStr | None = None
    auth_abuse_secret: SecretStr | None = None
    auth_trusted_proxy_ips: tuple[str, ...] = ()
    auth_require_trusted_proxy: bool = False
    auth_google_enabled: bool = False
    auth_google_client_id: str | None = None
    auth_google_client_secret: SecretStr | None = None
    auth_turnstile_enabled: bool = False
    auth_turnstile_site_key: str | None = None
    auth_turnstile_secret_key: SecretStr | None = None
    auth_turnstile_timeout_seconds: Annotated[
        float, BeforeValidator(_recusar_booleano), Field(gt=0, le=10.0)
    ] = 5.0
    auth_session_idle_seconds: InteiroPositivo = 604800
    auth_session_absolute_seconds: InteiroPositivo = 2592000
    auth_offline_seconds: InteiroPositivo = 86400
    auth_pre_session_seconds: InteiroPositivo = 1800
    auth_login_email_per_minute: InteiroPositivo = 5
    auth_login_origin_per_minute: InteiroPositivo = 30
    auth_request_email_per_hour: InteiroPositivo = 3
    auth_request_origin_per_hour: InteiroPositivo = 20

    @field_validator("auth_google_client_id")
    @classmethod
    def _auth_google_client_id(cls, value: str | None) -> str | None:
        return cls._validar_texto_sem_controle(value, "configuracao de auth invalida")

    @field_validator("auth_turnstile_site_key")
    @classmethod
    def _auth_turnstile_site_key(cls, value: str | None) -> str | None:
        return cls._validar_texto_sem_controle(
            value, "configuracao de turnstile invalida"
        )

    @field_validator("auth_google_client_secret", "auth_turnstile_secret_key")
    @classmethod
    def _auth_google_client_secret(cls, value: SecretStr | None) -> SecretStr | None:
        return cls._chave_nao_branca(value)

    @field_validator("auth_csrf_secret", "auth_abuse_secret")
    @classmethod
    def _auth_secret(cls, value: SecretStr | None) -> SecretStr | None:
        if value is not None and len(value.get_secret_value().strip().encode()) < 32:
            raise ValueError("segredo deve conter ao menos 32 bytes")
        return value

    @field_validator("auth_public_origin")
    @classmethod
    def _auth_origin(cls, value: HttpUrl | None) -> HttpUrl | None:
        return cls._origem_publica_https(value)

    @field_validator("auth_trusted_proxy_ips")
    @classmethod
    def _auth_proxies(cls, values: tuple[str, ...]) -> tuple[str, ...]:
        return tuple(str(ip_address(value)) for value in values)

    @model_validator(mode="after")
    def _auth_lifetimes(self) -> ConfiguracaoDeAuth:
        if not (
            self.auth_offline_seconds
            <= self.auth_session_idle_seconds
            <= self.auth_session_absolute_seconds
        ):
            raise ValueError("prazos de autenticacao incoerentes")
        if (
            self.auth_csrf_secret is not None
            and self.auth_abuse_secret is not None
            and self.auth_csrf_secret == self.auth_abuse_secret
        ):
            raise ValueError("segredos de finalidades distintas devem ser diferentes")
        return self

    @model_validator(mode="after")
    def _proxy_confiavel_quando_exigido(self) -> Self:
        """Sem o proxy na lista, todos os alunos dividiriam o limite de um IP so.

        So loopback nao serve: em producao o proxy e outro conteiner.
        """
        if self.auth_require_trusted_proxy and all(
            ip_address(ip).is_loopback for ip in self.auth_trusted_proxy_ips
        ):
            raise ValueError(
                "auth_trusted_proxy_ips deve trazer o endereco do proxy "
                "quando auth_require_trusted_proxy esta ligado"
            )
        return self

    @model_validator(mode="after")
    def _turnstile_configurado(self) -> Self:
        if self.auth_turnstile_enabled:
            if self.auth_turnstile_site_key is None:
                raise ValueError("auth_turnstile_enabled exige auth_turnstile_site_key")
            if self.auth_turnstile_secret_key is None:
                raise ValueError(
                    "auth_turnstile_enabled exige auth_turnstile_secret_key"
                )
            if self.auth_public_origin is None:
                raise ValueError("auth_turnstile_enabled exige auth_public_origin")
        return self


class ConfiguracaoDeOperacao(ConfiguracaoDeAuth):
    """Alertas, retencao e contato do responsavel; desligados por padrao."""

    contact_email: EmailStr | None = None
    alerts_enabled: bool = False
    retention_enabled: bool = False

    @field_validator("contact_email", mode="before")
    @classmethod
    def _contato_sem_controle(cls, value: object) -> object:
        # Antes do `EmailStr`, que apara a quebra de linha das pontas em silencio.
        if isinstance(value, str) and any(ch in value for ch in "\r\n\x00"):
            raise ValueError("contato invalido")
        return value

    @model_validator(mode="after")
    def _alertas_tem_destino(self) -> Self:
        if self.alerts_enabled and self.contact_email is None:
            raise ValueError("alerts_enabled exige contact_email")
        return self


class Settings(ConfiguracaoDeOperacao, ConfiguracaoDeIA, ConfiguracaoDePush):
    """Configuracao da aplicacao.

    A URL do banco e obrigatoria quando a aplicacao resolve a engine.
    O `/health` usa somente a configuracao de log.

    A excecao e a chave do Groq, e ela e deliberada. O README s14 manda
    mostrar indisponibilidade quando nao ha credencial: a ausencia dela e um
    ESTADO do produto (a Kairya fora do ar, o Quartel-General funcionando), nao
    uma configuracao esquecida. Por isso `groq_api_key` e opcional, e
    `SecretStr` a esconde do `repr` e dos logs.

    O .env compartilhado aceita as duas chaves usadas pelas ferramentas de
    teste. Chaves desconhecidas continuam sendo rejeitadas.

    Variavel VAZIA conta como ausente (`env_ignore_empty`): o .env.example
    traz a chave como `KAIRYAQUEST_GROQ_API_KEY=`, e uma chave vazia que
    virasse `SecretStr("")` diria "configurada" para uma credencial que nao
    existe.
    """

    # `extra="forbid"` escrito, e nao herdado do padrao: a classe-mae ignora
    # chave desconhecida, e sem esta linha o `Settings` passaria a ignorar
    # tambem.
    # Limite: o pydantic-settings so aplica `extra` as fontes de arquivo (.env)
    # e de init. A fonte de AMBIENTE le apenas as variaveis dos campos
    # declarados, entao `KAIRYAQUEST_ALGO_ERRADO=1` exportado no processo e
    # descartada em silencio (fixado em tests/unit/test_config.py).
    model_config = SettingsConfigDict(extra="forbid")

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        # A fonte de ambiente ja le so os campos declarados. No .env
        # compartilhado, deixe passar apenas as excecoes conhecidas de teste.
        dotenv = cast(DotEnvSettingsSource, dotenv_settings)
        dotenv.env_vars = {
            chave: valor
            for chave, valor in dotenv.env_vars.items()
            if chave.lower()
            not in {"kairyaquest_test_database_url", "kairyaquest_e2e_port_offset"}
        }
        return init_settings, env_settings, dotenv, file_secret_settings

    database_url: str
    # Consumida pelo compose.yaml, nao pelo Python. Declarada aqui porque o
    # .env a carrega e porque variavel desconhecida deve continuar sendo erro.
    db_port: int = 55432

    groq_api_key: SecretStr | None = None
    # O teto de SAIDA de uma resposta da Kairya (o reasoning_effort="low"
    # tambem consome deste teto na resposta do modelo).
    tutor_max_tokens: int = Field(default=2048, ge=1)
    # A espera por LEITURA do provedor (pelos cabecalhos e entre chunks), nao o
    # orcamento inteiro de uma chamada: a ela o adaptador soma conexao, escrita
    # e fila do pool (6 s, `groq_provider.py`). 54 + 6 = 60 s, o que sobra
    # do `proxy_read_timeout` (90 s) depois da folga do orfao (30 s). Subir este
    # numero sem subir o nginx faz o 504 do proxy, sem `code`, vencer o
    # `tempo_esgotado` do backend; `tests/unit/test_prazos_coerentes.py` reprova.
    tutor_timeout_seconds: float = Field(default=54, gt=0)
    tutor_history_messages: int = Field(default=20, ge=1)
    # Teto de chamadas ao modelo por dia (de Sao Paulo) por estudante: guarda
    # de orcamento/cota da API, nao regra do produto. O reenvio de uma pergunta
    # interrompida tambem conta.
    tutor_daily_turn_limit: int = Field(default=60, ge=1)
    # Tetos da sessao do banco, em milissegundos (ADR 0001). So a engine da
    # aplicacao os recebe (`core/database.py`); o Alembic fica sem eles. Regra:
    # teto do servidor < timeout do cliente (20 s do navegador). `ge=1` porque
    # zero DESLIGA o teto no PostgreSQL. Os numeros sao julgamento, sem medida;
    # `tests/unit/test_prazos_coerentes.py` confere a relacao com o frontend.
    db_lock_timeout_ms: int = Field(default=5_000, ge=1)
    db_statement_timeout_ms: int = Field(default=15_000, ge=1)
    db_idle_in_transaction_timeout_ms: int = Field(default=60_000, ge=1)
    database_pool_timeout_seconds: InteiroPositivo = 10
    # Espera para ABRIR a conexao. `ge=1` porque zero desliga o prazo na libpq.
    db_connect_timeout_seconds: int = Field(default=3, ge=1)
