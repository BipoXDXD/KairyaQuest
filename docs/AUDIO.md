# Áudio — procedência

Registro das vozes, falas gravadas e efeitos sonoros do KairyaQuest. Todo
áudio é pré-gerado no ElevenLabs e versionado no repositório; não há TTS ao
vivo. As regras de voz e tom, as descrições usadas no voice design e o
processo de escolha estão em `docs/kairya/voz.md` (§5 e §6).

## 1. Vozes

As duas vozes são originais, projetadas por descrição (`creative_design_voice`),
sem clonar nem imitar voz real. Uma voz só entra nesta tabela depois que o dono
escolhe a prévia.

| Idioma | Nome no ElevenLabs | `voice_id`             | Descrição                 | Prévia escolhida    | Data       | Estado                      |
| ------ | ------------------ | ---------------------- | ------------------------- | ------------------- | ---------- | --------------------------- |
| EN     | Kairya EN          | `nDPrY1ROoHMmgN9arroD` | `docs/kairya/voz.md` §6.1 | EN-2                | 10/11/2026 | Escolhida pelo dono e salva |
| PT     | Kairya PT          | `ammaQj63LoLEE4PB1dxU` | `docs/kairya/voz.md` §6.2 | v6-2 (sexta rodada) | 10/11/2026 | Escolhida pelo dono e salva |

A voz PT foi projetada com o modelo `eleven_ttv_v3` e guidance 7, depois de
seis rodadas de prévias; a §6.2 de `docs/kairya/voz.md` traz a descrição final
e o retorno do dono que a moldou.

O `voice_id` não é segredo: identifica a voz dentro da conta e só funciona com
a chave da conta, que nunca entra no repositório.

## 2. Falas e efeitos

Cada lote pago começa com uma medição de duas falas (ou dois efeitos), com o
custo real informado ao dono, e só continua com o OK dele. Cada lote entra aqui
com o modelo de TTS, a data, o custo real e os arquivos produzidos.

### 2.1 Falas EN

| Lote      | Modelo      | Voz       | Data       | Falas                                                                 | Tomadas            | Créditos  |
| --------- | ----------- | --------- | ---------- | --------------------------------------------------------------------- | ------------------ | --------- |
| Medição   | `eleven_v4` | Kairya EN | 10/11/2026 | `greet_morning_1`, `mission_done_1`                                   | 2 por fala (A e B) | 170       |
| Restante  | `eleven_v4` | Kairya EN | 10/11/2026 | as outras 34                                                          | 1 por fala         | 1.844     |
| M1.2      | `eleven_v4` | Kairya EN | 06/12/2026 | `focus_paused_1`, `focus_resumed_1`, `flashcards_done_1`, `flashcards_done_2` | 1 por fala | 251       |
| F3        | `eleven_v4` | Kairya EN | 06/12/2026 | `deck_imported_1`, `prefs_saved_1`                                            | 1 por fala | 149       |
| Fase 7    | `eleven_v4` | Kairya EN | 08/12/2026 | `subject_unlocked_1`, `subject_mastered_1`, `cosmetic_equipped_1`, `checkin_prompt_1`, `journal_milestone_1` | 1 por fala | 315       |
| Fase 12 (B.1) | `eleven_v4` | Kairya EN | 14/12/2026 | `quiz_start_1`, `quiz_time_up_1`, `quiz_grading_1`, `quiz_done_1`, `quiz_done_2`, `quiz_requeued_1` | 1 por fala | 192       |
| **Total** |             |           |            | **53**                                                                        |            | **2.921** |

- **Texto:** o de `kairya.lines.<id>` no catálogo EN, com a tag de direção
  `[warmly]` no início, que combina com a §6 de `docs/kairya/voz.md`. A tag
  entra na contagem de caracteres cobrada.
- **Tomada usada na medição:** a A, nas duas falas. As durações das tomadas A e
  B ficaram a menos de 4% uma da outra.
- **QA automática, em todas as 36:** transcrição com `creative_transcribe_audio`
  (sem custo) comparada com o texto do catálogo; duração dentro de ±40% da
  mediana das falas de tamanho parecido; nada cortado nem silêncio sobrando no
  início ou no fim. As 36 passaram na primeira tomada: **nenhuma refação**.
- **Pós-processo:** `scripts/encode-audio.sh` (loudnorm em -18 LUFS, mono,
  44,1 kHz, mp3 CBR de 64 kbps, aparo das bordas).
