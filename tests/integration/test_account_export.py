"""O arquivo de exportacao: tudo do aluno, nada dos outros e nenhum segredo."""

import json
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import Engine, event, func, select
from sqlalchemy.exc import NoResultFound
from sqlalchemy.orm import Session, sessionmaker

from integration.conta_completa import (
    PERGUNTA,
    TEXTO,
    ContaDeTeste,
    conta_gravada,
    contar_linhas,
)
from integration.dados_de_estudo import criar_simulado
from kairyaquest.core.base import Base
from kairyaquest.modules.missions.domain import MissionState, MissionType
from kairyaquest.modules.missions.models import Mission
from kairyaquest.modules.privacy.classification import TABLES, Erase
from kairyaquest.modules.privacy.export_service import ExportFile, export_account
from kairyaquest.modules.quizzes.domain import QuizState

AGORA = datetime(2026, 12, 11, 12, tzinfo=UTC)
Fabrica = sessionmaker[Session]
Dados = dict[str, Any]


# As contas pedem `fabrica` so pela ordem: a limpeza dela apaga `ai_reservations`,
# e as sugestoes da conta, que apontam para la, precisam sair antes.
@pytest.fixture
def conta(banco_migrado: Engine, fabrica: Fabrica) -> Iterator[ContaDeTeste]:
    with conta_gravada(banco_migrado, email="ana@example.org", agora=AGORA) as criada:
        yield criada


@pytest.fixture
def outra(banco_migrado: Engine, fabrica: Fabrica) -> Iterator[ContaDeTeste]:
    with conta_gravada(banco_migrado, email="bia@example.org", agora=AGORA) as criada:
        yield criada


def _exportar(fabrica: Fabrica, conta: ContaDeTeste) -> tuple[str, str, Dados]:
    with fabrica() as s:
        arquivo = export_account(s, user_id=conta.id, clock=lambda: AGORA)
    texto = arquivo.content.decode()
    return arquivo.filename, texto, json.loads(texto)


def test_conta_completa_toca_todas_as_tabelas(
    conta: ContaDeTeste, banco_migrado: Engine
) -> None:
    linhas = contar_linhas(banco_migrado, conta)
    esperadas = {n for n, r in TABLES.items() if r.erase is not Erase.GLOBAL}
    assert set(linhas) == esperadas
    assert all(linhas.values()), linhas


def test_exporta_tudo_do_aluno_e_nada_do_outro(
    conta: ContaDeTeste, outra: ContaDeTeste, fabrica: Fabrica
) -> None:
    nome, texto, dados = _exportar(fabrica, conta)
    assert nome == "kairyaquest-export-2026-12-11.json"
    assert list(dados) == [
        "schema_version",
        "exported_at",
        "account",
        "preferences",
        "reminder_devices",
        "subjects",
        "weekly_plans",
        "missions",
        "progress",
        "flashcard_decks",
        "flashcard_suggestions",
        "quizzes",
        "tutor_conversation",
        "feedback",
    ]
    assert dados["schema_version"] == 1
    assert dados["exported_at"] == "2026-12-11T12:00:00Z"
    assert dados["account"]["email"] == "ana@example.org"
    assert dados["account"]["account_id"] == str(conta.account_id)
    assert dados["flashcard_decks"][0]["cards"][0]["question"] == PERGUNTA
    assert "😀" in texto
    assert "bia@example.org" not in texto
    assert str(outra.account_id) not in texto
    # Uma linha alheia sem o e-mail no texto apareceria aqui, e nao acima.
    assert len(dados["reminder_devices"]) == 1
    assert len(dados["missions"]) == 2
    assert len(dados["subjects"]) == 2
    assert len(dados["flashcard_decks"]) == 2
    assert len(dados["flashcard_suggestions"]) == 1
    assert len(dados["tutor_conversation"]) == 2
    assert len(dados["feedback"]) == 1
    assert len(dados["quizzes"]) == 1
    assert len(dados["quizzes"][0]["items"]) == 1
    assert len(dados["progress"]["xp_entries"]) == 2


