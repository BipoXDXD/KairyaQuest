"""Casos de uso do ciclo diario: criar o plano da semana e ler o ciclo.

Como `service.py`, nada aqui conhece HTTP e nada commita: quem abre a
transacao e quem a fecha. A leitura e sempre DERIVADA (decisao C2): o que esta
revelado, disponivel, perdido ou expirado sai do relogio, do plano e das
conclusoes, e nunca de uma coluna.

A ocultacao (C11) mora em `ler_missao`: o que ainda nao foi revelado levanta
`MissaoNaoEncontradaError`, o MESMO erro de "nao existe". A conclusao usa a
mesma funcao, e e isso que impede a leitura e a conclusao de discordarem
sobre o que existe (decisao P6 do plano do B).
"""

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING

from sqlalchemy import Text, func, select, type_coerce
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from kairyaquest.core.clock import Clock
from kairyaquest.core.errors import (
    MissaoNaoEncontradaError,
    PlanoExistenteError,
    PlanoNaoReplanejavelError,
    SemanaDistanteError,
    SemanaEncerradaError,
)
from kairyaquest.modules.missions.cycle_domain import (
    DIAS_DA_SEMANA,
    DIAS_POR_MARCO,
    Availability,
    DiaDoPlano,
    Historico,
    com_inicio_a_tempo,
    dia_de,
    dias_da_semana,
    dias_para_o_marco,
    disponibilidade_da_diaria,
    disponibilidade_da_especial,
    fim_da_janela_da_especial,
    fim_do_dia,
    marco_da_semana,
    marco_mais_recente,
    na_conclusao_tardia,
    segunda_da_semana,
    sequencia,
)
from kairyaquest.modules.missions.domain import (
    DIFICULDADE_DA_ESPECIAL,
    EstadoDaAvaliacao,
    MissionState,
    MissionType,
)
from kairyaquest.modules.missions.models import (
    Mission,
    MissionEvaluation,
    MissionEvidence,
    MissionFocusSession,
    WeeklyPlan,
)
from kairyaquest.modules.missions.plan_fingerprint import creation_fingerprint

if TYPE_CHECKING:
    from kairyaquest.modules.missions.cycle_schemas import PlanCreationReceipt

# O nome da restricao do plano repetido: reconhece QUAL IntegrityError e o
# 409, pelo mesmo motivo de `UNICIDADE_DA_OPERACAO` em service.py.
UNICIDADE_DA_SEMANA = "uq_weekly_plans_user_id_week_start"


@dataclass(frozen=True)
class NovaDiaria:
    instructions: str
    completion_criterion: str
    difficulty: int
    estimated_minutes: int


@dataclass(frozen=True)
class NovaEspecial:
    """Sem dificuldade: a especial esta sempre na maxima (C9)."""

    instructions: str
    completion_criterion: str
    estimated_minutes: int


@dataclass(frozen=True)
class MissaoLida:
    """A missao com o que e derivado dela: o prazo e a disponibilidade."""

    missao: Mission
    deadline: datetime
    availability: Availability


@dataclass(frozen=True)
class DiaLido:
    """Um dia da trilha. Dia futuro e bau fechado: `missao` e None (B3)."""

    dia: date
    availability: Availability
    missao: MissaoLida | None


@dataclass(frozen=True)
class EspecialLida:
    """A especial da trilha. Bloqueada, e um marcador sem missao."""

    availability: Availability
    progresso: int
    missao: MissaoLida | None


@dataclass(frozen=True)
class PlanoLido:
    semana: date
    dias: list[DiaLido]
    especial: EspecialLida


@dataclass(frozen=True)
class PlanoAtualLido:
    """Plano da semana atual acompanhado da sequencia atual do ciclo."""

    plano: PlanoLido | None
    sequencia: int
    dias_para_o_marco: int


@dataclass(frozen=True)
class DiaContexto:
    """Resumo de um dia de plano semanal para o contexto da Kairya."""

    dia: date
    state: MissionState
    availability: Availability
    editable: bool
    instructions: str
    completion_criterion: str
    difficulty: int
    estimated_minutes: int


@dataclass(frozen=True)
class EspecialContexto:
    """Resumo da missao especial de um plano para o contexto da Kairya."""

    state: MissionState
    availability: Availability
    editable: bool
    instructions: str
    completion_criterion: str
    estimated_minutes: int


