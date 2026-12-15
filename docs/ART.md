# Arte do projeto e identidade Kairya

Kairya é a tutora e personagem do projeto. Os cenários, estados vazios e
emblemas foram gerados nas Fases 7, M1.1, F3 e 12 (Tripo, Higgsfield, Hi3D +
Blender e Gemini API). Em **2026-12-14 (Fase B.2)**, os 7 retratos 2D da Kairya
(`portrait`, `avatar`, `neutral`, `listening`, `thinking`, `celebrating`,
`concerned`) e `trial/weekly-trial.webp` foram atualizados para o visual-mestre
aprovado **`V1 Clássico`** (`docs/MEDIA_PIPELINE.md` §1.1) via Google AI Studio
(`gemini-nano-banana-3`, `2K High`, `3:4`, manifesto
`media-studio/manifests/b2-kairya-v1.json`, custo real **`$0,3024`** em 6
gerações, aprovadas pelo responsável em 2 checkpoints visuais). No mesmo ciclo
(`V1 Clássico`), o turntable 3D (`kairya/turntable.{webm,webp}`) também foi
atualizado a partir de 4 vistas 2K (`media-studio/raw/images/kairya_4views_2k/`,
geradas no `gemini-nano-banana-3`) via Hi3D Studio `v3.0` (`quality`, multi-view,
PBR, `private`, `45` pontos) e Blender `5.3.0` Cycles Metal GPU (`AgX - Medium
High Contrast`, supersampling 2×). Cada
prompt termina com a cláusula "Original design, not based on any existing
character or franchise." Nenhuma imagem foi extraída de jogo ou obra existente.

## Processo

- Fontes: a imagem escolhida na decisão de cada lote. Os originais e os
  registros de procedência de cada lote (saldos antes e depois, candidatos
  descartados, revisão visual) ficam fora do repositório, nas notas locais da
  coordenação da Fase 7.
- Pós-processo local, sem nova geração e sem custo: redução Lanczos só acima
  do teto de largura (personagem 864 px; cenários, estados vazios e prova
  1600 px), proporção mantida; `cwebp -q <Q> -m 6 -sharp_yuv -metadata none`,
  de q=85 descendo de 2 em 2 até caber em 200 KB (204.800 bytes). Nenhum
  arquivo precisou de q abaixo de 80.
- Metadados removidos: sem EXIF, XMP nem ICC.
- Custo real: 5 créditos Tripo por tarefa, igual ao `credits_consumed` de cada
  uma e conferido pela diferença de saldo. As 12 tarefas usadas custaram 60
  créditos; os quatro lotes, com candidatos descartados e refações, somaram
  175 créditos (saldo 3000 → 2825). O pós-processo não consumiu créditos.

## Arquivos

Datas em UTC, no envio da tarefa. Bytes medidos com `ls -l` no repositório.