def test_valores_e_ligacoes_entre_os_itens(
    conta: ContaDeTeste, fabrica: Fabrica
) -> None:
    _, _, dados = _exportar(fabrica, conta)
    concluida, diaria = dados["missions"]
    assert concluida["deadline"] == "2026-12-13T12:00:00Z"
    assert concluida["evidence"]["text"] == TEXTO
    assert concluida["evaluation"]["verdict"] == "atende"
    assert concluida["reschedules"][0]["origin"] == "usuario"
    assert len(concluida["focus_sessions"]) == 1
    assert diaria["day"] == "2026-12-11"
    assert diaria["evidence"] is None
    assert diaria["evaluation"] is None
    assert diaria["reschedules"] == diaria["focus_sessions"] == []
    [plano] = dados["weekly_plans"]
    assert diaria["plan_id"] == plano["id"]
    assert plano["week_start"] == "2026-12-07"

    base, materia = dados["subjects"]
    baralho = dados["flashcard_decks"][0]
    assert base["prerequisite_ids"] == base["links"] == []
    assert materia["prerequisite_ids"] == [base["id"]]
    assert [(v["mission_id"], v["deck_id"]) for v in materia["links"]] == [
        (concluida["id"], None),
        (None, baralho["id"]),
    ]
    assert baralho["cards"][0]["reviews"][0]["result"] == "remembered"

    lancamento, do_simulado = dados["progress"]["xp_entries"]
    assert lancamento["mission_id"] == concluida["id"]
    assert lancamento["quiz_attempt_id"] is lancamento["credited_on"] is None
    [simulado] = dados["quizzes"]
    assert simulado["subject_id"] == materia["id"]
    assert do_simulado["quiz_attempt_id"] == simulado["id"]
    assert do_simulado["credited_on"] == "2026-12-11"
    assert do_simulado["mission_id"] is None
    assert dados["progress"]["achievements"] == [
        {
            "code": "first_steps",
            "unlocked_at": "2026-12-11T12:00:00Z",
            "xp_entry_id": lancamento["id"],
        }
    ]
    pergunta, resposta = dados["tutor_conversation"]
    assert pergunta["actions"] == []
    assert resposta["reply_to_id"] == pergunta["id"]
    missao, proposta = resposta["actions"]
    assert (missao["kind"], missao["mission_id"]) == ("create_mission", concluida["id"])
    assert (proposta["kind"], proposta["plan_id"]) == ("propose_plan", plano["id"])
    assert missao["payload"] == {"instructions": TEXTO}


# Onde cada tabela exportada aparece no arquivo, e as chaves que so existem la.
DESTINOS: dict[str, Callable[[Dados], Dados]] = {
    "users": lambda d: d["account"],
    "user_credentials": lambda d: d["account"],
    "user_oauth_identities": lambda d: d["account"]["identities"][0],
    "user_coaching_preferences": lambda d: d["preferences"]["coaching"],
    "user_cosmetic_loadouts": lambda d: d["preferences"]["cosmetics"],
    "reminder_settings": lambda d: d["preferences"]["reminders"],
    "push_subscriptions": lambda d: d["reminder_devices"][0],
    "subjects": lambda d: d["subjects"][1],
    "subject_prerequisites": lambda d: {
        "prerequisite_id": d["subjects"][1]["prerequisite_ids"][0]
    },
    "subject_links": lambda d: d["subjects"][1]["links"][0],
    "weekly_plans": lambda d: d["weekly_plans"][0],
    "missions": lambda d: d["missions"][0],
    "mission_evidence": lambda d: d["missions"][0]["evidence"],
    "mission_evaluations": lambda d: d["missions"][0]["evaluation"],
    "mission_reschedules": lambda d: d["missions"][0]["reschedules"][0],
    "mission_focus_sessions": lambda d: d["missions"][0]["focus_sessions"][0],
    "xp_entries": lambda d: d["progress"]["xp_entries"][0],
    "user_achievements": lambda d: d["progress"]["achievements"][0],
    "flashcard_decks": lambda d: d["flashcard_decks"][0],
    "flashcards": lambda d: d["flashcard_decks"][0]["cards"][0],
    "flashcard_reviews": lambda d: d["flashcard_decks"][0]["cards"][0]["reviews"][0],
    "flashcard_suggestions": lambda d: d["flashcard_suggestions"][0],
    "quiz_attempts": lambda d: d["quizzes"][0],
    "quiz_items": lambda d: d["quizzes"][0]["items"][0],
    "tutor_messages": lambda d: d["tutor_conversation"][1],
    "tutor_actions": lambda d: d["tutor_conversation"][1]["actions"][0],
    "user_feedback": lambda d: d["feedback"][0],
}
ANINHADAS = {
    "users": {"email", "email_verified_at", "identities"},
    "user_credentials": {
        "account_id",
        "state",
        "display_name",
        "created_at",
        "locale",
        "identities",
    },
    "subjects": {"prerequisite_ids", "links"},
    "missions": {"evidence", "evaluation", "reschedules", "focus_sessions"},
    "flashcard_decks": {"cards"},
    "flashcards": {"reviews"},
    "quiz_attempts": {"items"},
    "tutor_messages": {"actions"},
}