@dataclass(frozen=True)
class PlanoContexto:
    """Visao do plano semanal (atual ou proximo) para o contexto da Kairya."""

    semana: date
    dias: tuple[DiaContexto, ...]
    especial: EspecialContexto


@dataclass(frozen=True)
class CicloLido:
    hoje: date
    missao: MissaoLida | None
    sequencia: int
    dias_para_o_marco: int
    especial: MissaoLida | None
    # F25: a diaria de ontem, iniciada a tempo, enquanto pode ser concluida
    # com atraso (e, depois de concluida com atraso, ate o limite).
    diaria_de_ontem: MissaoLida | None


def dia_da_diaria(missao: Mission) -> date:
    """O dia de uma diaria. Nulo seria o esquema divergindo do CHECK."""
    if missao.day is None:
        raise RuntimeError(
            f"missao {missao.id} sem dia: o CHECK ck_missions_dia_do_tipo foi violado"
        )
    return missao.day


def leitura_da_avulsa(missao: Mission) -> MissaoLida:
    """A avulsa lida: o prazo e o da coluna, e a disponibilidade so distingue
    concluida (decisao P3 do plano do B) -- a avulsa nao tem regra de dia."""
    if missao.deadline is None:
        raise RuntimeError(
            f"missao {missao.id} sem prazo: o CHECK ck_missions_prazo_do_tipo "
            "foi violado"
        )
    if missao.state is MissionState.CONCLUIDA:
        return MissaoLida(missao, missao.deadline, Availability.CONCLUIDA)
    return MissaoLida(missao, missao.deadline, Availability.DISPONIVEL)


def carregar_historico(session: Session, user_id: int) -> dict[date, DiaDoPlano]:
    """Os dias planejados do usuario, de todas as semanas.

    Le o historico inteiro a cada calculo (custo declarado da C2). Com usuario
    unico e 7 linhas por semana, nao pesa.
    """
    linhas = session.execute(
        select(Mission, WeeklyPlan.created_at)
        .join(WeeklyPlan, Mission.plan_id == WeeklyPlan.id)
        .where(Mission.user_id == user_id, Mission.mission_type == MissionType.DIARIA)
    )
    return {
        dia_da_diaria(missao): DiaDoPlano(
            concluida=missao.state is MissionState.CONCLUIDA,
            plano_criado_em=dia_de(criado_em),
        )
        for missao, criado_em in linhas
    }


def _plano_da_missao(session: Session, missao: Mission) -> WeeklyPlan:
    # `.one()`: a FK composta garante o plano; a falta dele e divergencia.
    return session.scalars(
        select(WeeklyPlan).where(WeeklyPlan.id == missao.plan_id)
    ).one()


def _ler_diaria(missao: Mission, plano: WeeklyPlan, agora: datetime) -> MissaoLida:
    hoje = dia_de(agora)
    dia = dia_da_diaria(missao)
    if dia > hoje:
        raise MissaoNaoEncontradaError(
            f"missao {missao.id} e a diaria de {dia}, ainda nao revelada"
        )
    estado = DiaDoPlano(
        concluida=missao.state is MissionState.CONCLUIDA,
        plano_criado_em=dia_de(plano.created_at),
    )
    prazo = fim_do_dia(dia)
    return MissaoLida(
        missao,
        prazo,
        com_inicio_a_tempo(
            disponibilidade_da_diaria(dia, estado, hoje),
            prazo,
            missao.started_at,
            agora,
        ),
    )


def _ler_especial(missao: Mission, marco: date, agora: datetime) -> MissaoLida:
    prazo = fim_da_janela_da_especial(marco)
    return MissaoLida(
        missao,
        prazo,
        com_inicio_a_tempo(
            disponibilidade_da_especial(
                marco, missao.state is MissionState.CONCLUIDA, agora
            ),
            prazo,
            missao.started_at,
            agora,
        ),
    )


