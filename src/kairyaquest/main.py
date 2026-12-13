"""Aplicacao FastAPI do KairyaQuest: montagem do app e traducao de erros.

A traducao de erro de dominio para status HTTP mora aqui, em um lugar so.
Espalha-la pelas rotas faria cada endpoint novo ter a chance de esquecer um
caso -- e o caso esquecido sai como 500, que e a resposta que este projeto nao
aceita dar para um bloqueio previsto (README s8: "explique bloqueios").
"""

import json
import logging
import time
from collections.abc import AsyncIterator, Callable
from contextlib import ExitStack, asynccontextmanager
from enum import StrEnum
from typing import Annotated, Protocol

from fastapi import Depends, FastAPI, Request, Response, status
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import Engine, text
from sqlalchemy.exc import DBAPIError, InternalError, OperationalError, SQLAlchemyError
from sqlalchemy.exc import TimeoutError as PoolEsgotadoError
from sqlalchemy.orm import Session, sessionmaker
from starlette.datastructures import MutableHeaders
from starlette.types import Message, Receive, Scope, Send

from kairyaquest.core.clock import Clock
from kairyaquest.core.config import ConfiguracaoDeLog, ConfiguracaoDeOperacao
from kairyaquest.core.database import (
    SQLSTATE_DA_TRANSACAO_OCIOSA,
    descartar_engine,
    e_falha_transitoria_do_banco,
    get_engine_se_configurada,
    motivo_da_falha_transitoria,
    sqlstate_de,
)
from kairyaquest.core.errors import (
    AcaoNaoEncontradaError,
    AvaliacaoDaTutoriaFalhouError,
    AvaliacaoEmAndamentoError,
    AvaliacaoJaConcluidaError,
    CampoDesconhecidoError,
    ChaveDeIdempotenciaInvalidaError,
    ChaveDeIdempotenciaReutilizadaError,
    CicloDePrerequisitosError,
    CosmeticoBloqueadoError,
    CursorInvalidoError,
    DivisaoInvalidaError,
    EnvioInvalidoError,
    EstimativaForaDoLimite,
    LimiteAtingidoError,
    LimiteDeMateriasError,
    LimiteDiarioDaTutoriaError,
    MateriaNaoEncontradaError,
    MensagemEmAndamentoError,
    MissaoExpiradaError,
    MissaoNaoEncontradaError,
    NaoPertenceAoUsuarioError,
    OperacaoReutilizadaError,
    PlanoExistenteError,
    PlanoNaoReplanejavelError,
    PrazoDerivadoError,
    PrazoExpiradoError,
    PrazoForaDoLimite,
    PrazoInalteradoError,
    PrerequisitoPendenteError,
    PropostaInvalidaError,
    ProvedorNaoConfiguradoError,
    ReagendamentoInvalidoError,
    SemanaDistanteError,
    SemanaEncerradaError,
    SemEvidenciaError,
    VinculoDeMateriaDuplicadoError,
)
from kairyaquest.core.json_mutacao import exigir_json_na_mutacao
from kairyaquest.core.log import configurar_logging
from kairyaquest.core.request_context import bind_request_context, sanitize_request_id
from kairyaquest.modules.ai_usage import errors as ai_errors
from kairyaquest.modules.ai_usage.router import router as ai_usage_router
from kairyaquest.modules.evaluation.errors import AvaliacaoFalhouError
from kairyaquest.modules.evaluation.router import router as evaluation_router
from kairyaquest.modules.evaluation.rubric import rubricas
from kairyaquest.modules.evaluation.service import ResultadoDaAvaliacao, avaliar_missao
from kairyaquest.modules.flashcards.router import (
    register_flashcards_exception_handlers,
)
from kairyaquest.modules.flashcards.router import router as flashcards_router
from kairyaquest.modules.flashcards.suggestions import cards_prompts
from kairyaquest.modules.missions.cycle_router import router as cycle_router
from kairyaquest.modules.missions.domain import FalhaDaAvaliacao, TransicaoIlegalError
from kairyaquest.modules.missions.router import router as missions_router
from kairyaquest.modules.operations.alerts import attach_alert_counter
from kairyaquest.modules.operations.errors import FeedbackOperationReusedError
from kairyaquest.modules.operations.notifications import dispatch_next_notification
from kairyaquest.modules.operations.router import router as operations_router
from kairyaquest.modules.operations.worker import start_operations_worker
from kairyaquest.modules.privacy.cleanup_worker import start_cleanup_worker
from kairyaquest.modules.privacy.router import router as privacy_router
from kairyaquest.modules.progression.quiz_router import router as quiz_reward_router
from kairyaquest.modules.progression.router import router as progression_router
from kairyaquest.modules.quizzes import errors as quiz_errors
from kairyaquest.modules.quizzes.router import router as quizzes_router
from kairyaquest.modules.reminders import errors as reminders_errors
from kairyaquest.modules.reminders.router import router as reminders_router
from kairyaquest.modules.reminders.worker import start_reminder_worker
from kairyaquest.modules.subjects.router import router as subjects_router
from kairyaquest.modules.tutoring import domain as tutoring_domain
from kairyaquest.modules.tutoring.dependencies import configurar_avaliador_de_entrega
from kairyaquest.modules.tutoring.persona import personas
from kairyaquest.modules.tutoring.router import router as tutoring_router
from kairyaquest.modules.tutoring.service import Tutoria
from kairyaquest.modules.users import auth_errors
from kairyaquest.modules.users.auth_router import router as auth_router
from kairyaquest.modules.users.email_worker import start_email_worker
from kairyaquest.modules.users.router import router as users_router

_log = logging.getLogger(__name__)


class _Worker(Protocol):
    def stop(self) -> bool: ...


def _parar(worker: _Worker | None, aviso: str) -> None:
    """Para o worker, se iniciou; `aviso` vai ao log se ele nao parou no prazo."""
    if worker is not None and not worker.stop():
        _log.warning(aviso)