def test_toda_coluna_classificada_chega_ao_arquivo(
    conta: ContaDeTeste, fabrica: Fabrica
) -> None:
    """Classificar uma tabela nova como exportada sem monta-la no arquivo
    reprova aqui."""
    assert set(DESTINOS) == {n for n, r in TABLES.items() if r.exported}
    _, _, dados = _exportar(fabrica, conta)
    for nome, achar in DESTINOS.items():
        colunas = {
            "email" if coluna == "delivery_email" else coluna
            for coluna in TABLES[nome].exported
        }
        assert set(achar(dados)) == colunas | ANINHADAS.get(nome, set()), nome


def test_conta_vazia_exporta_listas_vazias(
    banco_migrado: Engine, fabrica: Fabrica
) -> None:
    with conta_gravada(
        banco_migrado, email="vazia@example.org", agora=AGORA, completa=False
    ) as vazia:
        _, _, dados = _exportar(fabrica, vazia)
    assert dados["account"]["identities"] == []
    assert dados["preferences"] == {
        "coaching": None,
        "cosmetics": None,
        "reminders": None,
    }
    assert dados["progress"] == {"xp_entries": [], "achievements": []}
    for chave in (
        "reminder_devices",
        "subjects",
        "weekly_plans",
        "missions",
        "flashcard_decks",
        "flashcard_suggestions",
        "quizzes",
        "tutor_conversation",
        "feedback",
    ):
        assert dados[chave] == [], chave


def test_lembretes_levam_o_horario_e_os_aparelhos(
    conta: ContaDeTeste, fabrica: Fabrica
) -> None:
    _, _, dados = _exportar(fabrica, conta)
    assert dados["preferences"]["reminders"] == {"reminder_hour": 20}
    assert dados["reminder_devices"] == [
        {
            "platform": "ios",
            "created_at": "2026-12-11T12:00:00Z",
            "last_opened_at": "2026-12-11T12:00:00Z",
        }
    ]


def test_opiniao_entra_e_o_aviso_por_email_nao(
    conta: ContaDeTeste, fabrica: Fabrica
) -> None:
    _, texto, dados = _exportar(fabrica, conta)
    assert dados["feedback"] == [
        {"body": TEXTO, "screen": "flashcards", "created_at": "2026-12-11T12:00:00Z"}
    ]
    assert "notification_emails" not in texto
    assert "aviso-de-teste" not in texto


def test_exporta_o_simulado_com_os_itens(conta: ContaDeTeste, fabrica: Fabrica) -> None:
    _, _, dados = _exportar(fabrica, conta)
    [simulado] = dados["quizzes"]
    assert (simulado["state"], simulado["completed_at"]) == (
        "completed",
        "2026-12-11T12:00:00Z",
    )
    [item] = simulado["items"]
    assert item["response"] == TEXTO
    assert (item["question"], item["answer"]) == (PERGUNTA, "Um emoji")
    assert item["mark"] == "partial"
    assert item["card_id"] == dados["flashcard_decks"][0]["cards"][0]["id"]


def test_simulado_em_resposta_sai_sem_gabarito_nem_cartao(
    conta: ContaDeTeste, banco_migrado: Engine, fabrica: Fabrica
) -> None:
    with Session(banco_migrado) as s:
        criar_simulado(s, conta.id, estado=QuizState.ANSWERING)
        s.commit()
    _, _, dados = _exportar(fabrica, conta)
    concluido, aberto = dados["quizzes"]
    assert concluido["items"][0]["answer"] == "Um emoji"
    assert [i["question"] for i in aberto["items"]] == [
        f"Pergunta {n}" for n in range(1, 6)
    ]
    assert {(i["answer"], i["card_id"]) for i in aberto["items"]} == {(None, None)}


def test_simulado_com_o_tempo_esgotado_sai_com_gabarito(
    conta: ContaDeTeste, banco_migrado: Engine, fabrica: Fabrica
) -> None:
    """Ninguem gravou a entrega ainda, mas na tela ele ja esta em correcao."""
    with Session(banco_migrado) as s:
        simulado = criar_simulado(s, conta.id, estado=QuizState.ANSWERING)
        simulado.started_at = AGORA - timedelta(minutes=6)
        simulado.deadline_at = AGORA - timedelta(minutes=1)
        s.commit()
    _, _, dados = _exportar(fabrica, conta)
    vencido = dados["quizzes"][1]
    assert [i["answer"] for i in vencido["items"]] == [
        f"Gabarito {n}" for n in range(1, 6)
    ]
    assert None not in {i["card_id"] for i in vencido["items"]}


