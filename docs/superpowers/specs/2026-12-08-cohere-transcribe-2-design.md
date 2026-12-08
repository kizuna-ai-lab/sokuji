# Cohere Transcribe 2 on Local Native

## Why

transcribe.cpp 0.6.0 (2026-12-07) adds Cohere Transcribe 2, a new ASR family (`cohere_v2`) in two sizes. On FLEURS it
makes far fewer errors than the Cohere Transcribe card we ship today, in all 14 of its languages, and the small one
runs about four times as fast on a CPU. Local Native pins transcribe.cpp 0.5.1, which cannot load it.

| FLEURS test, Q8_0 (WER; CER for zh/ja/ko) | Cohere Transcribe (today) | Cohere Transcribe 2 | Cohere Transcribe 2 Nano |
| --- | ---: | ---: | ---: |
| 14-language mean | 6.71% | **4.31%** | 5.67% |
| en | 5.08% | 3.27% | 4.05% |
| ja | 5.13% | 3.14% | 4.57% |
| zh | 11.18% | 7.63% | 10.04% |
| ko | 6.57% | 4.05% | 4.77% |
| ar | 13.60% | 9.19% | 10.42% |
| LibriSpeech test-clean, Q4_K_M | 1.24% | 1.38% | 1.59% |
| Parameters | 2.0B | 2.1B | 0.46B |
| Q4_K_M file | 1.56 GB | 1.40 GB | 0.33 GB |
| Q8_0 file (what the Download button fetches, see section 2) | 2.41 GB | 2.35 GB | 0.53 GB |
| CPU speed, 11 s clip, Ryzen 7 4750U, Q4_K_M | 4.5× real time | 6.4× | 23.3× |

Source: transcribe.cpp's published catalog rows (`catalog/*.json` at v0.6.0), all measured with the same method.

## Decisions already made

- The owner asked for the transcribe.cpp update and Cohere Transcribe 2 support (2026-12-08).
- Both cards ship; Cohere Transcribe 2 takes over `recommended` from today's Cohere Transcribe (owner, 2026-12-08).
- `@handy-computer/models` goes to 0.5.0, with the badge moves in section 3 (owner, 2026-12-08).
- Transcript style stays the model's default, verbatim. CLEAN is a later study, tracked on its own (owner, 2026-12-08).
- The speech list follows 0.5.0's formula: Supertonic 3 alone is Recommended for ja, de and es, no second badge for
  OmniVoice 0.6B (owner, 2026-12-08).

## Scope

1. **Native engine: transcribe.cpp 0.5.1 → 0.6.0**, native 1.6.0 → 1.7.0 (ABI unchanged at 3).
2. **Two recognition cards**: Cohere Transcribe 2 and Cohere Transcribe 2 Nano.
3. **`@handy-computer/models` 0.2.3 → 0.5.0**, the catalog our recognition list takes its grades and its Recommended /
   Faster badges from. 0.2.3 does not know the new models, so without it the two cards would show no grades and no
   badge.

Not in scope: the other models transcribe.cpp added since 0.5.1 (GigaAM v4, GigaAM Multilingual v2, Nemotron Unified
ASR 0.6B), diarization and end-of-turn detection, and the transcript-style option (see Decisions already made).

## 1. Native engine

What moves between 0.5.1 and 0.6.0 that touches us:

- `src/arch/cohere_v2` and the new public run parameter `transcript_style` (DEFAULT / VERBATIM / CLEAN). DEFAULT is
  verbatim for `cohere_v2`; every other family ignores it. `sk_asr` zero-inits the run params, so it gets DEFAULT.
- `transcribe_device_info.device_uuid` (0.5.2) reads `ggml_backend_dev_props::device_uuid`, a field that only
  transcribe.cpp's own ggml patch (`patches/ggml/0006-dev-props-device-uuid.patch`) adds. Our shared upstream ggml
  1.1.1 does not have it, so a fourth entry in `native/patches/transcribe.cpp.json` sets it to `nullptr` ("unknown"),
  in the same way the backend-registration filter is already left out. Sokuji never reads transcribe's device info.
- Family-specific changes to parakeet (quantizable 2-D pointwise kernels, a new variant), GigaAM (v4, Multilingual v2)
  and new diarization / end-of-turn APIs. Old GGUFs keep loading; the regression run below checks the families we ship.
- A stricter language hint on some families: a hint outside a model's advertised list fails with
  `TRANSCRIBE_ERR_UNSUPPORTED_LANGUAGE`. The engine already maps the app's language onto the loaded model's own tags
  (`AsrBackend.matchLanguage`: exact match, then primary subtag), so it only ever sends a listed tag.

