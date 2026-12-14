# SPEC — KairyaQuest Mission Short (16:9 · 10s)

GOAL:    Apresentar em 10 segundos uma missão ou passo da trilha semanal com lower-third legível, legenda sincronizada e chamada direta.
OUTPUT:  HyperFrames, 1920x1080, 30 fps
TIME:    10 s x 30 fps = 300 quadros (cena principal + lower-third + CTA final + legendas)
LOOK:    Fundo #0d1520, superfície #142030, elevada #1c2b3d, bordas #2a3b50 / #697b91;
         tinta #e6ebf1 / #a9b6c6; lanterna #f2b950, jade #6fd3a8, carmim #8c1d2c (tinta #e6ebf1).
         Alegreya 700/500 (44–84 px) e Alegreya Sans 400/700 (30–36 px).
OBJECTS: Trilha da semana (campaigns.webp ou vídeo parametrizado), cartão de trilha, barra lower-third carmim-lanterna, lanterna 3D (lantern-still.webp).
MOTION:  Calm-Sharp / Premium Dojo. Quadro 0 já povoado; push de câmera power2.inOut (1.00 -> 1.07); lower-third entra por clip-path + expo.out; CTA final imóvel nos 2,0s finais.
SHOTS:
  000–225 (0.0–7.5s)  Mission Stage + Lower-Third: trilha visível no quadro 0; lower-third entra em 0.5s acima da faixa de legendas (bottom 184px) e sai em 7.1s.
  225–300 (7.5–10.0s) CTA End: lanterna 3D + KairyaQuest + CTA âmbar assentam em 0.5s e ficam imóveis por 2,0s.
BANNED:  lower-third colidindo com legenda, texto < 28 px, bounce em UI, quadro inicial preto.
QA:      check --json --strict (0 erros, 0 avisos) e inspeção visual em snapshot --review.