def ler_missao(session: Session, missao: Mission, agora: datetime) -> MissaoLida:
    """A missao lida, ou `MissaoNaoEncontradaError` se ainda nao foi revelada.

    Nao revelado (C11): a diaria de um dia futuro (inclusive de uma semana
    futura) e a especial sem marco. Os dois respondem o mesmo 404 de "nao
    existe" -- a distincao vai so para a mensagem, que o handler registra no
    log e nao devolve.
    """
    if missao.mission_type is MissionType.AVULSA:
        return leitura_da_avulsa(missao)
    plano = _plano_da_missao(session, missao)
    if missao.mission_type is MissionType.DIARIA:
        return _ler_diaria(missao, plano, agora)
    marco = marco_da_semana(
        carregar_historico(session, missao.user_id), plano.week_start
    )
    if marco is None:
        raise MissaoNaoEncontradaError(
            f"missao {missao.id} e uma especial ainda bloqueada"
        )
    return _ler_especial(missao, marco, agora)


def _validar_alcance_da_semana(semana: date, hoje: date) -> None:
    """Valida limites da semana antes de qualquer aritmetica sobre `semana`."""
    segunda_atual = segunda_da_semana(hoje)
    if semana > segunda_atual + timedelta(days=DIAS_DA_SEMANA):
        raise SemanaDistanteError(
            f"a semana de {semana} fica alem da seguinte a atual ({segunda_atual})"
        )
    if semana + timedelta(days=DIAS_DA_SEMANA - 1) < hoje:
        raise SemanaEncerradaError(f"a semana de {semana} ja terminou")


def criar_plano(
    session: Session,
    *,
    user_id: int,
    semana: date,
    diarias: Sequence[NovaDiaria],
    especial: NovaEspecial,
    clock: Clock,
) -> PlanoLido:
    """Cria o plano da semana e devolve na forma da trilha.

    A ordem das recusas importa: `semana_distante` vem ANTES de qualquer
    aritmetica sobre `semana`, porque e ela que impede o estouro de uma semana
    no ano 9999. So depois dela e seguro somar dias a `semana`.
    """
    if len(diarias) != DIAS_DA_SEMANA:
        raise ValueError(
            f"o plano precisa de {DIAS_DA_SEMANA} diarias, recebeu {len(diarias)}"
        )
    agora = clock()
    hoje = dia_de(agora)
    _validar_alcance_da_semana(semana, hoje)

    # A fronteira comum recebe os valores já normalizados dos dois chamadores
    # (POST e Kairya). Não revalida o serviço nem muda as recusas do banco.
    # Import local evita o ciclo: os schemas também descrevem as leituras daqui.
    from kairyaquest.modules.missions.cycle_schemas import (
        BonusCreate,
        DailyCreate,
        PlanCreate,
    )

    entrada = PlanCreate.model_construct(
        week_start=semana,
        days=[DailyCreate.model_construct(**asdict(nova)) for nova in diarias],
        bonus=BonusCreate.model_construct(**asdict(especial)),
    )
    plano = WeeklyPlan(
        user_id=user_id,
        week_start=semana,
        created_at=agora,
        creation_fingerprint=creation_fingerprint(entrada),
    )
    session.add(plano)
    try:
        session.flush()
    except IntegrityError as erro:
        if UNICIDADE_DA_SEMANA not in str(erro.orig):
            raise
        raise PlanoExistenteError(
            f"ja existe plano para a semana de {semana}"
        ) from erro

    for indice, nova in enumerate(diarias):
        session.add(
            Mission(
                user_id=user_id,
                mission_type=MissionType.DIARIA,
                plan_id=plano.id,
                day=semana + timedelta(days=indice),
                instructions=nova.instructions,
                completion_criterion=nova.completion_criterion,
                difficulty=nova.difficulty,
                estimated_minutes=nova.estimated_minutes,
                deadline=None,
                state=MissionState.PENDENTE,
            )
        )
    session.add(
        Mission(
            user_id=user_id,
            mission_type=MissionType.ESPECIAL,
            plan_id=plano.id,
            day=None,
            instructions=especial.instructions,
            completion_criterion=especial.completion_criterion,
            difficulty=DIFICULDADE_DA_ESPECIAL,
            estimated_minutes=especial.estimated_minutes,
            deadline=None,
            state=MissionState.PENDENTE,
        )
    )
    session.flush()
    return _ler_plano(session, plano, agora)