- **Arquivos:** `frontend/public/audio/en/<id>.mp3`, um por `LineId`.
- **Lote F3 (06/12/2026, `eleven_v4`, `[warmly]`):** `deck_imported_1` (gen `IOnIti1mdvgmA6ZcKzsZ`, flow `SzpzTOZ07SWS3EOJT4wH`, 75 cr, 4,18 s / 33.436 bytes após `encode-audio.sh` com `trim`); `prefs_saved_1` (gen `dDqyLi8srdRzBHbPZEbo`, flow `I0gUsDNbDByA2mQXMAEh`, 74 cr, 4,55 s / 36.362 bytes após `encode-audio.sh` com `trim`).
- **Lote Fase 7 (08/12/2026, `eleven_v4`, `[warmly]`):** `subject_unlocked_1` (gen `RoXbqOVMWBab7dSZDOtU`, flow `GGLghoWvW0Ncb05kaYFn`, 63 cr, 29.048 bytes), `subject_mastered_1` (gen `1gAnKtT5pqZjUV91JHSp`, flow `PEjTuyvCpAniuT6boDLW`, 66 cr, 35.526 bytes), `cosmetic_equipped_1` (gen `waPVJkvuSXUFA5nlHawg`, flow `mJMLhAk5v3BejwHVZQrJ`, 47 cr, 24.659 bytes), `checkin_prompt_1` (gen `zBaAcvMUfqRTJGL74cOh`, flow `dJCoC5iaSwwZm7y57nzc`, 64 cr, 29.884 bytes), `journal_milestone_1` (gen `0GKSkj6TWh25D5OI0iGO`, flow `13qkhWIO40p4Y6jfFRu1`, 75 cr, 32.391 bytes).
- **Lote Fase 12 / B.1 (14/12/2026, `eleven_v4`, `[warmly]`, flow `aNum0eK9HsTxN7QQfVGO`):** medição prévia com `quiz_start_1` (gen `5FiexgqV4OobSAGfv49y`, 34 cr, 4,57 s / 36.571 bytes) seguida das 5 restantes: `quiz_time_up_1` (gen `v8RazURY9mg72nCWf1XF`, 30 cr, 3,11 s / 24.868 bytes), `quiz_grading_1` (gen `6LaqZW9J98473xsPWZzL`, 37 cr, 4,78 s / 38.243 bytes), `quiz_done_1` (gen `64eoD5vIydfOeUo5HVkE`, 30 cr, 4,00 s / 31.973 bytes), `quiz_done_2` (gen `Uqr0fLX4gxVzWy9jpIY3`, 28 cr, 3,71 s / 29.675 bytes) e `quiz_requeued_1` (gen `q6HgdXfRzLhzVB0MqzcR`, 33 cr, 3,94 s / 31.555 bytes). QA automática (`creative_transcribe_audio`, `eleven_scribe_v1`, 0 cr) aprovou 6/6 na primeira tomada, sem refação.
- **Escuta do dono:** pendente, uma amostra por categoria.

### 2.2 Falas PT

| Lote      | Modelo      | Voz       | Data       | Falas                                                                 | Tomadas    | Créditos  |
| --------- | ----------- | --------- | ---------- | --------------------------------------------------------------------- | ---------- | --------- |
| Medição   | `eleven_v4` | Kairya PT | 10/11/2026 | `greet_morning_1`, `mission_done_1`                                   | 1 por fala | 92        |
| Restante  | `eleven_v4` | Kairya PT | 10/11/2026 | as outras 34                                                          | 1 por fala | 1.820     |
| M1.2      | `eleven_v4` | Kairya PT | 06/12/2026 | `focus_paused_1`, `focus_resumed_1`, `flashcards_done_1`, `flashcards_done_2` | 1 por fala | 232       |
| F3        | `eleven_v4` | Kairya PT | 06/12/2026 | `deck_imported_1`, `prefs_saved_1`                                            | 1 por fala | 170       |
| Fase 7    | `eleven_v4` | Kairya PT | 08/12/2026 | `subject_unlocked_1`, `subject_mastered_1`, `cosmetic_equipped_1`, `checkin_prompt_1`, `journal_milestone_1` | 1 por fala | 326       |
| Fase 12 (B.1) | `eleven_v4` | Kairya PT | 14/12/2026 | `quiz_start_1`, `quiz_time_up_1`, `quiz_grading_1`, `quiz_done_1`, `quiz_done_2`, `quiz_requeued_1` | 1 por fala | 196       |
| **Total** |             |           |            | **53**                                                                        |            | **2.836** |