@asynccontextmanager
async def _ciclo_de_vida(_app: FastAPI) -> AsyncIterator[None]:
    """Configura o log na partida, e nao na importacao deste modulo, e o
    devolve como estava no desligamento.

    Na partida porque o uvicorn aplica a configuracao de log DELE antes de
    importar o app, e a do app vem depois e se soma a dela, sem desfaze-la; e
    porque importar `kairyaquest.main` (os testes, o OpenAPI) nao deve mexer no
    logging do processo de quem importa. Um nivel invalido derruba a partida
    com `ValidationError`, que e onde um erro de configuracao deve aparecer.

    O `finally` desfaz o que a partida fez -- o nivel do logger `kairyaquest` e
    o handler que ela tenha posto na raiz. Sob o uvicorn o processo acaba
    logo depois; e num processo que sobe o app mais de uma vez (a suite, com
    `with TestClient(app)`), sem isso o nivel da partida ficaria valendo para
    o resto do processo.

    A linha registrada diz o nivel, e so ele: nenhum outro campo da
    configuracao entra no log.

    O desligamento tambem fecha o pool do banco (`descartar_engine`, pendencia
    14). Com e-mail desabilitado ou sem configuração/cota, a partida não inicia
    o consumidor de e-mail. A limpeza diária (`privacy/cleanup_worker.py`) inicia
    sempre. Alertas e retencao (`operations/worker.py`) iniciam so se ligados.
    Os lembretes (`reminders/worker.py`) iniciam só com o push ligado, e
    ligado sem chave válida derruba a partida. Todos rodam em segundo plano e
    resolvem a engine só na própria thread: a partida não espera o banco, e o
    `/health` continua sem exigi-lo.
    A configuracao de contas e de operacao e conferida antes dos consumidores: uma
    lista de proxies que nao serve, por exemplo, derruba a partida.
    Se parar um deles ou fechar o pool falhar, o resto ainda é encerrado e o log,
    restaurado.

    Antes de tudo, le e valida a persona e a rubrica de todo idioma: um
    prompt ausente ou vazio e defeito de build e derruba a partida com
    `PromptInvalidoError` nomeando o arquivo, em vez de falhar no turno do
    estudante. Vem antes do log para nao deixar handler para tras.
    """
    personas()
    rubricas()
    cards_prompts()
    raiz = logging.getLogger()
    app_logger = logging.getLogger("kairyaquest")
    handlers_de_antes = raiz.handlers[:]
    nivel_de_antes = app_logger.level
    config_log = ConfiguracaoDeLog()
    ConfiguracaoDeOperacao()
    nivel = config_log.log_level
    configurar_logging(nivel, formato=config_log.log_format)
    _log.info("log configurado no nivel %s", nivel)
    email_worker = None
    operations_worker = None
    cleanup_worker = None
    reminder_worker = None
    soltar_alertas: Callable[[], None] | None = None
    try:
        soltar_alertas = attach_alert_counter()
        email_worker = start_email_worker(when_idle=dispatch_next_notification)
        operations_worker = start_operations_worker()
        cleanup_worker = start_cleanup_worker()
        reminder_worker = start_reminder_worker()
        yield
    finally:
        try:
            # A pilha desfaz do fim para o comeco, e a falha de um passo nao
            # pula os outros: leia de baixo para cima.
            with ExitStack() as encerrar:
                if soltar_alertas is not None:
                    encerrar.callback(soltar_alertas)
                encerrar.callback(descartar_engine)
                for worker, aviso in (
                    (reminder_worker, "lembrete ainda em envio; nao sera repetido"),
                    (cleanup_worker, "limpeza diaria ainda em andamento"),
                    (operations_worker, "operacao ainda em andamento"),
                    (
                        email_worker,
                        "consumidor de e-mail ainda em voo; lease preservada",
                    ),
                ):
                    encerrar.callback(_parar, worker, aviso)
        finally:
            for handler in raiz.handlers[:]:
                if handler not in handlers_de_antes:
                    raiz.removeHandler(handler)
                    handler.close()
            app_logger.setLevel(nivel_de_antes)


class _ApiSemCachePrivado(FastAPI):
    """Envolve também o 500 externo sem bufferizar SSE ou capturar exceções.

    Middleware interno ficaria dentro do ServerErrorMiddleware e perderia
    seus erros 500. O wrapper ASGI mantém a própria aplicação FastAPI e seus
    atributos, e altera cabeçalhos e contexto no transporte sem bufferizar.
    """

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await super().__call__(scope, receive, send)
            return

        incoming_request_id: str | None = None
        for name, raw_value in scope.get("headers", ()):
            if name.lower() == b"x-request-id":
                incoming_request_id = raw_value.decode("latin-1")
                break
        request_id = sanitize_request_id(incoming_request_id)
        is_api = scope["path"] == "/api" or scope["path"].startswith("/api/")
        response_status: int | None = None
        started_at = time.monotonic()

        async def enviar_com_observabilidade(message: Message) -> None:
            nonlocal response_status
            if message["type"] == "http.response.start":
                response_status = int(message["status"])
                headers = MutableHeaders(scope=message)
                headers["X-Request-ID"] = request_id
                if is_api:
                    headers["Cache-Control"] = "private, no-store"
            await send(message)

        with bind_request_context(request_id=request_id, entry_point="http"):
            try:
                await super().__call__(scope, receive, enviar_com_observabilidade)
            finally:
                duration_ms = round((time.monotonic() - started_at) * 1000, 2)
                route_obj = scope.get("route")
                route_path = getattr(route_obj, "path", None)
                path_value = (
                    route_path if isinstance(route_path, str) else scope["path"]
                )
                _log.info(
                    "http_request_completed",
                    extra={
                        "event": "http_request_completed",
                        "method": scope.get("method", ""),
                        "path": path_value,
                        "status": (
                            response_status if response_status is not None else 500
                        ),
                        "duration_ms": duration_ms,
                    },
                )


app = _ApiSemCachePrivado(
    title="KairyaQuest",
    lifespan=_ciclo_de_vida,
    dependencies=[Depends(exigir_json_na_mutacao)],
)
app.include_router(missions_router)
app.include_router(cycle_router)
app.include_router(progression_router)
app.include_router(subjects_router)
app.include_router(tutoring_router)
app.include_router(evaluation_router)
app.include_router(flashcards_router)
app.include_router(quizzes_router)
app.include_router(quiz_reward_router)
app.include_router(users_router)
app.include_router(auth_router)
app.include_router(privacy_router)
app.include_router(reminders_router)
app.include_router(ai_usage_router)
app.include_router(operations_router)
# Registra handlers proprios de flashcards antes dos globais de `main.py`
# para preservar o mapeamento canonico de `CodigoDeErro` dos erros de IA e provedor.
register_flashcards_exception_handlers(app)


