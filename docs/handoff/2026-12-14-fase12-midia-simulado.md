# 2026-12-14 — Fase 12 (B.1): Cena e 12 Falas do Simulado (`wt/fase12-midia-simulado`)

## Objetivo

Fechar a pendência `P-fase12-1` (Task 18 da Fase 12): promover a cena dedicada do simulado (`frontend/public/art/scenes/quiz.webp`) e gravar, normalizar e ligar as 12 falas da Kairya (6 PT-BR + 6 EN-US) aos 5 momentos do simulado (`quizStart`, `quizTimeUp`, `quizGrading`, `quizDone`, `quizRequeued`), preservando 100% de cobertura, isolamento entre features e procedência documentada.

## Revisão-base

- `main` em `a752e8db` (PR `#277`, Fase A da pipeline de mídia/vídeo). Nenhuma alteração em backend Python, schema de banco ou contratos HTTP.

## Decisões (e por quê)

1. **Promoção de `scene_quiz_16x9.webp` do Spike A/B (US$ 0,00 adicional):**
   a cena gerada no Spike A/B (`gemini-nano-banana-3`, `2K`, referência `scenes/hq.webp`) já cumpre integralmente a spec da Fase 12 (mesa baixa de nogueira no tatami, folha em branco, pincel, ampulheta e lanterna de mesa, zero pessoas/texto, `1600×900`, `194.058` bytes, zero `EXIF`/`XMP`/`ICC`).
2. **Consistência vocal in-app com `Kairya PT` e `Kairya EN` (`eleven_v4`):**
   as 12 falas foram gravadas com as mesmas duas vozes das outras 94 falas do app (`ammaQj63LoLEE4PB1dxU` e `nDPrY1ROoHMmgN9arroD`) no mesmo padrão de tags de `docs/AUDIO.md` (`[warmly]`, com `[excited]` nas duas falas `quiz_done_*` em PT), evitando troca de voz apenas na aba Simulado.
3. **Ajuste de 13 → 11 palavras em EN `quiz_start_1`:**
   o texto original da spec em inglês tinha 13 palavras (`"Your practice test is open. Take it calmly, one question at a time."`), violando a regra estrita de até 12 palavras (`docs/kairya/voz.md` §5.1 e `lines.test.ts`). Ajustado para `"Practice test open. Take it calmly, one question at a time."` (11 palavras, simétrico ao PT-BR e a `quiz_done_1`), mantendo o teste intacto.
4. **Isolamento de features via `QuizPanelProps.onMoment` e corte de voz ao digitar:**
   `QuizPanel` não importa `features/kairya` (`noCrossFeatureInternals.test.ts`); emite `QuizMoment` pela prop opcional `onMoment` (ligada em `pages/Flashcards.tsx` a `dispatch({ type: 'say', topic })`) e usa `stopVoice()` de `useAudio()` quando `QuizAnswering` notifica digitação (`onTyping`) durante `quizStart`.
5. **Regras de disparo único e proteção contra falso positivo:**
   o controle é por `quiz.id` e estado anterior: `quizTimeUp` suprime `quizGrading` no mesmo simulado; `quizDone` só dispara na transição para `completed` (abrir resultado antigo no setup não fala); `quizRequeued` só dispara quando `requeue.requeued > 0`.

## Alterações principais

- **Ativos estáticos:**
  - `frontend/public/art/scenes/quiz.webp` (`1600×900`, `194.058` bytes, chunk único `VP8 `, zero metadados).
  - `frontend/public/audio/pt-BR/quiz_{start_1,time_up_1,grading_1,done_1,done_2,requeued_1}.mp3` (`26.122`–`38.661` B, `-19,0` a `-17,6 LUFS`).
  - `frontend/public/audio/en/quiz_{start_1,time_up_1,grading_1,done_1,done_2,requeued_1}.mp3` (`24.868`–`38.243` B, `-19,0` a `-18,1 LUFS`).
  - Total de `frontend/public/audio/`: `122` arquivos, `3.193.660` bytes (`<= 4.000.000` B).
- **Frontend e roteiro:**
  - `frontend/src/shared/ui/art.ts`, `frontend/src/styles/base.css`, `frontend/src/pages/AreaHero.tsx`, `frontend/src/pages/Flashcards.tsx`.
  - `frontend/src/features/kairya/{events,lines}.ts`, `frontend/src/shared/i18n/messages/{pt-BR,en}.ts`, `assets-src/audio/roteiro.json` (`106` falas).
  - `frontend/src/features/quizzes/{types,index,QuizAnswering,QuizPanel}.tsx`.
- **Testes:**
  - `assets.test.ts` (29 → 30), `AreaHero.test.tsx`, `lines.test.ts` (47 → 53), `lineAudio.assets.test.ts` (47 → 53), `recordingScript.test.ts` (94 → 106), `QuizPanel.test.tsx` (+8 cenários) e `Flashcards.test.tsx` (+2 cenários).
- **Documentação:**
  - `docs/ART.md` (32 → 33 arquivos, `2.680.244` bytes), `docs/AUDIO.md` (47 → 53 falas por idioma, lote Fase 12 / B.1) e este handoff.

## Comandos e resultados

- **ElevenLabs (`eleven_v4`, flow `aNum0eK9HsTxN7QQfVGO`):** medição prévia de 2 falas (`quiz_start_1` PT 35 cr + EN 34 cr = 69 cr) seguida das 10 restantes = **`388` créditos reais** (saldo verificado: `58.875 → 59.263` de `241.815`, teto aprovado `1.600` cr). QA automática com `creative_transcribe_audio` (`eleven_scribe_v1`, `0` cr): **12/12 aprovadas na primeira tomada, zero refação**.
- **Pós-processo (`scripts/encode-audio.sh ... voice trim`):** 12 MP3s mono `44,1 kHz` `64 kbps` CBR (`24.868`–`38.661` B `<= 65.536` B; `-19,0` a `-17,6 LUFS`; true peak `-4,8` a `-1,9 dBFS`).
- **Build Docker do frontend (`docker build -f docker/web.Dockerfile`):** aprovado pós-refactor (`tsc -b && vite build`, imagem temporária removida).
- **E2E focado (`phase12-quiz.spec.ts` em `1440×900` e `390×844`):** `10 passed` em `1.2m`.
- **Revisão independente (Code Review + Design Critique + Security Review):** detectou 2 cenários de borda em `QuizPanel.tsx` (corrida `expire()` após `finish()` e `requeue` em `completed` com `timeUp !== 'none'`), corrigidos via extração do helper puro `nextQuizMoment` + 3 testes de regressão em `QuizPanel.test.tsx`; revalidação final **APROVADA** sem bloqueadores.
- **Gate completo (`TMPDIR=/tmp make check`, `29m51s`):** `exit 0`, zero `skip` — `check-handoff` ok, `check-supply-chain-npm` ok, `check-web` (`291` arquivos / `5847 passed`, cobertura `100%` Statements/Branches/Functions/Lines), `check-api` (`uv lock --check`, `ruff`, `mypy --strict` `498` arquivos, `pytest` `5793 passed, 56 subtests passed`, cobertura `100%`), `check-proxy` (`41 tests` ok), `check-e2e` (`436 passed` em `17.1m`), `check-secrets` (`gitleaks dir .` `76.07 MB`, `no leaks found`) e `check-wheel` (`6` prompts presentes no wheel).

## Pendências

- **Fechada:** `P-fase12-1` (Task 18 da Fase 12 — cena `scenes/quiz.webp` e 12 falas do simulado).
- **Opcional (escuta do dono):** conferência auditiva das 12 novas falas da aba Simulado quando oportuno.