- **Texto:** o de `kairya.lines.<id>` no catálogo PT, com uma tag de direção no
  início. `[excited]` nas comemorações (`mission_done_*`,
  `weekly_trial_done_*`, `level_up_*`, `achievement_*`, `streak_kept_*`,
  `flashcards_done_*`, `quiz_done_*`), para
  a empolgação real que o dono pediu na §6.2 de `docs/kairya/voz.md`;
  `[warmly]` em todas as outras (`focus_paused_1`, `focus_resumed_1` inclusas). A tag entra na contagem de caracteres cobrada.
- **Autorização:** o dono deu o OK da medição e do lote junto com a escolha da
  voz, com a condição de receber o custo real de cada um.
- **Teto do lote:** 2.800 créditos, com refação seletiva só das falas que a QA
  reprovar, no máximo uma por fala.
- **QA automática, em todas as 36:** os mesmos critérios da §2.1. As 36
  passaram na primeira tomada: **nenhuma refação**. A transcrição do PT
  devolve a tag no início, entre colchetes (`[warmly]`, `[excited]`), com 0,07
  a 0,23 s, menos que qualquer palavra falada; a fala começa em 0 s e o texto
  vem inteiro depois dela. A tag foi tratada como marcação da transcrição, não
  como fala, e o dono confirmou essa leitura.
- **Pós-processo:** `scripts/encode-audio.sh`, como no EN.
- **Arquivos:** `frontend/public/audio/pt-BR/<id>.mp3`, um por `LineId`.
- **Lote F3 (06/12/2026, `eleven_v4`, `[warmly]`):** `deck_imported_1` (gen `DLXjpgso1bMqHP6p3bLi`, flow `fYp8Izud6raC1JhxTTAs`, 87 cr, 4,83 s / 38.661 bytes após `encode-audio.sh` com `trim`); `prefs_saved_1` (gen `Z1yGMbym2glELGDz0KXn`, flow `tWnPrAHUWmT8GibKHmK2`, 83 cr, 5,22 s / 41.795 bytes após `encode-audio.sh` com `trim`).
- **Lote Fase 7 (08/12/2026, `eleven_v4`, `[warmly]` / `[excited]` em `subject_mastered_1`):** `subject_unlocked_1` (gen `m3IKOxgy2ADJnGs4HAvb`, flow `rkBVyqYEXfB7iDOpayiO`, 68 cr, 40.542 bytes), `subject_mastered_1` (gen `jEZXpJqFlkvNpv7bA4D0`, flow `hCxEvBW6sHL2Cg8bURi2`, 63 cr, 34.063 bytes), `cosmetic_equipped_1` (gen `eKYYgjLlHAIyiHHDLvsJ`, flow `8Toy9PHLGHAwqTfHvj82`, 53 cr, 27.794 bytes), `checkin_prompt_1` (gen `yeqoh79iAe2VDPX73ZwU`, flow `KoiDvuvswl764GN3KUze`, 59 cr, 24.868 bytes), `journal_milestone_1` (gen `82zWsl4FonyKYxkTftld`, flow `1V7ODLh5xw3sGimK310T`, 68 cr, 34.481 bytes).
- **Lote Fase 12 / B.1 (14/12/2026, `eleven_v4`, `[warmly]` / `[excited]` em `quiz_done_*`, flow `aNum0eK9HsTxN7QQfVGO`):** medição prévia com `quiz_start_1` (gen `1b5YZNcFOGwM3LKpy3uI`, 35 cr, 4,68 s / 37.407 bytes) seguida das 5 restantes: `quiz_time_up_1` (gen `TgDGRqJlRo1bRX6l6TGL`, 29 cr, 3,27 s / 26.122 bytes), `quiz_grading_1` (gen `M8JA83gnuOfgbNyHMoCf`, 36 cr, 4,83 s / 38.661 bytes), `quiz_done_1` (gen `1qPy5e2tLWnlfAaim7v9`, 33 cr, 4,34 s / 34.690 bytes, `[excited]`), `quiz_done_2` (gen `faXRugknFFALnhWMComT`, 31 cr, 3,71 s / 29.675 bytes, `[excited]`) e `quiz_requeued_1` (gen `MW3DD6UnCufXWLkDzXrS`, 32 cr, 4,13 s / 33.018 bytes). QA automática (`creative_transcribe_audio`, `eleven_scribe_v1`, 0 cr) aprovou 6/6 na primeira tomada, sem refação.
- **Escuta do dono:** feita em 10/11/2026, uma amostra por categoria. As 36
  falas PT foram aprovadas (escuta das 6 falas do simulado pendente).