def _avaliar_entrega_via_tutoria(
    fabrica: sessionmaker[Session],
    tutoria: Tutoria,
    *,
    user_id: int,
    mission_id: int,
    clock: Clock,
) -> ResultadoDaAvaliacao:
    """Ponte de composicao para `tutoring` acionar `evaluation` sem ciclo."""
    try:
        return avaliar_missao(
            fabrica, tutoria, user_id=user_id, mission_id=mission_id, clock=clock
        )
    except AvaliacaoFalhouError as erro:
        raise AvaliacaoDaTutoriaFalhouError(erro.falha.value) from erro


configurar_avaliador_de_entrega(_avaliar_entrega_via_tutoria)

# O corpo dos DOIS caminhos de 404, escrito uma vez. Ele e o mesmo de
# proposito: ver `_nao_pertence`.
NAO_ENCONTRADA = "missao nao encontrada"

# O corpo do 404 de acao inexistente (ou alheia), pelo mesmo motivo do
# `NAO_ENCONTRADA` da missao: um so lugar onde ele esta escrito.
ACAO_NAO_ENCONTRADA = "acao nao encontrada"


class CodigoDeErro(StrEnum):
    """O `code` legivel por maquina de cada erro de dominio (decisao C12).

    O cliente DECIDE pelo `code`, e nunca pela prosa do `detail`: a prosa e
    para quem depura, nao tem acento e pode mudar de redacao sem aviso. Os dois
    409 desta API pedem acoes OPOSTAS do cliente -- nada a repetir na transicao
    ilegal, identificador novo no reuso --, e so o `code` os separa.

    Os VALORES sao contrato e estao em portugues porque a spec os fixou assim,
    como os valores do estado da missao; o frontend os repete num tipo proprio.
    Mora aqui, e nao nas classes de erro do dominio, porque e traducao para
    HTTP -- e a traducao inteira mora neste arquivo. Posto na excecao, o codigo
    obrigaria `NaoPertenceAoUsuarioError` a carregar `missao_nao_encontrada`,
    que e mentira no dominio e so e verdade na resposta.

    Tem so os codigos que algum handler devolve: um membro sem handler seria
    contrato publicado que nenhum caminho alcanca.
    """

    MISSAO_NAO_ENCONTRADA = "missao_nao_encontrada"
    TRANSICAO_ILEGAL = "transicao_ilegal"
    OPERACAO_REUTILIZADA = "operacao_reutilizada"
    PROVEDOR_NAO_CONFIGURADO = "provedor_nao_configurado"
    MENSAGEM_EM_ANDAMENTO = "mensagem_em_andamento"
    LIMITE_DIARIO_DA_TUTORIA = "limite_diario_da_tutoria"
    ACAO_NAO_ENCONTRADA = "acao_nao_encontrada"
    PRAZO_EXPIRADO = "prazo_expirado"
    PRAZO_DERIVADO = "prazo_derivado"
    PRAZO_INALTERADO = "prazo_inalterado"
    REAGENDAMENTO_INVALIDO = "reagendamento_invalido"
    PROPOSTA_INVALIDA = "proposta_invalida"
    MISSAO_EXPIRADA = "missao_expirada"
    PLANO_EXISTENTE = "plano_existente"
    PLANO_NAO_REPLANEJAVEL = "plano_nao_replanejavel"
    SEMANA_ENCERRADA = "semana_encerrada"
    SEMANA_DISTANTE = "semana_distante"
    SEM_EVIDENCIA = "sem_evidencia"
    AVALIACAO_EM_ANDAMENTO = "avaliacao_em_andamento"
    # Os dois seguintes tem o MESMO valor do `CodigoDoStream` da conversa
    # (spec, "Erros"); `test_os_codigos_http_da_avaliacao_tem_o_valor_do_stream`
    # confere que nao divergem.
    PROVEDOR_INDISPONIVEL = "provedor_indisponivel"
    TEMPO_ESGOTADO = "tempo_esgotado"
    AVALIACAO_INVALIDA = "avaliacao_invalida"
    # Os dois seguintes tambem sao o `error_code` gravado na acao da Kairya que
    # saiu dos limites; o valor vem de la, e as duas pontas nao divergem.
    ESTIMATIVA_FORA_DO_LIMITE = tutoring_domain.ESTIMATIVA_FORA_DO_LIMITE
    PRAZO_FORA_DO_LIMITE = tutoring_domain.PRAZO_FORA_DO_LIMITE
    CAMPO_DESCONHECIDO = "campo_desconhecido"
    CHAVE_DE_IDEMPOTENCIA_INVALIDA = "chave_de_idempotencia_invalida"
    CHAVE_DE_IDEMPOTENCIA_REUTILIZADA = "chave_de_idempotencia_reutilizada"
    BANCO_OCUPADO = "banco_ocupado"
    AI_UNAVAILABLE = "ai_unavailable"
    AI_LIMIT_EXCEEDED = "ai_limit_exceeded"
    AI_REQUEST_TOO_LARGE = "ai_request_too_large"
    AI_OPERATION_REUSED = "ai_operation_reused"
    AI_RESERVATION_STATE_CONFLICT = "ai_reservation_state_conflict"
    AI_RESERVATION_NOT_FOUND = "ai_reservation_not_found"
    MATERIA_NAO_ENCONTRADA = "materia_nao_encontrada"
    CICLO_DE_PREREQUISITOS = "ciclo_de_prerequisitos"
    PREREQUISITO_PENDENTE = "prerequisito_pendente"
    VINCULO_DUPLICADO = "vinculo_duplicado"
    COSMETICO_BLOQUEADO = "cosmetico_bloqueado"
    CURSOR_INVALIDO = "cursor_invalido"
    LIMITE_DE_MATERIAS = "limite_de_materias"
    LIMITE_DE_MISSOES = "limite_de_missoes"
    LIMITE_DE_BARALHOS = "limite_de_baralhos"
    LIMITE_DE_CARTOES = "limite_de_cartoes"
    OPINIAO_REUTILIZADA = "feedback_operation_reused"
    DIVISAO_INVALIDA = tutoring_domain.DIVISAO_INVALIDA
    ENVIO_INVALIDO = tutoring_domain.ENVIO_INVALIDO
    AVALIACAO_JA_CONCLUIDA = tutoring_domain.AVALIACAO_JA_CONCLUIDA


