# Every audio.cpp speech model in Local Native

**Date:** 2026-11-28
**Task:** #sokuji:#172 (thread #sokuji:41aa7afb)
**Branch:** `feat/native-ggml1` for batch 1 (ships in native 1.4.0); one branch per later batch
**Status:** draft for the owner's approval

## 1. Summary

Local Native speaks through audio.cpp. audio.cpp v0.9.6 (the version native 1.4.0 pins) has 63 model
families that can synthesize speech; Sokuji supports 9 of them, as 14 model cards. This design adds the
other 54 families and every distinct model inside them — about 100 models — in five batches. Each model is
one card in Local models and storage. Every speech card — the 14 existing ones too — gets the same
accuracy grades and speed meter the transcription cards show, from our own measurements made the way
Handy measures transcription models, and graded by Handy's own code. The quants a card offers come from
audio.cpp's data; which one it recommends comes from the measurements.

## 2. Why

The owner wants Local Native to offer everything its engines can run: every transcribe.cpp model (done for
transcription in e8fbd0d06) and every audio.cpp speech model. An interpretation app reads its translations
aloud in the listener's language, so more voices, more languages and more styles (cloning, voice design,
named voices) are direct product value.

## 3. Decisions already made by the owner

| Decision | Source |
|---|---|
| Support every audio.cpp TTS family and every model in each family | msg 09a9a512 (2026-11-28) |
| One model, one card; the list stays filtered by the target language (option A1) | card 60db707b |
| ~~Quant choice uses only audio.cpp's own usability data; no accuracy grades shown (option B1)~~ | card 60db707b, superseded |
| Measure speech models ourselves and show Handy-style accuracy grades and speed scores (option B2) | msg 4e20ed2c (2026-11-28) |
| Native 1.4.0 waits for batch 1 and ships with it | card f2fe0f42 |
| Batches as on the plan page https://artifacts.kizuna.ai/a/HPsxvDgV2sW7 | msg f2d66bf5 + 09a9a512 |
| Voice design by text / style instructions: not now; the models ship with cloning or default voices, the feature comes later on its own | card 40f56c46 |
| Batches 2–5 stay on audio.cpp v0.9.6; upgrading audio.cpp is a separate task | card 40f56c46 |
| MiniMax H3 and Dramabox are added, behind the licence consent | card 40f56c46 |
| eSpeak-ng is built into the native library, with its data for all 112 languages in the native archive | card 4248eebf |

## 4. Goals, non-goals, anti-goals

**Goals**
- Every speech card shows, per language, an accuracy grade and a speed meter that mean what they mean on a
  transcription card, measured by one published method (§8).
- Every audio.cpp v0.9.6 family whose GGUF weights are downloadable gets cards for all of its distinct
  models, each able to speak on CPU, and on Vulkan and Metal where it has earned a GPU tier (§10.4).
- Each card never offers a quant audio.cpp says does not work, and recommends the smallest one that
  measures as accurate as its 16-bit weights.
- Cloning, named voices and licence consent work through the mechanisms the 9 current families already use.

**Non-goals**
- Measuring how natural a voice sounds (no objective measure we trust); the accuracy grade measures whether
  the words come out right.
