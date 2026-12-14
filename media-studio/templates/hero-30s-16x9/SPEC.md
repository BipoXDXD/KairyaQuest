# SPEC — KairyaQuest Hero 30s (16:9)

GOAL:    O espectador sente calma focada e vê que estudar no KairyaQuest é treino concreto, um passo mensurável por vez.
OUTPUT:  HyperFrames, 1920x1080, 30 fps
TIME:    30 s x 30 fps = 900 quadros (sem batida musical fixa por padrão; cadência narrativa em 5 cenas)
LOOK:    Fundo #0d1520 (ink-950), superfície #142030 (ink-900), superfície elevada #1c2b3d (ink-800), borda sutil #2a3b50, borda forte #697b91;
         tinta primária #e6ebf1, tinta secundária #a9b6c6; acento lanterna #f2b950 (brilho #f9dc9c), sucesso jade #6fd3a8, motivo carmim #8c1d2c (sempre com tinta #e6ebf1 para >= 4,5:1).
         Display: Alegreya 700/500 (56–84 px, tracking -0.02em); Corpo/UI: Alegreya Sans 400/700 (28–36 px, tracking 0).
         Meio: arte 2D/3D do Dojo da Lanterna + UI real do produto em escala 1,6x; luz quente de lanterna apenas no acento focal, sem vinheta pesada.
OBJECTS: Salão do Dojo da Lanterna (hq.webp), trilha noturna do porto (campaigns.webp), interface Quartel-General/Simulado com barra de XP real, retrato da Kairya (portrait.webp), lanterna 3D (lantern-still.webp).
MOTION:  Personalidade Calm-Sharp / Premium Dojo. Entradas: expo.out / power4.out (12–18 quadros); câmera: power2.inOut (push lento 1.00 -> 1.06); saídas: power3.in (6–10 quadros); 0% bounce na UI; texto assentado fica imóvel.
SHOTS:
  000–120 (0.0–4.0s)   Hook: hq.webp já visível no quadro 0; título entra palavra a palavra por desfoque (8px -> 0); régua carmim-lanterna abre por clip-path; sfx lanterna.
  120–270 (4.0–9.0s)   Dojo World: wipe horizontal revela trilha (campaigns.webp) com push 1.00 -> 1.07; título editorial + indicador de 3 marcos; dip 3 quadros na saída.
  270–570 (9.0–19.0s)  UI Proof: QG em 1,6x + check-in da Kairya à direita; missão conclui em 13.8s sem bounce; barra de XP enche 45% -> 85% (+40 XP jade); cartão de Simulado revela em 15.8s.
  570–750 (19.0–25.0s) Kairya Payoff: regra dos terços com retrato/clipe à direita e frase-chave em Alegreya à esquerda + selo de sequência; fala Kairya.
  750–900 (25.0–30.0s) End Card: lanterna 3D centrada, régua carmim-ouro, wordmark KairyaQuest em wipe limpo e CTA âmbar imóvel nos 2,8s finais.
BANNED:  vazio negro sem cenário, glow/partículas decorativas, gradientes roxo/azul, rótulos mono "01 / 02", fade+slide-up repetido em toda cena, 3 cards em fila, bounce em botões, logo no canto.
QA:      check --json (0 erros, 0 violações WCAG AA), snapshot --review (quadro 0 povoado, seams limpos, UI legível em 360px, hold final imóvel).