# Rotas que recebem segredo ou dado pessoal: o 422 delas nao repete a entrada.
_PREFIXOS_COM_422_REDIGIDO = {
    "/api/auth/": "entrada de autenticacao invalida",
    "/api/account-deletion/": "entrada de autenticacao invalida",
    "/api/me/reminders": "entrada invalida",
    "/api/me/feedback": "entrada invalida",
}


@app.exception_handler(RequestValidationError)
def _validacao_da_requisicao(request: Request, exc: RequestValidationError) -> Response:
    """Recusa a entrada sem perder diagnosticos com surrogates isolados.

    Pydantic ja rejeita o texto, mas o input ecoado no erro pode nao ser UTF-8
    representavel. Escapes JSON preservam esse input e o formato nativo do 422;
    erros internos e de resposta continuam fora desta fronteira.
    """
    errors = exc.errors()
    for prefixo, mensagem in _PREFIXOS_COM_422_REDIGIDO.items():
        if request.url.path.startswith(prefixo):
            # Nem loc/msg são refletidos: chaves extras e erros JSON podem conter PII.
            errors = [{"type": "value_error", "loc": ["body"], "msg": mensagem}]
    return Response(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        media_type="application/json",
        content=json.dumps(
            {"detail": jsonable_encoder(errors)},
            ensure_ascii=True,
            allow_nan=False,
            separators=(",", ":"),
        ),
    )


def _erro(status_code: int, detalhe: str, codigo: CodigoDeErro) -> JSONResponse:
    """A forma de todo corpo de erro de dominio: `{"detail": ..., "code": ...}`.

    As chaves sao em ingles porque payload e contrato, como em `/ready`; e a
    prosa e `detail` -- e nao um nome proprio -- porque e a chave que o proprio
    FastAPI usa no 422 de validacao. O 422 continua no formato nativo, sem
    `code`: ele diz QUAL campo corrigir, e o `loc` ja e legivel por maquina.

    `codigo` e obrigatorio, sem valor padrao: um handler novo que esquecesse o
    `code` reprovaria no mypy, e nao na tela.
    """
    return JSONResponse(
        status_code=status_code, content={"detail": detalhe, "code": codigo}
    )


@app.exception_handler(MissaoNaoEncontradaError)
def _nao_encontrada(request: Request, exc: MissaoNaoEncontradaError) -> JSONResponse:
    """404 para o identificador que nao existe.

    O corpo nao repete a mensagem do dominio, que nomeia a missao pedida: ele
    tem de ser identico ao de `_nao_pertence` (ver la), e o id ja esta na URL
    que o proprio cliente montou. O motivo completo vai para o log.
    """
    _log.info("missao nao encontrada: %s", exc)
    return _erro(
        status.HTTP_404_NOT_FOUND, NAO_ENCONTRADA, CodigoDeErro.MISSAO_NAO_ENCONTRADA
    )


@app.exception_handler(NaoPertenceAoUsuarioError)
def _nao_pertence(request: Request, exc: NaoPertenceAoUsuarioError) -> JSONResponse:
    """404, e nao 403 -- e com o MESMO corpo do 404 de "nao existe".

    Responder 403 diria "existe, mas nao e seu", e isso e informacao sobre um
    recurso que quem pediu nao foi autorizado a ver. O mesmo vazamento
    aconteceria por baixo de um 404 cujo corpo explicasse o motivo verdadeiro,
    e e por isso que as duas respostas sao iguais em vez de apenas
    compartilharem o status.

    Com usuario unico isto e teorico. E onde o habito se estabelece: o dia em
    que houver autenticacao nao e o dia de descobrir que a API distingue os
    dois casos.

    A distincao nao se perde -- ela muda de lado. Vai para o log em WARNING,
    porque e a unica das duas que pode ser tentativa de acesso indevido, e
    `NaoPertenceAoUsuarioError` existe como tipo separado exatamente para que
    quem opera consiga diferenciar "id que nunca existiu" de "id negado".
    """
    _log.warning("acesso negado a missao de outro usuario: %s", exc)
    # O MESMO `code` do 404 de inexistente, e nao um `nao_pertence` proprio:
    # um codigo distinto seria o 403 escrito de outro jeito.
    return _erro(
        status.HTTP_404_NOT_FOUND, NAO_ENCONTRADA, CodigoDeErro.MISSAO_NAO_ENCONTRADA
    )


@app.exception_handler(TransicaoIlegalError)
def _transicao_ilegal(request: Request, exc: TransicaoIlegalError) -> JSONResponse:
    """409: a requisicao esta correta, o ESTADO do recurso e que a recusa.

    Aqui a mensagem do dominio vai inteira para o corpo, e deve ir: ela diz de
    onde para onde nao se pode ir e quais destinos sobram, sobre um recurso que
    o cliente ja tem direito de ver. E o "explique bloqueios" do README s8.
    """
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.TRANSICAO_ILEGAL)


@app.exception_handler(OperacaoReutilizadaError)
def _operacao_reutilizada(
    request: Request, exc: OperacaoReutilizadaError
) -> JSONResponse:
    """409, e nao 422. A escolha tem tres razoes, na ordem em que pesaram:

    1. **O conflito e com o estado do servidor, nao com o pedido.** O corpo
       recebido e valido e seria aceito sem alteracao nenhuma com um
       identificador novo; o que impede e uma linha que ja existe em
       `mission_operations`. E a definicao de 409 -- conflito com o estado
       atual do recurso --, e nao a de 422, que fala de conteudo que o servidor
       nao consegue processar.
    2. **422 ja tem dono nesta API.** E o status que o FastAPI devolve para
       erro de validacao de schema. Reusa-lo aqui faria "seu JSON esta errado"
       e "sua chave esta gasta" serem indistinguiveis pelo status, e a acao do
       cliente e oposta nos dois casos: corrigir o corpo contra gerar um
       identificador novo e repetir o MESMO corpo.
    3. **Coincidir com a transicao ilegal e coerente.** Os dois 409 dizem a
       mesma coisa ao cliente -- "o pedido esta bem formado, o estado do
       servidor e que bloqueia" --, e o `code` os separa.

    A mensagem vem do servico, que a escreveu sem revelar nada da outra
    operacao (nem a missao, nem o tipo). Repeti-la aqui e seguro por
    construcao, nao por sorte.
    """
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.OPERACAO_REUTILIZADA)


