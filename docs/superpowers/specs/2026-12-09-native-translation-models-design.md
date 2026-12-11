# Local Native translation: eight more llama.cpp models, and the Hunyuan 1.8B prompt fix

## Problem

Several translation-tuned models released in the autumn run on the llama.cpp we already pin (v1.1.0) but have no card:
Hy-MT3 1.8B / 7B (Tencent), PLaMo 3 Translate 0.8B / 2B / 8B (Preferred Networks), Index-Translate 2B / 9B
(bilibili IndexTeam) and LFM2-350M-ENJP-MT (Liquid AI). Their architectures (`hunyuan-dense`, `plamo3`, `qwen35`,
`lfm2`) are all in v1.1.0, and nothing between v1.1.0 and v1.1.1 touches them, so no native release is needed.

Checking how each model wants its prompt found a bug in two cards we already ship:

- **The 1.8B Hunyuan cards send a malformed prompt.** HY-MT1.5-1.8B, Hy-MT2-1.8B (and Hy-MT3-1.8B) embed the same chat
  template. llama.cpp's legacy formatter (`llm_chat_detect_template`, `src/llama-chat.cpp` at v1.1.0) tests for
  Hunyuan-VL (`<｜hy_Assistant｜>` + `<｜hy_begin▁of▁sentence｜>`) before Hunyuan-dense, so it picks VL and renders
  `<｜hy_begin▁of▁sentence｜>{text}<｜hy_User｜>` — no assistant turn. llama.cpp v0.5.0, which we adopted on 2026-09-25,
  already had this order, so the two cards have sent this prompt at least since then. The browser (WASM) path renders
  with transformers.js and is not affected. The 7B Hunyuan models use a different (MoE-style) template that renders
  correctly. With the broken prompt, Hy-MT2 1.8B puts a second line in 41 of 400 test translations and echoes
  `</transcript>` or the prompt's filler list in 28.
- **Hunyuan's fallback instruction names the language by code** ("Translate the following text into ja."), while the
  model card asks for the full name. Combined with the bug above, Hy-MT2-1.8B answers English→Japanese in Hindi,
  English→Chinese in Czech or Vietnamese. The fallback is used only when the speaker's prompt is empty, which the
  renderer never sends, so this is latent.

Each new model also documents its own instruction. Whether to send that or the app's prompt was measured, not assumed:
the own instruction wins slightly on clean text, and loses clearly on spoken text with fillers (Evidence).

## Goal

1. Eight new cards. Models that follow instructions get the app's prompt, as every card does today; models with a fixed
   input format (PLaMo, LFM2 EN↔JA) get that format. Every prompt is rendered so v1.1.0's formatter cannot get it wrong.
2. Fix the shipped 1.8B Hunyuan cards (HY-MT1.5, Hy-MT2) the same way.
3. A card lists only the languages its model supports where that is narrower than the picker; LFM2 is EN↔JA only.
4. Each licence that needs consent goes through the existing download gate.

## Evidence

Bench on LittleBlack (GB10, Vulkan; CPU = 8 threads), driving the app's own addon (`resources/native` 1.7.0) with the
app's prompt code, greedy decoding exactly as the app does. All Q4_K_M unless noted. Metric: COMET (wmt22-comet-da,
×100, higher is better) and chrF.

- **Clean text:** 50 WMT24++ segments (speech + social domains, Apache-2.0) aligned across languages, 8 directions
  (en→ja, ja→en, en→zh, zh→en, ja→zh, zh→ja, en→ko, en→de) = 400 translations per run. 50 per direction: differences
  under ~1 point are noise.
- **Spoken text:** 20 sentences written for this test in the style of live-speech transcripts, each with fillers in
  English (um, uh, you know), Japanese (えーと, あの, なんか) and Chinese (嗯, 呃, 那个), with clean reference
  translations; 4 directions (en→ja, ja→en, zh→en, en→zh) = 80 per run. Small and self-made: it shows a direction,
  not a fine ranking. "Fillers kept" counts translations that still contain a filler word.

### Every card as it would ship