| Arquivo em `frontend/public/art/` | Dimensões | Bytes | Uso | Tarefa Tripo | Data | Modelo | Custo |
|---|---:|---:|---|---|---|---|---:|
| `kairya/portrait.webp` | 864×1152 | 134.940 | Retrato-mestre `V1 Clássico` e fonte do avatar compacto (Fase B.2) | Gemini API `v1_Chc3eXdnYTZEckdyNjV4ZElQcHFiWm9RTRIXN3l3Z2E2RHJHcjY1eGRJUHBxYlpvUU0` (refs `kairya_v1_crimson_classic.png` + `scenes/hq.webp`) | 2026-12-14T17:53:10Z | gemini-nano-banana-3 (2K, high) + cwebp q=85 | $0,0504 |
| `kairya/avatar.webp` | 128×160 | 5.466 | Avatar compacto (painel recolhido e celular, Fase B.2) | Recorte local (`920×1150` em `+416+170`) de `kairya_portrait.png` | 2026-12-14T17:53:10Z | Lanczos + cwebp q=85 | $0 adicional |
| `kairya/neutral.webp` | 864×1152 | 134.940 | Expressão neutra do painel da Kairya (`V1 Clássico`, Fase B.2) | Mesma fonte aprovada de `kairya/portrait.webp` (broche fosco sem brilho) | 2026-12-14T17:53:10Z | gemini-nano-banana-3 (2K, high) + cwebp q=85 | $0 adicional |
| `kairya/listening.webp` | 864×1152 | 138.628 | Expressão ouvindo do painel da Kairya (`V1 Clássico`, Fase B.2) | Gemini API `v1_ChduUzRnYTR6N0ZQdUV1TVlQdHRPOHVBSRIXblM0Z2E0ejdGUHVFdU1ZUHR0Tzh1QUk` (ref `kairya_portrait.png`) | 2026-12-14T18:00:36Z | gemini-nano-banana-3 (2K, high) + cwebp q=85 | $0,0504 |
| `kairya/thinking.webp` | 864×1152 | 132.458 | Expressão pensando do painel da Kairya (`V1 Clássico`, Fase B.2) | Gemini API `v1_Chd5eTRnYTdtOEJJRGV5dE1QeUpUaG9RZxIXeXk0Z2E3bThCSURleXRNUHlKVGhvUWc` (ref `kairya_portrait.png`) | 2026-12-14T18:01:22Z | gemini-nano-banana-3 (2K, high) + cwebp q=85 | $0,0504 |
| `kairya/celebrating.webp` | 864×1152 | 136.828 | Expressão comemorando do painel da Kairya (`V1 Clássico`, Fase B.2) | Gemini API `v1_ChctQzRnYTRtakNzYkh4ZElQeTlhcnFRZxIXLUM0Z2E0bWpDc2JIeGRJUHk5YXJxUWc` (ref `kairya_portrait.png`) | 2026-12-14T18:01:53Z | gemini-nano-banana-3 (2K, high) + cwebp q=85 | $0,0504 |
| `kairya/concerned.webp` | 864×1152 | 138.512 | Expressão preocupada do painel da Kairya (`V1 Clássico`, Fase B.2) | Gemini API `v1_ChdHQzhnYTQtN0ZyRGZ5dE1QLWRhV2lBMBIXR0M4Z2E0LTdGckRmeXRNUC1kYVdpQTA` (ref `kairya_portrait.png`) | 2026-12-14T18:02:40Z | gemini-nano-banana-3 (2K, high) + cwebp q=85 | $0,0504 |
| `scenes/hq.webp` | 1600×900 | 196.442 | Hero do Quartel-General (`.area-hero--hq`, em `styles/base.css`) | `d56e28be-0e14-47b7-98b7-4fd1bf873532` | 2026-11-10T09:45:18Z | seedream_v5, text-to-image | 5 |
| `scenes/campaigns.webp` | 1600×900 | 131.476 | Hero de Campanhas (`.area-hero--campaigns`, em `styles/base.css`) | `143b2921-e32a-41e2-8dfb-e40093efbfa7` | 2026-11-10T09:47:45Z | seedream_v5, text-to-image | 5 |
| `empty/missions.webp` | 1600×1600 | 47.662 | Ainda sem uso no front; será ligado na Fase 5 (estados vazios, prova da semana) | `c218f28f-bbda-4f03-9bba-5480622a29bf` | 2026-11-10T09:56:03Z | seedream_v5, text-to-image | 5 |
| `empty/plan.webp` | 1600×1600 | 29.710 | Ainda sem uso no front; será ligado na Fase 5 (estados vazios, prova da semana) | `2c52d2a7-f981-4cdb-9bff-45f534658e7f` | 2026-11-10T09:52:23Z | seedream_v5, text-to-image | 5 |
| `empty/campaign-new.webp` | 1600×1600 | 55.600 | Ainda sem uso no front; será ligado na Fase 5 (estados vazios, prova da semana) | `57e6a21e-c788-4ec3-a065-b5cb7cc82942` | 2026-11-10T09:53:00Z | seedream_v5, text-to-image | 5 |
| `trial/weekly-trial.webp` | 1600×2133 | 192.120 | Arte da prova da semana (`V1 Clássico`, Fase B.2) | Gemini API `v1_ChdTaThnYThmbEhvR0V5dE1Qb0tTT3dRYxIXU2k4Z2E4ZmxIb0dFeXRNUG9LU093UWM` (refs `kairya_portrait.png` + `scenes/hq.webp`) | 2026-12-14T18:03:54Z | gemini-nano-banana-3 (2K, high) + cwebp q=75 | $0,0504 |
| `scenes/flashcards.webp` | 1600×900 | 193.548 | Hero da área de Flashcards (M1.1) | Higgsfield `95b71238-c485-4ef3-98b1-1fba20ec353e` (ref `scenes/hq.webp`) | 2026-12-06T05:07:22Z | nano_banana_pro (2k), text+image | 2 |
| `empty/flashcards.webp` | 1600×1600 | 28.448 | Estado vazio da fila de Flashcards (M1.1) | Higgsfield `e10e4a97-0c9a-464d-93e8-3f787f1e04e0` (ref `empty/plan.webp`) | 2026-12-06T05:08:01Z | nano_banana_pro (2k), text+image | 2 |
| `focus/lantern-still.webp` | 960×960 | 17.886 | Lanterna de Foco 3D estática / fallback `prefers-reduced-motion` (M1.3) | Hi3D OAuth `9527a0b41ccd410483373dd57a8e889e` (ref Higgsfield `4f92c638-1e07-42df-95b2-18bbe00b2e6b`) | 2026-12-06T05:10:02Z | hi3d v3.0 quality PBR + Blender 5.3 Cycles Metal | 45 pts Hi3D + 2 cr Higgsfield |
| `kairya/turntable.webm` | 480×600 | 335.655 | Turntable 3D da Kairya na recompensa de nível novo (`KairyaTurntable`, multi-view 4 vistas) | Hi3D OAuth `597d34bd5e0142f18100c28deda0f825` (4 vistas 2K `kairya_4views_2k/{front,left,back,right}.png`) | 2026-12-14T23:31:24Z | hi3d v3.0 quality PBR + Blender 5.3.0 Cycles Metal (960×1200 → 480×600 Lanczos, 72 quadros, VP9 crf=26) | 45 pts Hi3D |
| `kairya/turntable.webp` | 480×600 | 14.594 | Poster do turntable / fallback `prefers-reduced-motion` (`KairyaTurntable`, multi-view 4 vistas) | Hi3D OAuth `597d34bd5e0142f18100c28deda0f825` (quadro 0 de `turntable.webm`) | 2026-12-14T23:31:24Z | hi3d v3.0 quality PBR + Blender 5.3.0 Cycles Metal + `magick -strip -filter Lanczos -resize 480x600! -quality 88` | 0 adicional |
| `scenes/subjects.webp` | 1600×905 | 189.412 | Hero da área de Matérias (`.area-hero--subjects`, Fase 7) | Higgsfield `5ba7d804-f78f-4b0a-9002-6c6e4f6b159a` (ref `scenes/hq.webp`) | 2026-12-08T03:59:37Z | gpt_image_2_6 (2k, high) + cwebp q=76 | n/d |
| `scenes/journal.webp` | 1600×905 | 188.486 | Hero da área de Diário (`.area-hero--journal`, Fase 7) | Higgsfield `15a6acea-ae73-485f-94a2-c1a882edac0d` (ref `scenes/hq.webp`) | 2026-12-08T03:59:38Z | gpt_image_2_6 (2k, high) + cwebp q=84 | n/d |
| `scenes/drafts.webp` | 1600×905 | 203.650 | Hero da área de Rascunhos (`.area-hero--drafts`, Fase 7) | Higgsfield `e88a99b7-15ac-4023-8d7c-8295b63d047a` (ref `scenes/hq.webp`) | 2026-12-08T03:59:37Z | gpt_image_2_6 (2k, high) + cwebp q=78 | n/d |
| `scenes/account.webp` | 1600×905 | 187.842 | Hero da área de Conta e sessões (`.area-hero--account`, Fase 7) | Higgsfield `15c7aa79-2293-4540-a96b-bce09c803ff9` (ref `scenes/hq.webp`) | 2026-12-08T03:59:38Z | gpt_image_2_6 (2k, high) + cwebp q=76 | n/d |
| `empty/subjects.webp` | 1024×1024 | 25.496 | Estado vazio do mapa de Matérias (Fase 7) | Higgsfield `f79d766c-1915-4aa3-a126-7485203b2d34` (ref `empty/plan.webp`) | 2026-12-08T03:59:39Z | gpt_image_2_6 (2k, high) + cwebp q=86 | n/d |
| `empty/journal.webp` | 1024×1024 | 29.450 | Estado vazio do Diário (Fase 7) | Higgsfield `e43fb115-9159-49fb-8d50-8173403a89bf` (ref `empty/plan.webp`) | 2026-12-08T03:59:37Z | gpt_image_2_6 (2k, high) + cwebp q=86 | n/d |
| `empty/drafts.webp` | 1024×1024 | 25.054 | Estado vazio de Rascunhos (Fase 7) | Higgsfield `e64574ad-495d-443d-bb1e-a4f535350b55` (ref `empty/plan.webp`) | 2026-12-08T03:59:38Z | gpt_image_2_6 (2k, high) + cwebp q=86 | n/d |
| `focus/lantern-loop.webm` | 480×480 | 75.024 | Loop 3D da Lanterna de Foco no QG (`FocusLanternMedia`, fallback `lantern-still.webp`, Fase 7) | Tripo `84d098b3-ad4d-4594-903c-5e475f1dc6f6` (ref `focus/lantern-still.webp`; fallback após timeout no `download`/`oauth_get_task` do Hi3D `626e81698ce84f5686bfc1022342ead1`) | 2026-12-08T04:22:41Z | tripo v3.1-20260211 detailed PBR + Blender 5.3.0 Eevee (48 quadros, VP9 crf=36) | 60 cr Tripo |
| `emblems/lantern-seed.webp` | 512×512 | 40.184 | Emblema 3D `emblem_lantern_seed` (Fase 7) | Concept `5b37772e-db51-4b56-aed4-81242717fdaa` + Tripo `ef57fe8b-ef46-4837-b564-b2a0d0fab5de` | 2026-12-08T04:22:46Z | gpt_image_2_6 (2k) + tripo v3.1 PBR + Blender 5.3.0 Eevee + cwebp q=86 | 60 cr Tripo |
| `emblems/first-flame.webp` | 512×512 | 31.396 | Emblema 3D `emblem_first_flame` (Fase 7) | Concept `afbed967-5100-4cdb-8c1a-9fc02402e37a` + Tripo `aa7aede2-3878-4b3f-aea2-321b1ca1865e` | 2026-12-08T04:22:51Z | gpt_image_2_6 (2k) + tripo v3.1 PBR + Blender 5.3.0 Eevee + cwebp q=86 | 60 cr Tripo |
| `emblems/seven-moons.webp` | 512×512 | 35.290 | Emblema 3D `emblem_seven_moons` (Fase 7) | Concept `1598114c-1334-4146-91c5-0460300995b5` + Tripo `3e358aaf-2c6d-42e9-8a14-e920446cf2b0` | 2026-12-08T04:22:55Z | gpt_image_2_6 (2k) + tripo v3.1 PBR + Blender 5.3.0 Eevee + cwebp q=86 | 60 cr Tripo |
| `emblems/steel-quill.webp` | 512×512 | 34.612 | Emblema 3D `emblem_steel_quill` (Fase 7) | Concept `8d712126-e8ad-4dcc-9b76-e9e06146508a` + Tripo `4cdcc46a-4c42-43c8-855a-bbf43d69dfd5` | 2026-12-08T04:23:00Z | gpt_image_2_6 (2k) + tripo v3.1 PBR + Blender 5.3.0 Eevee + cwebp q=86 | 60 cr Tripo |
| `emblems/kairya-crest.webp` | 512×512 | 39.604 | Emblema 3D `emblem_kairya_crest` (Fase 7) | Concept `9335e7ce-85b4-44fc-90b0-a247e03612a4` + Tripo `71ba3376-29a4-4475-8ce5-15b2621a2c41` | 2026-12-08T04:23:05Z | gpt_image_2_6 (2k) + tripo v3.1 PBR + Blender 5.3.0 Eevee + cwebp q=82 | 60 cr Tripo |
| `emblems/star-seal.webp` | 512×512 | 37.358 | Emblema 3D `emblem_star_seal` (Fase 7) | Concept `e0848534-6a24-483d-92e1-fc4428e2d94e` + Tripo `ef264710-7a8d-4642-bf5f-5ea2ee2558df` | 2026-12-08T04:23:09Z | gpt_image_2_6 (2k) + tripo v3.1 PBR + Blender 5.3.0 Eevee + cwebp q=82 | 60 cr Tripo |
| `scenes/quiz.webp` | 1600×900 | 194.058 | Hero da aba Simulado (`.area-hero--quiz`, Fase 12 / B.1) | Gemini API `v1_ChdjNXdmYTgzYkhyYS11TVlQbHJXMjZBNBIXYzV3ZmE4M2JIcmEtdU1ZUGxyVzI2QTQ` (ref `scenes/hq.webp`; promovida do Spike A/B) | 2026-12-14T07:36:51Z | gemini-nano-banana-3 (2K, high) + postprocess_media.sh webp | $0,0504 no Spike A/B ($0 adicional) |