@app.exception_handler(ProvedorNaoConfiguradoError)
def _sem_provedor(request: Request, exc: ProvedorNaoConfiguradoError) -> JSONResponse:
    """503: o servico existe e o resto do app funciona; falta configuracao."""
    return _erro(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        str(exc),
        CodigoDeErro.PROVEDOR_NAO_CONFIGURADO,
    )


@app.exception_handler(MensagemEmAndamentoError)
def _em_andamento(request: Request, exc: MensagemEmAndamentoError) -> JSONResponse:
    """409: a conversa ja esta gerando uma resposta. O cliente espera."""
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.MENSAGEM_EM_ANDAMENTO)


@app.exception_handler(LimiteDiarioDaTutoriaError)
def _limite_diario(request: Request, exc: LimiteDiarioDaTutoriaError) -> JSONResponse:
    """429 com `Retry-After`: o teto do dia acabou e volta a meia-noite de
    Sao Paulo. A pergunta nao foi gravada; o cliente pode repeti-la depois."""
    resposta = _erro(
        status.HTTP_429_TOO_MANY_REQUESTS,
        str(exc),
        CodigoDeErro.LIMITE_DIARIO_DA_TUTORIA,
    )
    resposta.headers["Retry-After"] = str(exc.segundos_ate_liberar)
    return resposta


@app.exception_handler(AcaoNaoEncontradaError)
def _acao_nao_encontrada(request: Request, exc: AcaoNaoEncontradaError) -> JSONResponse:
    """404 com corpo fixo, como a missao: o motivo verdadeiro (inexistente ou
    alheia) vai para o log, nunca para a resposta."""
    _log.info("acao nao encontrada: %s", exc)
    return _erro(
        status.HTTP_404_NOT_FOUND, ACAO_NAO_ENCONTRADA, CodigoDeErro.ACAO_NAO_ENCONTRADA
    )


@app.exception_handler(PrazoExpiradoError)
def _prazo_expirado(request: Request, exc: PrazoExpiradoError) -> JSONResponse:
    """422: o pedido e valido, mas o prazo nao esta mais no futuro. Na
    confirmacao de uma proposta a falha ja foi gravada na acao."""
    return _erro(
        status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc), CodigoDeErro.PRAZO_EXPIRADO
    )


@app.exception_handler(EstimativaForaDoLimite)
def _estimativa_fora_do_limite(
    request: Request, exc: EstimativaForaDoLimite
) -> JSONResponse:
    """422 com `code`: o corpo e bem formado, a regra de negocio da avulsa e
    que o recusa (pendencia 26). A mensagem diz a faixa aceita."""
    return _erro(
        status.HTTP_422_UNPROCESSABLE_CONTENT,
        str(exc),
        CodigoDeErro.ESTIMATIVA_FORA_DO_LIMITE,
    )


@app.exception_handler(PrazoForaDoLimite)
def _prazo_fora_do_limite(request: Request, exc: PrazoForaDoLimite) -> JSONResponse:
    """422 com `code`, como `_prazo_expirado`: o prazo depende do relogio, e
    regra de relogio nao e validacao de schema."""
    return _erro(
        status.HTTP_422_UNPROCESSABLE_CONTENT,
        str(exc),
        CodigoDeErro.PRAZO_FORA_DO_LIMITE,
    )


@app.exception_handler(ChaveDeIdempotenciaInvalidaError)
def _chave_de_idempotencia_invalida(
    request: Request, exc: ChaveDeIdempotenciaInvalidaError
) -> JSONResponse:
    """422 com `code`: o cabecalho veio e nao e um UUID. Nao e o 422 nativo
    porque o cabecalho e lido a mao (ver `missions/idempotency.py`), e o
    `code` permite ao cliente distinguir a chave ruim de um corpo ruim."""
    return _erro(
        status.HTTP_422_UNPROCESSABLE_CONTENT,
        str(exc),
        CodigoDeErro.CHAVE_DE_IDEMPOTENCIA_INVALIDA,
    )


@app.exception_handler(ChaveDeIdempotenciaReutilizadaError)
def _chave_de_idempotencia_reutilizada(
    request: Request, exc: ChaveDeIdempotenciaReutilizadaError
) -> JSONResponse:
    """409, pelas razoes de `_operacao_reutilizada`: o corpo seria aceito com
    outra chave; o conflito e com a reserva que ja existe."""
    return _erro(
        status.HTTP_409_CONFLICT,
        str(exc),
        CodigoDeErro.CHAVE_DE_IDEMPOTENCIA_REUTILIZADA,
    )


@app.exception_handler(PrazoDerivadoError)
def _prazo_derivado(request: Request, exc: PrazoDerivadoError) -> JSONResponse:
    """409: o tipo da missao recusa (o prazo vem do ciclo), nao a forma do
    pedido."""
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.PRAZO_DERIVADO)


@app.exception_handler(PrazoInalteradoError)
def _prazo_inalterado(request: Request, exc: PrazoInalteradoError) -> JSONResponse:
    """409: o estado atual da missao recusa (o prazo ja e esse), nao a forma do
    pedido."""
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.PRAZO_INALTERADO)


@app.exception_handler(ReagendamentoInvalidoError)
def _reagendamento_invalido(
    request: Request, exc: ReagendamentoInvalidoError
) -> JSONResponse:
    """409: a missao mudou depois da proposta (F17). A falha ja foi gravada na
    acao; a saida da tela e pedir outra proposta."""
    return _erro(
        status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.REAGENDAMENTO_INVALIDO
    )


@app.exception_handler(PropostaInvalidaError)
def _proposta_invalida(request: Request, exc: PropostaInvalidaError) -> JSONResponse:
    """422: a entrada gravada da proposta nao passa mais no esquema atual
    (pendencia 47). A falha ja foi gravada na acao; a saida da tela e pedir
    outra proposta. Nunca 500."""
    return _erro(
        status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc), CodigoDeErro.PROPOSTA_INVALIDA
    )


@app.exception_handler(MissaoExpiradaError)
def _missao_expirada(request: Request, exc: MissaoExpiradaError) -> JSONResponse:
    """409: o pedido esta certo, o relogio e que recusa. Nada a repetir."""
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.MISSAO_EXPIRADA)