"App" = the renderer's default prompt (what every card gets today); "fixed" = the model's own format, which has no
place for a prompt.

| Model | Prompt | Clean COMET | Clean en↔ja | Spoken COMET | Fillers kept | GPU ms/sentence | Download |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Hy-MT2 7B *(shipped)* | app | **83.5** | 85.1 | **93.2** | 3/80 | 770 | 4.62 GB |
| Index-Translate 9B | app | 83.4 | 84.5 | 92.4 | 17/80 | 768 | 5.78 GB |
| PLaMo 3 Translate 8B | fixed | 83.1 | 84.4 | 86.0 | 79/80 | 710 | 5.28 GB |
| Hy-MT3 7B | app | 82.7 | 84.5 | 91.4 | 15/80 | 830 | 5.15 GB |
| PLaMo 3 Translate 2B | fixed | 82.7 | 84.0 | 86.3 | 77/80 | 256 | 1.81 GB |
| TranslateGemma 4B *(shipped)* | fixed | 81.7 | 82.2 | 90.4 | 14/80 | 409 | 2.49 GB |
| Index-Translate 2B | app | 81.5 | 83.0 | 87.9 | 66/80 | 254 | 1.31 GB |
| PLaMo 3 Translate 0.8B | fixed | 81.4 | 83.6 | 85.8 | 75/80 | **84** | 0.57 GB |
| Hy-MT2 1.8B *(shipped)*, template fixed | app | 81.2 | 82.7 | 90.1 | 25/80 | 243 | 1.13 GB |
| Hy-MT3 1.8B, template fixed | app | 81.1 | 82.6 | 86.8 | 35/80 | 286 | 1.35 GB |
| LFM2-350M-ENJP-MT (Q8_0; en↔ja only) | fixed | — | 78.5 | 86.7 (en↔ja) | 19/40 | 70 | 0.38 GB |
| Qwen 3.5 2B *(shipped)* | app | 77.1 | 78.5 | 90.5 | 3/80 | 216 | 1.28 GB |
| EuroLLM 1.7B *(shipped)* | app | 75.0 | 77.5 | 77.8 | 40/80 | 216 | 1.05 GB |
| **Hy-MT2 1.8B *(shipped)*, as today** | app | **74.9** | 74.0 | — | — | 280 | 1.13 GB |
| Qwen 2.5 0.5B *(shipped, recommended)* | app | 66.1 | 68.6 | 79.9 | 12/80 | 99 | 0.68 GB |
| Qwen 3 0.6B *(shipped, recommended)* | app | 58.6 | 52.9 | 67.6 | 31/80 | 115 | 0.64 GB |

### App prompt or the model's own instruction

| Model | Clean: app → own | Spoken: app → own | Fillers kept: app → own |
| --- | ---: | ---: | ---: |
| Hy-MT2 7B | 83.5 → 84.0 | 93.2 → 90.2 | 3 → 59 |
| Hy-MT3 7B | 82.7 → 83.0 | 91.4 → 86.0 | 15 → 75 |
| Index-Translate 9B | 83.4 → 83.6 | 92.4 → 88.5 | 17 → 64 |
| Hy-MT2 1.8B, template fixed | 81.2 → 82.1 | 90.1 → 89.8 | 25 → 29 |
| Hy-MT3 1.8B, template fixed | 81.1 → 82.0 | 86.8 → 84.7 | 35 → 64 |
| Index-Translate 2B | 81.5 → 82.0 | 87.9 → 88.6 | 66 → 59 |

"Own" for Hunyuan is its documented instruction with the language's English name ("Translate the following text into
Japanese. Note that you should only output the translated result without any additional explanation:"); for Index, its
Chinese instruction with Chinese names. With the language *code* instead of the name, Hy-MT2 7B scores 79.5 clean.

### CPU only

8 threads of the GB10's Arm cores, ms per sentence, first 20 clean segments (first 10 for the 7–9B models):