def read_plan_receipt(
    session: Session, *, user_id: int, week_start: date
) -> PlanCreationReceipt:
    """Lê só a prova original do dono, inclusive depois de encerrar a semana."""
    from kairyaquest.modules.missions.cycle_schemas import PlanCreationReceipt

    row = session.execute(
        select(
            WeeklyPlan.id, WeeklyPlan.week_start, WeeklyPlan.creation_fingerprint
        ).where(WeeklyPlan.user_id == user_id, WeeklyPlan.week_start == week_start)
    ).one_or_none()
    if row is None:
        raise MissaoNaoEncontradaError("recibo do plano nao encontrado")
    return PlanCreationReceipt(
        plan_id=row.id,
        week_start=row.week_start,
        creation_fingerprint=row.creation_fingerprint,
    )


def _ler_plano_com_sequencia(
    session: Session, plano: WeeklyPlan, agora: datetime
) -> tuple[PlanoLido, int, int]:
    hoje = dia_de(agora)
    diarias: dict[date, Mission] = {}
    especiais: list[Mission] = []
    for missao in session.scalars(
        select(Mission)
        .where(Mission.plan_id == plano.id)
        .options(
            selectinload(Mission.evidence),
            selectinload(Mission.evaluation),
            selectinload(Mission.reschedules),
            selectinload(Mission.focus_sessions),
        )
    ):
        if missao.mission_type is MissionType.DIARIA:
            diarias[dia_da_diaria(missao)] = missao
        else:
            especiais.append(missao)
    # Exatamente uma: o indice unico parcial garante no maximo uma, e o
    # servico cria sempre uma. O desempacotamento falha alto se nao for.
    (especial,) = especiais

    dias: list[DiaLido] = []
    for dia in dias_da_semana(plano.week_start):
        if dia > hoje:
            dias.append(DiaLido(dia, Availability.BLOQUEADA, None))
            continue
        lida = _ler_diaria(diarias[dia], plano, agora)
        dias.append(DiaLido(dia, lida.availability, lida))

    historico = carregar_historico(session, plano.user_id)
    atual = sequencia(historico, hoje)
    progresso = atual % DIAS_POR_MARCO
    marco = marco_da_semana(historico, plano.week_start)
    if marco is None:
        plano_lido = PlanoLido(
            plano.week_start,
            dias,
            EspecialLida(Availability.BLOQUEADA, progresso, None),
        )
    else:
        lida_especial = _ler_especial(especial, marco, agora)
        plano_lido = PlanoLido(
            plano.week_start,
            dias,
            EspecialLida(lida_especial.availability, progresso, lida_especial),
        )
    return plano_lido, atual, dias_para_o_marco(atual)


def _ler_plano(session: Session, plano: WeeklyPlan, agora: datetime) -> PlanoLido:
    plano_lido, _, _ = _ler_plano_com_sequencia(session, plano, agora)
    return plano_lido


def ler_plano_por_id(session: Session, plan_id: int, *, clock: Clock) -> PlanoLido:
    """Le um plano existente pelo identificador, para reenvio idempotente."""
    plano = session.get(WeeklyPlan, plan_id)
    assert plano is not None
    return _ler_plano(session, plano, clock())


def ler_plano_atual(
    session: Session, user_id: int, *, clock: Clock
) -> PlanoLido | None:
    """O plano da semana atual, ou None: "sem plano" e estado, nao erro."""
    agora = clock()
    plano = session.scalar(
        select(WeeklyPlan).where(
            WeeklyPlan.user_id == user_id,
            WeeklyPlan.week_start == segunda_da_semana(dia_de(agora)),
        )
    )
    if plano is None:
        return None
    return _ler_plano(session, plano, agora)


def ler_plano_atual_com_sequencia(
    session: Session, user_id: int, *, clock: Clock
) -> PlanoAtualLido:
    """Plano da semana atual com `sequencia` e `dias_para_o_marco` sem query extra."""
    agora = clock()
    hoje = dia_de(agora)
    plano = session.scalar(
        select(WeeklyPlan).where(
            WeeklyPlan.user_id == user_id,
            WeeklyPlan.week_start == segunda_da_semana(hoje),
        )
    )
    if plano is None:
        atual = sequencia(carregar_historico(session, user_id), hoje)
        return PlanoAtualLido(
            plano=None,
            sequencia=atual,
            dias_para_o_marco=dias_para_o_marco(atual),
        )
    plano_lido, atual, faltam = _ler_plano_com_sequencia(session, plano, agora)
    return PlanoAtualLido(
        plano=plano_lido,
        sequencia=atual,
        dias_para_o_marco=faltam,
    )


