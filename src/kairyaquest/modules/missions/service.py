"""Casos de uso da missao: orquestram o dominio e a persistencia.

Nenhuma funcao daqui conhece `Request`, `Response` ou codigo HTTP -- a
traducao para a web e da camada de rotas. E nenhuma delas commita: quem abre a
transacao e quem a fecha. O servico faz `flush`, que e o suficiente para o
banco atribuir identificadores e aplicar restricoes, e deixa a decisao de
tornar tudo permanente para o dono da transacao.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import Select, func, select, tuple_
from sqlalchemy.orm import Session, selectinload

from kairyaquest.core.clock import Clock
from kairyaquest.core.errors import (
    EstimativaForaDoLimite,
    MissaoExpiradaError,
    OperacaoReutilizadaError,
    PrazoDerivadoError,
    PrazoExpiradoError,
    PrazoForaDoLimite,
    PrazoInalteradoError,
)
from kairyaquest.modules.missions.cycle_domain import NAO_CONCLUIVEIS
from kairyaquest.modules.missions.cycle_service import ler_missao
from kairyaquest.modules.missions.domain import (
    MAX_MISSOES_ABERTAS,
    MissionState,
    MissionType,
    MotivoDoReagendamento,
    OrigemDoReagendamento,
    ProblemaDoNovoPrazo,
    TipoDeOperacao,
    TransicaoIlegalError,
    prazo_em_utc,
    problema_do_novo_prazo,
    validar_reagendamento,
    validar_transicao,
)
from kairyaquest.modules.missions.focus_service import (
    abrir_foco_ao_iniciar,
    fechar_foco_ao_concluir,
)
from kairyaquest.modules.missions.models import (
    Mission,
    MissionEvidence,
    MissionOperation,
    MissionReschedule,
)
from kairyaquest.modules.missions.operations import (
    UNICIDADE_DA_OPERACAO as UNICIDADE_DA_OPERACAO,
)
from kairyaquest.modules.missions.operations import (
    buscar_para_escrever as buscar_para_escrever,
)
from kairyaquest.modules.missions.operations import (
    exigir_mesma_operacao as _exigir_mesma_operacao,
)
from kairyaquest.modules.missions.operations import (
    gravar_operacao as _gravar_operacao,
)
from kairyaquest.modules.missions.operations import (
    mensagem_de_reuso as _reuso,
)
from kairyaquest.modules.missions.operations import (
    operacao_gravada as _operacao_gravada,
)
from kairyaquest.modules.progression.service import registrar_conclusao
from kairyaquest.modules.users.account_limits import exigir_espaco, travar_conta

CONCLUSAO = TipoDeOperacao.CONCLUSAO
INICIO = TipoDeOperacao.INICIO
REAGENDAMENTO = TipoDeOperacao.REAGENDAMENTO

# Os limites de NEGOCIO da avulsa (pendencia 26), distintos do teto tecnico
# `MAIOR_INTEIRO_DA_COLUNA` do schema, que so protege a coluna int4. A
# estimativa vai de um minuto a um dia inteiro (o teto que o ciclo ja dava a
# diaria e a especial); o prazo, de logo depois de agora ate um ano a frente.
# Um ano e o horizonte em que uma missao avulsa ainda e planejamento, e nao
# lembrete; alem dele o prazo deixa de pressionar e a missao some da agenda.
ESTIMATIVA_MINIMA_DA_AVULSA = 1
ESTIMATIVA_MAXIMA_DA_AVULSA = 1440
HORIZONTE_DO_PRAZO_DA_AVULSA = timedelta(days=365)


def validar_limites_da_avulsa(
    estimated_minutes: int, deadline: datetime, agora: datetime
) -> None:
    """Recusa a avulsa fora dos limites de negocio, estimativa primeiro.

    `agora` vem do relogio injetado de quem chama: o schema nao le hora, e esta
    funcao tambem nao. A ordem e fixa para que o mesmo pedido receba sempre o
    mesmo `code`.
    """
    if not (
        ESTIMATIVA_MINIMA_DA_AVULSA <= estimated_minutes <= ESTIMATIVA_MAXIMA_DA_AVULSA
    ):
        raise EstimativaForaDoLimite(
            f"a estimativa precisa ficar entre {ESTIMATIVA_MINIMA_DA_AVULSA} e "
            f"{ESTIMATIVA_MAXIMA_DA_AVULSA} minutos; veio {estimated_minutes}"
        )
    validar_prazo_da_avulsa(deadline, agora)


def validar_prazo_da_avulsa(deadline: datetime, agora: datetime) -> None:
    """Recusa o prazo fora de `(agora, agora + 365 dias]`.

    O intervalo e semiaberto no inicio: um prazo igual a `agora` ja venceu.
    Instantes sem fuso sao recusados com `ValueError` antes da comparacao, que
    estouraria `TypeError` cru.
    """
    if deadline.utcoffset() is None or agora.utcoffset() is None:
        raise ValueError("instante sem fuso: o prazo e um instante, nao uma hora")
    if not agora < deadline <= agora + HORIZONTE_DO_PRAZO_DA_AVULSA:
        raise PrazoForaDoLimite(
            "o prazo precisa estar no futuro e a no maximo "
            f"{HORIZONTE_DO_PRAZO_DA_AVULSA.days} dias de agora"
        )


def _exigir_vaga_de_missao(session: Session, user_id: int, *, novas: int) -> None:
    """Avulsas abertas, pendentes ou em andamento, contadas com a conta travada.
    As do ciclo nao contam: quem limita o plano e a semana."""
    travar_conta(session, user_id)
    abertas = session.scalars(
        select(func.count())
        .select_from(Mission)
        .where(
            Mission.user_id == user_id,
            Mission.mission_type == MissionType.AVULSA,
            Mission.state != MissionState.CONCLUIDA,
        )
    ).one()
    exigir_espaco(
        usados=abertas,
        novos=novas,
        limite=MAX_MISSOES_ABERTAS,
        codigo="limite_de_missoes",
    )


def criar_missao(
    session: Session,
    *,
    user_id: int,
    instructions: str,
    completion_criterion: str,
    difficulty: int,
    estimated_minutes: int,
    deadline: datetime,
) -> Mission:
    """Cria a missao em PENDENTE e devolve com o `id` ja atribuido.

    Trava a linha da conta e recusa com `LimiteAtingidoError` acima do teto.

    Os argumentos sao somente-nomeados de proposito: `difficulty` e
    `estimated_minutes` sao dois `int` seguidos, e trocar a ordem deles
    produziria uma missao de dificuldade 60 e sessenta minutos... que o
    CHECK do banco aceitaria sem reclamar. Nomear e o que impede o erro que
    nenhuma restricao pega.

    O `state` e passado explicitamente, e nao deixado por conta do
    `server_default` da coluna. O motivo esta em
    `test_criar_nao_depende_do_default_do_banco`: sem ele, o estado inicial
    da missao passaria a ser uma decisao do esquema, visivel so depois que o
    INSERT volta -- e `Mapped[MissionState]` promete um valor que o objeto
    ainda nao teria.

    O `deadline` e normalizado para UTC aqui, pelo motivo do `reagendar_missao`:
    com `expire_on_commit=False`, o 201 serializaria o offset que o cliente
    mandou (`-03:00`), e a mesma missao relida do banco -- o GET e o reenvio
    da `Idempotency-Key` -- sairia em `Z`. Com o instante ja em UTC, as
    respostas saem byte a byte iguais.
    """
    _exigir_vaga_de_missao(session, user_id, novas=1)
    missao = Mission(
        user_id=user_id,
        mission_type=MissionType.AVULSA,
        instructions=instructions,
        completion_criterion=completion_criterion,
        difficulty=difficulty,
        estimated_minutes=estimated_minutes,
        deadline=prazo_em_utc(deadline),
        state=MissionState.PENDENTE,
    )
    session.add(missao)
    # O flush existe porque o chamador precisa do `id`: sem ele a missao
    # recem-criada nao tem como ser referenciada pela resposta da API.
    session.flush()
    return missao


def listar_missoes(session: Session, user_id: int) -> list[Mission]:
    """As missoes do usuario, da que vence primeiro para a que vence por ultimo.

    A ordem e parte do contrato, nao um detalhe: sem `order_by` o PostgreSQL
    pode devolver as linhas em qualquer ordem, e a lista mudaria de ordem
    sozinha entre dois carregamentos da tela. `id` entra como desempate para
    que dois prazos iguais tambem tenham ordem definida.

    So avulsas: a diaria e a especial aparecem pelo ciclo (`GET /api/cycle`), e
    listar uma diaria futura aqui a revelaria (C11).

    `selectinload` na evidencia, na avaliacao e no historico de prazos
    (pendencia 96): o `MissionRead` le os tres de cada missao, e com o
    `lazy="select"` do modelo cada missao listada custava tres consultas a
    mais. Assim a listagem custa quatro consultas, qualquer que seja o tamanho
    dela.
    """
    return list(session.scalars(_avulsas_em_ordem(user_id)))


def listar_pagina_de_missoes(
    session: Session,
    user_id: int,
    *,
    limite: int,
    depois_de: tuple[datetime, int] | None,
) -> list[Mission]:
    """Uma pagina de `listar_missoes`, por keyset: ate `limite` missoes
    depois do cursor `(deadline, id)`, na mesma ordem.

    A comparacao de linha `(deadline, id) > (:prazo, :id)` e a propria ordem
    da listagem, entao, com os prazos parados, o cursor nao repete nem pula
    uma missao, e dois prazos iguais na fronteira de pagina desempatam pelo
    `id`. Um reagendamento no meio da navegacao move a missao na ordem e
    pode repeti-la ou tira-la das paginas seguintes (ver
    `MissionListQuery`). O prazo da avulsa e `NOT NULL`
    (`ck_missions_prazo_do_tipo`): nao ha NULL para quebrar a comparacao.
    """
    consulta = _avulsas_em_ordem(user_id)
    if depois_de is not None:
        consulta = consulta.where(tuple_(Mission.deadline, Mission.id) > depois_de)
    return list(session.scalars(consulta.limit(limite)))


def _avulsas_em_ordem(user_id: int) -> Select[Mission]:
    return (
        select(Mission)
        .options(
            selectinload(Mission.evidence),
            selectinload(Mission.evaluation),
            selectinload(Mission.reschedules),
            selectinload(Mission.focus_sessions),
        )
        .where(
            Mission.user_id == user_id,
            Mission.mission_type == MissionType.AVULSA,
        )
        .order_by(Mission.deadline, Mission.id)
    )


@dataclass(frozen=True)
class NovaEvidencia:
    """A evidencia de uma conclusao, ja validada pela borda (E3)."""

    texto: str
    link: str | None


def _mesma_evidencia(
    gravada: MissionEvidence | None, pedida: NovaEvidencia | None
) -> bool:
    """O reenvio so e o MESMO pedido se trouxer a MESMA evidencia (ou nenhuma
    nas duas vezes): "mesmo id, outro conteudo" e chave gasta, como o
    `client_message_id` da conversa (1b-1)."""
    if gravada is None or pedida is None:
        return gravada is None and pedida is None
    return (gravada.text, gravada.link) == (pedida.texto, pedida.link)


def concluir_missao(
    session: Session,
    user_id: int,
    mission_id: int,
    operation_id: str,
    *,
    clock: Clock,
    evidencia: NovaEvidencia | None = None,
) -> Mission:
    """Conclui a missao, de forma idempotente pelo identificador de operacao.

    Sao DOIS comportamentos opostos, e confundi-los quebra o cliente ou deixa
    passar conclusao duplicada:

    - **Mesma operacao, reenviada** (a rede caiu, o dedo bateu duas vezes):
      devolve o MESMO sucesso de antes, sem erro. Reenviar nao e erro.
    - **Operacao NOVA sobre missao ja concluida**: e uma tentativa nova de
      transicao ilegal, e recebe `TransicaoIlegalError` explicando o bloqueio.

    A ordem das duas primeiras linhas e o que faz isso valer tambem sob
    concorrencia, e nao so na repeticao sequencial. O `SELECT ... FOR UPDATE`
    vem ANTES da consulta a mission_operations: ele e o ponto de
    serializacao, e tudo depois dele acontece com a missao travada. Duas
    conexoes simultaneas entram uma de cada vez, e a segunda le o resultado
    ja commitado da primeira -- encontrando a operacao, se for reenvio, ou o
    estado `concluida`, se for operacao nova.

    Inverter as duas linhas parece equivalente e nao e: consultar
    mission_operations antes de travar faz com que dois reenvios SIMULTANEOS
    da mesma operacao nao encontrem nada, e o segundo receba erro em vez do
    sucesso repetido -- justamente a promessa que a idempotencia existe para
    cumprir.

    Reusar um `operation_id` em OUTRA missao, ou na MESMA com OUTRA evidencia,
    nao e nenhuma das duas coisas: e chave gasta, e recebe
    `OperacaoReutilizadaError`. Esse caso tem dois
    caminhos possiveis -- a consulta abaixo encontra a operacao alheia, ou a
    restricao unica recusa o INSERT quando a operacao alheia foi gravada
    depois da consulta -- e os DOIS terminam no mesmo erro. Sem isso, o mesmo
    engano do cliente daria 200 em sequencia e 500 em paralelo, conforme o
    escalonador.
    """
    missao = buscar_para_escrever(session, user_id, mission_id, travar=True)

    # A hora e lida AQUI, com a linha ja travada, e nao antes da busca
    # (decisao C13 da spec do ciclo diario). Lida antes, uma conclusao que
    # esperasse a trava de outra carregaria um instante anterior a espera. A
    # hora decide a ocultacao, a regra do dia e o `completed_at`.
    # Provado por `test_relogio_e_lido_com_a_linha_ja_travada`.
    agora = clock()

    # Ocultacao ANTES do reenvio (spec, "Ordem da conclusao", passo 3): um
    # `operation_id` gasto em outra missao, mandado ao id de uma missao
    # oculta, cairia na checagem de reuso e receberia 409, enquanto um id
    # inexistente recebe 404 -- a diferenca revelaria que ela existe.
    # `ler_missao` levanta o mesmo `MissaoNaoEncontradaError` de "nao existe".
    lida = ler_missao(session, missao, agora)

    ja_feita = _operacao_gravada(session, user_id, operation_id)
    if ja_feita is not None:
        _exigir_mesma_operacao(ja_feita, mission_id, operation_id, CONCLUSAO)
        # Mesma chave, OUTRA evidencia: chave gasta, nao reenvio.
        if not _mesma_evidencia(missao.evidence, evidencia):
            raise OperacaoReutilizadaError(_reuso(operation_id))
        # Mesma missao e mesmo tipo: e reenvio, e o resultado e o de antes.
        # `missao` ja E a missao da operacao -- a conferencia acima garante.
        return missao

    # Regra do dia, so para o que nao foi concluido (a disponibilidade de uma
    # missao concluida e `concluida`, que nao esta em NAO_CONCLUIVEIS). Depois
    # do reenvio: a conclusao das 23:59:59 reenviada as 00:00:01 ja devolveu o
    # mesmo 200 acima.
    if lida.availability in NAO_CONCLUIVEIS:
        raise MissaoExpiradaError(
            f"missao {mission_id} nao pode mais ser concluida: "
            f"{lida.availability.value}"
        )

    validar_transicao(missao.state, MissionState.CONCLUIDA)
    missao.state = MissionState.CONCLUIDA
    missao.completed_at = agora
    if evidencia is not None:
        missao.evidence = MissionEvidence(
            text=evidencia.texto, link=evidencia.link, submitted_at=agora
        )
    session.add(
        MissionOperation(
            user_id=user_id,
            operation_id=operation_id,
            mission_id=missao.id,
            kind=CONCLUSAO,
        )
    )
    _gravar_operacao(session, operation_id)
    fechar_foco_ao_concluir(session, missao, agora)

    # O credito da progressao, na MESMA transacao (D3) e com a missao ja
    # travada. Depois do `flush` da operacao, e nao antes (decisao P1 do plano
    # do D): antes, o autoflush das consultas da progressao gravaria a
    # operacao FORA do `try` que traduz o reuso de chave.
    registrar_conclusao(session, missao, agora)
    return missao


def iniciar_missao(
    session: Session,
    user_id: int,
    mission_id: int,
    operation_id: str,
    *,
    clock: Clock,
) -> Mission:
    """Inicia a missao (F1-F3), na MESMA ordem da conclusao: trava, relogio,
    ocultacao, reenvio, regra do dia, transicao. Ver `concluir_missao` para o
    porque de cada passo; aqui so muda o destino e o `kind`."""
    missao = buscar_para_escrever(session, user_id, mission_id, travar=True)
    agora = clock()
    lida = ler_missao(session, missao, agora)

    ja_feita = _operacao_gravada(session, user_id, operation_id)
    if ja_feita is not None:
        _exigir_mesma_operacao(ja_feita, mission_id, operation_id, INICIO)
        return missao

    if lida.availability in NAO_CONCLUIVEIS:
        raise MissaoExpiradaError(
            f"missao {mission_id} nao pode mais ser iniciada: {lida.availability.value}"
        )

    validar_transicao(missao.state, MissionState.EM_ANDAMENTO)
    missao.state = MissionState.EM_ANDAMENTO
    missao.started_at = agora
    session.add(
        MissionOperation(
            user_id=user_id,
            operation_id=operation_id,
            mission_id=missao.id,
            kind=INICIO,
        )
    )
    _gravar_operacao(session, operation_id)
    abrir_foco_ao_iniciar(session, missao, agora)
    return missao


def reagendar_missao(
    session: Session,
    user_id: int,
    mission_id: int,
    operation_id: str,
    *,
    novo_prazo: datetime,
    motivo: MotivoDoReagendamento,
    origem: OrigemDoReagendamento,
    clock: Clock,
) -> Mission:
    """Troca o prazo e grava o elo do historico (F6-F13).

    A ordem e a da conclusao (trava, relogio, ocultacao, reenvio), e TODAS as
    recusas vem antes da primeira escrita: a confirmacao da Kairya (F17) grava a
    falha da acao depois de uma recusa daqui, na mesma transacao, e nada desta
    funcao pode ter ido ao banco antes dela.

    O `novo_prazo` e normalizado para UTC na entrada, pelo mesmo motivo do
    `MissionCreate.deadline`: com `expire_on_commit=False` a primeira resposta
    serializaria o instante COM o offset que o cliente mandou (`-03:00`), e o
    reenvio, lido do banco, o mesmo instante em `Z` -- o "mesmo corpo" (F13)
    nao seria o mesmo. Normalizar aqui vale para a tela e para a Kairya.
    `prazo_em_utc` recusa, com `ValueError` e antes de tudo, o instante sem fuso
    e o que nao cabe em UTC: `astimezone` sozinho aceitaria o primeiro com o
    fuso da maquina.
    """
    novo_prazo = prazo_em_utc(novo_prazo)
    missao = buscar_para_escrever(session, user_id, mission_id, travar=True)
    agora = clock()
    lida = ler_missao(session, missao, agora)

    ja_feita = _operacao_gravada(session, user_id, operation_id)
    if ja_feita is not None:
        _exigir_mesma_operacao(ja_feita, mission_id, operation_id, REAGENDAMENTO)
        gravado = session.scalars(
            select(MissionReschedule).where(
                MissionReschedule.user_id == user_id,
                MissionReschedule.operation_id == operation_id,
            )
        ).one()
        # Mesma chave, OUTRO pedido: chave gasta (F13). Instantes comparam
        # como instantes.
        if (gravado.new_deadline, gravado.reason) != (novo_prazo, motivo):
            raise OperacaoReutilizadaError(_reuso(operation_id))
        return missao

    if missao.mission_type is not MissionType.AVULSA:
        raise PrazoDerivadoError(
            f"missao {mission_id} e {missao.mission_type.value}: o prazo vem do ciclo"
        )
    validar_reagendamento(missao.state)
    problema = problema_do_novo_prazo(novo_prazo, lida.deadline, agora)
    if problema is ProblemaDoNovoPrazo.NO_PASSADO:
        raise PrazoExpiradoError("o novo prazo precisa estar no futuro")
    if problema is ProblemaDoNovoPrazo.INALTERADO:
        raise PrazoInalteradoError("o novo prazo e igual ao prazo atual")
    # O teto do horizonte (pendencia 26), DEPOIS das recusas de F9: o passado
    # continua `prazo_expirado`, contrato que a tela e a Kairya ja traduzem.
    # Antes da primeira escrita, como toda recusa daqui.
    validar_prazo_da_avulsa(novo_prazo, agora)

    # A operacao primeiro: a linha do historico tem FK para ela.
    session.add(
        MissionOperation(
            user_id=user_id,
            operation_id=operation_id,
            mission_id=missao.id,
            kind=REAGENDAMENTO,
        )
    )
    _gravar_operacao(session, operation_id)
    missao.reschedules.append(
        MissionReschedule(
            user_id=user_id,
            operation_id=operation_id,
            previous_deadline=lida.deadline,
            new_deadline=novo_prazo,
            reason=motivo,
            origin=origem,
            rescheduled_at=agora,
        )
    )
    missao.deadline = novo_prazo
    session.flush()
    return missao


def missao_reagendavel(
    session: Session, user_id: int, mission_id: int
) -> Mission | None:
    """A missao que a Kairya pode propor reagendar (F16), ou `None`. Sem trava:
    e so a pre-condicao da PROPOSTA; a confirmacao revalida tudo com a trava."""
    missao = session.get(Mission, mission_id)
    if (
        missao is None
        or missao.user_id != user_id
        or missao.mission_type is not MissionType.AVULSA
        or missao.state is MissionState.CONCLUIDA
    ):
        return None
    return missao


@dataclass(frozen=True)
class ParteDaDivisao:
    """Uma das partes resultantes da divisao de uma missao avulsa."""

    instructions: str
    completion_criterion: str
    difficulty: int
    estimated_minutes: int
    deadline: datetime


@dataclass(frozen=True)
class ResultadoDaDivisao:
    """Missao original atualizada (Parte 1) e novas missoes (Partes 2..N)."""

    missao_original: Mission
    missoes_criadas: tuple[Mission, ...]


def dividir_missao(
    session: Session,
    user_id: int,
    mission_id: int,
    *,
    partes: Sequence[ParteDaDivisao],
    clock: Clock,
) -> ResultadoDaDivisao:
    """Atualiza a missao avulsa original com a Parte 1 e cria Partes 2..N."""
    if len(partes) < 2:
        raise ValueError("a divisao exige ao menos duas partes")
    missao = buscar_para_escrever(session, user_id, mission_id, travar=True)
    agora = clock()
    if missao.mission_type is not MissionType.AVULSA:
        raise PrazoDerivadoError(
            f"missao {mission_id} e {missao.mission_type.value}: nao pode ser dividida"
        )
    if missao.state is MissionState.CONCLUIDA:
        raise TransicaoIlegalError(
            f"nao e possivel dividir a missao {mission_id} porque ja foi concluida"
        )
    for parte in partes:
        if parte.deadline <= agora:
            raise PrazoExpiradoError("o prazo proposto precisa estar no futuro")
        validar_limites_da_avulsa(parte.estimated_minutes, parte.deadline, agora)

    # Antes de mexer na original: sem vaga, a divisao nao deixa nada pela metade.
    _exigir_vaga_de_missao(session, user_id, novas=len(partes) - 1)

    primeira = partes[0]
    missao.instructions = primeira.instructions
    missao.completion_criterion = primeira.completion_criterion
    missao.difficulty = primeira.difficulty
    missao.estimated_minutes = primeira.estimated_minutes
    missao.deadline = prazo_em_utc(primeira.deadline)

    criadas = tuple(
        criar_missao(
            session,
            user_id=user_id,
            instructions=parte.instructions,
            completion_criterion=parte.completion_criterion,
            difficulty=parte.difficulty,
            estimated_minutes=parte.estimated_minutes,
            deadline=parte.deadline,
        )
        for parte in partes[1:]
    )
    session.flush()
    return ResultadoDaDivisao(missao_original=missao, missoes_criadas=criadas)


def registrar_evidencia(
    session: Session,
    user_id: int,
    mission_id: int,
    operation_id: str,
    *,
    texto: str,
    clock: Clock,
) -> Mission:
    """Registra evidencia na missao, concluindo-a se ainda estiver aberta."""
    missao = buscar_para_escrever(session, user_id, mission_id, travar=True)
    agora = clock()
    ler_missao(session, missao, agora)
    if missao.state is MissionState.CONCLUIDA:
        if _operacao_gravada(session, user_id, operation_id) is not None:
            raise OperacaoReutilizadaError(_reuso(operation_id))
        if missao.evidence is not None:
            raise TransicaoIlegalError(
                f"missao {mission_id} ja possui evidencia registrada"
            )
        missao.evidence = MissionEvidence(text=texto, link=None, submitted_at=agora)
        session.flush()
        return missao
    return concluir_missao(
        session,
        user_id,
        mission_id,
        operation_id,
        clock=lambda: agora,
        evidencia=NovaEvidencia(texto=texto, link=None),
    )
