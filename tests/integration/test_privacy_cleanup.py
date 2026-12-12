"""A limpeza diaria: so o que venceu, sem esperar nem atrapalhar ninguem."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import Engine, delete, event, select, text, update
from sqlalchemy.orm import Session, sessionmaker

from integration.conta_completa import ContaDeTeste, conta_gravada, novo_aparelho
from integration.palco_da_exclusao import antes_de
from kairyaquest.modules.privacy.cleanup import (
    purge_deletion_records,
    purge_rate_buckets,
    purge_stale_subscriptions,
)
from kairyaquest.modules.privacy.deletion_service import DELETION_RECORD_RETENTION
from kairyaquest.modules.privacy.models import AccountDeletion
from kairyaquest.modules.reminders.domain import DEVICE_LIFETIME
from kairyaquest.modules.reminders.models import PushSubscription
from kairyaquest.modules.users.auth_models import AuthRateBucket, AuthSession

Fabrica = sessionmaker[Session]

# Bem no passado: nada que outro teste deixe no banco esta vencido nesta data.
AGORA = datetime(2001, 12, 11, 12, tzinfo=UTC)
INSTANTE = timedelta(microseconds=1)
VENCIDO, VIGENTE = UUID(int=1), UUID(int=2)


@pytest.fixture(autouse=True)
def _linhas(fabrica: Fabrica) -> Iterator[None]:
    """Um registro e um limite de cada lado do prazo, no limite exato."""
    prazo = AGORA - DELETION_RECORD_RETENTION
    with fabrica() as s:
        s.add_all(
            [
                _registro(VENCIDO, prazo - INSTANTE),
                _registro(VIGENTE, prazo),
                _limite("vencido", AGORA),
                _limite("vigente", AGORA + INSTANTE),
            ]
        )
        s.commit()
    yield
    with fabrica() as s:
        s.execute(delete(AccountDeletion))
        s.execute(delete(AuthRateBucket).where(AuthRateBucket.scope == "limpeza"))
        s.commit()


def _registro(conta: UUID, quando: datetime) -> AccountDeletion:
    return AccountDeletion(account_id=conta, token_hash=conta.hex, deleted_at=quando)


def _limite(chave: str, vence: datetime) -> AuthRateBucket:
    return AuthRateBucket(
        scope="limpeza",
        key_hash=chave,
        window_start=AGORA - timedelta(hours=1),
        count=1,
        expires_at=vence,
    )


def _sobras(engine: Engine) -> tuple[set[UUID], set[str]]:
    with Session(engine) as s:
        return set(s.scalars(select(AccountDeletion.account_id))), set(
            s.scalars(
                select(AuthRateBucket.key_hash).where(AuthRateBucket.scope == "limpeza")
            )
        )


def _limpar(fabrica: Fabrica) -> tuple[int, int]:
    return (
        purge_deletion_records(fabrica, clock=lambda: AGORA),
        purge_rate_buckets(fabrica, clock=lambda: AGORA),
    )


def test_apaga_so_o_vencido_e_repetir_nao_faz_nada(
    fabrica: Fabrica, banco_migrado: Engine
) -> None:
    assert _limpar(fabrica) == (1, 1)
    assert _sobras(banco_migrado) == ({VIGENTE}, {"vigente"})
    assert _limpar(fabrica) == (0, 0)
    assert _sobras(banco_migrado) == ({VIGENTE}, {"vigente"})


def _acumular(fabrica: Fabrica, quantos: int) -> None:
    with fabrica() as s:
        s.add_all(_limite(f"acumulado-{n}", AGORA) for n in range(quantos))
        s.commit()


@pytest.mark.parametrize(
    ("vencidos", "lotes"), [(5, [2, 2, 1]), (4, [2, 2, 0])], ids=["sobra", "exato"]
)
def test_apaga_em_lotes_com_uma_transacao_por_lote(
    fabrica: Fabrica, banco_migrado: Engine, vencidos: int, lotes: list[int]
) -> None:
    """Um acumulo grande em um so comando esbarraria no `statement_timeout`."""
    _acumular(fabrica, vencidos - 1)
    restantes: list[int] = []

    def observada() -> Session:
        sessao = fabrica()
        # Outra conexao so ve o que ja foi commitado.
        event.listen(
            sessao,
            "after_commit",
            lambda _s: restantes.append(len(_sobras(banco_migrado)[1])),
        )
        return sessao

    apagados = purge_rate_buckets(observada, clock=lambda: AGORA, batch_size=2)

    assert apagados == vencidos
    total = vencidos + 1
    assert restantes == [total - sum(lotes[: n + 1]) for n in range(len(lotes))]
    assert _sobras(banco_migrado)[1] == {"vigente"}


def test_falha_em_um_lote_preserva_os_anteriores(
    fabrica: Fabrica, banco_migrado: Engine
) -> None:
    _acumular(fabrica, 4)
    sessoes: list[Session] = []

    def falhar() -> None:
        raise RuntimeError("falha injetada")

    def falha_no_segundo() -> Session:
        sessao = fabrica()
        sessoes.append(sessao)
        if len(sessoes) == 2:
            antes_de(sessao, lambda sql: "DELETE FROM auth_rate_buckets" in sql, falhar)
        return sessao

    with pytest.raises(RuntimeError, match="falha injetada"):
        purge_rate_buckets(falha_no_segundo, clock=lambda: AGORA, batch_size=2)

    assert len(_sobras(banco_migrado)[1]) == 4
    assert purge_rate_buckets(fabrica, clock=lambda: AGORA, batch_size=2) == 3


def test_duas_limpezas_ao_mesmo_tempo_nao_se_esperam(
    fabrica: Fabrica, banco_migrado: Engine
) -> None:
    """Outro processo limpa enquanto este ja apagou e ainda nao commitou."""
    _acumular(fabrica, 3)
    da_outra: list[int] = []

    def sem_paciencia() -> Session:
        sessao = fabrica()
        # Esperar a trava da primeira seria um impasse com esta propria thread.
        sessao.execute(text("SET LOCAL lock_timeout = '2s'"))
        return sessao

    def outra_limpa_antes_do_commit() -> Session:
        sessao = fabrica()
        event.listen(
            sessao,
            "before_commit",
            lambda _s: da_outra.append(
                purge_rate_buckets(sem_paciencia, clock=lambda: AGORA, batch_size=2)
            ),
        )
        return sessao

    desta = purge_rate_buckets(
        outra_limpa_antes_do_commit, clock=lambda: AGORA, batch_size=2
    )

    # Esta prendia o primeiro lote; a outra pulou-o e levou o resto.
    assert desta == 2
    assert da_outra == [2, 0]
    assert _sobras(banco_migrado)[1] == {"vigente"}


def test_linha_presa_por_uma_exclusao_fica_para_a_proxima_rodada(
    fabrica: Fabrica, banco_migrado: Engine
) -> None:
    """A exclusao de conta trava varios limites: esperar por ela poderia travar as
    duas, e quem perderia seria o aluno."""
    with fabrica() as exclusao:
        exclusao.execute(
            select(AuthRateBucket)
            .where(AuthRateBucket.key_hash == "vencido")
            .with_for_update()
        )
        assert _limpar(fabrica) == (1, 0)
        exclusao.rollback()
    assert _limpar(fabrica) == (0, 1)
    assert _sobras(banco_migrado) == ({VIGENTE}, {"vigente"})


@pytest.fixture
def conta(banco_migrado: Engine, fabrica: Fabrica) -> Iterator[ContaDeTeste]:
    """Com um aparelho aberto em `AGORA` e a sessao dele."""
    with conta_gravada(banco_migrado, email="ana@example.org", agora=AGORA) as criada:
        yield criada


def _gravar_aparelho(
    fabrica: Fabrica, conta: ContaDeTeste, rotulo: str, aberto_em: datetime
) -> UUID:
    with fabrica() as s:
        aparelho = novo_aparelho(s, conta.id, rotulo, agora=aberto_em)
        s.add(aparelho)
        s.commit()
        return aparelho.id


def _aparelhos(fabrica: Fabrica, conta: ContaDeTeste) -> set[UUID]:
    with fabrica() as s:
        return set(
            s.scalars(
                select(PushSubscription.id).where(PushSubscription.user_id == conta.id)
            )
        )


def test_apaga_o_aparelho_com_30_dias_sem_abrir(
    fabrica: Fabrica, conta: ContaDeTeste
) -> None:
    assert timedelta(days=30) == DEVICE_LIFETIME
    recentes = _aparelhos(fabrica, conta)
    prazo = AGORA - timedelta(days=30)
    _gravar_aparelho(fabrica, conta, "no-prazo", prazo)
    recentes.add(_gravar_aparelho(fabrica, conta, "quase", prazo + INSTANTE))
    recentes.add(
        _gravar_aparelho(fabrica, conta, "29-dias", AGORA - timedelta(days=29))
    )

    assert purge_stale_subscriptions(fabrica, clock=lambda: AGORA) == 1

    assert _aparelhos(fabrica, conta) == recentes
    assert purge_stale_subscriptions(fabrica, clock=lambda: AGORA) == 0


def test_aparelho_de_sessao_revogada_fica_ate_vencer(
    fabrica: Fabrica, conta: ContaDeTeste
) -> None:
    """Quem saiu da conta volta a receber ao entrar de novo no aparelho."""
    with fabrica() as s:
        s.execute(
            update(AuthSession)
            .where(AuthSession.user_id == conta.id)
            .values(revoked_at=AGORA)
        )
        s.commit()
    antes = _aparelhos(fabrica, conta)
    assert len(antes) == 1
    assert purge_stale_subscriptions(fabrica, clock=lambda: AGORA) == 0
    assert _aparelhos(fabrica, conta) == antes

    def um_mes_depois() -> datetime:
        return AGORA + DEVICE_LIFETIME

    assert purge_stale_subscriptions(fabrica, clock=um_mes_depois) == 1
    assert _aparelhos(fabrica, conta) == set()