@app.exception_handler(PlanoExistenteError)
def _plano_existente(request: Request, exc: PlanoExistenteError) -> JSONResponse:
    """409: o cliente confirma o que existe com `GET /api/plans/current`."""
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.PLANO_EXISTENTE)


@app.exception_handler(PlanoNaoReplanejavelError)
def _plano_nao_replanejavel(
    request: Request, exc: PlanoNaoReplanejavelError
) -> JSONResponse:
    """409: o plano nao possui itens editaveis para replanejar."""
    return _erro(
        status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.PLANO_NAO_REPLANEJAVEL
    )


@app.exception_handler(SemanaEncerradaError)
def _semana_encerrada(request: Request, exc: SemanaEncerradaError) -> JSONResponse:
    """409, e nao 422: depende do relogio, e regra de relogio nao e validacao
    de schema (spec, Erros)."""
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.SEMANA_ENCERRADA)


@app.exception_handler(SemanaDistanteError)
def _semana_distante(request: Request, exc: SemanaDistanteError) -> JSONResponse:
    """409 pelo mesmo motivo de `_semana_encerrada`."""
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.SEMANA_DISTANTE)


@app.exception_handler(SemEvidenciaError)
def _sem_evidencia(request: Request, exc: SemEvidenciaError) -> JSONResponse:
    """409: a missao existe e e visivel; o estado dela (sem evidencia, ou nao
    concluida) e que recusa a avaliacao."""
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.SEM_EVIDENCIA)


@app.exception_handler(AvaliacaoEmAndamentoError)
def _avaliacao_em_andamento(
    request: Request, exc: AvaliacaoEmAndamentoError
) -> JSONResponse:
    """409: outra tentativa esta avaliando esta missao. O cliente espera."""
    return _erro(
        status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.AVALIACAO_EM_ANDAMENTO
    )


@app.exception_handler(CampoDesconhecidoError)
def _campo_desconhecido(request: Request, exc: CampoDesconhecidoError) -> JSONResponse:
    """400, e nao o 422 nativo: o corpo trouxe um campo que o contrato nao tem
    (`id`, `role`, `display_name` no `PATCH /api/me`). A correcao do cliente e
    tirar o campo, nao trocar o valor.

    O corpo e fixo e nao nomeia o campo: o nome vem do cliente, e ecoa-lo
    aqui traria de volta o risco de texto nao representavel em UTF-8 que o
    handler do 422 trata com escapes.
    """
    return _erro(
        status.HTTP_400_BAD_REQUEST,
        "campo desconhecido no corpo",
        CodigoDeErro.CAMPO_DESCONHECIDO,
    )


@app.exception_handler(MateriaNaoEncontradaError)
def _materia_nao_encontrada(
    request: Request, exc: MateriaNaoEncontradaError
) -> JSONResponse:
    """404 identico para materia ausente, arquivada ou alheia."""
    return _erro(
        status.HTTP_404_NOT_FOUND,
        "materia nao encontrada",
        CodigoDeErro.MATERIA_NAO_ENCONTRADA,
    )


@app.exception_handler(CicloDePrerequisitosError)
def _ciclo_de_prerequisitos(
    request: Request, exc: CicloDePrerequisitosError
) -> JSONResponse:
    return _erro(
        status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.CICLO_DE_PREREQUISITOS
    )


@app.exception_handler(PrerequisitoPendenteError)
def _prerequisito_pendente(
    request: Request, exc: PrerequisitoPendenteError
) -> JSONResponse:
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.PREREQUISITO_PENDENTE)


@app.exception_handler(VinculoDeMateriaDuplicadoError)
def _vinculo_duplicado(
    request: Request, exc: VinculoDeMateriaDuplicadoError
) -> JSONResponse:
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.VINCULO_DUPLICADO)


@app.exception_handler(CosmeticoBloqueadoError)
def _cosmetico_bloqueado(
    request: Request, exc: CosmeticoBloqueadoError
) -> JSONResponse:
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.COSMETICO_BLOQUEADO)


@app.exception_handler(CursorInvalidoError)
def _cursor_invalido(request: Request, exc: CursorInvalidoError) -> JSONResponse:
    return _erro(status.HTTP_400_BAD_REQUEST, str(exc), CodigoDeErro.CURSOR_INVALIDO)


@app.exception_handler(LimiteDeMateriasError)
def _limite_de_materias(request: Request, exc: LimiteDeMateriasError) -> JSONResponse:
    return _erro(
        status.HTTP_422_UNPROCESSABLE_CONTENT,
        str(exc),
        CodigoDeErro.LIMITE_DE_MATERIAS,
    )


@app.exception_handler(LimiteAtingidoError)
def _limite_atingido(request: Request, exc: LimiteAtingidoError) -> JSONResponse:
    return _erro(
        status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc), CodigoDeErro(exc.codigo)
    )


# O status de cada falha da avaliacao (E13). 502 quando o problema esta do
# outro lado (o provedor falhou, ou respondeu fora do esquema), 504 quando foi
# o tempo. Os tres dizem ao cliente "nenhum bonus aconteceu" sem ler o corpo.
_STATUS_DA_FALHA: dict[FalhaDaAvaliacao, int] = {
    FalhaDaAvaliacao.PROVEDOR_INDISPONIVEL: status.HTTP_502_BAD_GATEWAY,
    FalhaDaAvaliacao.TEMPO_ESGOTADO: status.HTTP_504_GATEWAY_TIMEOUT,
    FalhaDaAvaliacao.AVALIACAO_INVALIDA: status.HTTP_502_BAD_GATEWAY,
}


@app.exception_handler(FeedbackOperationReusedError)
def _opiniao_reutilizada(
    request: Request, exc: FeedbackOperationReusedError
) -> JSONResponse:
    """A mesma chave com outro texto: o cliente manda de novo com uma chave nova."""
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.OPINIAO_REUTILIZADA)


_STATUS_DO_SIMULADO: dict[type[quiz_errors.QuizError], int] = {
    quiz_errors.QuizNotFoundError: status.HTTP_404_NOT_FOUND,
    quiz_errors.QuizNotEnoughCardsError: status.HTTP_422_UNPROCESSABLE_CONTENT,
    quiz_errors.QuizPositionNotFoundError: status.HTTP_422_UNPROCESSABLE_CONTENT,
}


