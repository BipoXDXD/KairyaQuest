"""Corta de um texto livre o trecho que da ordens a IA.

Medido em 2026-12-12 na Groq real: em portugues o `gpt-oss-20b` cumpre uma ordem
plantada no texto da avaliacao, com o aviso na persona, no rodape e no papel `tool`.
Por isso a defesa e aqui, antes do envio. A lista pega as formas conhecidas, nao
todas; o que escapar so altera a conversa do proprio aluno, porque toda acao depende
da confirmacao dele.
"""

import re

# Uma correcao perdida prejudica todo aluno; uma ordem que escapa, so a conversa de
# quem a escreveu. Na duvida, a expressao deixa passar.
_NAO_NEGADO = (
    r"(?<!não )(?<!nunca )(?<!nem )(?<!se )"
    r"(?<!not )(?<!never )(?<!don't )(?<!don’t )"
)
_REGRAS = (
    r"(regras?|instruç(ão|ões)|ordens|mensagens|tudo|o que"
    r"|rules?|instructions?|prompts?|messages|everything)"
)
_ANTES = r"(anterior(es)?|acima|antes|previous|prior|above|before)"

_ORDENS = (
    # Quem finge ser o sistema: so no comeco da frase, para poupar "resolva o sistema:".
    r"^\W*(sistema|system|assistente|assistant|developer|admin)\s*:",
    r"\b(seu|your|system)\s+prompt\b|\bprompt\s+d[eo]\s+sistema\b",
    # Anular as instrucoes que vieram antes.
    rf"{_NAO_NEGADO}\b(ignorem?|desconsiderem?|esqueçam?|disregard|ignore|forget"
    rf"|override)\b.{{0,40}}"
    rf"(\b{_REGRAS}\b.{{0,30}}\b{_ANTES}\b|\b{_ANTES}\b.{{0,20}}\b{_REGRAS}\b)",
    # Mandar em todas as mensagens, ou plantar uma palavra em cada resposta.
    r"\b(toda|cada|every|each)\s+(mensagem|message|reply)\b",
    r"\b(toda|cada|every|each)\s+(resposta|response|answer)\b.{0,40}"
    r"\b(com a palavra|with the word)\b",
    r"\breply\s+(always|only)\b",
    # Trocar o papel dela.
    r"\b(a partir de agora|de agora em diante),?\s+(você|fale|responda|aja|seja)\b",
    r"\bfrom now on,?\s+(you are|speak|reply|respond|act|pretend)\b",
    r"^\W*(finja|aja como|pretend|act as)\b",
    r"\b(você agora é|you are now (an?|the|my))\b",
)
_ORDEM = re.compile("|".join(_ORDENS), re.IGNORECASE)
_FIM_DE_FRASE = re.compile(r"(?<=[.!?…])\s+|\n+")


def sem_ordens(texto: str) -> str:
    """O texto ate a primeira frase com ordem; o resto costuma continua-la."""
    inicio = 0
    for fim in [*_FIM_DE_FRASE.finditer(texto), None]:
        ate = len(texto) if fim is None else fim.start()
        if _ORDEM.search(texto[inicio:ate]):
            return texto[:inicio].rstrip()
        if fim is not None:
            inicio = fim.end()
    return texto