Total: 33 arquivos, 3.401.829 bytes. O maior WebP é `scenes/drafts.webp` (203.650 bytes, q=78); todos os WebP cabem em `<= 204.800` bytes sem metadados (`EXIF`/`XMP`/`ICC`), os 6 emblemas 3D PBR cabem em `<= 40.960` bytes e `focus/lantern-loop.webm` em `75.024` bytes (`<= 184.320` bytes).

Na Fase B.2 (`V1 Clássico`), `neutral.webp` reutiliza diretamente a mesma fonte
aprovada de `portrait.webp` (broche fosco sem brilho), enquanto as demais
expressões (`listening`, `thinking`, `celebrating`, `concerned`) e a prova da
semana (`trial/weekly-trial.webp`) são edições derivadas desse retrato para
preservar rosto, cabelo, vestuário e enquadramento da personagem.

### Retoques locais

- `kairya/avatar.webp`: recorte de `920×1150` px em `+416+170` da fonte `kairya_portrait.png` (`1752×2336`, rosto, gola Mandarin e alto dos ombros centrados), reduzido Lanczos para `128×160` (`cwebp -q 85 -m 6 -sharp_yuv -metadata none`, `5.466` bytes).
- `empty/campaign-new.webp`: o contorno âmbar fica em volta da lanterna, no
  centro do quadro, e não na borda da imagem. Um recorte cortaria o próprio
  motivo, então não houve recorte. O retoque local dessaturou, escureceu e
  tingiu de azul os pixels alaranjados numa janela de 400×400 px em volta da
  lanterna, que passou a ler como apagada. Ressalvas: resta um halo âmbar
  fraco fora da linha; algumas faixas do papel perto da borda esquerda ficaram
  levemente azuladas no detalhe 1:1; o topo do poste ficou acinzentado.