| Model | en→ja | ja→en |
| --- | ---: | ---: |
| PLaMo 3 Translate 0.8B | 181 | 183 |
| LFM2-350M-ENJP-MT (Q8_0) | 296 | 157 |
| Qwen 2.5 0.5B *(shipped)* | 396 | 193 |
| PLaMo 3 Translate 2B | 529 | 547 |
| Index-Translate 2B | 566 | 573 |
| Hy-MT2 1.8B, template fixed | 735 | 489 |
| Hy-MT3 1.8B, template fixed | 784 | 554 |
| TranslateGemma 4B *(shipped)* | 969 | 952 |
| PLaMo 3 Translate 8B | 1,706 | 1,442 |
| Index-Translate 9B | 2,452 | 1,965 |
| Hy-MT3 7B | 3,553 | 1,783 |

### Reading the numbers

- The template fix moves Hy-MT2 1.8B from 74.9 to 81.2 on clean text; second lines go from 41 of 400 to none and
  echoes from 28 to 1.
- The models' own instructions win by 0.2–0.9 on clean text and lose by up to 5.4 on spoken text, because they
  translate every filler. The 7B models do follow the app prompt's "drop fillers" rule (3–17 of 80 kept). So
  instruction-following models keep the app's prompt.
- Hy-MT3 is not better than Hy-MT2 on either set; its gain is coverage: 102 languages against Hy-MT2's 38.
- PLaMo 3 is the best quality per second on clean text (0.8B: 81.4 at 84 ms, 573 MB), but it is built to translate
  faithfully and cannot be told to drop fillers: 75–79 of 80 kept, 85.8–86.3 on spoken text, below Hy-MT2 1.8B (90.1)
  and TranslateGemma (90.4). Even so, the 0.8B is far above the two cards recommended today (79.9 and 67.6) and twice
  as fast on CPU.
- LFM2-350M-ENJP-MT is the smallest and fastest. On en↔ja it is 5 points under PLaMo 0.8B on clean text, about level on
  spoken text (86.7 vs 85.9), and loops on hashtag-only lines under greedy decoding (3 of 100), as the shipped Qwen
  0.5B/0.6B and EuroLLM cards also do.
- Hy-MT2 1.8B with the fixed template is the best card under 2 GB on both sets (81.2 clean, 90.1 spoken) and stays
  under 0.75 s per sentence on CPU.

## Decisions

### Cards

| Card id | Name | Prompt family | arch | Default / alt quant (bytes) | Languages | Licence |
| --- | --- | --- | --- | --- | --- | --- |
| `hy-mt3-1.8b` | Hunyuan-MT3 1.8B | `hunyuan-1.8b` | hunyuan-dense | Q4_K_M 1,348,432,160 / Q8_0 1,908,528,448 | 99 codes; 73 of the picker's 74 (not bs) | Apache-2.0 |
| `hy-mt3-7b` | Hunyuan-MT3 7B | `hunyuan` | hunyuan-dense | Q4_K_M 5,145,531,232 / Q8_0 8,725,748,608 | same | Apache-2.0 |
| `index-translate-2b` | Index-Translate 2B | `qwen` (thinking off) | qwen35 | Q4_K_M 1,312,164,352 / Q8_0 2,076,674,560 | multi (150) | Apache-2.0 |
| `index-translate-9b` | Index-Translate 9B | `qwen` (thinking off) | qwen35 | Q4_K_M 5,780,090,304 / Q8_0 9,786,060,224 | multi | Apache-2.0 |
| `lfm2-350m-enjp` | LFM2 350M EN↔JA | `lfm2-enjp` | lfm2 | Q8_0 379,215,648 / Q4_K_M 229,310,240 | en, ja | LFM Open License v1.0 |
| `plamo3-translate-0.8b` | PLaMo 3 Translate 0.8B | `plamo` | plamo3 | Q4_K_M 573,126,848 (only) | 52 codes; 47 of the picker's 74 (below) | PLaMo Community License |
| `plamo3-translate-2b` | PLaMo 3 Translate 2B | `plamo` | plamo3 | Q4_K_M 1,807,203,040 (only) | same | same |
| `plamo3-translate-8b` | PLaMo 3 Translate 8B | `plamo` | plamo3 | Q4_K_M 5,280,445,728 (only) | same | same |