def _disponibilidade_especial_contexto(
    especial: Mission, marco: date | None, agora: datetime
) -> Availability:
    disp = disponibilidade_da_especial(
        marco, especial.state is MissionState.CONCLUIDA, agora
    )
    if marco is None:
        return disp
    return com_inicio_a_tempo(
        disp, fim_da_janela_da_especial(marco), especial.started_at, agora
    )


def _montar_dia_contexto(
    missao: Mission, criado_em: date, hoje: date, agora: datetime
) -> DiaContexto:
    dia = dia_da_diaria(missao)
    estado = DiaDoPlano(
        concluida=missao.state is MissionState.CONCLUIDA,
        plano_criado_em=criado_em,
    )
    disp = com_inicio_a_tempo(
        disponibilidade_da_diaria(dia, estado, hoje),
        fim_do_dia(dia),
        missao.started_at,
        agora,
    )
    return DiaContexto(
        dia=dia,
        state=missao.state,
        availability=disp,
        editable=dia > hoje and missao.state is MissionState.PENDENTE,
        instructions=missao.instructions,
        completion_criterion=missao.completion_criterion,
        difficulty=missao.difficulty,
        estimated_minutes=missao.estimated_minutes,
    )


def _montar_plano_contexto(
    plano: WeeklyPlan,
    missoes: Sequence[Mission],
    historico: Historico,
    agora: datetime,
    hoje: date,
) -> PlanoContexto:
    diarias: dict[date, Mission] = {}
    especiais: list[Mission] = []
    for missao in missoes:
        if missao.mission_type is MissionType.DIARIA:
            diarias[dia_da_diaria(missao)] = missao
        else:
            especiais.append(missao)
    (especial,) = especiais
    criado_em = dia_de(plano.created_at)
    dias = tuple(
        _montar_dia_contexto(diarias[dia], criado_em, hoje, agora)
        for dia in dias_da_semana(plano.week_start)
    )
    marco = marco_da_semana(historico, plano.week_start)
    return PlanoContexto(
        semana=plano.week_start,
        dias=dias,
        especial=EspecialContexto(
            state=especial.state,
            availability=_disponibilidade_especial_contexto(especial, marco, agora),
            editable=especial.state is MissionState.PENDENTE,
            instructions=especial.instructions,
            completion_criterion=especial.completion_criterion,
            estimated_minutes=especial.estimated_minutes,
        ),
    )


def ler_planos_para_contexto(
    session: Session, user_id: int, *, clock: Clock
) -> tuple[PlanoContexto | None, PlanoContexto | None]:
    """Le planos da semana atual e da proxima para montar o contexto da Kairya."""
    agora = clock()
    hoje = dia_de(agora)
    segunda_atual = segunda_da_semana(hoje)
    proxima_segunda = segunda_atual + timedelta(days=DIAS_DA_SEMANA)
    planos = list(
        session.scalars(
            select(WeeklyPlan).where(
                WeeklyPlan.user_id == user_id,
                WeeklyPlan.week_start.in_((segunda_atual, proxima_segunda)),
            )
        )
    )
    if not planos:
        return (None, None)
    por_semana = {p.week_start: p for p in planos}
    missoes_por_plano: dict[int | None, list[Mission]] = defaultdict(list)
    for missao in session.scalars(
        select(Mission).where(Mission.plan_id.in_([p.id for p in planos]))
    ):
        missoes_por_plano[missao.plan_id].append(missao)
    historico = carregar_historico(session, user_id)
    atual = por_semana.get(segunda_atual)
    proxima = por_semana.get(proxima_segunda)
    return (
        None
        if atual is None
        else _montar_plano_contexto(
            atual, missoes_por_plano[atual.id], historico, agora, hoje
        ),
        None
        if proxima is None
        else _montar_plano_contexto(
            proxima, missoes_por_plano[proxima.id], historico, agora, hoje
        ),
    )