### 2.3 Efeitos

| Lote      | Modelo                    | Data       | Efeitos                    | Variações    | Créditos |
| --------- | ------------------------- | ---------- | -------------------------- | ------------ | -------- |
| Medição   | `eleven_text_to_sound_v2` | 11/11/2026 | `mission_done`             | 2 (A e B)    | 34       |
| Restante  | `eleven_text_to_sound_v2` | 11/11/2026 | os outros 11               | 2 por efeito | 374      |
| M1.2      | `eleven_text_to_sound_v2` | 06/12/2026 | `card_flip`, `focus_chime` | 2 por efeito | 68       |
| Fase 7    | `eleven_text_to_sound_v2` | 08/12/2026 | `subject_unlock`, `cosmetic_equip` | 2 por efeito | 68 |
| **Total** |                           |            | **16**                     |              | **544**  |

Um arquivo por linha (o teste `sfx.assets.test.ts` confere que cada efeito está aqui):

| Arquivo                                             | Efeito                | Prompt                                                                                   | Segundos (alvo) | Modelo                  | Data       | Créditos (2 variações) | Variação |
| --------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------- | --------------- | ----------------------- | ---------- | ---------------------- | -------- |
| frontend/public/audio/sfx/mission_done.mp3          | mission_done          | Soft wooden wind chime with a gentle bell, short warm resolve, quiet                     | 1               | eleven_text_to_sound_v2 | 11/11/2026 | 34                     | B        |
| frontend/public/audio/sfx/xp_tick.mp3               | xp_tick               | Tiny soft wooden tick with a faint sparkle, very short quiet interface sound             | 0.5             | eleven_text_to_sound_v2 | 11/11/2026 | 34                     | A        |
| frontend/public/audio/sfx/level_up.mp3              | level_up              | Warm rising three-note marimba phrase with a soft temple bell tail, gentle and uplifting | 2               | eleven_text_to_sound_v2 | 11/11/2026 | 34                     | A        |
| frontend/public/audio/sfx/achievement.mp3           | achievement           | Gentle bright chime with a soft paper rustle, a small proud moment, warm                 | 1.5             | eleven_text_to_sound_v2 | 11/11/2026 | 34                     | A        |
| frontend/public/audio/sfx/weekly_trial_unlocked.mp3 | weekly_trial_unlocked | Soft low drum tap followed by a warm resonant bell, calm anticipation                    | 2               | eleven_text_to_sound_v2 | 11/11/2026 | 34                     | A        |
| frontend/public/audio/sfx/lantern_lit.mp3           | lantern_lit           | Soft match strike and a warm gentle flame whoosh, cozy and quiet                         | 1               | eleven_text_to_sound_v2 | 11/11/2026 | 34                     | A        |
| frontend/public/audio/sfx/proposal_arrived.mp3      | proposal_arrived      | Soft paper scroll unrolling with a light wooden knock, friendly notification             | 0.8             | eleven_text_to_sound_v2 | 11/11/2026 | 34                     | B        |
| frontend/public/audio/sfx/message_sent.mp3          | message_sent          | Short soft whoosh of paper, light and airy, quiet interface sound                        | 0.5             | eleven_text_to_sound_v2 | 11/11/2026 | 34                     | B        |
| frontend/public/audio/sfx/soft_error.mp3            | soft_error            | Two muted soft wooden taps, low and gentle, not alarming                                 | 0.5             | eleven_text_to_sound_v2 | 11/11/2026 | 34                     | A        |
| frontend/public/audio/sfx/streak_kept.mp3           | streak_kept           | Single soft wooden clapper tap with a short warm chime, steady                           | 0.8             | eleven_text_to_sound_v2 | 11/11/2026 | 34                     | A        |
| frontend/public/audio/sfx/trail_step.mp3            | trail_step            | Single soft footstep on a stone path at night, quiet                                     | 0.5             | eleven_text_to_sound_v2 | 11/11/2026 | 34                     | B        |
| frontend/public/audio/sfx/panel_open.mp3            | panel_open            | Soft sliding paper door opening, gentle wooden glide, quiet                              | 0.8             | eleven_text_to_sound_v2 | 11/11/2026 | 34                     | B        |
| frontend/public/audio/sfx/card_flip.mp3             | card_flip             | Soft crisp paper index card turning over on a wooden desk, quiet                         | 0.5             | eleven_text_to_sound_v2 | 06/12/2026 | 34                     | A        |
| frontend/public/audio/sfx/focus_chime.mp3           | focus_chime           | Gentle warm resonant singing bowl tap with soft wooden overtone, calm                   | 1.0             | eleven_text_to_sound_v2 | 06/12/2026 | 34                     | B        |
| frontend/public/audio/sfx/subject_unlock.mp3        | subject_unlock        | Gentle crystalline temple chime with a soft parchment scroll unfurling, calm and welcoming RPG study sound | 0.9 | eleven_text_to_sound_v2 | 08/12/2026 | 34 | A |
| frontend/public/audio/sfx/cosmetic_equip.mp3        | cosmetic_equip        | Soft wooden and brass seal stamp clicking gently into place with a brief warm chime, quiet RPG dojo interface sound | 0.7 | eleven_text_to_sound_v2 | 08/12/2026 | 34 | B |