The PLaMo rows ship (Decisions below). Sources are the vendors' own GGUF repos
(`tencent/Hy-MT3-{1.8B,7B}-GGUF`, `IndexTeam/Index-Translate-{2B,9B}-GGUF` — file names use dots,
`LiquidAI/LFM2-350M-ENJP-MT-GGUF`, `pfnet/plamo-3-translate-{0.8b,2b,8b}-GGUF`), none gated. PLaMo publishes no Q8_0
(Q2_K/Q3_K_M/Q4_0/Q4_K_M; 8B has no Q4_0) and calls Q4_K_M "Default… start here", so its cards have one variant:
`llmTranslateRow` takes the alternative quant as optional. Index's `mmproj` files are for image input and are not
downloaded. LFM2 defaults to Q8_0 as the other sub-1B cards do (Q4/Q8 within noise here).

### Prompt families (`electron/engine/translate/strategies.ts`)

- **`hunyuan`** (7B cards, existing) — unchanged: one user turn, the speaker's prompt followed by the text (in
  `<transcript>` tags when the default prompt is in effect). Only the fallback instruction changes: the language's
  English name instead of its code, and the model card's wording (`…additional explanation:\n\n`).
- **`hunyuan-1.8b`** (new: HY-MT1.5-1.8B, Hy-MT2-1.8B, Hy-MT3-1.8B) — the same user content as `hunyuan`, rendered into
  the GGUF's template and sent through `complete()` (as TranslateGemma is):
  `<｜hy_begin▁of▁sentence｜><｜hy_User｜>{content}<｜hy_Assistant｜>` (the GGUFs set `add_bos_token=false`, so the begin
  token is written out). Generation stops on the GGUF's EOS `<｜hy_place▁holder▁no▁2｜>`.
- **Index-Translate** — no new family: its template is Qwen 3.5's, so it takes the `qwen` family with `disableThinking`
  (the empty `<think>` prefill), exactly as the Qwen 3.5 cards do. The 9B thinks by default without it.
