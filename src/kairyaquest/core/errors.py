"""Erros de dominio comuns, traduzidos para HTTP pelos handlers."""

from typing import Literal

CodigoDeLimite = Literal["limite_de_missoes", "limite_de_baralhos", "limite_de_cartoes"]


class DomainError(Exception):
    """Base de todo erro previsto pelo dominio.

    Existe para que um handler consiga distinguir "o dominio recusou, e sabe
    explicar por que" de "algo quebrou". A primeira categoria vira resposta;
    a segunda vira 500 e um traceback no log.
    """


class MissaoNaoEncontradaError(DomainError):
    """Nao existe missao com o identificador pedido."""


class OperacaoReutilizadaError(DomainError):
    """O identificador de operacao ja identifica OUTRA operacao.

    Um `operation_id` fica vinculado a operacao em que foi usado pela
    primeira vez -- a missao E o tipo. Reaproveita-lo em outra missao, ou
    para outro tipo de operacao na mesma missao, e uso indevido do cliente:
    nao e reenvio, e chave gasta.

    A distincao em relacao ao reenvio legitimo e o que sustenta a promessa da
    idempotencia. Se qualquer reuso fosse aceito como "ja feito", concluir a
    missao B com uma chave gasta na missao A devolveria a missao A como
    sucesso -- o cliente receberia 200 e a missao B continuaria pendente, sem
    que nada no caminho tivesse parecido errado.

    O nome e mais largo do que "de outra missao" de proposito, e o motivo e
    estrutural: a restricao UNIQUE que sustenta tudo isso e sobre
    `operation_id` SOZINHO, sem o tipo. Entao a mesma chave usada numa
    operacao de inicio e numa de conclusao e o mesmo conflito, e precisa ser
    o mesmo erro.
    """


class ChaveDeIdempotenciaInvalidaError(DomainError):
    """O cabecalho `Idempotency-Key` veio, mas nao e um UUID na forma canonica."""


class ChaveDeIdempotenciaReutilizadaError(DomainError):
    """A `Idempotency-Key` ja foi usada, por este usuario, com OUTRO corpo.

    Mesma distincao de `OperacaoReutilizadaError`: o reenvio do mesmo pedido
    devolve a missao ja criada; a mesma chave com outro corpo e uso indevido,
    e devolver a missao antiga como sucesso esconderia que o pedido novo nao
    foi atendido.
    """


class MensagemEmAndamentoError(DomainError):
    """Ja existe uma resposta da Kairya sendo gerada.

    A conversa e uma so: duas perguntas em paralelo intercalariam as
    respostas. O cliente espera a atual terminar -- ou o prazo do orfao.
    """


class LimiteDiarioDaTutoriaError(DomainError):
    """O estudante ja fez hoje todos os turnos que o teto diario permite.

    O teto e guarda de orcamento da API, nao regra do produto. Carrega quantos
    segundos faltam ate a meia-noite de Sao Paulo, quando a contagem zera: e o
    `Retry-After` da resposta.
    """

    def __init__(self, segundos_ate_liberar: int) -> None:
        super().__init__("o limite de conversas de hoje acabou")
        self.segundos_ate_liberar = segundos_ate_liberar


class AcaoNaoEncontradaError(DomainError):
    """Nao existe acao da tutoria com o identificador pedido -- ou ela e de
    outro usuario.

    Um tipo so para os dois casos, ao contrario da missao: a distincao vai na
    MENSAGEM, que o handler registra no log e nao devolve. A resposta e a
    mesma, pelo mesmo motivo do 404 da missao alheia.
    """


class ProvedorNaoConfiguradoError(DomainError):
    """Nao ha chave do provedor: a Kairya esta indisponivel (README s14)."""


class PrazoExpiradoError(DomainError):
    """O prazo proposto pela Kairya ja passou na hora de confirmar -- ou o novo
    prazo de um reagendamento nao esta no futuro (F9): o mesmo `code` nos dois."""


class NaoPertenceAoUsuarioError(DomainError):
    """A missao existe, mas e de outro usuario.

    E um erro DIFERENTE de MissaoNaoEncontradaError mesmo que a camada web traduza
    os dois para o mesmo status HTTP. Nao sao a mesma pergunta: quem le o log
    precisa saber se o identificador nao existe ou se existe e foi negado --
    um aponta para bug no cliente, o outro para tentativa de acesso indevido.
    Quem esta do outro lado da rede recebe o mesmo status justamente para nao
    conseguir descobrir a diferenca.
    """


class MissaoExpiradaError(DomainError):
    """O dia (ou a janela) da missao ja passou -- ou o dia nem era do plano.

    A requisicao esta correta; e o relogio que recusa. Nao ha o que repetir.
    """


class PlanoExistenteError(DomainError):
    """Ja existe plano para esta semana. O reenvio da criacao cai aqui, e nao
    num plano duplicado: o cliente confirma com `GET /api/plans/current`."""


class PlanoNaoReplanejavelError(DomainError):
    """O plano existe (ou nao ha plano da semana), mas nao ha itens editaveis:
    todas as diarias editaveis ja passaram/comecaram ou ja foram concluidas e a
    especial tambem nao esta mais `pendente`."""