### Textos alternativos

O retrato aberto tem nome acessível descritivo em português. O avatar
compacto é decorativo (`alt=""` e `aria-hidden`), porque aparece ao lado do
nome "Kairya" ou dentro do botão "Falar com a Kairya": um texto alternativo
repetiria o nome e alteraria o nome acessível do botão. Os cenários são fundo
CSS do hero, sob o título da área; o gradiente escuro por cima garante
contraste de pelo menos 4,5:1 no pior caso (conta no `docs/HANDOFF.md`). As versões em inglês entram com a i18n
(Fase 3).

## Prompts

Prompts exatos de cada tarefa usada. O campo de negativos não existe no
endpoint; eles vão na linha "Avoid:".

### `kairya/portrait.webp`, `kairya/neutral.webp` e `kairya/avatar.webp` (`V1 Clássico`, Fase B.2)

```text
AAA realistic 3D cinematic editorial waist-up portrait in 3:4 vertical framing, SDR balanced dynamic range, filmic realism. Depict the exact East Asian woman from the first reference image inside the dusk library-dojo environment from the second reference image. Preserve every exact detail of her face, hair, and wardrobe from the first reference image: woman around 31 years old, angular serene facial features, dark brown eyes with clean subtle dark eyeliner, muted deep wine-crimson lips, glossy jet-black chin-length asymmetric bob with clean side-swept bangs (strictly no hair clip or hair ornament), fitted long-sleeved ribbed-knit deep crimson-burgundy (#8c1d2c) qipao sweater-dress with black-trimmed Mandarin collar, small flat matte-gold lantern clasp emblem at the base of the collar (matte metal, strictly no glow), diagonal black frog-knot buttons along the upper right chest, slim black leather waist belt with dark buckle, and fitted glossy black leather gloves. Expression and pose: facing forward in relaxed grounded posture, shoulders relaxed, gloved hands gently clasped in front of the waist belt, direct calm enigmatic gaze toward the viewer, gentle closed-lip half-smile. Background: softly blurred dusk interior of the library-dojo from the second reference image—tall wooden bookshelves, deep slate-blue evening sky (#0d1520, #142030) through mullioned windows, and warm amber hanging paper lanterns (#f2b950) casting subtle golden rim light along her hair and shoulders. Sharp 85mm portrait lens, shallow depth of field, clean natural skin texture, generous headroom above her hair for framing and avatar crop. Strictly no weapons, no text, no logos, no watermark, no glowing embroidery. Original design, not based on any existing character or franchise.
```

