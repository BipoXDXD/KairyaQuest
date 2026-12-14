# SPEC — KairyaQuest Mission Short (9:16 Vertical · 10s)

GOAL:    Apresentar em 10 segundos verticais uma missão ou passo da trilha semanal dentro da zona segura mobile, com lower-third, legenda e CTA.
OUTPUT:  HyperFrames, 1080x1920, 30 fps
TIME:    10 s x 30 fps = 300 quadros (cena principal + lower-third + CTA final + legendas)
LOOK:    Fundo #0d1520, superfície #142030, elevada #1c2b3d, bordas #2a3b50 / #697b91;
         tinta #e6ebf1 / #a9b6c6; lanterna #f2b950, jade #6fd3a8, carmim #8c1d2c (tinta #e6ebf1).
         Tipografia >= 28 px sempre (Alegreya 44–82 px, Alegreya Sans 30–36 px).
         Zona segura estrita: x=124..756, y=300..1240 (mantendo legendas em y=1118..1240).
OBJECTS: Trilha noturna (campaigns.webp), cartão de status da trilha, lower-third carmim-lanterna, lanterna 3D (lantern-still.webp).
MOTION:  Calm-Sharp / Premium Dojo. Quadro 0 povoado; push lento power2.inOut; lower-third entra por clip-path + expo.out; CTA final imóvel nos 1,8s finais.
SHOTS:
  000–225 (0.0–7.5s)  Mission Stage + Lower-Third: selo da trilha em y=324, lower-third em y=680..920, legendas em y=1118..1240.
  225–300 (7.5–10.0s) CTA End: lanterna 3D + KairyaQuest + CTA âmbar na zona segura y=360..1080.
BANNED:  landscape espremido, texto < 28 px, legenda ou botão fora de y=288..1248 ou x>780 abaixo de y=840, bounce.
QA:      check --json --strict (0 erros, 0 avisos incluindo --safe-zone) e snapshot --review.