def test_arquivados_entram(conta: ContaDeTeste, fabrica: Fabrica) -> None:
    _, _, dados = _exportar(fabrica, conta)
    arquivado = "2026-12-11T12:00:00Z"
    assert [m["archived_at"] for m in dados["subjects"]] == [arquivado, None]
    assert [b["archived_at"] for b in dados["flashcard_decks"]] == [None, arquivado]
    [cartao] = dados["flashcard_decks"][1]["cards"]
    assert cartao["archived_at"] == arquivado


def test_segredos_nao_aparecem(
    conta: ContaDeTeste, banco_migrado: Engine, fabrica: Fabrica
) -> None:
    segredos: set[str] = set()
    with banco_migrado.connect() as conexao:
        for tabela in Base.metadata.sorted_tables:
            if "user_id" not in tabela.c:
                continue
            for coluna in tabela.c:
                if coluna.name.endswith(
                    ("_hash", "fingerprint", "provider_subject", "endpoint")
                ):
                    valores = conexao.scalars(
                        select(coluna).where(tabela.c.user_id == conta.id)
                    ).all()
                    assert valores and all(valores), f"{tabela.name}.{coluna.name}"
                    segredos.update(valores)
    # Senha, identidade externa, sessao (2), token, endereco do aparelho e
    # os oito `fingerprint`.
    assert len(segredos) >= 14
    _, texto, _ = _exportar(fabrica, conta)
    assert not {s for s in segredos if s in texto}


def test_repr_do_arquivo_nao_mostra_o_conteudo() -> None:
    """Um `repr` em log ou traceback nao pode levar os dados do aluno."""
    assert "ana@example.org" not in repr(ExportFile("a.json", b"ana@example.org"))


def test_conta_inexistente_nao_gera_arquivo(fabrica: Fabrica) -> None:
    with fabrica() as s, pytest.raises(NoResultFound):
        export_account(s, user_id=2**31 - 1, clock=lambda: AGORA)


def test_sessao_com_transacao_aberta_e_recusada(
    conta: ContaDeTeste, fabrica: Fabrica
) -> None:
    """O isolamento ja nao pode mudar: seguir daria um arquivo incoerente com
    cara de correto."""
    with fabrica() as s:
        s.execute(select(1))
        with pytest.raises(RuntimeError, match="transacao aberta"):
            export_account(s, user_id=conta.id, clock=lambda: AGORA)


def test_limites_da_conta_seguem_o_segredo_informado(
    banco_migrado: Engine, fabrica: Fabrica
) -> None:
    """`contar_linhas` acha os limites de um app com outro segredo."""
    segredo = "b" * 32
    with conta_gravada(
        banco_migrado, email="caio@example.org", agora=AGORA, segredo=segredo
    ) as caio:
        com_o_segredo = contar_linhas(banco_migrado, caio, segredo=segredo)
        com_o_padrao = contar_linhas(banco_migrado, caio)
    depois = contar_linhas(banco_migrado, caio, segredo=segredo)
    assert com_o_segredo["auth_rate_buckets"] == 2
    assert com_o_padrao["auth_rate_buckets"] == 0
    assert not any(depois.values()), depois


def test_arquivo_e_um_retrato_coerente(
    conta: ContaDeTeste, banco_migrado: Engine, fabrica: Fabrica
) -> None:
    """Uma missao commitada entre duas consultas da exportacao fica de fora."""
    tardia = "Missao gravada no meio da exportacao"
    gravou = False

    def gravar_no_meio(
        _conexao: object, _cursor: object, instrucao: str, *_resto: object
    ) -> None:
        nonlocal gravou
        if gravou or not instrucao.lstrip().upper().startswith("SELECT"):
            return
        gravou = True
        with Session(banco_migrado) as s:
            s.add(
                Mission(
                    user_id=conta.id,
                    instructions=tardia,
                    completion_criterion="Feito",
                    difficulty=1,
                    estimated_minutes=10,
                    deadline=AGORA,
                    mission_type=MissionType.AVULSA,
                    state=MissionState.PENDENTE,
                )
            )
            s.commit()

    event.listen(banco_migrado, "after_cursor_execute", gravar_no_meio)
    try:
        _, texto, _ = _exportar(fabrica, conta)
    finally:
        event.remove(banco_migrado, "after_cursor_execute", gravar_no_meio)

    with fabrica() as s:
        gravadas = s.scalar(
            select(func.count())
            .select_from(Mission)
            .where(Mission.user_id == conta.id, Mission.instructions == tardia)
        )
    assert gravadas == 1
    assert tardia not in texto