### `kairya/listening.webp` (`V1 Clássico`, Fase B.2)

```text
Edit the reference image. Keep the exact same woman, face, glossy jet-black chin-length asymmetric bob (no hair clip), deep crimson ribbed-knit long-sleeved qipao sweater-dress, black-trimmed Mandarin collar with small flat matte-gold clasp emblem (no glow), diagonal black frog-knot buttons, slim black leather waist belt, glossy black leather gloves, dusk library-dojo background with bookshelves, harbor windows and warm amber lanterns, lighting, and 3:4 waist-up framing. Change only her expression and pose: head tilted slightly to one side, upper body leaning gently forward in attentive interest, one gloved hand resting lightly against her chin, eyes open and engaged, relaxed eyebrows, calm attentive closed-lip expression. Strictly no weapons, no hair clip, no text, no logos, no watermark. Original design, not based on any existing character or franchise.
```

### `kairya/thinking.webp` (`V1 Clássico`, Fase B.2)

```text
Edit the reference image. Keep the exact same woman, face, glossy jet-black chin-length asymmetric bob (no hair clip), deep crimson ribbed-knit long-sleeved qipao sweater-dress, black-trimmed Mandarin collar with small flat matte-gold clasp emblem (no glow), diagonal black frog-knot buttons, slim black leather waist belt, glossy black leather gloves, dusk library-dojo background with bookshelves, harbor windows and warm amber lanterns, lighting, and 3:4 waist-up framing. Change only her expression and pose: eyes gazing thoughtfully up and slightly to the side, chin slightly raised, two gloved fingers of her right hand resting lightly beneath her chin in quiet concentration, mouth calmly closed, smooth relaxed forehead. Strictly no weapons, no hair clip, no text, no logos, no watermark. Original design, not based on any existing character or franchise.
```

### `kairya/celebrating.webp` (`V1 Clássico`, Fase B.2)

```text
Edit the reference image. Keep the exact same woman, face, glossy jet-black chin-length asymmetric bob (no hair clip), deep crimson ribbed-knit long-sleeved qipao sweater-dress, black-trimmed Mandarin collar with small flat matte-gold clasp emblem (no glow), diagonal black frog-knot buttons, slim black leather waist belt, glossy black leather gloves, dusk library-dojo background with bookshelves, harbor windows and warm amber lanterns, and 3:4 waist-up framing. Change only her expression, pose, and warm background glow: one gloved hand raised to shoulder height in a joyful encouraging closed fist (not a fighting or striking pose), warm open smile with eyes gently crinkled in genuine happiness, slightly stronger warm golden-amber glow from the hanging paper lanterns in the background. Strictly no weapons, no fighting stance, no hair clip, no text, no logos, no watermark. Original design, not based on any existing character or franchise.
```

### `kairya/concerned.webp` (`V1 Clássico`, Fase B.2)

```text
Edit the reference image. Keep the exact same woman, face, glossy jet-black chin-length asymmetric bob (no hair clip), deep crimson ribbed-knit long-sleeved qipao sweater-dress, black-trimmed Mandarin collar with small flat matte-gold clasp emblem (no glow), diagonal black frog-knot buttons, slim black leather waist belt, glossy black leather gloves, dusk library-dojo background with bookshelves, harbor windows and warm amber lanterns, lighting, and 3:4 waist-up framing. Change only her expression and pose: grounded calm posture, one gloved hand held open palm-up in front of her chest in a gentle gesture offering help, head tilted slightly, eyebrows softly raised in the center, neutral closed lips without a smile, attentive warm caring concern toward the viewer without sadness or fear. Strictly no weapons, no hair clip, no text, no logos, no watermark. Original design, not based on any existing character or franchise.
```

