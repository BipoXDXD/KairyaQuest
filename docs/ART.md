# Arte do projeto e identidade Kairya

Kairya é a tutora e personagem do projeto. Toda a arte em uso foi gerada na
Fase 7, em 2026-11-10, pela Tripo (text-to-image e image-to-image, modelos
`seedream_v4` e `seedream_v5`), e aprovada pelo responsável em quatro lotes:
A (retrato), B (expressões), C (cenários) e D (estados vazios e prova da
semana). Cada prompt termina com a cláusula "Original design, not based on any
existing character or franchise." Nenhuma imagem foi extraída de jogo ou obra
existente.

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
| `kairya/portrait.webp` | 864×1152 | 59.506 | Fonte do avatar compacto; o painel aberto mostra as expressões (Fase 6), não este retrato | `642b0c67-36ae-426d-b343-e2378fab71fb` | 2026-11-10T09:12:43Z | seedream_v4, text-to-image | 5 |
| `kairya/avatar.webp` | 128×160 | 3.560 | Avatar compacto (painel recolhido e celular) | `642b0c67-36ae-426d-b343-e2378fab71fb` (recorte do retrato) | 2026-11-10T09:12:43Z | seedream_v4, text-to-image | 0 adicional |
| `kairya/neutral.webp` | 864×1184 | 56.232 | Expressão do painel da Kairya (Fase 6) | `8efbe441-09ac-4e7e-a364-8533f86f3cdf` | 2026-11-10T09:36:54Z | seedream_v5, image-to-image | 5 |
| `kairya/listening.webp` | 864×1184 | 54.640 | Expressão do painel da Kairya (Fase 6) | `8f7aa585-68a6-43b6-9954-0aa47d3d8cd2` | 2026-11-10T09:25:10Z | seedream_v5, image-to-image | 5 |
| `kairya/thinking.webp` | 864×1184 | 53.424 | Expressão do painel da Kairya (Fase 6) | `e6e16af0-b5d4-4c5a-858c-e706ffe6f898` | 2026-11-10T09:37:33Z | seedream_v5, image-to-image | 5 |
| `kairya/celebrating.webp` | 864×1152 | 73.988 | Expressão do painel da Kairya (Fase 6) | `2407c88d-d5ea-4800-a381-0b1461ca83b5` | 2026-11-10T09:29:45Z | seedream_v5, image-to-image | 5 |
| `kairya/concerned.webp` | 864×1184 | 51.638 | Expressão do painel da Kairya (Fase 6) | `88cae423-6aee-435d-b2be-332aac7c8e90` | 2026-11-10T09:41:47Z | seedream_v5, image-to-image | 5 |
| `scenes/hq.webp` | 1600×900 | 196.442 | Hero do Quartel-General (`.area-hero--hq`, em `styles/base.css`) | `d56e28be-0e14-47b7-98b7-4fd1bf873532` | 2026-11-10T09:45:18Z | seedream_v5, text-to-image | 5 |
| `scenes/campaigns.webp` | 1600×900 | 131.476 | Hero de Campanhas (`.area-hero--campaigns`, em `styles/base.css`) | `143b2921-e32a-41e2-8dfb-e40093efbfa7` | 2026-11-10T09:47:45Z | seedream_v5, text-to-image | 5 |
| `empty/missions.webp` | 1600×1600 | 47.662 | Ainda sem uso no front; será ligado na Fase 5 (estados vazios, prova da semana) | `c218f28f-bbda-4f03-9bba-5480622a29bf` | 2026-11-10T09:56:03Z | seedream_v5, text-to-image | 5 |
| `empty/plan.webp` | 1600×1600 | 29.710 | Ainda sem uso no front; será ligado na Fase 5 (estados vazios, prova da semana) | `2c52d2a7-f981-4cdb-9bff-45f534658e7f` | 2026-11-10T09:52:23Z | seedream_v5, text-to-image | 5 |
| `empty/campaign-new.webp` | 1600×1600 | 55.600 | Ainda sem uso no front; será ligado na Fase 5 (estados vazios, prova da semana) | `57e6a21e-c788-4ec3-a065-b5cb7cc82942` | 2026-11-10T09:53:00Z | seedream_v5, text-to-image | 5 |
| `trial/weekly-trial.webp` | 1600×2133 | 146.342 | Ainda sem uso no front; será ligado na Fase 5 (estados vazios, prova da semana) | `1f8940df-3bb8-4f3d-b493-e80a425d522f` | 2026-11-10T09:54:25Z | seedream_v5, image-to-image | 5 |
| `scenes/flashcards.webp` | 1600×900 | 193.548 | Hero da área de Flashcards (M1.1) | Higgsfield `95b71238-c485-4ef3-98b1-1fba20ec353e` (ref `scenes/hq.webp`) | 2026-12-06T05:07:22Z | nano_banana_pro (2k), text+image | 2 |
| `empty/flashcards.webp` | 1600×1600 | 28.448 | Estado vazio da fila de Flashcards (M1.1) | Higgsfield `e10e4a97-0c9a-464d-93e8-3f787f1e04e0` (ref `empty/plan.webp`) | 2026-12-06T05:08:01Z | nano_banana_pro (2k), text+image | 2 |
| `focus/lantern-still.webp` | 960×960 | 17.886 | Lanterna de Foco 3D estática / fallback `prefers-reduced-motion` (M1.3) | Hi3D OAuth `9527a0b41ccd410483373dd57a8e889e` (ref Higgsfield `4f92c638-1e07-42df-95b2-18bbe00b2e6b`) | 2026-12-06T05:10:02Z | hi3d v3.0 quality PBR + Blender 5.3 Cycles Metal | 45 pts Hi3D + 2 cr Higgsfield |
| `kairya/turntable.webm` | 480×600 | 135.366 | Turntable 3D da Kairya na recompensa de nível novo (`KairyaTurntable`, F3 / #208) | Hi3D OAuth `af1e528c57eb4048b35f8b436c7fad21` (ref `kairya/portrait.webp`) | 2026-12-07T00:38:02Z | hi3d v3.0 high_quality PBR + Blender 5.3.0 Eevee (72 quadros, VP9 crf=36) | 45 pts Hi3D |
| `kairya/turntable.webp` | 480×600 | 7.860 | Poster do turntable / fallback `prefers-reduced-motion` (`KairyaTurntable`, F3 / #208) | Hi3D OAuth `af1e528c57eb4048b35f8b436c7fad21` (quadro 0 de `turntable.webm`) | 2026-12-07T00:38:02Z | hi3d v3.0 high_quality PBR + Blender 5.3.0 Eevee + `magick -quality 82 -strip` | 0 adicional |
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

Total: 33 arquivos, 2.680.244 bytes. O maior é `scenes/drafts.webp` (203.650 bytes, q=78); todos os WebP cabem em `<= 204.800` bytes sem metadados (`EXIF`/`XMP`/`ICC`), os 6 emblemas 3D PBR cabem em `<= 40.960` bytes e `focus/lantern-loop.webm` em `75.024` bytes (`<= 184.320` bytes).

As expressões (`neutral`, `listening`, `thinking`, `celebrating`,
`concerned`) e a prova da semana são edições image-to-image que têm o
retrato aprovado como referência, direta ou por uma rodada anterior do mesmo
lote, para manter a identidade da personagem.

### Retoques locais

- `kairya/avatar.webp`: recorte de 768×960 px em +501+45 da fonte (rosto e
  alto dos ombros centrados), reduzido para 128×160.
- `empty/campaign-new.webp`: o contorno âmbar fica em volta da lanterna, no
  centro do quadro, e não na borda da imagem. Um recorte cortaria o próprio
  motivo, então não houve recorte. O retoque local dessaturou, escureceu e
  tingiu de azul os pixels alaranjados numa janela de 400×400 px em volta da
  lanterna, que passou a ler como apagada. Ressalvas: resta um halo âmbar
  fraco fora da linha; algumas faixas do papel perto da borda esquerda ficaram
  levemente azuladas no detalhe 1:1; o topo do poste ficou acinzentado.
- `trial/weekly-trial.webp`: a lanterna do alto à esquerda encostava no
  cabelo, e um recorte cortaria a cabeça ou a mão estendida. Ela foi removida
  por preenchimento local a partir do fundo azul, com máscara que preserva os
  fios de cabelo, grão leve e bordas suavizadas. Ressalva: os reflexos quentes
  no lado esquerdo do cabelo continuam, agora lidos como luz ambiente.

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

### `kairya/portrait.webp` e `kairya/avatar.webp`

```text
Painterly semi-realistic illustration, warm lantern rim light, deep slate-blue night palette with amber and jade accents, calm, original character. Waist-up portrait, 3:4. A woman around thirty-one, deep brown skin, dark brown wavy shoulder-length hair with a side fringe held by a jade hair clip, dark brown eyes. Short slate-blue kimono-style training jacket, closed with a crossed collar, over a dark navy high-neck inner layer, a small matte gold-thread embroidered lantern motif on the left chest, amber fabric sash tied at the waist, plain off-white cloth wraps on both wrists. Background: softly blurred library-dojo with paper lanterns and tall bookshelves at dusk.
Expression and pose: Facing forward, relaxed shoulders, hands joined in front of the sash. Direct, calm gaze, a gentle closed-lip half smile.
Avoid: long straight black hair, white tank top, suspenders, red eyes, leather gloves, weapons, text, logo, watermark.
Original design, not based on any existing character or franchise.
```

### `kairya/neutral.webp`

```text
Keep the small embroidered lantern on the left chest in the same place and shape as in the reference, but unlit: only thin matte gold outline stitches on the blue fabric, its inside filled with the same slate-blue fabric, no orange, no glow.
Change nothing else: same woman, face, expression, pose, hands, hair, jade hair clip, outfit, colors, lighting, background and framing.
Avoid: long straight black hair, white tank top, suspenders, red eyes, leather gloves, glowing embroidery, weapons, text, logo, watermark.
Original design, not based on any existing character or franchise.
```

### `kairya/listening.webp`

```text
Edit the reference image. Keep the same woman and scene: deep brown skin, same face, dark brown eyes, dark brown wavy shoulder-length hair with a side fringe held by the jade hair clip, short-sleeved slate-blue kimono-style training jacket closed with a crossed collar, dark navy high-neck inner layer, amber fabric sash tied at the waist, plain off-white cloth wraps on both forearms. Same painterly semi-realistic style, warm lantern rim light, softly blurred library-dojo with paper lanterns and tall bookshelves at dusk, waist-up portrait, 3:4. The small golden lantern on the left chest is flat matte thread embroidery with no glow.
Expression and pose: Head tilted slightly, body leaning a little forward, one hand resting on her chin. Eyes open, relaxed eyebrows.
Avoid: long straight black hair, white tank top, suspenders, red eyes, leather gloves, glowing embroidery, weapons, text, logo, watermark.
Original design, not based on any existing character or franchise.
```

### `kairya/thinking.webp`

```text
Keep the small embroidered lantern on the left chest in the same place and shape as in the reference, but unlit: only thin matte gold outline stitches on the blue fabric, its inside filled with the same slate-blue fabric, no orange, no glow.
Keep the same woman and scene: deep brown skin, same face, dark brown eyes, dark brown wavy shoulder-length hair with a side fringe held by the jade hair clip, short-sleeved slate-blue kimono-style jacket, crossed collar, dark navy high-neck inner layer, amber sash, off-white cloth wraps on both forearms, same painterly style, lighting, library-dojo background and waist-up 3:4 framing.
Expression and pose: Eyes looking up and to the side, chin slightly raised. Her left hand is raised and two fingers touch the green jade hair clip. Mouth closed, smooth forehead.
Avoid: long straight black hair, white tank top, suspenders, red eyes, leather gloves, glowing embroidery, weapons, text, logo, watermark.
Original design, not based on any existing character or franchise.
```

### `kairya/celebrating.webp`

```text
Edit the reference image. Keep the same woman and scene: deep brown skin, same face, dark brown eyes, dark brown wavy shoulder-length hair with a side fringe held by the jade hair clip, short-sleeved slate-blue kimono-style training jacket closed with a crossed collar, dark navy high-neck inner layer, amber fabric sash tied at the waist, plain off-white cloth wraps on both forearms. Same painterly semi-realistic style, warm lantern rim light, softly blurred library-dojo with paper lanterns and tall bookshelves at dusk, waist-up portrait, 3:4. The small golden lantern on the left chest is flat matte thread embroidery with no glow.
Expression and pose: Closed fist raised to shoulder height, not striking. Open smile, eyes crinkled with joy. Stronger amber light from the paper lanterns in the background.
Avoid: long straight black hair, white tank top, suspenders, red eyes, leather gloves, glowing embroidery, weapons, text, logo, watermark.
Original design, not based on any existing character or franchise.
```

### `kairya/concerned.webp`

```text
Keep the small embroidered lantern on the left chest exactly as in the reference: unlit, only thin matte gold outline stitches, its inside the same slate-blue fabric, no glow.
Keep everything else exactly as in the reference: same woman, deep brown skin, dark brown eyes, hair, jade hair clip, outfit, cloth wraps, pose, both arms, the open palm-up hand offering help, lighting, background and framing.
Change only the facial expression and head: head tilted slightly, eyebrows slightly raised in the center, mouth neutral and closed with no smile, attentive and gentle gaze toward the viewer. Warm, caring concern, without sadness or fear.
Avoid: long straight black hair, white tank top, suspenders, red eyes, leather gloves, glowing embroidery, weapons, text, logo, watermark.
Original design, not based on any existing character or franchise.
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

### `trial/weekly-trial.webp`

```text
Keep the small embroidered lantern on the left chest unlit: only thin matte gold outline stitches, its inside the same slate-blue fabric, no glow.
Keep the same woman: deep brown skin, same face, dark brown eyes, dark brown wavy shoulder-length hair with side fringe held by the jade hair clip, same short-sleeved slate-blue jacket, navy inner layer, amber sash, off-white forearm wraps.
Painterly semi-realistic illustration, warm lantern rim light, deep slate-blue night palette with amber and jade accents, calm. Waist-up, 3:4.
Scene and pose: one large lit paper lantern hangs behind her in the library-dojo, its warm amber light around her. Firm, grounded stance, shoulders back, one hand open toward the viewer, inviting. Confident, encouraging gaze, small determined smile.
Avoid: long straight black hair, white tank top, suspenders, red eyes, leather gloves, glowing embroidery, weapons, fighting stance, text, logo, watermark.
Original design, not based on any existing character or franchise.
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

### `kairya/turntable.webm` e `kairya/turntable.webp`

Referência 2D aprovada (`frontend/public/art/kairya/portrait.webp`) convertida em malha 3D PBR via `hi3d-studio` OAuth (`quote_generation` `quote_MucFsO7MXFaiLfQzs4u1qxVyYNtrHTjkX7X99QY3N9M` / `create_generation`, `v3.0`, `model_type: "high_quality"`, `generation_type: "model_with_texture"`, `pbr: true`, `license: "private"`, task `af1e528c57eb4048b35f8b436c7fad21`, 45 pontos da assinatura principal; GLB bruto `47.239.280` bytes mantido fora do git em `/tmp/kairya-3d/kairya.glb` conforme política de `assets-src/3d/`). Renderização local em Blender 5.3.0 headless via `scripts/kairya_turntable.py` (`BLENDER_EEVEE`, 72 quadros em órbita completa 360°, luz de três pontos, fundo `#142030`, altura-alvo `1,7 m`, decimação com teto de `80.000` faces, `480×600`, custo zero de nuvem) e codificação via `scripts/encode-turntable.sh` (`libvpx-vp9`, `crf=36`, `yuv420p`, `24 fps`, sem áudio → `135.366` bytes; quadro 0 em WebP `quality=82` com `magick -strip` → `7.860` bytes, sem metadados).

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
