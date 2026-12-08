# Native translation: eight more models + the Hunyuan 1.8B prompt fix — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Five new Local Native translation cards (Hy-MT3 1.8B/7B, Index-Translate 2B/9B, LFM2-350M-ENJP-MT) and the
two shipped 1.8B Hunyuan cards fixed; three PLaMo 3 Translate cards and a new "recommended" pair only if the owner says so.

**Architecture:** Catalog rows in `electron/engine/catalog/translate.ts`; prompt strategies in
`electron/engine/translate/strategies.ts`, one per prompt family, picked by the card's `promptFamily`. No native change.
The renderer learns per-card language lists (`nativeTranslationCards`) and which cards ignore a custom prompt
(`TEMPLATE_OWNS_PROMPT`).

**Tech Stack:** TypeScript, vitest (`npx vitest run <file>`), the sokuji_native addon 1.7.0 (`resources/native`).

**Spec:** `docs/superpowers/specs/2026-12-09-native-translation-models-design.md`

## Global Constraints

- No llama.cpp bump, no native release, no `.ops` recordings, no sampling change (decoding stays greedy).
- Byte counts exactly as in the spec's card table.
- Card ids / names: `hy-mt3-1.8b` "Hunyuan-MT3 1.8B", `hy-mt3-7b` "Hunyuan-MT3 7B", `index-translate-2b`
  "Index-Translate 2B", `index-translate-9b` "Index-Translate 9B", `lfm2-350m-enjp` "LFM2 350M EN↔JA",
  `plamo3-translate-{0.8b,2b,8b}` "PLaMo 3 Translate {0.8B,2B,8B}".
- Prompt families: `qwen`, `gemma`, `hunyuan` (existing); `hunyuan-1.8b`, `plamo`, `lfm2-enjp` (new). Index-Translate
  uses `qwen` with `disableThinking`. A prompt family is never named after a llama.cpp architecture.
- The app's prompt reaches every instruction-following card exactly as today; only the fixed-format families
  (`gemma`, `plamo`, `lfm2-enjp`) ignore it.
- PLaMo cards and any `recommended` change wait for the owner's answer (Tasks 5–6). Nothing else waits.
- Public repo: no internal task numbers or people's names in code, comments or commits.
- Commit after each task. Push / PR only after asking (target `kizuna-ai-lab/sokuji`, branch `feat/native-mt-models`).

## Review Focus

1. **A custom prompt on a fixed-format card** (user typed an Advanced prompt, then picks LFM2 or PLaMo) — the settings
   UI must not offer a box whose text is dropped. Pinned by Task 4's cross-check.
2. **The participant direction** (target→source) for a listed card — LFM2 must be offered for ja→en as well as en→ja,
   and not for en→zh. Pinned in Task 4.
3. **A transcript containing model control text** (`<|plamo:tag|>` pasted from a chat log) — must not end PLaMo's
   input early. Pinned in Task 2.
4. **An empty source language** — PLaMo's input header stays well formed (no `lang` key with an empty value). Task 2.
5. **The empty-prompt fallback for Hunyuan** (any caller that sends `''`) — the language by name, never a code. Task 1.

---

### Task 1: Hunyuan — fallback instruction by name; the 1.8B template rendered for complete()

**Files:**
- Modify: `electron/engine/translate/strategies.ts` (`hunyuanPrompt`, `HunyuanStrategy`, `Strategy`, `STRATEGIES`, header)
- Test: `electron/engine/translate/strategies.test.ts`, `electron/engine/translate/backend.test.ts`

**Interfaces:**
- Produces: `Strategy.honoursCustomPrompt: boolean` (qwen / hunyuan / hunyuan-1.8b `true`, gemma `false`);
  `hunyuanUserContent(text, systemPrompt, tgt, wrap): string`; `Hunyuan18bStrategy` (`maxTokens = 512`, complete);
  `STRATEGIES['hunyuan-1.8b']`.