### `scenes/hq.webp`

```text
Painterly semi-realistic illustration, warm lantern rim light, deep slate-blue night palette with amber and jade accents, calm.
Wide landscape environment, 16:9, no people. Interior of a library-dojo in an old stone warehouse near the harbor at dusk: tatami mats on the training floor in the center, wooden galleries around it with floor-to-ceiling bookshelves full of books, warm amber paper lanterns lit and hanging from the wooden beams, tall windows showing the slate-blue evening sky over the port. Quiet and welcoming, soft depth of field, open uncluttered space in the center of the frame.
Avoid: people, human figures, characters, weapons, text, letters, signs, logo, watermark.
Original design, not based on any existing character or franchise.
```

### `scenes/campaigns.webp`

```text
Painterly semi-realistic illustration, warm lantern rim light, deep slate-blue night palette with amber and jade accents, calm.
Wide landscape environment, 16:9, no people. At night, a winding stone trail lined with small lit amber paper lanterns climbs a grassy hillside, the lantern lights forming a path up the slope. Far below in the background, a quiet port city by the sea: calm slate-blue water, soft harbor lights and a few distant boats under a deep blue night sky with faint stars. Calm, inviting sense of a journey ahead.
Avoid: people, human figures, characters, weapons, text, letters, signs, logo, watermark.
Original design, not based on any existing character or franchise.
```

### `empty/missions.webp`

```text
Painterly semi-realistic illustration, warm lantern rim light, deep slate-blue night palette with amber and jade accents, calm.
Simple spot illustration, square, one clear subject centered with plenty of empty space and a plain soft background, bold readable shapes that stay clear at small size, no people. An empty wooden study desk with nothing on it except one small paper lantern that is switched off: no flame and no light inside, its paper cool grey-blue in shadow. The only warm light is a thin amber rim along the desk edge from off-screen. Quiet slate-blue room, subtle jade accent.
Avoid: lit lantern, glowing lantern, candle flame, people, human figures, characters, text, letters, logo, watermark.
Original design, not based on any existing character or franchise.
```

### `empty/plan.webp`

```text
Painterly semi-realistic illustration, warm lantern rim light, deep slate-blue night palette with amber and jade accents, calm.
Simple spot illustration, square, one clear subject centered with plenty of empty space and a plain soft background, bold readable shapes that stay clear at small size, no people. A blank unrolled paper scroll lying flat on a low wooden table, completely empty with no marks or writing, a calligraphy brush resting beside it, soft slate-blue surroundings with a small jade accent.
Avoid: people, human figures, characters, writing on the scroll, text, letters, symbols, logo, watermark.
Original design, not based on any existing character or franchise.
```

### `empty/campaign-new.webp`

```text
Painterly semi-realistic illustration, warm lantern rim light, deep slate-blue night palette with amber and jade accents, calm.
Simple spot illustration, square, one clear subject centered with plenty of empty space and a plain soft background, bold readable shapes that stay clear at small size, no people. The beginning of a stone trail on a hillside at night: the first small paper lantern on a short wooden post beside the path is still unlit, dark and waiting, the trail ahead fading gently into slate-blue darkness.
Avoid: people, human figures, characters, weapons, text, letters, signs, logo, watermark.
Original design, not based on any existing character or franchise.
```

### `trial/weekly-trial.webp` (`V1 Clássico`, Fase B.2)

```text
AAA realistic 3D cinematic 3:4 waist-up illustration, SDR balanced dynamic range, filmic realism. Depict the exact same woman from the first reference image inside the dusk library-dojo from the second reference image. Preserve every exact detail of her face, glossy jet-black chin-length asymmetric bob (no hair clip), deep crimson ribbed-knit long-sleeved qipao sweater-dress, black-trimmed Mandarin collar with small flat matte-gold clasp emblem (no glow), diagonal black frog-knot buttons, slim black leather waist belt, and glossy black leather gloves. Scene and pose: one large softly glowing amber paper lantern hangs behind her in the dusk library-dojo (cleanly separated from her head and hair, never overlapping her outline), casting rich warm golden-amber rim light around her shoulders against deep slate-blue evening shadows. Firm, grounded confident stance, shoulders back, one gloved hand extended gently open toward the viewer in a calm inviting challenge, steady encouraging gaze and a small determined closed-lip smile. Strictly no weapons, no fighting stance, no hair clip, no text, no logos, no watermark. Original design, not based on any existing character or franchise.
```

### `scenes/flashcards.webp`