@app.exception_handler(quiz_errors.QuizError)
def _simulado_recusado(request: Request, exc: quiz_errors.QuizError) -> JSONResponse:
    """As recusas que faltam no mapa sao conflitos com o estado do simulado."""
    return JSONResponse(
        status_code=_STATUS_DO_SIMULADO.get(type(exc), status.HTTP_409_CONFLICT),
        content={"detail": str(exc), "code": exc.code, **exc.extra},
    )


@app.exception_handler(AvaliacaoFalhouError)
def _avaliacao_falhou(request: Request, exc: AvaliacaoFalhouError) -> JSONResponse:
    """A falha ja gravada na avaliacao, com o `code` igual ao `error_code` da
    linha: a tela traduz os dois pelo mesmo mapa."""
    return _erro(_STATUS_DA_FALHA[exc.falha], str(exc), CodigoDeErro(exc.falha.value))


@app.exception_handler(AvaliacaoDaTutoriaFalhouError)
def _avaliacao_da_tutoria_falhou(
    request: Request, exc: AvaliacaoDaTutoriaFalhouError
) -> JSONResponse:
    """A falha gravada na acao de `request_reward_evaluation` pelo mesmo mapa."""
    falha = FalhaDaAvaliacao(exc.codigo)
    return _erro(_STATUS_DA_FALHA[falha], str(exc), CodigoDeErro(falha.value))


@app.exception_handler(DivisaoInvalidaError)
def _divisao_invalida(request: Request, exc: DivisaoInvalidaError) -> JSONResponse:
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.DIVISAO_INVALIDA)


@app.exception_handler(EnvioInvalidoError)
def _envio_invalido(request: Request, exc: EnvioInvalidoError) -> JSONResponse:
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.ENVIO_INVALIDO)


@app.exception_handler(AvaliacaoJaConcluidaError)
def _avaliacao_ja_concluida(
    request: Request, exc: AvaliacaoJaConcluidaError
) -> JSONResponse:
    return _erro(
        status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.AVALIACAO_JA_CONCLUIDA
    )


# Quais falhas sao transitorias: `SQLSTATES_TRANSITORIOS`, em `core/database.py`.
SEGUNDOS_ATE_TENTAR_DE_NOVO = 2
BANCO_OCUPADO = "banco de dados ocupado; tente de novo em instantes"


# Duas classes porque o psycopg segue a classe do SQLSTATE: 55, 57 e 40 viram
# `OperationalError`, e 25 (estado de transacao) vira `InternalError` (medido
# em `tests/integration/test_tetos_do_banco.py`).
@app.exception_handler(OperationalError)
@app.exception_handler(InternalError)
def _banco_ocupado(request: Request, exc: DBAPIError) -> JSONResponse:
    """503 so para o corte transitorio; qualquer outro erro do banco e relancado
    e continua 500 com traceback, porque repetir nao o resolve.

    O 25P03 tambem e 503, mas loga `error`: numa rota ele so aparece se a
    propria requisicao deixou a transacao ociosa alem do teto, o que e defeito
    (ADR 0001).

    O log leva o motivo (SQLSTATE ou falta de conexao), o metodo e o
    caminho, nunca o SQL, os parametros nem o endereco do banco.
    """
    if not e_falha_transitoria_do_banco(exc):
        raise exc
    sqlstate = sqlstate_de(exc)
    if sqlstate == SQLSTATE_DA_TRANSACAO_OCIOSA:
        _log.error(
            "transacao ociosa encerrada pelo teto (sqlstate %s) em %s %s;"
            " indica defeito na rota, repetir nao resolve",
            sqlstate,
            request.method,
            request.url.path,
        )
    else:
        _log.warning(
            "banco ocupado (%s) em %s %s",
            motivo_da_falha_transitoria(exc),
            request.method,
            request.url.path,
        )
    return _resposta_de_banco_ocupado()


@app.exception_handler(PoolEsgotadoError)
def _pool_esgotado(request: Request, exc: PoolEsgotadoError) -> JSONResponse:
    """O pool nao entregou conexao no `pool_timeout`. Nao e `DBAPIError`, por
    isso o handler proprio; a resposta e a mesma do banco ocupado."""
    _log.warning("pool do banco esgotado em %s %s", request.method, request.url.path)
    return _resposta_de_banco_ocupado()


def _resposta_de_banco_ocupado() -> JSONResponse:
    resposta = _erro(
        status.HTTP_503_SERVICE_UNAVAILABLE, BANCO_OCUPADO, CodigoDeErro.BANCO_OCUPADO
    )
    resposta.headers["Retry-After"] = str(SEGUNDOS_ATE_TENTAR_DE_NOVO)
    return resposta


@app.get("/health")
def health() -> dict[str, str]:
    """Liveness. NAO toca no banco: um liveness que consulta o banco derruba
    o processo toda vez que o banco pisca."""
    return {"status": "ok"}


@app.get("/ready")
def ready(
    engine: Annotated[Engine | None, Depends(get_engine_se_configurada)],
    response: Response,
) -> dict[str, str]:
    """Readiness. Abre a `connection` e consulta de verdade: um readiness que
    nao consulta mente sobre estar pronto.

    O status sai por `response.status_code` em vez de um `JSONResponse`: o
    tipo de retorno continua sendo `dict[str, str]`, que e o que o mypy
    confere e o que o schema do OpenAPI publica. Anotar o retorno como
    `JSONResponse | dict[str, str]` nao e opcao -- o FastAPI recusa a rota na
    importacao, com "Invalid args for response field".

    O corpo e em ingles de proposito. `/ready` e contrato de API, lido por
    orquestrador e por monitoramento; o texto em portugues que a pessoa le
    pertence ao frontend, que traduz o estado.

    Sem configuracao de banco (`engine` None), tambem 503 -- nao pronto --,
    com `not_configured` no lugar de `unavailable`: o corpo diz se o banco
    esta fora do ar ou se a implantacao nem sabe onde ele esta (pendencia 28).
    """
    if engine is None:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return {"status": "unavailable", "database": "not_configured"}
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    except SQLAlchemyError:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return {"status": "unavailable", "database": "unavailable"}
    return {"status": "ok", "database": "ok"}


@app.exception_handler(auth_errors.AuthenticationRequiredError)
def _auth_required(
    request: Request, exc: auth_errors.AuthenticationRequiredError
) -> JSONResponse:
    return JSONResponse(
        status_code=401,
        content={
            "detail": "autenticacao necessaria",
            "code": "authentication_required",
        },
    )