Files: `native/cmake/upstreams.cmake` (pin `fcdf11ce` = v0.6.0, `SOKUJI_TRANSCRIBE_VERSION`, the comment that counts
the patches), `native/patches/transcribe.cpp.json`, the version literals in `native/tests/test_common.cpp` and
`native/python/tests/test_sokuji_native.py`, `native/CMakeLists.txt` (1.7.0), the README's pin table and the
CLAUDE.md native bullet. No op recording is required for ASR; I will record `asr-cohere_v2.ops` only if it is cheap
(diagnostics only).

## 2. Recognition cards

Two `tcRow` rows in `electron/engine/catalog/asr.ts`, from the official GGUFs (Apache-2.0, not gated, no consent
dialog):

| | Cohere Transcribe 2 | Cohere Transcribe 2 Nano |
| --- | --- | --- |
| id | `cohere-transcribe-2.0` | `cohere-transcribe-2.0-nano` |
| repo | `handy-computer/cohere-transcribe-2.0-gguf` | `handy-computer/cohere-transcribe-2.0-nano-gguf` |
| arch (`general.architecture`) | `cohere_v2` | `cohere_v2` |
| languages | en de fr it es pt el nl pl ar vi zh ja ko (same as today's card) | same |
| quant offered for download | Q8_0 (2,352,361,856 B) | Q8_0 (527,797,280 B) |
| `default` (engine fallback) | Q4_K_M | Q4_K_M |
| ladder | F16, Q8_0, Q6_K, Q5_K_M, Q4_K_M | same |
| tiers | Vulkan, Metal, CPU | same |
| recommended | **yes**, sort order 5 (above today's card) | no, sort order 15 |

- The Download button fetches Q8_0, not the row's `default`. `offeredVariant` gives every recognition card the quant
  its published accuracy was measured on, and `@handy-computer/models` 0.5.0 lists Q8_0 for both new models, as it
  does for today's Cohere Transcribe and Cohere Transcribe Arabic. So today's users already download Q8_0 (2.41 GB),
  and the new cards download 2.35 GB and 0.53 GB. The row's `default: 'Q4_K_M'` matches the two existing Cohere rows
  and is used only by the engine's own pick when no measured quant applies. Every quant is within 0.03 points of
  BF16 on both models, so a user who switches to Q4_K_M in the variant picker loses no measurable accuracy. BF16 is
  not offered (not on our ladder; on CPU it is promoted to F32 at about 13 GB).
- The large model takes over `recommended` from today's Cohere Transcribe, which stays in the list, unbadged, at sort
  order 10. `recommended` orders the list, and it decides which downloaded card the app falls back to when the
  selected model cannot hear the new source language (`resolveStage` over `nativeCandidates`: recommended first, then
  sort order, among cards already on disk). A user who chose today's card keeps it. On Auto (no card chosen for the
  pair), today's card is used only while no downloaded Recommended card hears the language: a user with today's card
  and Qwen3-ASR 1.7B on disk moves to Qwen3-ASR 1.7B, the same as whenever a Recommended flag moves (owner,
  2026-12-08). The app never switches to a model the user has not downloaded.
- Byte counts are the exact Hub sizes; the `arch` string is checked against the real GGUF header by the existing
  `asr graph family matches native arch` test with the files cached locally.

## 3. `@handy-computer/models` 0.5.0

The exports we use (`catalog`, `createCatalog`, `languageIdentity`, `speedMeterLevel`, `SPEED_METER_STEPS`) keep their
names, but the `Methodology` type behind `bestScore` changed: 0.5.0 reads `speedTradeErrorShare`, `errorOffsetPercent`,
`instantWaitSeconds`, `worstLanguageWeight` and `streamingErrorDiscount`, which the speech-measurement file we ship
(`ttsBenchmarks.json`, written for 0.2.3) does not carry. `ttsBench` therefore scores speech cards with the bundled
package's methodology instead of the file's; without that every speech score is NaN and the speech Recommended badge
goes to whichever card is listed first. Two things change on screen:

- The new models are graded per language and can get badges.
- The Best pick's formula changed (`bestScore`: a log blend of error, worst-language error and wait), so the
  Recommended badge moves for some languages even among models we already ship.

The speech (TTS) list's Recommended badge moves too, for three languages (Faster changes once):

| Language | Recommended before → after | Faster |
| --- | --- | --- |
| ja | OmniVoice 0.6B → **Supertonic 3** | Supertonic 3 → none |
| de | OmniVoice 0.6B → **Supertonic 3** | unchanged |
| es | OmniVoice 0.6B → **Supertonic 3** | unchanged |

Supertonic 3 makes slightly more errors (ja 2.55 vs 2.2, de 2.87 vs 2.61, es 2.0 vs 1.77) and runs far faster (178×
vs 9.8× real time on a GPU; 6.2× vs 0.12× on a CPU, where OmniVoice is slower than real time). The new formula weighs
that wait.

Recognition Best / Fast picks before and after, over the whole catalog (a badge shows only on a card we ship):

| Languages | 0.2.3 Best / Fast | 0.5.0 Best / Fast |
| --- | --- | --- |
| en | Parakeet Unified EN / same | unchanged |
| ja | Fun-ASR-MLT-Nano / SenseVoice | Fun-ASR-MLT-Nano / **Cohere 2 Nano** |
| zh | Qwen3-ASR 0.6B / Fun-ASR-Nano | **Fun-ASR-MLT-Nano** / Fun-ASR-Nano |
| ko | Fun-ASR-MLT-Nano / SenseVoice | **Cohere 2 Nano / Cohere 2 Nano** |
| de | Canary 1B v2 / same | **Cohere 2 / Cohere 2 Nano** |
| ar | Cohere Arabic / Nemotron 3.5 streaming | **Cohere 2 Nano / Cohere 2 Nano** |
| vi | Cohere (today) / Nemotron 3.5 streaming | **Cohere 2 / Cohere 2 Nano** |
| ja+en | Fun-ASR-MLT-Nano / Fun-ASR-Nano | **Cohere 2 / Cohere 2 Nano** |
| zh+en | Qwen3-ASR 0.6B / Fun-ASR-Nano | **Cohere 2 / Cohere 2 Nano** |
| ko+en | Qwen3-ASR 0.6B / SenseVoice | **Cohere 2 Nano / Cohere 2 Nano** |
| fr, es | Parakeet Ultra / same | unchanged |
| ru | GigaAM v3 RNN-T / same | GigaAM v3 CTC / GigaAM v3 RNN-T |

## Spike (2026-12-08, Linux arm64 GB10, Vulkan lane, uncommitted)

- The pin bump with the fourth patch entry configures and builds with no error; `ctest` passes 12 of 12 (the three
  model tests skip without models).
- Both new models load (`arch` reports `cohere_v2`, 14 languages) and transcribe the English, Japanese, Chinese and
  Korean sample clips correctly on CPU and on Vulkan. Q4_K_M, 11 s English clip: Nano 0.35 s on CPU, 2.0 1.0 s on CPU
  and 0.5 s on Vulkan.
- Regression against the released native 1.6.0 archive (linux-arm64), five families we ship (today's Cohere, Whisper,
  Canary, Granite NAR, Granite 5 CTC) on five clips: Vulkan output identical for all 25; on CPU 2 of 25 differ by one
  word (Cohere ja 構成→構想, Whisper-tiny ko). The release was built by CI with gcc 11, the spike with gcc 13, so this
  is not yet a same-compiler comparison; the tag build gives one.
- The same comparison on Vulkan for ten more models, covering every recommended card's family (Parakeet TDT v3,
  Qwen3-ASR 1.7B, SenseVoice, Fun-ASR-MLT-Nano, Whisper large-v3-turbo, Canary-Qwen 2.5B, Moonshine tiny zh, and the
  streaming Nemotron 3.5, Moonshine streaming and Voxtral Realtime, through the stream path too): identical output on
  every clip.