```text
Painterly semi-realistic illustration, warm lantern rim light, deep slate-blue night palette with amber and jade accents, calm. Wide landscape environment, 16:9, no people. Quiet study alcove inside the library-dojo at dusk: a long low dark walnut study table in the foreground with neat stacks of blank kraft-cream study flashcards and a warm glowing amber paper lantern casting soft light across the wooden grain. Wooden galleries with tall bookshelves and hanging warm paper lanterns softly blurred in the slate-blue background, tall windows overlooking the evening harbor sky, open uncluttered space in the center for UI text overlay. Match the painterly brushwork and palette of the reference image. Avoid: people, human figures, characters, readable text, letters, numbers, symbols, weapons, logo, watermark. Original design, not based on any existing character or franchise.
```

### `empty/flashcards.webp`

```text
Painterly semi-realistic illustration, warm lantern rim light, deep slate-blue night palette with amber and jade accents, calm. Simple spot illustration, square, one clear subject centered with plenty of empty space and a plain soft slate-blue background, bold readable shapes that stay clear at small size, no people. A low dark walnut study table with a neat stack of blank cream study flashcards tied loosely with a thin jade-green ribbon, resting beside a small shallow wooden tray, soft warm amber rim light along the table edge. Match the exact painterly style, camera angle, and quiet mood of the reference image. Avoid: people, human figures, characters, writing on the cards, text, letters, numbers, symbols, glowing flames, logo, watermark. Original design, not based on any existing character or franchise.
```

### `focus/lantern-still.webp`

Referência 2D (Higgsfield `nano_banana_pro` 1k, job `4f92c638-1e07-42df-95b2-18bbe00b2e6b`, 2 créditos) convertida em malha 3D PBR via `hi3d-studio` OAuth (`quote_generation` / `create_generation`, `v3.0`, `model_type: "high_quality"`, `generation_type: "model_with_texture"`, `pbr: true`, task `9527a0b41ccd410483373dd57a8e889e`, 45 pontos da assinatura principal) e renderizada localmente em Blender 5.3.0 headless (Cycles Metal GPU, 64 amostras, fundo `#0C0B0A`, emissão âmbar `#F2B450` na cúpula de papel de arroz, 960×960, custo zero de nuvem, convertida com `cwebp -q 85 -m 6 -sharp_yuv -metadata none`).

```text
Clean 3D asset reference render, front three-quarter view, single isolated traditional Japanese study dojo desk lantern centered on a plain uniform neutral light-grey studio background, no table, no floor, no environment. Dark walnut wood frame with four vertical pillars, sturdy stepped dark wood base, warm cream rice-paper shade glowing softly with warm amber light from within, subtle matte brass top cap and suspension ring, a tiny jade bead accent on the latch. Crisp clear silhouette, symmetric craftsmanship, realistic PBR wood and paper textures, soft even studio lighting. Original design, not based on any existing character or franchise.
```

### `kairya/turntable.webm` e `kairya/turntable.webp` (Multi-view 4 vistas + Cycles Metal)

Quatro vistas 2K (`media-studio/raw/images/kairya_4views_2k/{front,left,back,right}.png`, geradas no `gemini-nano-banana-3`, `1530×2720`, fora do Git) convertidas em malha 3D PBR multi-view via `hi3d-studio` OAuth (`quote_generation` `quote_Z0pfe2i7Ajtzm9VFh9xunlCEVI1SXwGN3yju9gr8IaA` / `create_generation`, `v3.0`, `model_type: "quality"`, `generation_type: "model_with_texture"`, `pbr: true`, `license: "private"`, task `597d34bd5e0142f18100c28deda0f825`, 45 pontos da assinatura principal; GLB bruto `48.362.732` bytes / 2M polígonos / texturas 8K mantido fora do git em `media-studio/raw/3d/kairya_v2_4views.glb`). Renderização local em Blender 5.3.0 headless via `scripts/kairya_turntable.py` (`CYCLES` Metal GPU, 36 amostras + denoiser, malha e texturas 8K preservadas sem decimação destrutiva, 72 quadros em órbita completa 360°, lente 68 mm, estúdio de seis pontos + ambiente especular separado do fundo `#142030` via `Light Path`, `AgX - Medium High Contrast`, supersampling 2× `960×1200`, custo zero de nuvem) e codificação via `scripts/encode-turntable.sh` (`scale=480:600:flags=lanczos`, `libvpx-vp9`, `crf=26`, `yuv420p`, `bt709`, `24 fps`, sem áudio → `335.655` bytes; quadro 0 em WebP `quality=88` com `magick -strip -filter Lanczos -resize 480x600!` → `14.594` bytes, sem metadados).

### `scenes/quiz.webp`

Gerada originalmente no Spike A/B (2026-12-14, `media-studio/manifests/spike-ab.json`, step `img_scene_quiz_16x9`, `gemini-nano-banana-3`, `2K`, `thinking_level=high`, referência `frontend/public/art/scenes/hq.webp`, `$0,0504` já contabilizados na Fase A) e promovida sem novo custo de geração via `media-studio/scripts/postprocess_media.sh webp` (`1600×900`, `194.058` bytes, chunk único `VP8 `, zero `EXIF`/`XMP`/`ICC`).