def replanejar_plano(
    session: Session,
    *,
    user_id: int,
    semana: date,
    diarias: Sequence[NovaDiaria],
    especial: NovaEspecial,
    clock: Clock,
) -> PlanoLido:
    """Atualiza diarias futuras (`day > hoje` e `pendente`) e especial `pendente`."""
    if len(diarias) != DIAS_DA_SEMANA:
        raise ValueError(
            f"o plano precisa de {DIAS_DA_SEMANA} diarias, recebeu {len(diarias)}"
        )
    agora = clock()
    hoje = dia_de(agora)
    _validar_alcance_da_semana(semana, hoje)

    plano = session.scalar(
        select(WeeklyPlan)
        .where(WeeklyPlan.user_id == user_id, WeeklyPlan.week_start == semana)
        .with_for_update()
    )
    if plano is None:
        raise PlanoNaoReplanejavelError(
            f"nao existe plano para a semana de {semana} replanejar"
        )

    missoes = list(
        session.scalars(
            select(Mission)
            .where(Mission.plan_id == plano.id)
            .order_by(Mission.id)
            .with_for_update()
        )
    )
    diarias_por_dia = {
        semana + timedelta(days=indice): nova for indice, nova in enumerate(diarias)
    }
    editadas = 0
    for missao in missoes:
        if missao.mission_type is MissionType.DIARIA:
            dia = dia_da_diaria(missao)
            if dia > hoje and missao.state is MissionState.PENDENTE:
                nova = diarias_por_dia[dia]
                missao.instructions = nova.instructions
                missao.completion_criterion = nova.completion_criterion
                missao.difficulty = nova.difficulty
                missao.estimated_minutes = nova.estimated_minutes
                editadas += 1
        elif missao.state is MissionState.PENDENTE:
            missao.instructions = especial.instructions
            missao.completion_criterion = especial.completion_criterion
            missao.estimated_minutes = especial.estimated_minutes
            editadas += 1

    if editadas == 0:
        raise PlanoNaoReplanejavelError(
            f"o plano da semana de {semana} nao possui itens editaveis"
        )

    session.flush()
    return _ler_plano(session, plano, agora)


def _especial_vigente(
    especiais: dict[date, Mission], historico: Historico, agora: datetime
) -> MissaoLida | None:
    """A especial vigente, incluindo a conclusao tardia da F25.

    Usa o mesmo snapshot das diarias. O limite da F25 ainda cabe na semana
    consultada por `marco_mais_recente`.
    """
    marco = marco_mais_recente(historico, dia_de(agora))
    if marco is None:
        return None
    lida = _ler_especial(especiais[segunda_da_semana(marco)], marco, agora)
    return lida if agora < lida.deadline or _tardia(lida, agora) else None


def _tardia(lida: MissaoLida, agora: datetime) -> bool:
    return na_conclusao_tardia(
        lida.deadline, lida.availability, lida.missao.completed_at, agora
    )


def _diaria_de_ontem(
    diarias: dict[date, Mission], historico: Historico, hoje: date, agora: datetime
) -> MissaoLida | None:
    """F25: a diaria de ontem em conclusao tardia, no mesmo snapshot."""
    dia = hoje - timedelta(days=1)
    de_ontem = diarias.get(dia)
    if de_ontem is None:
        return None
    prazo = fim_do_dia(dia)
    lida = MissaoLida(
        de_ontem,
        prazo,
        com_inicio_a_tempo(
            disponibilidade_da_diaria(dia, historico[dia], hoje),
            prazo,
            de_ontem.started_at,
            agora,
        ),
    )
    return lida if _tardia(lida, agora) else None