- **Prompt:** o de `SFX_GUIDE` em `frontend/src/features/kairya/recordingScript.ts`.
  O modelo não aceita duração: a do guia é alvo, e o aparo vem no pós-processo.
- **Variação escolhida (QA automática):** a que tem o som inteiro, sem cauda
  longa de silêncio e dentro de ~2 s. B em `mission_done`, `proposal_arrived`,
  `message_sent`, `trail_step`, `panel_open` e `focus_chime`; A nos outros oito. Descartadas:
  `xp_tick` B (quase só silêncio), `soft_error` B (5 s, longa demais), `card_flip` B (1,67 s, longa para virar carta) e `focus_chime` A (0,52 s, curta demais).
- **Pós-processo:** `scripts/encode-audio.sh <bruto> <saída> sfx trim`
  (loudnorm em -20 LUFS, mono, 44,1 kHz, mp3 CBR de 64 kbps, aparo das bordas).
  Depois do loudnorm, `soft_error`, `xp_tick` e `card_flip` ficaram com pico em 0 dBFS.
  Receberam -3 dB numa segunda passada (`volume=-3dB`, mesmo formato), ficando com pico ≤ -1,5 dBFS (`card_flip`: -2,6 dBFS, 6.269 bytes; `focus_chime`: -8,7 dBFS, 16.300 bytes).
- **Loudness medida (ebur128, aproximada):** `level_up` -20,4 LUFS;
  `lantern_lit` -22,3 LUFS; `soft_error` -25,5 LUFS depois do ajuste. Efeitos
  abaixo de 0,4 s, como `xp_tick`, ficam curtos demais para o integrado do
  ebur128.
- **Prompt de `soft_error`:** a troca proposta no D22 do plano de fechamento
  não foi aplicada, porque o efeito já tinha sido gerado com o prompt original.
  A variação A passou na QA e soa suave.
- **Tamanho:** de 2.089 a 16.300 bytes por efeito, 141.975 no total. O teste
  `frontend/src/shared/audio/sfx.assets.test.ts` prende o teto de 20.000 bytes
  por efeito e de 4.000.000 para todo o áudio do app.
- **Arquivos:** `frontend/public/audio/sfx/<nome>.mp3`, um por `SfxName`.
- **Brutos:** `assets-src/audio/raw/sfx/<nome>.{a,b}.mp3`, fora do git.
- **Escuta do dono:** pendente.

### 2.4 Como o app toca

O som nasce desligado: a primeira visita mostra um convite não modal, e a
escolha (voz e efeitos, separados) fica em `localStorage` por dispositivo,
sem passar pela conta. Com a preferência desligada, nenhum arquivo é pedido.

Cada conclusão toca um único efeito, por prioridade: nível novo, depois
conquista, depois o efeito do tipo da missão (`lantern_lit` na diária,
`mission_done` nas outras). A diária que destrava uma conquista toca só
`achievement`. O canal de efeitos toca um som por vez, e a regra está em
`frontend/src/features/kairya/soundCues.ts` (`sfxForCompletion`).

### Totais

| Item     | Créditos |
| -------- | -------- |
| Falas EN | 2.921    |
| Falas PT | 2.836    |
| Efeitos  | 544      |