```text
AAA realistic cinematic interior shot in 16:9 widescreen, SDR balanced dynamic range. Coherent with the library-dojo architecture, stone warehouse walls, wooden gallery railings, bookshelves, tatami floor, hanging amber paper lanterns, and dusk harbor view through tall mullioned windows shown in the reference image. In the quiet foreground on the tatami sits a low dark walnut study table holding a completely blank cream paper sheet (strictly empty paper with zero writing, zero letters, zero symbols), a calligraphy brush resting beside it, a brass-and-glass hourglass with fine golden sand, and a small warm glowing amber paper desk lantern (#f2b950) casting gentle warm light across the wood grain. Deep slate-blue evening ambiance (#0d1520, #142030), tranquil uncluttered composition, strictly no people, no human figures, no text, no logos, no weapons, original design.
```

## Arte aposentada

Os arquivos abaixo saíram de `frontend/public/art/` na Fase 7. Nenhum
código, teste ou documento corrente depende deles; continuam no histórico do
git.

| Arquivo | Estado | Substituto |
|---|---|---|
| `kairya-mentor.webp` | placeholder aposentado | `kairya/portrait.webp` |
| `kairya-avatar.webp` | placeholder aposentado | `kairya/avatar.webp` |
| `medieval-library.webp` | aposentado | `scenes/hq.webp` |
| `medieval-citadel.webp` | aposentado | `scenes/campaigns.webp` |

Os quatro vieram da ferramenta integrada image_gen, em 2026-10-05; os dois
retratos eram placeholders até a arte própria da Kairya. A procedência
histórica, com prompts e hashes dos originais, está no
[registro anterior](https://github.com/BipoXDXD/KairyaQuest/blob/49c79af13557ded9ef37332084b060d9c6220dae/docs/ART.md).

## Fontes

Tipografia do design system, servida localmente de `frontend/public/fonts/`
(sem CDN, sem requisição a terceiro). Declaração em
`frontend/src/styles/fonts.css`; tokens `--font-display` e `--font-body` em
`frontend/src/styles/tokens.css`.

| Família | Uso | Pesos | Autor | Licença |
|---|---|---|---|---|
| Alegreya | títulos (`font-display`) | 500 a 700 (arquivo variável) | Juan Pablo del Peral, Huerta Tipográfica | SIL OFL 1.1 (`OFL-Alegreya.txt`) |
| Alegreya Sans | texto (`font-body`) | 400 e 700 (arquivos estáticos) | Juan Pablo del Peral, Huerta Tipográfica | SIL OFL 1.1 (`OFL-AlegreyaSans.txt`) |

Procedência: CSS da Google Fonts CSS API v2,
`https://fonts.googleapis.com/css2?family=Alegreya:wght@500;700&family=Alegreya+Sans:wght@400;700&display=swap`,
pedido com User-Agent de navegador moderno em 2026-11-10. Só os blocos
`latin` e `latin-ext` foram usados; os woff2 vieram das URLs
`fonts.gstatic.com` desses blocos (Alegreya `v41`, Alegreya Sans `v28`), com
o mesmo `unicode-range`. Na Alegreya, 500 e 700 apontavam para a mesma URL
(fonte variável), por isso há um arquivo por subset. As licenças vieram de
`https://raw.githubusercontent.com/google/fonts/main/ofl/alegreya/OFL.txt` e
`.../ofl/alegreyasans/OFL.txt`. Cada woff2 foi conferido pela assinatura
`wOF2` antes de entrar no repositório.

| Arquivo (`frontend/public/fonts/`) | Bytes | SHA-256 |
|---|---:|---|
| `alegreya-latin.woff2` | 43.420 | `34d902fd33b23ea3205daf8dd7696e6c49b50165e70165655e361f243dd3e083` |
| `alegreya-latin-ext.woff2` | 38.028 | `aab1eaa177d60b215b4dfa6cbe75316c2b8d27fd785f9c3604a58b3c0166aac9` |
| `alegreya-sans-400-latin.woff2` | 17.136 | `624ea7e85a53f6bcb15f862179386546d3182ec8edde32c512662d31e1bfde18` |
| `alegreya-sans-400-latin-ext.woff2` | 15.568 | `d8bf25eb11d09b785172d8f207dfd53f36ec969aa54c34d34aacc0c807e42be7` |
| `alegreya-sans-700-latin.woff2` | 17.172 | `1a2f3006ecc704345bd35be43341c07b2bc33ff25955d70f47980cffb3099c48` |
| `alegreya-sans-700-latin-ext.woff2` | 15.572 | `5c1cb227aa5a8f3ddfdb3164a3eb9092e7e041bd8d8ab8374f8dd6586d77545f` |
| `OFL-Alegreya.txt` | 4.395 | `f6f60d5d4cf4f4b1fc4e41353c897a2f5a16e6396c0cd8fa8bdfd2f4586a9a68` |
| `OFL-AlegreyaSans.txt` | 4.405 | `0677891e6a143f297350d260ad766ad33bfc18ed5fa4f213acf648d6b597ec1a` |