- Voice design from a text description and style/emotion instructions (`fireredtts3-instruct`,
  `ming3_tts`'s design task, `maya1`): those cards ship with cloning or their default voice now; passing an
  instruction through `sk_tts_*` and a settings UI for it is a later, separate feature (owner, card 40f56c46).
  A model whose only way to speak is a voice description (`maya1`) keeps a fixed default description until
  then *(Alan's call)*.
- Measuring how close a cloned voice is to its reference.
- The non-speech modes of audio LLMs (`lfm2_audio`, `lfm3_audio`, `ming3_audio`, `firered_audio`: chat,
  transcription) and of audio editors (`auk`, `minimax_h3`: editing, music). Only their text-to-speech mode.
- Converting or re-hosting weights ourselves (see §6, "Not added").
- Changing the 14 existing cards beyond adding their measurements, and the recommendation those bring (§8).

**Anti-goals** (would make this a failure even if every card appears)
- A card that downloads gigabytes and then cannot speak on the machine that offered it.
- A non-commercial or restricted model downloading without the licence prompt.
- Breaking any of the 9 families that work today.

## 5. Sources of truth

All facts come from audio.cpp at the commit native 1.4.0 pins
(`04a37f2e80ff2dbcdd84cc67848a970bd02a73e0`, v0.9.6), plus Hugging Face for exact file sizes. All five
batches stay on this commit (owner, card 40f56c46); a later audio.cpp upgrade is its own task:

| Fact | Where |
|---|---|
| Family list, languages, tasks, modes (offline/streaming), clone capability, built-in voices, default voice, recommended package, every package's files | `model_specs/<family>.json` (`languages`, `tasks`, `modes`, `capabilities`, `ui.recommended_package`, `ui.default_voice`, `ui.builtin_voices`, `packages[]`) |
| Which precisions audio.cpp validated, and which it marks unusable | `docs/gguf.md`, the per-family table (`orig` / 16-bit / `q8_0` columns; `Pass…`, `No (…)`, `---`) |
| Licence | `docs/model_licenses.md`, cross-checked with the HF model card |
| Exact byte size of every file | HF tree API (`/api/models/<repo>/tree/main?recursive=true`, `lfs.size` or `size`) |
| Request options a family reads (language, reference text, …) | the family's `src/models/<family>/` or `src/community_models/<family>/` request parsing |

A research pass already collected these into
`work/native-ggml1/tts-inventory.json` in Alan's workspace (one object per family, with sources). It is a
starting point, not an authority: every fact a card carries is re-read from the sources above when its
batch is built.

## 6. What a card is (A1)

One card per **distinct model**: weights that differ in what a listener would choose between — language or
dialect, size, or purpose (e.g. a voice-design checkpoint next to a cloning one). Concretely, the packages in
`model_specs/<family>.json` are grouped into models, and each model becomes one card:

- Packages that differ only in precision (`q8_0`, `bf16`, `f16`, `f32`, `orig`, `q4_k_m`, …) are the **same
  model**: they become that card's quant ladder (§7).
- Packages in a non-GGUF format (`safetensors`) or for a specific accelerator we do not ship (`rk3588` NPU
  packages) are not offered.
- A package that only exists as a raw reference for testing (e.g. `zonos3_mini_ptq_raw_reference`) is not
  offered.
- Variants whose docs state no user-visible difference (e.g. `pocket_tts_small` regular vs `-refl`): offer
  only the one the spec marks `default: true` / `ui.recommended_package`, unless the docs give a reason to
  prefer the other.

**Not added**, because no downloadable GGUF exists and converting or re-hosting weights is out of scope:
`mira_tts` (only an unofficial, unverified community file), and `f5_tts`'s English/Chinese base model
(only the Arabic Habibi dialect GGUFs are published; those are added). If upstream publishes GGUFs later,
they join the batch that is current then.

Card ids follow the existing style: lowercase kebab-case of the model's name, with size and language where
they distinguish it (`pocket-tts-de`, `qwen3-tts-1.7b`). Batch 1 for example becomes 10 cards:
`ming3-tts-0.5b`; `m5-tts-voiceclone`, `m5-tts-customvoice`; `cosyvoice3`; `zonos3-mini`;
`audio8-tts-realistic`, `audio8-tts-preview`; `fireredtts3-base`, `fireredtts3-instruct`; `lfm3-audio-2b`.

The list stays filtered by the target language (`nativeTtsModels` → `supportsLanguage`), so a listener only
sees cards that can speak their language. A card's languages are the codes the spec's `languages` lists.
Where the spec or docs say only "multilingual", "auto" or "80+ languages", the card lists the languages
its docs or HF card enumerate; with no enumeration, only the languages our loopback verified (§11).
*(Alan's call:)* no new card uses `['multi']`, so no new card appears for every target language.

## 7. Quants on a card

- **Offered:** every GGUF precision of the model that has a package in the spec, minus any precision
  `docs/gguf.md` marks `No (…)` for that family (today: `supertonic` q8_0, `vevo2` q8_0, and others the
  table lists).
- **Recommended:** the smallest offered precision whose measured grade (§8) is no worse than the 16-bit
  precision's (or the largest offered one's, when there is no 16-bit package) in every language the card
  lists. Until a card is measured, audio.cpp's own recommendation (`ui.recommended_package`, else the
  package with `default: true`) stands in.
- **On the wire:** the recommended rung is that pick, whatever the machine. Today a speech card's rungs are
  all reported `supported` (`handlers.ts`, `isLlama ? true : …`, and `isGgufLlm` counts `native_tts`) and its
  recommended rung is `llamacppVariantRow`'s "largest that fits the GPU". Speech cards stop using that pick,
  the same way the renderer already replaces the ASR pick with Handy's measured quant (`variantData` in
  `NativeModelManagementSection.tsx`). No new fit check: whether a card can run at all stays with the tier
  gate (§10.4).
- The grade and speed a card shows are those of its recommended precision, as on transcription cards.

