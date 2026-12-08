# Cohere Transcribe 2 on Local Native Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Local Native runs Cohere Transcribe 2 and its Nano size: transcribe.cpp 0.6.0 in native 1.7.0, two recognition
cards, and the `@handy-computer/models` 0.5.0 catalog that grades and badges them.

**Architecture:** The native library re-pins transcribe.cpp and carries one more anchored source patch; nothing in
`sk_asr` changes (the new `transcript_style` run parameter stays zero-initialised = DEFAULT = verbatim). The app side is
data: two `tcRow` rows in the ASR catalog, and a dependency bump whose catalog the recognition list already reads by
Hugging Face repo.

**Tech Stack:** CMake/C++ (native), TypeScript + vitest (engine catalog, renderer), npm.

**Spec:** `docs/superpowers/specs/2026-12-08-cohere-transcribe-2-design.md`

## Global Constraints

- transcribe.cpp pin `fcdf11ce393741db1bf7a84c9d3b6d74c6684866` (v0.6.0), fetched without `GIT_SHALLOW`; `SOKUJI_TRANSCRIBE_VERSION "0.6.0"`.
- Native version 1.7.0, ABI unchanged at 3. ggml stays 1.1.1, llama.cpp 1.1.0, audio.cpp 0.9.6.
- `@handy-computer/models` pinned exactly to `0.5.0` (no caret), as `0.2.3` is today.
- Cards: ids `cohere-transcribe-2.0` and `cohere-transcribe-2.0-nano`; arch `cohere_v2`; default `Q4_K_M`; ladder
  F16, Q8_0, Q6_K, Q5_K_M, Q4_K_M; default tiers; languages `en de fr it es pt el nl pl ar vi zh ja ko` (today's
  Cohere order); no license field (Apache-2.0, like today's Cohere card).
- Exact Hub sizes (bytes), 2.0: F16 4_343_263_616, Q8_0 2_352_361_856, Q6_K 1_838_045_568, Q5_K_M 1_660_023_168,
  Q4_K_M 1_404_711_296. Nano: F16 941_902_880, Q8_0 527_797_280, Q6_K 420_820_000, Q5_K_M 385_788_960, Q4_K_M 334_728_224.
- `recommended`: 2.0 true (sort order 5); Nano false (15); today's `cohere-transcribe-03-2026` becomes false (stays 10).
- Transcript style: not exposed (verbatim). CLEAN is #sokuji:#275, out of scope.
- No push, tag or PR without the owner's OK for that act. Never commit `e2e/specs/zz-local-*`.

## Review Focus

1. A language the new card does not speak (ru, a regional tag like `zh_TW`): the run must send the model's own tag
   (`zh`) or autodetect, never an unlisted tag that 0.6.0 rejects with `TRANSCRIBE_ERR_UNSUPPORTED_LANGUAGE` — test in Task 2.
2. A user already on today's Cohere card keeps it after the update; only someone whose current model cannot speak the
   new source language is moved, and then to `cohere-transcribe-2.0` — test in Task 2.
3. The list's badges for a ja+en user show Cohere 2 as Recommended and Nano as Faster, and a card the catalog does not
   know still renders with no grades — test in Task 3.
4. Importing a hand-downloaded Cohere 2 GGUF is checked against the 0.5.0 catalog's published hash — test in Task 3.
5. An old GGUF family behaves exactly as under 1.6.0 (GPU byte-identical, CPU within the compiler noise the spec
   records) — the regression run in Task 1, repeated on the CI archive in Task 4.

---

### Task 1: Native engine — transcribe.cpp 0.6.0, native 1.7.0

**Files:**
- Modify: `native/cmake/upstreams.cmake` (pin, version, comment — already in the worktree)
- Modify: `native/patches/transcribe.cpp.json` (4th entry: `staged.device_uuid = nullptr` — already in the worktree)
- Modify: `native/CMakeLists.txt:8` (`VERSION 1.7.0`)
- Modify: `native/include/sokuji_native.h:188` (comment `"1.7.0"`)
- Modify: `native/tests/test_common.cpp` (`sk_version() == "1.7.0"`, `transcribe=0.6.0` — the latter already done)
- Modify: `native/python/tests/test_sokuji_native.py` (`ev["transcribe"] == "0.6.0"` — already done)
- Modify: `native/README.md` (the patches paragraph names the device_uuid entry; history gains `native-v1.7.0`;
  "Current native version is 1.7.0 (ABI 3).")
- Modify: `CLAUDE.md` (the stale "Current native version is 1.3.0 …" sentence points at native/README.md's history
  instead; the 0.2.4 literals in "An ASR architecture new to Sokuji" become the current ones)

**Interfaces:**
- Produces: a native build whose `sk_asr_caps.arch` reports `cohere_v2` for both new GGUFs; `sk_engine_versions()`
  contains `transcribe=0.6.0`.

- [ ] **Step 1: Bump the version literals** (CMakeLists, header comment, test_common `sk_version`).
- [ ] **Step 2: Build and test the Vulkan lane**
  Run: `cd native && VULKAN_SDK=~/vk-prefix cmake --build build/vulkan -j && ctest --test-dir build/vulkan`
  Expected: `100% tests passed` (12 of 12; model tests skip without models).
- [ ] **Step 3: Model checks** — `sk_asr` load + run on the cached `~/.cache/sokuji-native-tests/cohere-transcribe-2.0{,-nano}-Q4_K_M.gguf`
  with the upstream `samples/` en/ja/zh/ko clips, CPU and Vulkan (the spike's script). Expected: arch `cohere_v2`,
  14 languages, correct text.
- [ ] **Step 4: Regression vs released 1.6.0** — the spike's comparison (15 models, Vulkan; 5 on CPU) against the
  extracted `sokuji-native-linux-arm64-v1.6.0`. Expected: Vulkan identical on every clip; CPU differences only the two
  the spec records.
- [ ] **Step 5: Docs** (README paragraph + history + current version; CLAUDE.md sentences).
- [ ] **Step 6: Commit** `feat(native): transcribe.cpp 0.6.0 — Cohere Transcribe 2 (native 1.7.0)` with the spec and this plan.

### Task 2: Two recognition cards

**Files:**
- Modify: `electron/engine/catalog/asr.ts` (two `tcRow`s before today's Cohere row; today's row loses `recommended`)
- Test: `electron/engine/catalog/catalog.test.ts`, `electron/engine/asr/backend.test.ts`,
  `src/lib/local-inference/native/nativeCatalog.test.ts` (real-catalog cases)

**Interfaces:**
- Consumes: `tcRow(mid, name, langs, repo, base, order, quants, opts)` as it is.
- Produces: `asrModel('cohere-transcribe-2.0')`, `asrModel('cohere-transcribe-2.0-nano')` with
  `graphFamily === 'cohere_v2'`; repos `handy-computer/cohere-transcribe-2.0-gguf` and
  `handy-computer/cohere-transcribe-2.0-nano-gguf`, file bases `cohere-transcribe-2.0` and `cohere-transcribe-2.0-nano`.
  Names: `Cohere Transcribe 2`, `Cohere Transcribe 2 Nano`.

- [ ] **Step 1: Write the failing tests** in `catalog.test.ts`, `describe('Cohere Transcribe 2 (transcribe.cpp 0.6.0)')`:
  - `it.each` over both ids: name; `languages` equals today's Cohere list; `graphFamily` `cohere_v2`; `license` null;
    `deployments[0]` is `native_asr`, `q4_k_m`, rank 2.0, artifact `<repo>/<base>-Q4_K_M.gguf`, `estBytes` = Q4_K_M size;
    `ctRank(m)` = `{ q4_k_m: 2.0, f16: 0.5, q8_0: 1.0, q6_k: 1.0, q5_k_m: 0.5 }`; `sizeBytes` = Q4_K_M size.
  - 2.0: `recommended` true, `sortOrder` 5. Nano: `recommended` false, `sortOrder` 15.
  - Change `'cohere transcribe'`: `recommended` false. Change `'the roster is WER-ranked'`: `ids[0]` is
    `cohere-transcribe-2.0`, length `69 + POST_PORT_ASR.length`, recommended count still 7.
  - `backend.test.ts`: with the fake model's languages set to the 14 Cohere tags, a run in `zh_TW` sends `zh`, in `ru`
    sends null (Review Focus 1).
  - `nativeCatalog.test.ts`, on the real catalog (`ASR_MODELS` mapped as the app maps them): `nativeAsrForLanguage('ja',
    'cohere-transcribe-03-2026', …)` stays `cohere-transcribe-03-2026`; `nativeAsrForLanguage('de', 'sense-voice', …)`
    is `cohere-transcribe-2.0` (Review Focus 2).
- [ ] **Step 2: Run them, expect FAIL** — `npx vitest run electron/engine/catalog electron/engine/asr/backend.test.ts src/lib/local-inference/native/nativeCatalog.test.ts` (unknown ids, wrong first id; backend cases may already pass — keep them as pins).
- [ ] **Step 3: Add the rows** with the Global Constraints' values; comment each with its FLEURS/LibriSpeech figures from the spec.
- [ ] **Step 4: Run the same tests, expect PASS**, then `npx vitest run electron/engine` and `npm run typecheck:engine`;
  fix any other real-catalog expectation that named today's Cohere as recommended or first, to the new card.
- [ ] **Step 5: Arch check on real files** — the existing `asr graph family matches native arch` test with both GGUFs
  in the local model cache. Expected: PASS for both.
- [ ] **Step 6: Commit** `feat(asr): Cohere Transcribe 2 and Cohere Transcribe 2 Nano cards`.

### Task 3: `@handy-computer/models` 0.5.0

**Files:**
- Modify: `package.json` (`"@handy-computer/models": "0.5.0"`), `package-lock.json`
- Test: `src/lib/local-inference/native/asrBenchmarks.test.ts`, `electron/engine/models/import.test.ts`

**Interfaces:**
- Consumes: `catalog`, `languageIdentity`, `speedMeterLevel`, `SPEED_METER_STEPS` (unchanged API); Task 2's repos.
- Produces: nothing new; `catalogModelFor({ repo })` now resolves both new repos.

- [ ] **Step 1: Write the failing tests** in `asrBenchmarks.test.ts`:
  - `catalogModelFor({ repo: 'handy-computer/cohere-transcribe-2.0-gguf/cohere-transcribe-2.0-Q4_K_M.gguf' })` and the
    Nano repo are defined; `asrFacts` for 2.0 in `['ja']` has a grade and an error ≈ the catalog's.
  - `asrRoles(['ja', 'en'])`: the 2.0 catalog id → `recommended`, Nano → `faster`. `asrRoles(['ko'])`: Nano → `recommended`.
  - A repo the catalog does not list still gives `asrFacts` undefined (Review Focus 3).
  - `import.test.ts`: a file named `cohere-transcribe-2.0-nano-Q4_K_M.gguf` from the Nano repo finds a published hash
    entry in the bundled catalog (Review Focus 4).
- [ ] **Step 2: Run, expect FAIL** — `npx vitest run src/lib/local-inference/native/asrBenchmarks.test.ts electron/engine/models/import.test.ts`.
- [ ] **Step 3: Bump** — `npm install --save-exact @handy-computer/models@0.5.0`.
- [ ] **Step 4: Run, expect PASS.** Then update the existing expectations that move with 0.5.0's Best/Fast formula to
  the spec's section 3 table (ja, zh, ko, de, ar, vi, ja+en, zh+en, ko+en, ru); en, fr, es unchanged.
- [ ] **Step 5: Whole check** — `npx vitest run` (full suite) and `npm run typecheck:engine` (the repository has no plain `typecheck` script). Expected: all pass.
- [ ] **Step 6: Commit** `feat(asr): grades and badges from @handy-computer/models 0.5.0`.

### Task 4: Release (each step waits for the owner's OK)

- [ ] **Step 1: Whole-branch review** (fresh reviewer, most capable model) + OCR; fix, commit.
- [ ] **Step 2: Ask** to push `feat/cohere-transcribe-2` to `kizuna-ai-lab/sokuji` and tag `native-v1.7.0` on the
  native commit; on OK, push both. `native-build.yml` publishes five archives (prerelease).
- [ ] **Step 3:** `nativeVersion` → `1.7.0` in `package.json` and `scripts/native-archives.json` (version + five
  sha256 from the release) — commit `chore(native): use native 1.7.0`.
- [ ] **Step 4: Same-compiler CPU regression** — repeat Task 1 Step 4 on CPU with the CI linux-arm64 1.7.0 archive
  against 1.6.0. Expected: identical, or every difference explained.
- [ ] **Step 5: App session** — E2E build with the 1.7.0 archive, a Local Native session on Cohere Transcribe 2
  (Japanese heard → translated → spoken), screenshots of the recognition list (ja+en badges).
- [ ] **Step 6: Ask** to open the PR into `main` (one PR, as #902); reply to every bot review comment.