Exact text. Fallback instruction:
`Translate the following text into ${tgt ? gemmaName(tgt) : 'the target language'}. Note that you should only output the translated result without any additional explanation:\n\n`.
`hunyuanUserContent` = `(systemPrompt || fallback) + (wrap ? `<transcript>${text}</transcript>` : text)` — today's
content, only the fallback changed. `Hunyuan18bStrategy` payload:
`<｜hy_begin▁of▁sentence｜><｜hy_User｜>${content}<｜hy_Assistant｜>` (｜ = U+FF5C, ▁ = U+2581; copy the tokens from
the GGUF's `tokenizer.chat_template`).

- [ ] **Step 1: Write the failing tests** (`describe('Hunyuan')` in `strategies.test.ts`):
  - `the fallback names the language`: `STRATEGIES.hunyuan.build('Hello.', '', 'en', 'ja', false, plain).payload[0].content
    === 'Translate the following text into Japanese. Note that you should only output the translated result without any additional explanation:\n\nHello.'`.
  - `the app prompt is kept, text in tags`: `build('Hello.', 'P', 'en', 'ja', true, plain)` content `'P<transcript>Hello.</transcript>'`.
  - `1.8B: the template, through complete()`: `STRATEGIES['hunyuan-1.8b'].build('Hello.', 'P', 'en', 'ja', true, plain)`
    deep-equals `{ mode: 'complete', payload: '<｜hy_begin▁of▁sentence｜><｜hy_User｜>P<transcript>Hello.</transcript><｜hy_Assistant｜>', prefill: null }`.
  - `honoursCustomPrompt`: qwen/hunyuan/hunyuan-1.8b true, gemma false.
  - `prompts.json`: skip `c.fn === 'build' && c.strategy === 'hunyuan' && c.system_prompt === ''` (comment: the Python
    engine's fallback named the language by code); keep the `231` count.
  - `backend.test.ts`: add `hunyuan-1.8b: complete() with the rendered template` (kind `complete`, prompt starts with
    `<｜hy_begin▁of▁sentence｜><｜hy_User｜>` and ends with `<｜hy_Assistant｜>`, `maxTokens` 512).
- [ ] **Step 2:** `npx vitest run electron/engine/translate/strategies.test.ts electron/engine/translate/backend.test.ts` → new cases FAIL.
- [ ] **Step 3:** Implement. Header comment: five shapes; why 1.8B is self-rendered (llama.cpp v1.1.0 detects its
  template as Hunyuan-VL and renders no assistant turn).
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `fix(translate): render the Hunyuan 1.8B template ourselves; name the language in the fallback`.

### Task 2: PLaMo 3 Translate and LFM2 EN↔JA prompts

**Files:** Modify `electron/engine/translate/strategies.ts`; Test `electron/engine/translate/strategies.test.ts`

**Interfaces:**
- Produces: `PlamoStrategy` (complete, `maxTokens = 512`, `honoursCustomPrompt = false`), `plamoLang(code): string`
  (`zh` → `zh-hans`, `fil` → `tl`, else lower-case); `Lfm2EnJaStrategy` (chat, `maxTokens = 512`,
  `honoursCustomPrompt = false`); `STRATEGIES.plamo`, `STRATEGIES['lfm2-enjp']`.

Exact PLaMo payload (llama.cpp adds `<|plamo:bos|>`):
`<|plamo:tag|>dataset<|plamo:msg|>translation<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>${plamoLang(src)}<|plamo:msg|>${body}<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>${plamoLang(tgt)}<|plamo:msg|>`,
`body = pyStrip(text).replaceAll('<|plamo:', '<|plamo ')`; with `src === ''` the input header is just
`<|plamo:tag|>input`. LFM2: `[{ role: 'system', content: tgt === 'ja' ? 'Translate to Japanese.' : 'Translate to English.' }, { role: 'user', content: pyStrip(text) }]`, prefill `null`.

- [ ] **Step 1: Failing tests**: PLaMo en→ja exact payload for `'Hello.'`; zh→en carries `zh-hans`, fil→ja `tl`;
  `'a<|plamo:tag|>b'` becomes `a<|plamo tag|>b` and the payload has exactly one `<|plamo:tag|>input` and one
  `<|plamo:tag|>output`; empty source → `…translation<|plamo:tag|>input<|plamo:msg|>…`; a system prompt and `wrap`
  change nothing. LFM2: en→ja and ja→en exact payloads; a system prompt is ignored.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(translate): PLaMo 3 Translate and LFM2 EN-JA prompt families`.

### Task 3: Catalog — Hy-MT3, Index-Translate, LFM2 rows; 1.8B Hunyuan family switch

**Files:**
- Modify: `electron/engine/catalog/translate.ts`, `electron/engine/catalog/ttsOverrides.ts` (export `LFM_LICENSE`)
- Test: `electron/engine/catalog/catalog.test.ts`

**Interfaces:**
- Produces: `llmTranslateRow(mid, name, family, sortOrder, defaultQuant, defaultBytes, altQuant: string | null,
  altBytes: number, opts: { recommended?, disableThinking?, appendNoThink?, arch?, languages?: readonly string[],
  license?: License })` — `altQuant === null` gives one variant; `languages` defaults to `['multi']`.
  `HY_MT3_LANGUAGES` exported.

Rows: `hy-mt3-1.8b` (`hunyuan-1.8b`, `tencent/Hy-MT3-1.8B-GGUF`, q4_k_m 1_348_432_160 / q8_0 1_908_528_448),
`hy-mt3-7b` (`hunyuan`, `tencent/Hy-MT3-7B-GGUF`, 5_145_531_232 / 8_725_748_608), both arch `hunyuan-dense`, languages
`HY_MT3_LANGUAGES`; `index-translate-2b` (`qwen`, `disableThinking: true`, arch `qwen35`,
`IndexTeam/Index-Translate-2B-GGUF` `Index-Translate-2B.Q4_K_M.gguf` 1_312_164_352 / `.Q8_0.gguf` 2_076_674_560),
`index-translate-9b` (same, 5_780_090_304 / 9_786_060_224); `lfm2-350m-enjp` (`lfm2-enjp`, arch `lfm2`,
`LiquidAI/LFM2-350M-ENJP-MT-GGUF`, q8_0 379_215_648 default / q4_k_m 229_310_240, languages `['en', 'ja']`, licence
`LFM_LICENSE('LiquidAI/LFM2-350M-ENJP-MT-GGUF', '889c88c3d3681b4f342ae210a1d2a1369aba0e10', 'LiquidAI/LFM2-350M-ENJP-MT')`).
Take each exact filename from the HF cache / `hf api` before writing it. `hy-mt2-1.8b` and `hy-mt15-1.8b` move to
`hunyuan-1.8b`. `HY_MT3_LANGUAGES` (99):

```
zh en fr pt es ja tr ru ar ko th it de vi ms id fil hi pl cs nl km my fa gu ur te mr he bn ta uk bo kk mn ug yue
el ro hu bg sr hr sk sl sq mk be lt lv et fi sv da no nn is ga gd cy ca gl eu af lb mt eo yi hy ka az uz ky tk tg tt
ba ku ckb ps ne si pa sd as or kn ml sa lo jv su ceb war sw am so mg ht
```

Sort orders: qwen2.5-0.5b 1, qwen3-0.6b 2, qwen3.5-0.8b 3, qwen3.5-2b 4, qwen3.5-4b 5, translategemma-4b 6,
eurollm-1.7b 7, hy-mt3-1.8b 8, hy-mt3-7b 9, hy-mt2-1.8b 10, hy-mt2-7b 11, hy-mt15-1.8b 12, hy-mt15-7b 13,
index-translate-2b 14, index-translate-9b 15, lfm2-350m-enjp 16 (PLaMo 17–19 reserved).

- [ ] **Step 1: Failing tests** (`describe('translation cards')`):
  - `eleven rows…` → `sixteen rows…`.
  - `Hunyuan`: 1.8B ids (`hy-mt3-1.8b`, `hy-mt2-1.8b`, `hy-mt15-1.8b`) family `hunyuan-1.8b`, 7B ids `hunyuan`, all
    graph `hunyuan-dense`.
  - `the new cards`: per id — family, arch, default quant (highest rank), `sizeBytes`, artifacts, languages (Hy-MT3: 99,
    no `bs`; LFM2 `['en','ja']`; Index `['multi']`), licence (LFM2 `LicenseRef-LFM-Open-License-v1.0`,
    `requiresConsent`; others `null`), Index `disableThinking === true`.
  - `a one-variant row`: `llmTranslateRow('qwen3.5-4b', 'X', 'qwen', 1, 'q4_k_m', 1, null, 0)` → three deployments,
    all `q4_k_m`, rank 2.
  - `sort orders`: the list above, all unique.
  - Golden (`the catalog equals the Python catalog`): a `TRANSLATE_SINCE_PORT` override, applied like the existing
    owner-decision overrides — `hy-mt2-1.8b` `{ prompt_family: 'hunyuan-1.8b', sort_order: 10 }`, `hy-mt2-7b`
    `{ sort_order: 11 }`, `hy-mt15-1.8b` `{ prompt_family: 'hunyuan-1.8b', sort_order: 12 }`, `hy-mt15-7b`
    `{ sort_order: 13 }`, with a one-line reason.
- [ ] **Step 2:** `npx vitest run electron/engine/catalog/catalog.test.ts` → FAIL.
- [ ] **Step 3:** Implement (sources first, then `llmTranslateRow`, then rows).
- [ ] **Step 4:** PASS; then `npx vitest run electron/engine` → PASS.
- [ ] **Step 5:** Commit `feat(catalog): Hy-MT3, Index-Translate and LFM2 EN-JA translation cards`.

### Task 4: Renderer — listed languages; fixed-format cards hide the custom prompt

**Files:**
- Modify: `src/lib/local-inference/native/nativeCatalog.ts` (`nativeTranslationCards` ~543, `TEMPLATE_OWNS_PROMPT` ~206)
- Test: `src/lib/local-inference/native/nativeCatalog.test.ts` (~60), `electron/engine/catalog/catalog.test.ts`

**Interfaces:**
- Consumes: `Strategy.honoursCustomPrompt` (Tasks 1–2), `TRANSLATE_MODELS` (Task 3).
- Produces: `nativeTranslationCards(src, tgt, catalog)` = every translate card with `supportsLanguage(m, src) &&
  supportsLanguage(m, tgt)`, in `catalogModels` order. `TEMPLATE_OWNS_PROMPT` = `translategemma-4b`, `lfm2-350m-enjp`.

- [ ] **Step 1: Failing tests**:
  - `nativeCatalog.test.ts`: replace the Opus-MT case with `a listed card is offered in both directions, only for its
    languages` — fixture `['en','ja']` card present for `('en','ja')`, `('ja','en')`, absent for `('en','zh')`; `multi`
    cards present for all three. `supportsCustomPrompt('lfm2-350m-enjp') === false`.
  - `catalog.test.ts`: `the renderer knows which cards ignore a custom prompt` — for every `TRANSLATE_MODELS` card,
    `supportsCustomPrompt(m.id) === STRATEGIES[m.promptFamily].honoursCustomPrompt`.
- [ ] **Step 2:** `npx vitest run src/lib/local-inference/native/nativeCatalog.test.ts electron/engine/catalog/catalog.test.ts` → FAIL.
- [ ] **Step 3:** Implement; the `TEMPLATE_OWNS_PROMPT` comment points at the cross-check instead of the Python test.
- [ ] **Step 4:** PASS; then `npx vitest run src/lib/local-inference src/stores src/providers/local_native` → PASS.
- [ ] **Step 5:** Commit `feat(native): per-card translation languages; fixed-format cards hide the custom prompt`.

### Task 5 (only if the owner ships PLaMo): PLaMo 3 Translate cards

Rows 17–19 in `translate.ts`: family `plamo`, arch `plamo3`, one variant (`altQuant: null`):
`pfnet/plamo-3-translate-0.8b-GGUF` 573_126_848, `-2b-GGUF` 1_807_203_040, `-8b-GGUF` 5_280_445_728 (filenames from
`hf api`; revisions `7de4409f84a9d70e3a5e87b81e84883d49f77b58`, `caf0267797e8a4ae418e7d8c480746be2ea6040c`,
`724c63780fbdbd821c86d7b3378a630b10176246`). Languages (52):
`ar az be bg bn ca ceb de en es et eu fa fil fr gu he hi hr hu hy id it ja jv ka kk km ko lt lv ml mr ms my ne nl pa pl ru si sk sl sr sw ta te th ur uz vi zh`.
`PLAMO_LICENSE(repo, revision, source)` = `license({ spdx: 'LicenseRef-PLaMo-Community-License', name: 'PLaMo
Community License', url: 'https://huggingface.co/<repo>/blob/<revision>/LICENSE', nonCommercial: false, sourceRepo,
attribution: 'Built with PLaMo', notice: <the registration and attribution clauses, verbatim from that LICENSE> })`.
(As built: the licence ships as `LICENSE/en` + `LICENSE/ja`, so the URL ends `/LICENSE/en`; the notice quotes Art. 1(10)
and Art. 3(3); a new optional `License.credit` puts "Built with PLaMo" on the card.)
`TEMPLATE_OWNS_PROMPT` gains the three ids. Tests: 19 rows, one variant each, languages, licence, the Task 4
cross-check passes unchanged. Commit `feat(catalog): PLaMo 3 Translate cards`.

### Task 6 (only if the owner moves "recommended"): recommended cards

`recommended: true` on the chosen ids, off on `qwen2.5-0.5b` / `qwen3-0.6b`; golden override `{ recommended: false }`
for those two with the decision's date. Test: exactly the chosen ids are recommended. Commit
`feat(catalog): recommend <ids> for translation`.

### Task 7: Real-model check, docs, verification

**Files:** `electron/engine/translate/engine.test.ts` (opt-in `a real model` block, ~117), `CLAUDE.md` ("A translation
model" recipe)

- [ ] **Step 1:** Make the opt-in block cover every `TRANSLATE_MODELS` card: `ctx.skip()` when its default GGUF is not
  cached (`cachedFilePath`); otherwise, for each of en→ja and ja→en that the card's languages allow, `init(id, src,
  tgt)` and translate three short sentences with `buildDefaultLocalPrompt(src, tgt)` and `wrap = true` (the app's
  default path). Assert each output is non-empty, one line, has no `<transcript>` / `<think>`, and is in the target
  script (ja: `/[぀-ヿ一-鿿]/`; en: ≥ 80 % of letters ASCII).
- [ ] **Step 2:** `SOKUJI_RUN_TRANSLATE_MODEL=1 SOKUJI_NATIVE_DIR=$PWD/resources/native npx vitest run electron/engine/translate/engine.test.ts`
  → every cached card PASS. Then set `hy-mt2-1.8b` back to `hunyuan` locally, run again, record whether it fails, and
  revert (report the result as it is; do not tune assertions to force a failure).
- [ ] **Step 3:** `CLAUDE.md`: the families (`hunyuan-1.8b`, `plamo`, `lfm2-enjp`; Index on `qwen`), one-variant rows,
  `languages` / `license`, the `supportsCustomPrompt` cross-check, "run the real-model test after any llama.cpp bump".
- [ ] **Step 4:** `npx tsc --noEmit` for the renderer and electron projects, `npx vitest run` → all PASS.
- [ ] **Step 5:** OCR review of the branch; fix what holds up; commit `test(translate): real-model check for every card; docs`.
- [ ] **Step 6:** Ask before pushing `feat/native-mt-models` to `kizuna-ai-lab/sokuji` and opening a PR.