## 8. Measurement, grades and recommendation

**Method: Handy's, applied to speech.** Handy grades transcription models on FLEURS (test split) and times
them on one reference machine, accelerated and on CPU (`@handy-computer/models`: `catalog.data.benchmarks`,
`methodology`). Speech cards get the same:

- **Accuracy, per language:** synthesize a fixed sample of FLEURS test-split sentences of that language (the
  same sample for every model), transcribe the audio back with the recognizer Handy grades best for that
  language among the ones we ship, and score the transcript against the sentence with the normalisation and
  error measure transcribe.cpp's benchmark uses (WER, or CER for languages written without spaces). That
  error rate is the language's "error". It includes the recognizer's own error, which is the same for every
  speech model in that language. Cloning cards are measured with their default voice, or with one fixed
  reference clip when they have none.
- **Speed:** synthesize a fixed passage of about 30 seconds of speech (English, or the card's first
  language), warm, with the recommended precision, on the reference machine (§15), on its GPU and on its
  CPU. "Performance" is seconds of speech per second of compute, as Handy's is seconds of audio per second.
- Every offered precision is graded for accuracy (§7's pick needs it); speed is measured for the
  recommended one.

**Grades and roles: Handy's code, not a copy of it.** The results are written in Handy's catalog data
format (schema 2: `models`, `results[id].accuracy[lang].error`, `results[id].performance.{accelerated,cpu}`)
into a checked-in file, and the renderer loads it with `createCatalog` from `@handy-computer/models`. The
letter grades (A–F with +/−), the 5-step speed meter (30 s within 1.5 / 3 / 5 / 10 / 20 s) and the
"Recommended" / "Faster" picks (`recommend(languages)`) then come from the same code that grades the
transcription cards. *(Alan's call: reusing the package's code keeps grades meaning the same thing in both
lists, and a package update moves both together.)*

**Order and recommendation.** The speech list for a target language is ordered like the recognition list:
"Recommended" first, then "Faster", then the rest by grade. This applies to the 14 existing cards too, so a
measured new model can become the recommendation. *(Alan's call: the owner asked for Handy-style ratings; a
rating that never changes the order would be decoration.)* Cards not yet measured sort after measured ones,
in batch order.

**Where it runs.** A harness next to the parity tests (`native/tests/bench/`, Python over the
`sokuji_native` binding, which is a test harness only) runs unattended per batch and writes the data file;
its summary is what gets read and reported. Accuracy runs on GB10 (Vulkan): grades do not depend on the
machine beyond rounding. Speed runs on the reference machine. The 14 existing cards are measured in batch 1.

**Cost** (owner asked, msg 35558e17): the harness and the UI are about 1–2 days of Alan's work. Running it is
mostly machine time: about 750 model × precision × language runs at about a minute each on GB10 (12–15 hours),
plus the speed runs on the reference machine.

## 9. Licences

The existing download gate (`license` on the card → consent modal) is reused unchanged:

- Non-commercial licences (CC-BY-NC*, research/non-commercial terms): `nonCommercial: true`.
- Licences that allow commercial use with conditions (revenue ceilings, community licences, use policies,
  e.g. LFM Open License, MiniMax H3, Fish Audio Community, NeuTTS, Stellon, LTX-2): `requiresConsent: true`,
  `nonCommercial: false` — the "restricted" wording.
- Licences the research marked unclear (`piper_tts`, `zipvoice`): resolved by reading the licence text
  before the card is added; until then the card is not added.
- Permissive licences (MIT, Apache-2.0, CC-BY-4.0, BSD, NVIDIA Open Model License, OpenRAIL-M): no licence
  on the card. GPL-3.0 (`sanotts`) is about the weights' redistribution, not their use: no gate.
- Two licences a consent alone cannot fully satisfy are still added, behind the gate (owner, card 40f56c46):
  `minimax_h3` (no rights granted in the EU, the UK, South Korea or the USA; "MiniMax H3" must appear in the
  product UI — the card's name does) and `dramabox` (generated audio must be disclosed as machine-generated).
  The consent dialog states each restriction in one sentence: `License` gains an optional restriction
  summary, translated like the rest of the dialog (two strings, batch 5).

## 10. How it is built

### 10.1 App: the catalog

- `electron/engine/catalog/tts.ts` grows one row per card. `ttsGgufRow` today assumes the
  `audio-cpp/audio.cpp-gguf` repo; it takes the repo as a parameter so the 14 third-party repos work
  (`audio-cpp/<Model>-GGUF`, `LiquidAI/…`, `Zyphra/…`, community repos).
- Multi-file packages (codec, tokenizer, voice embeddings) list their files in `extraFiles`, as
  `pocket_tts` already does.
- *(Alan's call:)* the rows are produced by a small generator script that reads the pinned
  `model_specs/*.json`, `docs/gguf.md` and the HF tree sizes, and writes a checked-in TS data file;
  per-family hand overrides (names, order, licence, `VOICE_REQUIRED_FAMILIES` membership, family request
  quirks) live in a hand-written table next to it. Hand-writing ~100 rows with exact byte sizes is how
  mistakes get in; regenerating on the next audio.cpp bump is the other reason.
- `VOICE_REQUIRED_FAMILIES` gains each family that cannot speak without a reference clip
  (e.g. `miotts`), verified by a bare synthesis as today.
- Built-in voices come from `ui.builtin_voices` / the family's voice assets through `sk_tts_presets`;
  `ui.default_voice` is the default. Families with many voices (`kokoro_tts` 54, `kitten_tts2` 47,
  `lfm3_audio` 38) use the existing voice picker.
- The golden-catalog test (frozen Python characterisation) gets the new cards in its "added after the port"
  list, each pinned by its own tests, as e8fbd0d06 did for ASR.

### 10.2 Native: the library

- `AUDIOCPP_MODELS` (native/cmake/upstreams.cmake) gains the batch's families. A compile of all 61
  selectable families already links (only `audio8_tts` failed, on `ggml_snake_1d`); the library grew
  from 20 MB to 37.6 MB (CPU, uncompressed). *(Alan's call:)* families are added per batch, not all at once,
  so each native release only carries families that have cards and tests.
- `kFamilies` in `native/src/sk_tts.cpp` gains each family's flags (presets, clones, transcript required,
  sample rate, streaming, strict options, deterministic decode), read from the family's sources as the
  existing comment block does, not from model cards.
- Each family's request quirks (which option carries the language; required options; streaming caveats like
  `voxcpm2`'s `retry_badcase`) go into `sk_tts_synth`'s per-family block, with the source line cited.
- `audiocpp_compat.h` gains a real port of each fork-only op a new family reaches. Known today:
  `audio8_tts` (`ggml_snake_1d`, fork `ggml_ssm_scan`/Mamba), `xtts_v2` and `kugelaudio` (F32-input
  mul_mat lowering on Vulkan/Metal), `ming3_audio` (fork `ggml_gated_delta_net`), `minimax_h3`
  (`ggml_sage_attn2`, `ggml_convrot_linear`). Framework modules that reach a stub (`norm_modules` RSQRT,
  `activation_modules` gelu_erf_approx) are found by running each family, since which families call them
  is not visible statically.
- The `"C"` LC_CTYPE guard already wraps every `sk_tts_*` entry point, so new families get it for free.
- `zonos3`'s optional Zyphra text normalizer (`AUDIOCPP_ZONOS3_TEXTNORM`, a Rust/cargo build) stays off
  *(Alan's call: it would add a Rust toolchain to every native CI lane for one family's number and
  abbreviation reading; the family speaks without it)*.
- eSpeak-ng: six families (`kokoro_tts`, `kitten_tts`, `inflect_v2`, `piper_tts`, `sanotts`, `zipvoice`)
  cannot phonemize without it; audio.cpp otherwise `dlopen`s a system copy. It is built in statically
  (`AUDIOCPP_STATIC_ESPEAK=ON`, eSpeak-ng 1.52.0 from audio.cpp's `tools/cmake/espeak_static.cmake`; GPL-3.0,
  compatible with the app's AGPL-3.0) and its compiled data directory, all 112 languages (~13 MB, ~4.5 MB
  compressed), ships in every native archive next to the library (owner, card 4248eebf). The engine passes
  that directory as `espeak_data_path`, so nothing depends on where the executable lives. audio.cpp's
  static build compiles the data natively, so the native CI lanes (all native, no cross-compiling) can build
  it. The licence notice goes with the other third-party notices in the archive. Lands with the first batch
  that has one of the six families (batch 2), not in 1.4.0.

### 10.3 Op recordings

Each new family gets a Vulkan op recording (`native/src/ops/tts-<family>.ops`, via `record_ops` in a
`-DSOKUJI_RECORD_OPS=ON` Vulkan build), so the app can refuse a GPU tier whose ops a device lacks, and the
`test_ops_coverage` drift gate covers it.

### 10.4 GPU tiers

The existing rule stands (R19 in `tts.ts`): a family starts CPU-only and earns `gpu-vulkan` / `gpu-metal`
in `TTS_TIER_OVERRIDES` by a real synthesis on that GPU (GB10 Vulkan here; Sophie's M4 for Metal).
A family that fails a GPU lane keeps CPU only on it. A model whose default package is larger than a
CPU can sensibly run (*Alan's call: the same judgement as the 24B Voxtral ASR card — GPU tiers only when
CPU synthesis is slower than 5× real time on GB10's CPU*) is GPU-only, and is hidden on CPU-only machines
by the existing hardware gate.

## 11. Testing, per batch

For every new card:
1. Catalog tests: id, family, languages, default quant, exact sizes, licence or none, tiers.
2. Native: the family loads and synthesizes in the C tests on CPU; any new compat port has a unit test in
   `native/tests/test_audiocpp_compat.cpp` that compares it with a reference computed from upstream ops.
3. Loopback on CPU and on Vulkan: synthesize a short and a long sentence in each of the card's languages
   among ja / zh / en / ko (plus one of its other languages when it has no CJK or English), transcribe it
   back with a strong recognizer, and check the words. Cloning cards also clone a real voice (jfk.wav) and
   loop back. A card whose loopback fails on a lane does not get that lane.
   *(Alan's call:)* a language the spec claims but the loopback fails is dropped from that card (the
   generator's override table lists it with the reason); a card that cannot speak any of its languages on
   CPU is not added. Each batch's report to the owner lists every dropped language and card.
4. Metal: Sophie runs the same loopback on her M4 for every family that claims `gpu-metal`.
4a. Measurement (§8): the batch's cards, every offered precision, in each of their languages; the data file
    is regenerated and its diff reviewed like code.
5. Parity against the official audio.cpp CLI (`native/tests/parity`) only for families whose path goes
   through a new compat port — that is where our build can differ from upstream. *(Alan's call: parity for
   all ~100 models would cost days of machine time and catches nothing the loopback does not for families
   that use upstream ops only.)*
6. One real app session with a new card per batch (download through Local models and storage, speak).

## 12. Batches and releases

| Batch | Families | Ships in |
|---|---|---|
| 1 | four-language, commercial use: `ming3_tts`, `m5_tts`, `cosyvoice3`, `zonos3`, `audio8_tts`, `fireredtts3`, `lfm3_audio` | native 1.4.0, with the ggml upgrade and the 7 new ASR cards |
| 2 | partial languages or one-language specialists (12) | native 1.5.0 |
| 3 | small English models (12) | native 1.6.0 |
| 4 | non-commercial / licence-gated (11) | native 1.7.0 |
| 5 | very large models, audio LLMs, audio editing (12) | native 1.8.0 |

Each batch: native changes + catalog + tests on its branch → CI native-build dry run → owner's go to tag →
`package.json` `nativeVersion` + `scripts/native-archives.json` → real app session → PR (owner's go).

*(Alan's call:)* batch 1's families are built in order of risk, the ones that need new compat ports
(`audio8_tts`) and the audio LLM (`lfm3_audio`) last. If one of them stalls once the others are done,
Alan reports it and asks whether to move it to batch 2 rather than hold native 1.4.0.

## 13. Approaches considered

**Organising a family's models.** A1, one card per model, list filtered by target language (chosen). A2,
one card per model with its language/dialect packages merged and the right one downloaded for the session's
target language: shorter list, but the card, selection and download logic all change.

**Choosing quants and rating models.** B1, audio.cpp's own recommendation and usability table, no grades
(chosen first, card 60db707b). B2, measure every model × quant × language ourselves (loopback error rate →
A–F grade, synthesis speed → speed meter), consistent with the ASR cards; it measures intelligibility, not
naturalness, and costs machine time per batch (chosen after the cost estimate, msg 4e20ed2c).

**Writing the rows.** Hand-written rows (as the 14 today) vs generated from the pinned specs with a
hand-override table (chosen, §10.1).

## 14. Left to the builder

- The grouping of each family's packages into models where the spec is ambiguous, by the rule in §6.
- Display names, within the existing style.
- Which sentences the loopback uses, per language.
- The generator's shape, as long as its output is checked in and reviewable.

## 15. Open questions for the owner

1. **The speed reference machine** (§8). Handy times transcription models on a Ryzen 4750U laptop (its
   Vulkan iGPU and its CPU), a modest machine, so its speed meter is honest for ordinary users. GB10 is far
   faster and would put most speech models at the top of the meter. Which machine should time the speech
   models?

Everything else from the builder check was answered by the owner (cards 40f56c46, 4248eebf) or is settled
above as one of Alan's calls, marked *(Alan's call)*.