## Testing

- Native: the spike's checks above, repeated on the committed tree; the CPU comparison again on the CI-built 1.7.0
  archive, so both sides come from the same compiler.
- `native-build.yml` on all five platforms (the `native-v1.7.0` tag run), then the app on the released archive: a whole
  Local Native session with Cohere Transcribe 2 (Japanese heard, translated, read aloud).
- Unit: `catalog.test.ts` (two rows, roster count 76, recommended count stays 7), the asrBenchmarks and ttsBenchmarks tests
  against the 0.5.0 catalog, `npx vitest run electron/engine`, `typecheck:engine`.
- macOS Metal on a real Mac and Windows on BigBlack: one session each before the app release.

## Release

In the order the native Versions rule fixes, on one branch and one PR (as #902 did): native 1.7.0 commit → tag
`native-v1.7.0` on it → `native-build.yml` publishes the five archives (prerelease) → `nativeVersion` and
`scripts/native-archives.json` refreshed in the same PR → merge → the next app release carries it. Pushing the branch,
the tag and opening the PR each wait for the owner's OK.

## Open questions

1. The other new transcribe.cpp models (GigaAM v4, GigaAM Multilingual v2, Nemotron Unified 0.6B) become catalog-only
   additions after this bump. Proposal: a separate change if wanted.
