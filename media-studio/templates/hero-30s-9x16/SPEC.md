# SPEC — KairyaQuest Hero 30s (9:16 Vertical)

GOAL:    O espectador em tela vertical entende em 1 segundo que estudar no KairyaQuest é treino calmo, visível e mensurável — tudo dentro da zona segura mobile.
OUTPUT:  HyperFrames, 1080x1920, 30 fps
TIME:    30 s x 30 fps = 900 quadros (5 cenas verticais recompostas + faixa de legendas dedicada)
LOOK:    Fundo #0d1520, superfície #142030, elevada #1c2b3d, bordas #2a3b50 / #697b91;
         tinta #e6ebf1 / #a9b6c6; lanterna #f2b950 (#f9dc9c), jade #6fd3a8, carmim #8c1d2c (tinta #e6ebf1).
         Tipografia mobile reforçada (>= 28 px sempre): Alegreya 700/500 (54–76 px) e Alegreya Sans 400/700 (30–36 px).
         Zona segura absoluta: y = 288..1248, x = 120..888 acima de y=840 e x = 120..770 abaixo de y=840 (desviando dos ícones de ação das plataformas).
OBJECTS: Dojo (hq.webp), trilha de lanternas (campaigns.webp), pilha vertical de cartão de missão + barra de XP, retrato da Kairya (portrait.webp), lanterna 3D (lantern-still.webp).
MOTION:  Calm-Sharp / Premium Dojo. Quadro 0 já povoado; cortes a cada 4–6 s; entradas expo.out / power4.out; câmera power2.inOut; zero bounce em UI; hold final de 2,8 s.
SHOTS:
  000–120 (0.0–4.0s)   Hook Vertical: hq.webp em quadro cheio, título stacked na zona segura superior (y=340..640), régua carmim-ouro e subtítulo.
  120–270 (4.0–9.0s)   Dojo World Vertical: wipe vertical/horizontal revelando trilha (campaigns.webp) + cartão de 3 marcos empilhado em x=120..770.
  270–570 (9.0–19.0s)  UI Proof Vertical: pilha única (cabeçalho QG + cartão de missão + barra de XP + barra Simulado) dentro de y=300..1080, x=120..770.
  570–750 (19.0–25.0s) Kairya Payoff Vertical: retrato enquadrado no terço superior (y=300..700) + frase de payoff e selo jade em y=730..1080.
  750–900 (25.0–30.0s) End Card Vertical: lanterna 3D + KairyaQuest + CTA âmbar centrados na zona segura y=340..1060, imóvel nos 2,8s finais.
BANNED:  landscape espremido, texto abaixo de 28 px, legenda abaixo de y=1248, UI sob barra de curtidas/compartilhar (x>780 abaixo de y=840), vazio escuro, bounce.
QA:      check --json --strict (0 erros, 0 avisos incluindo --safe-zone), snapshot --review e leitura visual dos frames.