- **`plamo`** (new) — PFML3 through `complete()`:
  `<|plamo:tag|>dataset<|plamo:msg|>translation<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>{src}<|plamo:msg|>{text}<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>{tgt}<|plamo:msg|>`.
  llama.cpp adds `<|plamo:bos|>`; generation stops on `<|plamo:tag|>` (the GGUF's EOT). Codes map `zh`→`zh-hans`,
  `fil`→`tl`; `<|plamo:` in the text is defused so a transcript cannot inject a control token. With no source
  language the input header has no `lang` key.
- **`lfm2-enjp`** (new) — the two system prompts the model requires ("Translate to Japanese." / "Translate to
  English."), the text as the user turn. llama.cpp knows its template (no fallback in any run).

A prompt the speaker wrote is honoured by `qwen`, `hunyuan` and `hunyuan-1.8b`, and ignored by `gemma`, `plamo` and
`lfm2-enjp`, whose formats have no place for one. The renderer already hides the custom-prompt box for TranslateGemma
(`TEMPLATE_OWNS_PROMPT` in `nativeCatalog.ts`, pinned by id); the LFM2 and PLaMo ids join it, and a test checks that set
against each strategy's `honoursCustomPrompt`.

### Languages

The Local Native picker offers 74 languages (`getLocalInferenceLanguages()`: the ASR ∩ TTS sets of the manifest).
`llmTranslateRow` takes a `languages` option (default `['multi']`): the model's own list, written in the app's codes
(`fil` not `tl`, `no` not `nb`, `zh` for both Chinese scripts, `kk`/`mn` for both of their scripts), so the card's
"N languages" tooltip shows the model's real coverage and a future picker language matches without a catalog edit.

- Hy-MT3 (99 codes, its README's 102 with Traditional Chinese and the second Kazakh/Mongolian script folded in): every
  picker language but Bosnian (bs).
- PLaMo 3 (52 codes): ar az be bg bn ca ceb de en es et eu fa fil fr gu he hi hr hu hy id it ja jv ka kk km ko lt lv
  ml mr ms my ne nl pa pl ru si sk sl sr sw ta te th ur uz vi zh. Of the picker's 74 it lacks 27: af am bs cs cy da el
  fi gl is kn lb lo mk mn mt no ps pt ro so sq su sv tr uk yue.
- LFM2: en, ja. Index-Translate: `['multi']` (150 languages).

`nativeTranslationCards` today matches a non-`multi` card only as an ordered pair (`languages[0] === src &&
languages[1] === tgt`, left over from the removed Opus-MT cards; no current card has a list). It becomes: a card is
offered when both `src` and `tgt` are in its list (`supportsLanguage`, which already treats `multi` as any). That serves
LFM2 in both directions and the Hy-MT3/PLaMo lists. The shipped cards keep `['multi']`.

The Hunyuan fallback instruction names languages from `GEMMA_LANG_NAME` (54 codes). 24 picker codes have no entry there
(`fil` among them), so TranslateGemma is sent a raw code for those — a pre-existing gap, left for a follow-up because
that map is pinned to the retired Python engine's golden file.

### Licences

- Hy-MT3, Index-Translate: Apache-2.0, no consent gate (as the existing Hunyuan/Qwen cards).
- LFM2: `LFM_LICENSE` as the LFM2.5-Audio TTS cards (consent gate; commercial use below US$10M revenue).
- PLaMo: a `license()` with the PLaMo Community License (consent gate quoting its commercial-use terms, Art. 1(10) and
  Art. 3(3), verbatim; URL to `LICENSE/en` at the pinned revision — the licence ships as `LICENSE/en` and `LICENSE/ja`),
  attribution and a card `credit` of "Built with PLaMo". The owner registers Kizuna's commercial use with PFN. Commercial use (which includes "providing the USER's products") requires prior registration with PFN
  and annual revenue ≤ ¥1B; providing the model to others requires a copy of the licence for the recipient, "Built with
  PLaMo" shown in the UI/product docs, and "PLaMo" in derived model names. Its end-user exception does not apply to a
  product whose source code is public (Art. 4(2)(iv)), which Sokuji's is.

### Order and recommendation

Cards stay grouped by family, newest generation first: Qwen (1–5), TranslateGemma 6, EuroLLM 7, Hunyuan-MT3 1.8B/7B
(8–9), Hunyuan-MT2 (10–11), Hunyuan-MT1.5 (12–13), Index-Translate (14–15), LFM2 16, PLaMo 17–19. The four existing
Hunyuan cards move down two places. `recommended` moves from Qwen 2.5 0.5B / Qwen 3 0.6B (the weakest cards on the
bench) to Hunyuan-MT2 1.8B and PLaMo 3 Translate 0.8B.

## Non-goals

- A llama.cpp bump or native release; sampling parameters (the app decodes greedily; the model cards suggest sampling).
- Removing fillers before translation for the fixed-format models (PLaMo, LFM2, TranslateGemma) — a renderer feature
  of its own.
- PLaMo/Hy-MT3 extras: glossary, context, previous-turn history, Japanese politeness (`form`), Easy Japanese.
- Language lists for the shipped cards; an output-length cap against greedy loops; the missing `GEMMA_LANG_NAME`
  entries (all follow-ups).
- Op recordings (`translate-<arch>.ops`): optional for translation; none added.

## Components / files

- `electron/engine/catalog/translate.ts` — new rows + `GGUF_SOURCES` entries; `llmTranslateRow` gains `languages`,
  `license` and an optional alt quant; the two shipped 1.8B Hunyuan rows move to family `hunyuan-1.8b`.
- `electron/engine/translate/strategies.ts` — `hunyuan-1.8b`, `plamo`, `lfm2-enjp`; the Hunyuan fallback instruction;
  `honoursCustomPrompt` on every strategy.
- `electron/engine/catalog/ttsOverrides.ts` — export `LFM_LICENSE` for reuse.
- `src/lib/local-inference/native/nativeCatalog.ts` — listed-language matching; `TEMPLATE_OWNS_PROMPT` gains the LFM2
  (and PLaMo) ids.
- Tests: `strategies.test.ts` (exact rendered prompts per family), `backend.test.ts`, `catalog.test.ts` (rows,
  sources, sizes, families, languages, licences, the custom-prompt cross-check), `nativeCatalog.test.ts` (a listed card
  offered both ways, not off-list).
- The existing opt-in real-model test (`engine.test.ts`, `SOKUJI_RUN_TRANSLATE_MODEL`) runs every cached translation
  card through the app's default path (en→ja, ja→en) and checks the output is one line, in the target script, with no
  echoed tags. Run it on every llama.cpp bump. (A test that only renders each chat card's template would be cheaper,
  but the addon has no render-only call; adding one means a native release.)

## Risks

- llama.cpp may fix the Hunyuan detection order upstream; the `complete()` path keeps working regardless.
- Self-rendered prompts duplicate the vendors' templates; the strategy tests pin the exact strings, and the real-model
  test checks them against the models.
- Vendors re-upload GGUFs (PLaMo 2026-11-08, Hy-MT3 renamed a file 2026-11-20); sizes are as of 2026-12-09.
- The spoken-text set is small and self-made; it settles the prompt choice (the gaps are large and one-sided for the
  7B models) but not close rankings.

## Decisions (the owner, 2026-12-09)

1. **PLaMo 3 Translate ships** under its licence. The owner registers Kizuna's commercial use with PFN. "Built with PLaMo"
   shows on its cards (the licence's new `credit` field) and in the download dialog (attribution); the dialog quotes the
   commercial-use terms. The website line is outside this repository. Its case is the 0.8B as a small, fast card; on
   spoken input it keeps fillers.
2. **Recommended**: Hy-MT2 1.8B (with the template fix) and PLaMo 3 Translate 0.8B, replacing Qwen 2.5 0.5B /
   Qwen 3 0.6B.

## Addendum (2026-12-11): MiLMMT-46 1B and 4B

MiLMMT-46 (Xiaomi): Gemma 3 1B / 4B trained for translation in 46 languages, GGUFs from `mradermacher`, Gemma terms
as TranslateGemma. It takes its model card's plain-text prompt ("Translate this from Japanese to English: …", its own
language names), so it has a strategy of its own (`milmmt`) and no custom prompt, like PLaMo. Its 12B is left out for
size.

Same bench, same sets, on the app's addon (`resources/native` 1.8.0); the Hunyuan-MT3 and PLaMo rows were re-run with it
and their COMET scores match the table above (filler counts within 2, times within 10%).

| Model | Prompt | Clean COMET | Spoken COMET | Fillers kept | GPU ms/sentence | Download |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| MiLMMT-46 4B | fixed | **83.4** | 90.9 | 29/80 | 407 | 2.49 GB |
| PLaMo 3 Translate 8B | fixed | 83.1 | 86.0 | 77/80 | 740 | 5.28 GB |
| Hy-MT3 7B | app | 82.7 | **91.4** | 14/80 | 852 | 5.15 GB |
| PLaMo 3 Translate 2B | fixed | 82.7 | 86.3 | 76/80 | 265 | 1.81 GB |
| MiLMMT-46 1B | fixed | 81.8 | 89.5 | 29/80 | 146 | 0.81 GB |
| PLaMo 3 Translate 0.8B | fixed | 81.4 | 85.8 | 74/80 | **86** | 0.57 GB |
| Hy-MT3 1.8B, template fixed | app | 81.1 | 86.8 | 35/80 | 292 | 1.35 GB |

- The 4B is the best card on clean text, above both 7–8B models, at about half their time per sentence.
- The 1B is level with Hy-MT2 1.8B on both sets (81.8 vs 81.2 clean, 89.5 vs 90.1 spoken) at 0.81 GB and about 60%
  of its GPU time. Like PLaMo it cannot be told to drop fillers, but it mostly keeps one leading filler rather than
  every one (29 of 80 against PLaMo's 74–77).

Decision (the owner, 2026-12-11): ship both; MiLMMT-46 1B joins the recommended cards (Hy-MT2 1.8B and PLaMo 3
Translate 0.8B stay). Cards sort after PLaMo (20–21).