def ler_ciclo(session: Session, user_id: int, *, clock: Clock) -> CicloLido:
    """O dia inteiro deriva de um unico SELECT, com o relogio lido uma vez.

    Valores de colunas evitam identidades ORM antigas na Session do chamador.
    As Mission devolvidas sao copias transitorias do snapshot, nao entidades
    gerenciadas: refresh/expire posteriores nao alteram esta leitura. O
    autoflush normal preserva as alteracoes proprias pendentes, sem commit,
    locks ou mudanca de isolamento. Se o chamador desabilitar autoflush, deve
    fazer flush das alteracoes que deseja incluir neste snapshot.

    Inclui todas as semanas, sem filtros prematuros de especiais por janela,
    e preserva a diaria de ontem e a especial em conclusao tardia (F25).
    Evidencia e avaliacao (E) sao copiadas no mesmo comando por LEFT JOINs
    um-para-um: nem lazy loading posterior nem identidade ORM antiga.
    O estado da avaliacao e lido como TEXT no LEFT JOIN, pois o decorador
    NOT NULL do modelo nao aceita o NULL sintetico de uma linha ausente;
    o enum so e restaurado quando a avaliacao existe.
    Reagendamentos nao pertencem a diarias/especiais (F6).
    """
    agora = clock()
    hoje = dia_de(agora)
    focus_subq = (
        select(
            MissionFocusSession.mission_id.label("focus_mission_id"),
            func.jsonb_agg(
                aggregate_order_by(
                    func.jsonb_build_object(
                        "id",
                        MissionFocusSession.id,
                        "mission_id",
                        MissionFocusSession.mission_id,
                        "user_id",
                        MissionFocusSession.user_id,
                        "started_at",
                        MissionFocusSession.started_at,
                        "ended_at",
                        MissionFocusSession.ended_at,
                    ),
                    MissionFocusSession.started_at,
                    MissionFocusSession.id,
                )
            ).label("focus_rows"),
        )
        .where(MissionFocusSession.user_id == user_id)
        .group_by(MissionFocusSession.mission_id)
        .subquery()
    )
    linhas = (
        session.execute(
            select(
                Mission.__table__,
                *(
                    coluna.label(f"evidence_{coluna.key}")
                    for coluna in MissionEvidence.__table__.columns
                ),
                *(
                    (
                        type_coerce(coluna, Text) if coluna.key == "state" else coluna
                    ).label(f"evaluation_{coluna.key}")
                    for coluna in MissionEvaluation.__table__.columns
                ),
                WeeklyPlan.created_at.label("plano_criado_em"),
                WeeklyPlan.week_start.label("semana"),
                focus_subq.c.focus_rows,
            )
            .select_from(Mission)
            .join(WeeklyPlan, Mission.plan_id == WeeklyPlan.id)
            .outerjoin(MissionEvidence, MissionEvidence.mission_id == Mission.id)
            .outerjoin(MissionEvaluation, MissionEvaluation.mission_id == Mission.id)
            .outerjoin(focus_subq, focus_subq.c.focus_mission_id == Mission.id)
            .where(
                Mission.user_id == user_id,
                Mission.mission_type.in_((MissionType.DIARIA, MissionType.ESPECIAL)),
            )
        )
        .mappings()
        .all()
    )

    historico: dict[date, DiaDoPlano] = {}
    diarias: dict[date, Mission] = {}
    especiais: dict[date, Mission] = {}
    for linha in linhas:
        missao = Mission(
            **{coluna.key: linha[coluna.key] for coluna in Mission.__table__.columns}
        )
        focus_rows = linha["focus_rows"] or []
        missao.focus_sessions = [
            MissionFocusSession(
                id=item["id"],
                mission_id=item["mission_id"],
                user_id=item["user_id"],
                started_at=datetime.fromisoformat(item["started_at"]),
                ended_at=(
                    None
                    if item["ended_at"] is None
                    else datetime.fromisoformat(item["ended_at"])
                ),
            )
            for item in focus_rows
        ]
        if linha["evidence_mission_id"] is not None:
            missao.evidence = MissionEvidence(
                **{
                    coluna.key: linha[f"evidence_{coluna.key}"]
                    for coluna in MissionEvidence.__table__.columns
                }
            )
        if linha["evaluation_id"] is not None:
            missao.evaluation = MissionEvaluation(
                **{
                    coluna.key: EstadoDaAvaliacao(linha["evaluation_state"])
                    if coluna.key == "state"
                    else linha[f"evaluation_{coluna.key}"]
                    for coluna in MissionEvaluation.__table__.columns
                }
            )
        if missao.mission_type is MissionType.DIARIA:
            dia = dia_da_diaria(missao)
            diarias[dia] = missao
            historico[dia] = DiaDoPlano(
                concluida=missao.state is MissionState.CONCLUIDA,
                plano_criado_em=dia_de(linha["plano_criado_em"]),
            )
        else:
            especiais[linha["semana"]] = missao

    atual = sequencia(historico, hoje)
    de_hoje = diarias.get(hoje)
    return CicloLido(
        hoje=hoje,
        missao=None
        if de_hoje is None
        else MissaoLida(
            de_hoje,
            fim_do_dia(hoje),
            disponibilidade_da_diaria(hoje, historico[hoje], hoje),
        ),
        sequencia=atual,
        dias_para_o_marco=dias_para_o_marco(atual),
        especial=_especial_vigente(especiais, historico, agora),
        diaria_de_ontem=_diaria_de_ontem(diarias, historico, hoje, agora),
    )