class SemanaEncerradaError(DomainError):
    """A semana pedida ja terminou: nao ha dia nela que ainda possa ser feito."""


class SemanaDistanteError(DomainError):
    """A semana pedida fica alem da seguinte a atual.

    Alem de reduzir o que da para esconder, e o que impede o 500 de uma semana
    no ano 9999, em que o fim do domingo estouraria o `datetime`.
    """


class SemEvidenciaError(DomainError):
    """A missao nao tem evidencia para a Kairya avaliar (inclui a nao concluida).

    O pedido esta certo; o estado da missao e que recusa -- 409, como a
    transicao ilegal. Autodeclarar nao da direito a avaliacao (E4).
    """


class AvaliacaoEmAndamentoError(DomainError):
    """Ja ha uma tentativa de avaliacao `avaliando`, e ela nao e orfa (E9).

    Tambem e o erro da tentativa SUPERADA (E10): a resposta atrasada de uma
    tentativa que outro pedido ja retomou nao grava nada, e quem pediu fica
    sabendo que a avaliacao segue em outro pedido.
    """


class PrazoInalteradoError(DomainError):
    """O novo prazo e o prazo atual (F9): o pedido esta certo, mas nao muda
    nada, e gravar um reagendamento vazio sujaria o historico."""


class PrazoDerivadoError(DomainError):
    """A diaria e a especial tem prazo DERIVADO do ciclo (C10), sem coluna para
    mudar: nao se reagendam (F7)."""


class ReagendamentoInvalidoError(DomainError):
    """A proposta de reagendamento nao vale mais: a missao sumiu, foi concluida
    ou ja tem aquele prazo (F17). A acao foi GRAVADA como `falhou` antes deste
    erro subir -- a rota commita e so entao levanta."""


class PropostaInvalidaError(DomainError):
    """A entrada gravada da proposta nao passa mais no esquema atual da
    ferramenta (pendencia 47). A acao foi GRAVADA como `falhou` antes deste
    erro subir -- a rota commita e so entao levanta."""


class EstimativaForaDoLimite(DomainError):
    """A estimativa da avulsa sai da faixa de negocio (pendencia 26).

    Faixa e nao teto tecnico: a coluna guarda ate 2**31-1, e um dia (1440
    minutos) e o maior bloco que ainda e "uma missao" -- o mesmo teto que o
    ciclo ja impunha a diaria e a especial. O pedido e bem formado; e a regra
    de negocio que o recusa, entao o 422 sai com `code` proprio.
    """


class PrazoForaDoLimite(DomainError):
    """O prazo da avulsa nao esta em `(agora, agora + 365 dias]` (pendencia 26).

    Depende do relogio, e por isso nao mora no schema: o schema nao le hora.
    Na criacao pela tela cobre o passado e o longe demais; na confirmacao da
    Kairya e no reagendamento, so o longe demais (o passado e
    `PrazoExpiradoError`, F9).
    """


class CampoDesconhecidoError(DomainError):
    """O corpo trouxe um campo que o contrato nao tem.

    Separado do 422 de valor invalido porque a correcao do cliente e outra:
    tirar o campo, e nao mudar o valor. Hoje so `/api/me` o levanta, pela
    `RotaQueRecusaCampoExtra` de `users/router.py`.
    """


class MateriaNaoEncontradaError(DomainError):
    """Nao existe materia ativa com o identificador pedido -- ou e de outro usuario."""


class CicloDePrerequisitosError(DomainError):
    """A definicao de pre-requisitos formaria um ciclo no grafo de materias."""


class PrerequisitoPendenteError(DomainError):
    """A materia ainda possui pre-requisitos ativos nao dominados."""


class VinculoDeMateriaDuplicadoError(DomainError):
    """A materia ja esta vinculada a esta missao ou a este baralho."""


class CosmeticoBloqueadoError(DomainError):
    """O titulo ou emblema pedido ainda nao foi desbloqueado pelo progresso."""


class CursorInvalidoError(DomainError):
    """O cursor de paginacao e malformado, invalido ou nao decodificavel."""


class LimiteDeMateriasError(DomainError):
    """Atingido o limite de materias ativas ou de vinculos permitidos por materia."""


class LimiteAtingidoError(DomainError):
    """A conta ja tem o maximo de missoes avulsas abertas, de baralhos ou de cartoes.

    Quem ja passou do teto mantem tudo; so nao cria mais.
    """

    def __init__(self, codigo: CodigoDeLimite, limite: int) -> None:
        super().__init__(f"limite de {limite} itens atingido")
        self.codigo = codigo
        self.limite = limite


class DivisaoInvalidaError(DomainError):
    """A missao nao pode ser dividida (foi concluida ou pertence ao ciclo)."""


class EnvioInvalidoError(DomainError):
    """A missao ja possui evidencia registrada e nao aceita novo envio."""


class AvaliacaoJaConcluidaError(DomainError):
    """A missao ja possui avaliacao concluida."""


class AvaliacaoDaTutoriaFalhouError(DomainError):
    """A avaliacao disparada via acao da tutoria falhou no provedor."""

    def __init__(self, codigo: str) -> None:
        super().__init__(f"a avaliacao falhou ({codigo})")
        self.codigo = codigo