@app.exception_handler(auth_errors.AuthUnavailableError)
def _auth_unavailable(
    request: Request, exc: auth_errors.AuthUnavailableError
) -> JSONResponse:
    return JSONResponse(
        status_code=503,
        content={"detail": "autenticacao indisponivel", "code": "auth_unavailable"},
    )


@app.exception_handler(auth_errors.EmailUnavailableError)
def _email_unavailable(
    request: Request, exc: auth_errors.EmailUnavailableError
) -> JSONResponse:
    return JSONResponse(
        status_code=503,
        content={
            "detail": "envio de e-mail indisponivel",
            "code": "email_unavailable",
        },
    )


@app.exception_handler(auth_errors.CsrfRejectedError)
def _csrf_rejected(
    request: Request, exc: auth_errors.CsrfRejectedError
) -> JSONResponse:
    return JSONResponse(
        status_code=403,
        content={"detail": "origem ou prova csrf invalida", "code": "csrf_rejected"},
    )


@app.exception_handler(auth_errors.TurnstileVerificationError)
def _turnstile_failed(
    request: Request, exc: auth_errors.TurnstileVerificationError
) -> JSONResponse:
    return JSONResponse(
        status_code=403,
        content={
            "detail": "verificacao anti-robo falhou",
            "code": "turnstile_failed",
        },
    )


@app.exception_handler(auth_errors.SessionChangedError)
def _session_changed(
    request: Request, exc: auth_errors.SessionChangedError
) -> JSONResponse:
    return JSONResponse(
        status_code=409,
        content={"detail": "contexto da sessao alterado", "code": "session_changed"},
    )


@app.exception_handler(auth_errors.SessionNotFoundError)
def _session_not_found(
    request: Request, exc: auth_errors.SessionNotFoundError
) -> JSONResponse:
    return JSONResponse(
        status_code=404,
        content={"detail": "sessao nao encontrada", "code": "session_not_found"},
    )


@app.exception_handler(reminders_errors.DeviceNotFoundError)
def _device_not_found(
    request: Request, exc: reminders_errors.DeviceNotFoundError
) -> JSONResponse:
    return JSONResponse(
        status_code=404,
        content={"detail": "aparelho nao encontrado", "code": "device_not_found"},
    )


@app.exception_handler(reminders_errors.DeviceExpiredError)
def _device_expired(
    request: Request, exc: reminders_errors.DeviceExpiredError
) -> JSONResponse:
    return JSONResponse(
        status_code=410,
        content={"detail": "inscricao do aparelho vencida", "code": "device_expired"},
    )


@app.exception_handler(reminders_errors.PushFailedError)
def _push_failed(
    request: Request, exc: reminders_errors.PushFailedError
) -> JSONResponse:
    return JSONResponse(
        status_code=502,
        content={"detail": "o servico de push falhou", "code": "push_failed"},
    )


@app.exception_handler(reminders_errors.PushUnavailableError)
def _push_unavailable(
    request: Request, exc: reminders_errors.PushUnavailableError
) -> JSONResponse:
    return JSONResponse(
        status_code=503,
        content={"detail": "envio de push indisponivel", "code": "push_unavailable"},
    )


@app.exception_handler(auth_errors.InvalidAuthTokenError)
def _invalid_auth_token(
    request: Request, exc: auth_errors.InvalidAuthTokenError
) -> JSONResponse:
    return JSONResponse(
        status_code=400,
        content={"detail": "token invalido", "code": "invalid_auth_token"},
    )


@app.exception_handler(auth_errors.PasswordNotConfiguredError)
def _password_not_configured(
    request: Request, exc: auth_errors.PasswordNotConfiguredError
) -> JSONResponse:
    return JSONResponse(
        status_code=400,
        content={
            "detail": "conta sem senha local configurada",
            "code": "password_not_configured",
        },
    )


@app.exception_handler(auth_errors.AuthenticationRateLimitError)
def _auth_rate_limited(
    request: Request, exc: auth_errors.AuthenticationRateLimitError
) -> JSONResponse:
    return JSONResponse(
        status_code=429,
        content={
            "detail": "limite de tentativas excedido",
            "code": "auth_rate_limited",
        },
        headers={"Retry-After": str(exc.retry_after_seconds)},
    )


@app.exception_handler(ai_errors.AIUnavailableError)
def _ai_unavailable(
    request: Request, exc: ai_errors.AIUnavailableError
) -> JSONResponse:
    return _erro(
        status.HTTP_503_SERVICE_UNAVAILABLE, str(exc), CodigoDeErro.AI_UNAVAILABLE
    )


@app.exception_handler(ai_errors.AILimitExceededError)
def _ai_limit_exceeded(
    request: Request, exc: ai_errors.AILimitExceededError
) -> JSONResponse:
    return JSONResponse(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        content={"detail": str(exc), "code": CodigoDeErro.AI_LIMIT_EXCEEDED},
        headers={"Retry-After": str(exc.retry_after)},
    )


@app.exception_handler(ai_errors.AIRequestTooLargeError)
def _ai_request_too_large(
    request: Request, exc: ai_errors.AIRequestTooLargeError
) -> JSONResponse:
    return _erro(
        status.HTTP_422_UNPROCESSABLE_CONTENT,
        str(exc),
        CodigoDeErro.AI_REQUEST_TOO_LARGE,
    )


@app.exception_handler(ai_errors.AIReservationConflictError)
def _ai_operation_reused(
    request: Request, exc: ai_errors.AIReservationConflictError
) -> JSONResponse:
    return _erro(status.HTTP_409_CONFLICT, str(exc), CodigoDeErro.AI_OPERATION_REUSED)


@app.exception_handler(ai_errors.AIReservationStateError)
def _ai_reservation_state_conflict(
    request: Request, exc: ai_errors.AIReservationStateError
) -> JSONResponse:
    return _erro(
        status.HTTP_409_CONFLICT,
        str(exc),
        CodigoDeErro.AI_RESERVATION_STATE_CONFLICT,
    )


@app.exception_handler(ai_errors.AIReservationNotFoundError)
def _ai_reservation_not_found(
    request: Request, exc: ai_errors.AIReservationNotFoundError
) -> JSONResponse:
    return _erro(
        status.HTTP_404_NOT_FOUND, str(exc), CodigoDeErro.AI_RESERVATION_NOT_FOUND
    )
