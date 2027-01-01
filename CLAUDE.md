# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Git Worktrees

Worktree directory: `.claude/worktrees/` (gitignored)

## Project Overview

Sokuji is a real-time AI-powered translation application available as both an Electron desktop app and a browser extension. It provides live speech translation through Kizuna AI (managed Soniox), free on-device inference, Google Gemini, Doubao AST 2.0, OpenAI Realtime, OpenAI Translate, OpenAI Live, Soniox, Qwen LiveTranslate and Palabra AI, with modern audio processing capabilities. Local Native, the Electron sidecar's engine, runs on the same provider structure and is offered like the others, on the desktop.

## Development Commands

### Running the Application
```bash
# Run Electron app in development mode
npm run electron:dev

# Run React app only (for browser extension development)
npm run dev

# Build Electron app for production
npm run electron:build

# Run tests
npm run test

# Run specific test
npm run test -- path/to/test
```

### Building and Packaging
```bash
# Build React app
npm run build

# Package Electron app
npm run package

# Create distributable packages
npm run make
```

### Version Update Process

**All five version sites must land in a single `chore(release): vX.Y.Z` commit BEFORE the tag is created.** Earlier releases split root and extension version bumps into two separate commits with the tag on the root-only commit; the tag checkout then built the extension with the previous version. The release workflow checks out the tag verbatim, so every version-affecting file must be at the new version at the tagged commit.

1. Update all five files in one go:
   - `package.json`
   - `extension/package.json`
   - `extension/manifest.json`
   - `package-lock.json` (run `npm install` at the root to regenerate)
   - `extension/package-lock.json` (run `npm install` inside `extension/` to regenerate)
2. Commit all five together: `git commit -m "chore(release): vX.Y.Z"`
3. Create annotated tag on that commit: `git tag -a vX.Y.Z -m "Release vX.Y.Z"`
4. Push: `git push origin main --follow-tags`

**Sanity check before pushing the tag:**

```bash
git show vX.Y.Z:package.json          | grep '"version"'
git show vX.Y.Z:extension/package.json | grep '"version"'
git show vX.Y.Z:extension/manifest.json | grep '"version"'
```

All three must print the same new version. If they don't, `git tag -d vX.Y.Z` and re-tag on the correct commit before pushing.

## Architecture Overview

### Dual Platform Architecture
The codebase supports both Electron desktop app and Chrome/Edge browser extension from a shared React codebase:
- **Shared code**: `src/` directory contains all React components and business logic
- **Electron-specific**: `electron/` directory, virtual audio device management (Linux only)
- **Extension-specific**: `extension/` directory, manifest.json, background scripts

### Key Architectural Components

1. **Service Layer Pattern**
   - `ServiceFactory` hands out the one settings service (`SettingsService`, implementing
     `ISettingsService`), cached as a singleton; audio has no service object (5. below)
   - Platform detection via `src/utils/environment.ts` utilities

2. **Provider Architecture** (spec: `docs/superpowers/specs/2026-09-22-client-contract-design.md`)
   - One folder per provider, `src/providers/<id>/`: `provider.ts`, the definition
     (settings, credentials, languages, `check`, `session`, its `Settings` view; typed by
     `src/lib/provider/types.ts`, its units and session hooks by the run contract,
     `src/lib/run/types.ts`), and `adapter.ts`, the L0 client of one leg: it speaks
     the provider's wire and emits segments, audio and lifecycle through `AdapterEvents`
     (`src/lib/contract/adapter.ts`); every adapter passes `src/lib/contract/conformance.ts`
   - `src/providers/registry.ts` lists them in UI order and compiles the `fake` providers
     into development builds only (D24); `src/lib/provider/presence.ts` (`isPresent`)
     decides what a build and platform offer: a definition's `platforms`, a flagged one by
     `VITE_ENABLED_PROVIDERS` (every one in a development build, or by its tester switch),
     the managed one by `VITE_ENABLE_KIZUNA_AI` (on in every development build)
   - `src/stores/providerStore.ts` holds each provider's settings and credentials, stored under
     `settings.<key>.*` (older keys through the definition's `legacyKeys` and `migrate`), and
     one language pair for every provider under `settings.common.sourceLanguage/targetLanguage`
     that only a pick writes (each provider shows it within what it offers); a load never writes
   - The runner (`src/lib/session/`, `src/app/`) runs the legs; L1
     (`src/lib/conversation/Conversation.ts`) folds each leg's events into segments
   - Local Native (`src/providers/local_native/`) runs on this structure: offered like any
     other provider, on the desktop only (it was flagged while it was tested; opened 2026-11-27).
     Like LocalInference it has four units (its whole session, its recognition, its
     translation, its voice), so any stage of it combines with another provider's. It reads
     this device's native facts through `NativeModels` (`src/stores/nativeModels.ts`), handed
     to its builders, its admit and its check as LocalInference's models are. Its old path —
     `LocalNativeClient` on the old `IClient` (`src/services/interfaces/IClient.ts`),
     `LocalNativeProviderConfig` in `ProviderConfigFactory`, `ClientFactory` — stays compiled
     and unreachable until the owner's live test, then is deleted (until then
     kizuna-ai-lab/sokuji#578); `src/providers/oldPath.consistency.test.ts` keeps every other
     file off it. Its folders (`src/services/{clients,providers,interfaces}/`) also hold four
     shared leaves the new code takes — `ProviderConfig` (`LanguageOption`, `VoiceOption`),
     `astGuard`, `tutorialUrls` and `ISettingsService`, the guard's `SHARED` set — which stay
     or move when the old path is deleted; they are not Local Native's to delete

3. **Audio Processing Pipeline**
   ```
   Source (microphone, system audio, a tab) → runner → provider's adapter → L1 → playback → outputs
   ```
   - `ModernAudioRecorder` (`src/lib/modern-audio/`): captures the microphone with echo
     cancellation and noise suppression, AudioWorklet with a ScriptProcessor fallback
   - Playback (`src/lib/audio/playback.ts`): a clip queue per leg and one for replay, the
     routes kept live from the routing settings, the passthrough stream; replay and preview
     play on the outlet of their row
   - `src/lib/audio/appAudio.ts`: one graph per page, and the virtual output per platform
     (Electron's virtual speaker, the extension's tabs, nothing on the web)

4. **State Management**
   - **Zustand stores** in `src/stores/` for primary application state:
     - `settingsStore.ts`: common settings (UI mode, text-only, segmentation, display
       modes) and Local Native's old slice
     - `providerStore.ts`: each provider's settings and credentials, and the one global language pair (`settings.common.*`, written only by a pick)
     - `audioStore.ts`: Audio device selection and playback state
     - `logStore.ts`: Application logs and diagnostics
   - React Context for specific features: UserProfileContext, PostHogContext
   - Zustand's `subscribeWithSelector` middleware for efficient re-renders
   - Backend-managed API key integration for authenticated providers

5. **Audio** (`src/lib/audio/`)
   - The runner's sources (`capture/`): the microphone (`mic.ts`, over `ModernAudioRecorder`)
     and system audio, each following its device or source during a run; a tab, fixed
     when it opens
   - The page's playback (`appAudio.ts`, `playback.ts`), the routing read live from
     `audioStore`, `routingStore`, `settingsStore` and `turnModeStore` through `speechFromStores`
     (`src/lib/session/appShape.ts`): who hears what. The system-audio source tells the audio store when an application
     capture widened to the whole system (`participantCaptureWidened`); `heardFromStores`
     reads it, so Translation I hear falls silent live instead of being recaptured.
   - `src/lib/audio/outlets.ts`: the outlets — `other` (face-to-face's other person), `me`
     (I hear it too), `them` (Translation I hear) — each a stored device and channel (`audio.outlet.<name>.*`)
     resolved to a sink; each outlet leaves through its own `AudioContext` (`contextSink.ts`), which
     the echo canceller takes as a reference, and the virtual bus through an `<audio>` element,
     the pan on the outlet's path

6. **Native runtime (`native/`)**
   - One CMake super-project builds three engines on ONE pristine upstream ggml 0.25 behind
     the `sk_*` C ABI (`native/include/sokuji_native.h`) in `libsokuji_native`, driven from Node
     through the N-API addon `native/node` (`sokuji_native_node.node`): transcribe.cpp (ASR), llama.cpp (translation), audio.cpp (TTS — nine
     families: moss_tts_nano, qwen3_tts, omnivoice, pocket_tts, supertonic, voxcpm1,
     voxcpm2, irodori_tts, index_tts2). Design:
     `docs/superpowers/specs/2026-08-30-sidecar-ggml-only-design.md` (Amendment A1: VAD runs in
     the renderer via `native-vad.worker.ts`, not here); build/layout/per-stage detail:
     `native/README.md`. **The engine is TypeScript** (`electron/engine/`, no Python): `electron/engine/native.ts`
     is its one door to the addon; `asr/`, `translate/` and `tts/` hold each stage's backend, engine and WebSocket
     handlers; `catalog/` the model cards; `planner.ts` and `accel/` choose a device and quantisation. The Electron
     main process (`electron/engine-ipc.js`, `engine-host.js`) forks `dist-electron/engine.js` (entry
     `electron/engine/entry.ts`) as a utilityProcess, restarts it after a native call misses its deadline (spec §6.5)
     and gives up after three crashes in 60 s. The WebSocket protocol is `electron/engine/wire_schema.json`.
     The native files ship inside the app (`resources/native/`, fetched by `npm run fetch:native`, pinned by
     `nativeVersion` and `scripts/native-archives.json`).
   - **Two patch mechanisms** keep three upstreams building on one ggml: `src/audiocpp_compat.h`
     shims the symbols audio.cpp's ggml fork adds, plus four symbols whose behaviour changed
     upstream (`ggml_conv_1d`/`_dw`/`ggml_conv_2d`/`_3d` — im2col runs F16 upstream vs. the
     fork's kernel dtype — and Metal's `ggml_sub`, needing `src1` `ggml_cont`ed too); re-scan it
     on every ggml pin bump. `native/patches/*.json` are exact-text patches
     (`cmake/patch_upstream.py`, anchored `old`→`new`, must match exactly once or the build fails
     loudly — "the pin moved, fix the spec"): always-on `ggml-gguf-bulk-array-read.json`
     (bulk-reads GGUF array KVs instead of one `fread`/element — cuts `supertonic`'s TTS load
     ~9-12x depending on the box), Metal-only `ggml-metal-{diag-mask-inf,pad-leading}.json`
     (DIAG_MASK_INF, which ggml's Metal backend dropped, and leading-edge PAD, which it never
     had — both needed by audio.cpp), and arm64-conditional `ggml-drop-sme.json` (Linux, when
     the compiler rejects `+sme`) / `ggml-drop-sme-apple.json` (macOS), both dropping ggml's
     hard-coded SME CPU variants (`cmake/ggml_options.cmake`). The two non-ggml upstreams get
     their own specs applied the same way, unconditionally: `audio.cpp.json` and
     `transcribe.cpp.json` (`cmake/upstreams.cmake`).
   - **Five SKUs** (`electron/sidecar-sku.js`): linux-x64/linux-arm64 (Vulkan,
     `manylinux_2_35_*` floor, ubuntu-22.04 CI + a from-source Khronos toolchain for `glslc` —
     R37/R38, LunarG's apt has no arm64), win-x64 (Vulkan, LunarG SDK), mac-arm64 (Metal),
     mac-x64 (CPU only, GPU lane `none`). Tiers `gpu-metal`/`gpu-vulkan`/`cpu`, ranked in that
     order (highest first) by `TIER_RANK` (`electron/engine/planner.ts`: 3.0/2.5/1.0); a Metal device reporting
     `/paravirtual/i` (every CI macOS runner) is excluded from `gpu-metal` so a VM shim is never
     handed a plan that hard-aborts. Real-GPU smoke (default q8_0/f16 rungs): five TTS families
     pass on GB10 (linux-arm64), an RTX 4070 SUPER over win-x64 and linux-x64, and an Apple M4
     (mac-arm64). bf16 rungs validated 4/4 families on GB10/Vulkan and M4/Metal only (supertonic
     ships no bf16; not yet run on win-x64/linux-x64). CI's own Metal runner is a paravirtual VM
     and can never supply real-hardware evidence.
   - **Versions**: native's lives in `CMakeLists.txt`'s `project(sokuji_native VERSION …)` (+
     the `sk_version()` literal in `tests/test_common.cpp`) → tag `native-vX.Y.Z` →
     `native-build.yml` publishes five app archives (`sokuji-native-<sku>-v<ver>.tar.zst` + `.sha256`) and
     `manifest.json` as a **prerelease** (never "latest", so electron-updater's own lookup can't land on it).
     The app pins one in root `package.json`'s `nativeVersion` and `scripts/native-archives.json` (sha256 per SKU,
     copied from the release's `manifest.json`); a build fails on a mismatch. Order: native tag first → refresh
     `native-archives.json` and `nativeVersion` in one commit → app release. There is no separate engine
     version. The current native version, its engine pins and what each release changed are at the end of
     `native/README.md` (1.7.0, ABI 3: ggml 1.1.1, transcribe.cpp 0.6.0, llama.cpp v1.1.0, audio.cpp 0.9.6).
     transcribe.cpp turns PnC/ITN `DEFAULT` on for sensevoice/canary since 0.2.4, so those two output cased,
     punctuated text by default (upstream #157). Windows native files ship unsigned
     (owner decision 2026-11-26; the SignPath steps in `native-build.yml` stay off until
     `SIGNPATH_NATIVE_CONFIGURATION_SLUG` is set).
   - **Dev loop**: `native/ci/build.sh <none|vulkan|metal> <plat tag>` (`.ps1` on Windows)
     builds and runs CTest, the addon's `node --test` suites (`native/node/test`) and the Python binding's
     tests against a fresh stage; `SOKUJI_NATIVE_DIR=.../stage` points tests at it. Models cache under
     `~/.cache/sokuji-native-tests/` (`native/README.md` has the `curl` lines).
     Gates: `ctest` (skip rc 77 without models); `native/node/test` (CPU lane in CI; GPU tests are opt-in);
     `native/tests/parity` (sample-exact vs. `audiocpp_cli`, its own per-source-keyed "nosve" cache); the engine's
     own suite (`npx vitest run electron/engine`) with a recorded Python session replayed on the real addon
     when `SOKUJI_NATIVE_DIR` is set. `native-build.yml` has no push/PR trigger at all — native changes get CI only
     from a `workflow_dispatch` dry run or the `native-v*` tag.
   - **Thread policy**: `n_threads=0` (default) resolves to `min(hardware_concurrency, 12)` —
     `ggml_barrier()` spin-waits with no yield, so at `n_threads == nproc` timing turns unstable
     (1.2-4.3x run-to-run spread measured at nproc=20 on GB10 vs. ~1.03x at the 12-thread knee;
     a 10-core M4 never crosses it); `SOKUJI_NATIVE_THREADS` overrides (read by `electron/engine/native.ts`). A GPU TTS load runs one discarded warm-up `synth()`
     (skipped for CPU and the three voice-required families) to pay the driver's
     one-time pipeline-compile cost at load, not on the user's first utterance.
   - **Voice rules** (`VOICE_REQUIRED_FAMILIES` in `electron/engine/catalog/`, consumed by `electron/engine/tts/backend.ts`):
     `qwen3_tts`/`omnivoice` are clone-only (reference clip + its transcript) and `index_tts2`
     needs the clip only — for all three a bare `synth()` with no `set_voice()` raises a clean
     error before reaching the native layer. `pocket_tts` gets its first listed preset (`alba`)
     applied automatically at load, since it also has no working default. `moss_tts_nano`,
     `supertonic`, `voxcpm1`, `voxcpm2` and `irodori_tts` synth with nothing set.
     `moss_tts_nano` alone samples its stop decision rather than greedy-argmax (R23) — same
     seed, so still build-reproducible.
   - **Known gaps**: no real M1/M2/M3 Metal hardware has run this suite (only an M4 — the
     architectural Apple7/Apple6 capability gates are what R36 relies on instead);
     `moss_tts_nano`'s bf16-on-Vulkan peak (1.228) clips, likely R23 sampling variance,
     unconfirmed; `qwen3-tts-1.7b`'s bf16 rung was never loaded (only 0.6b was); a Metal
     init can stall on a CI macOS VM (the system shader-compiler service never answers; the addon's log-sink tests
     use a CPU-only module dir for that reason) — a real-Mac check and an init timeout with CPU fallback are open.
   - **Renderer clients** (`src/lib/local-inference/native/`): `SidecarConnection` and
     `NativeTtsClient` take a clock; Local Native's seams (`src/providers/local_native/engines.ts`)
     hand them the run's, so every timeout of a session runs on the request's clock.

7. **LAN caption sharing** (spec: `docs/superpowers/specs/2026-10-04-lan-caption-sharing-design.md`)
   - Desktop only. `src/lib/share/publisher.ts` mirrors the conversation view (reset by
     `ConversationSet.onReset`) over IPC to `electron/caption-share.js`, which runs a Node
     `http` server (`caption-share-server.js`, ports 7788–7797) pushing SSE to viewers.
   - The viewer and projector pages are the second Vite input `viewer.html` (`src/viewer/`):
     strings are the `viewer` subtree of each catalog, compiled in through the generated
     `src/viewer/strings.generated.ts` (`node scripts/gen-viewer-strings.mjs` after editing any
     `viewer.*` string; a test fails on drift); they load nothing from another origin and never
     import analytics. `scripts/check-viewer-bundle.mjs` checks a build, and
     `scripts/dev/caption-share-demo.mjs` serves a build with sample captions for a look.
   - Nothing about sharing is persisted; the host panel is `src/components/CaptionShare/`.

8. **Readings** (spec: `docs/superpowers/specs/2026-10-15-pronunciation-ruby-design.md`)
   - A switch per surface in the display popover shows the pair target's language as ruby:
     pinyin (`pinyin-pro`), kana (Mecari built to WebAssembly, in a worker), Korean RR and
     Russian/Ukrainian Latin (`src/lib/reading/`). View-only: never on `Row`, TTS or exports.
   - Mecari's wasm (`src/lib/reading/ja/vendor/mecari/`, 3.8 MB) ships in every build: browser
     stores take a wasm fetched at run time for remotely hosted code (`npm run check:reading-assets`
     fails a build without it). It is committed, built by `scripts/mecari-wasm/build.sh` from a pinned
     google/mecari commit plus the patch and entry point beside it (Bazel's modules pinned by the
     `MODULE.bazel.lock` there; after a Mecari bump `MECARI_LOCKFILE_MODE=update build.sh --install`
     writes it anew); `.github/workflows/mecari-wasm.yml`
     rebuilds it and fails when the result differs from the committed file. Its readings model is data:
     Mecari's release, served as gzip from `sokuji.kizuna.ai/models/reading-ja/<version>/`
     (sokuji-backend's R2 bucket `sokuji-models`; `web/scripts/models-bucket.mjs` lists and uploads
     the files), inflated while downloading, checked by the inflated model's size and SHA-256 (gzip's
     bytes depend on the compressor), and kept in `sokuji-models` (`src/lib/reading/ja/readingModel.ts`).
     A model bump is a new version in the path, with its size and hash, in both repos; the backend
     never removes or rewrites a file: an older app release still fetches the file it pins (releases
     up to 0.56.x: Lindera's IPADIC zip under `/reading/`, which the phone app downloads too).
   - `furigana.ts` and `readingRules.ts` are shared with the phone app, which runs Lindera with IPADIC
     natively: keep `JaToken` and `furigana()` engine-neutral.

9. **Screen context** (`src/lib/screen/`, spec
   `docs/superpowers/specs/2026-10-22-qwen-screen-context-design.md`): a chosen window, tab or
   screen sampled at 1 fps into JPEG frames for the Qwen adapter (`StartRequest.frames`); the
   sampler owns change detection, keep-alives and the lost state; `electron/capture-sources.js`
   lists desktop sources, `src/lib/screen/tabStream.ts` shares one tab capture between audio and
   video; the chip in `PanelFooter` is the cue.

## Important Patterns and Conventions

### Code Organization
- `src/components/` - Functional React components with TypeScript
- `src/stores/` - Zustand state management stores
- `src/providers/<id>/` - One folder per provider: definition, adapter, `Settings` view
- `src/lib/contract/`, `src/lib/provider/`, `src/lib/session/` - The client contract, the
  definition's types, the runner
- `src/services/` - The settings service; Local Native's old client and descriptor
  (`clients/`, `providers/`, `interfaces/`), compiled and unreachable until kizuna-ai-lab/sokuji#578's
  live test, beside four shared leaves the new code takes (`ProviderConfig`, `astGuard`,
  `tutorialUrls`, `ISettingsService`), which stay or move when the old path is deleted
- `src/lib/audio/` - The runner's sources (`capture/`) and the page's playback
- `src/lib/modern-audio/` - The recorders (`ModernAudioRecorder`, the participant recorders)
  and the echo monitor
- `src/utils/` - Shared utilities including environment detection
- `src/contexts/` - React Context providers (UserProfileContext, PostHogContext)

### Error Handling

All API calls are wrapped in try-catch, and features degrade gracefully when
unavailable. Where a caught failure is *recorded* is decided here, once, rather
than at each call site:

**Record it with `reportError` / `reportWarning` from `src/lib/diagnostics/report.ts`,
never with `console.error` / `console.warn`.** One call writes both surfaces: the
console line fires synchronously with the raw `cause` (developer surface, keeps
the stack), and a redacted one-sentence message reaches LogsPanel one microtask
later (user-diagnostic surface — only while diagnostic logs are switched on in
Help, which they are not by default; English, pasted into bug reports). The deferral makes it safe to call from any stack, including a Zustand
getter React reaches during render.

```typescript
import { reportError, reportWarning, describeCause } from '../lib/diagnostics/report';

reportError('SettingsStore', `Failed to load settings: ${describeCause(error)}`, { cause: error });
reportWarning('AudioStore', 'No real microphone available', { dedupeKey: 'mic.missing' });
```

- **Severity.** `error` = what the user asked for did not happen. `warning` = it
  happened or will (a fallback ran, a retry is pending, state is in memory but
  unpersisted). `info` is not a failure — leave it on `console.info`.
- **The message is a string, always.** `Message<T>` rejects `any`, `unknown`,
  `string | undefined` and objects, so a parsed response body cannot become a log
  line. The caught value goes in `cause`, which never leaves the console. Use
  `describeCause(err)` for one readable sentence from any thrown shape.
- **`report()` never shows UI.** A failure the user must act on becomes state on
  the owning store and a component renders it — LogsPanel exists only while
  diagnostic logs are on (Help, off by default; `logStore` records nothing
  otherwise), so it is never the surface a user relies on.
- **Don't record the same failure twice.** If it already reaches the panel by
  another route (an adapter's `failed` or `degraded` event, a start the runner
  reports, `validationMessage`, a provider's notices), add nothing.
- **Inside an adapter session** (`src/lib/contract/adapter.ts`), adapters never
  call `report()` and never `console.*` — only the runner knows which leg an
  adapter serves. Pick by what the failure did to the session:
  - `events.failed({ message, code?, cause? })` — the session is broken. L1 files
    an error notice on the leg, the run ends, and the runner tracks `api_error`.
  - `events.degraded({ code, message, cause? })` — the session continues,
    degraded: a frame that would not parse, one utterance that could not be
    transcribed, TTS falling back. `code` comes from `CLIENT_DIAGNOSTICS`
    (`src/lib/diagnostics/clientDiagnostics.ts`), which also decides the notice's
    severity, so an adapter never picks one; L1 files it once per window, and the
    runner tracks `api_error`.
  - `events.frame(...)` — wire traffic for the Logs panel, not a failure.
  - a `start()` that rejects (an `AdapterStartError` carries a notice code) — the
    session never started; the runner reports it once, for whichever leg it was.
  `src/providers/sessionSide.consistency.test.ts` holds every adapter's session side
  off the stores and the reporter, and its timers on the request's clock;
  `src/lib/diagnostics/consoleLedger.consistency.test.ts` holds `src/providers` to no
  `console.error` / `console.warn`. Local Native's old `IClient`, unreachable and kept
  until kizuna-ai-lab/sokuji#578's live test, keeps the same rule through `handlers.onError`,
  `handlers.onDiagnostic` and `handlers.onRealtimeEvent`.
- **Hot paths** (per-audio-chunk, per-frame, per-poll-tick) never log per
  occurrence: return silently, or report the ok → failing transition. Bursts pass
  `dedupeKey`; the panel throttles per key on a 5s window while the console still
  sees every call.
- **Secrets are redacted at the sinks** (`logStore.addLog`, `sanitizeEvent`) from
  one list in `src/lib/diagnostics/redact.ts`, shared with PostHog error tracking.
  Panel text is clipboard-exportable, so this is not optional.
- **Contexts that cannot import the store** — web workers, AudioWorklets,
  `extension/`, `electron/` — keep their existing message/IPC channel,
  and the renderer-side caller reports. They are outside this policy.
- **`src/stores`, `src/services` and `src/contexts` are finished**: they contain no
  `console.error` / `console.warn`, and `consoleLedger.consistency.test.ts` fails if
  one comes back. Elsewhere (`src/components`, `src/lib`, `shared/`) the remaining
  calls are tracked file-by-file in that same test and lowered in dedicated PRs,
  not in passing. Those counts are exact: removing a call means lowering its row in
  the same diff. See `docs/superpowers/specs/2026-08-25-diagnostics-reporting-design.md`
  for the full design (#441).

### Platform-Specific Code
Use centralized utilities from `src/utils/environment.ts`:
```typescript
import { isElectron, isExtension, isWeb, getEnvironment } from '../utils/environment';

// Preferred: use centralized detection
if (isElectron()) {
  // Electron-specific code
} else if (isExtension()) {
  // Browser extension code
}

// Get backend URL (respects VITE_BACKEND_URL env var)
import { getBackendUrl, getApiUrl } from '../utils/environment';
const apiUrl = getApiUrl(); // https://sokuji.kizuna.ai/api
```

### Zustand Store Patterns
```typescript
// Using optimized selectors (preferred - prevents unnecessary re-renders)
const textOnly = useTextOnly();
const setTextOnly = useSetTextOnly();

// Direct store access for multiple values
const { uiLanguage, textOnly } = useSettingsStore();

// Subscribing to changes outside React
useSettingsStore.subscribe(
  (state) => state.textOnly,
  (textOnly) => console.log('Text only changed:', textOnly)
);
```

### Audio Handling
- Capture through the runner's sources (`src/lib/audio/capture/`, the microphone over `ModernAudioRecorder`); play through `src/lib/audio/playback.ts`
- Audio playback uses queue-based system with event-driven processing
- Passthrough: the microphone's processed voice, under the translation, into the meeting (the virtual output) on its own `passthrough` feed (`src/lib/audio/routes.ts`); off by default, its volume `audioStore`'s `realVoicePassthroughVolume`, default 0.2 — the settings show 20%, on a 0–60% slider; its switch and slider are the Passthrough sub-row of Translation the other side hears in the Speech block (hidden in face-to-face), greyed and silent while Translation the other side hears is off — except while my side's Translate is off (per-side Translate): then Passthrough follows its own switch and volume, so a meeting listening to the virtual microphone still hears me (`mineTranscribesOnly` in `routes.ts`)
- AudioWorklet preferred for processing, falls back to ScriptProcessor for compatibility
- Echo cancellation on by default, requesting the `'all'` mode (every sound the system plays, a meeting app's far end included — `AUDIO_CONSTRAINT_PROFILES` in `src/lib/config/performance.js`); Chromium 141+ grants it on Windows and macOS and falls back to `true` on Linux, an older browser reads the string as `true`, and `track.getSettings().echoCancellation` (logged at `begin()`) says which took effect. The Echo Cancellation control under Noise Suppression (`audioStore.echoCancellationMode`, `audio.echoCancellationMode`; Windows and macOS only — Chromium on Linux has no `'all'`) can ask for `true` instead ("Sokuji only", or "Browser only" outside Electron): a loopback microphone such as BlackHole carries system playout, which `'all'` cancels to silence. A change mid-session reopens the microphone (`openMic`'s `follow`)

## Testing and Quality

### Testing Framework
- Vitest for unit testing
- Test files colocated with components (*.test.tsx)
- Global test setup in `src/setupTests.ts`
- jsdom environment for component testing

### Code Style
- TypeScript for type safety (strict mode enabled)
- English-only for all comments and documentation
- Conventional commit format for git commits
- SASS for styling with deprecation warnings silenced

## Build Configuration

### Vite Configuration
- Development server on port 5173
- Output to `build/` directory
- Base path relative for both Electron and extension
- Source maps enabled for debugging

### Environment Variables
- `VITE_BACKEND_URL`: Backend API URL (default: `https://sokuji.kizuna.ai`)
- `VITE_ENABLE_KIZUNA_AI`: Enable Kizuna AI provider in production (`true`/`false`)
- `VITE_ENABLED_PROVIDERS`: the comma-separated ids of the `flagged` providers a release
  offers (`enabledProviderIds` in `src/utils/environment.ts`, read by `isPresent`);
  development builds offer every flagged provider regardless, and a definition's tester
  switch offers it on one device. No provider is flagged at present: Local Native
  (`local_native`) is offered like the others, on the desktop.
- `VITE_ENABLE_LOCAL_NATIVE`: gates only Local Native's old path (its descriptor in
  `ProviderConfigFactory`); unset in releases. It goes with the old path.
- Environment detection via `src/utils/environment.ts`

### TypeScript Configuration
- Target ES2020
- Strict mode enabled
- Module resolution: bundler
- JSX: react-jsx

### Electron Forge Configuration
- Packaged with ASAR
- Icons and branding in `assets/` directory
- Debian package maker for Linux distribution
- Automatic pruning of unnecessary files in production

## Dependencies

### Key Libraries
- **zustand**: State management with `subscribeWithSelector` middleware
- **@floating-ui/react**: Advanced tooltip positioning and floating elements
- **i18next & react-i18next**: Internationalization framework
- **openai** (dev): the OpenAI SDK, for its realtime wire types (`openai`, `openai_translate`)
  and the socket `src/providers/openai/wire.oracle.test.ts` checks the hand-written wire against
- **@google/genai** (dev): the Gemini SDK, the same way: its server types, and the socket
  `src/providers/gemini/wire.oracle.test.ts` checks the wire against
- **better-auth**: Authentication library for user sessions
- **lucide-react**: Icon library
- **ws**: WebSocket client for the development wire probes (`scripts/dev/wire-probe/`)

### Internationalization
- Complete translations in 30 locale catalogs (`src/locales/*/translation.json`)
- English fallback for missing translations
- Language detection via i18next-browser-languagedetector
- **UI Language Quick Access**: 12 most common languages directly available

## Common Development Tasks

### Adding a New AI Provider
What the spec's "What adding a provider then touches" lists
(`docs/superpowers/specs/2026-09-22-client-contract-design.md`), as the Stage 2 ports landed:
1. One folder, `src/providers/<id>/`: `provider.ts` (the definition, typed by
   `src/lib/provider/types.ts`, its units and session hooks by the run contract,
   `src/lib/run/types.ts`: settings with their defaults — and `legacyKeys`/`migrate`
   when it reads keys an older build stored — credentials, languages, its `units`, `check`,
   `session`), `adapter.ts` (the L0 client, `src/lib/contract/adapter.ts`, passing the
   conformance suite `src/lib/contract/conformance.ts`), its `Settings` view, and tests.
   A provider that speaks in a chosen voice also gives a `VoiceSummary` (each spoken leg's
   voice by name, drawn under its Speech row as a link to `#voice-settings-section`, which
   its voice field carries). One whose voices are picked in its engine's TTS slot also sets
   `voicesInEngine: true` (local inference), and its voice line opens that slot.
2. One line in `src/providers/registry.ts`, whose order is the picker's, and the order
   tests: `registry.test.ts` pins the whole list, and a neighbour's `provider.test.ts`
   may pin its place. `src/providers/sessionSide.consistency.test.ts` holds its adapter
   automatically (it walks every `src/providers/*` folder); pin its session side there, as
   the ports did. An end-to-end service declares its one session as a whole unit
   (`units: [wholeUnitOf({...})]`, `src/lib/plan/wholeUnit.ts`) and sets `endToEnd: true`,
   unless its text-only session asks the vendor for text alone and makes no audio (OpenAI
   Realtime, Doubao AST 2.0, Qwen LiveTranslate): then it leaves `endToEnd` off, its
   transcription and translation go together and another provider's voice may read them,
   and `capsOf.test.ts` lists it among the whole-unit providers that are not end to end.
   What its units say of their delay is all the latency trial (`src/lib/trial/`) knows of it, which
   has no code per provider: the capabilities `appCuts` (the app cuts the sentences, so its turn-detection settings are
   offered) and `speedLimit`; `oneConnection`, when a run of both sides can go over one connection; `latencySettings`, those of its settings in effect that change the delay,
   in the order to try them (`suggest: false` until a measurement shows the effect; pin the list in
   `src/providers/latencySettings.test.ts`, which checks each against the defaults, its control's
   target and its label); `streams`, when `boundaries` does not tell whether the service really never
   cuts the speech (Gemini: by model). An adapter or voice that itself asks an engine for speech also
   sends `speechPiece`, once per piece when the piece ends, with the run clock's times (`SpeechPiece`,
   `src/lib/contract/adapter.ts`; the speech conformance suite checks their order). A service that
   speaks by itself sends none.
3. `providers.<id>.name` and `.description` in the 30 locale catalogs — only when new.
4. The extension manifest, when it uses a host the manifest does not list yet: MV3
   declares hosts statically (`host_permissions`, and the CSP's `connect-src`).
5. When it is flagged, its id in `VITE_ENABLED_PROVIDERS` at release.
`registry.test.ts`'s invariants fail loudly on anything missed. Local Native is registered
here like every other provider; only its old path (`src/services/`, `ProviderConfigFactory`)
waits for deletion after kizuna-ai-lab/sokuji#578's live test.

### Adding a native model or TTS family

The native stack has three rosters, all in `electron/engine/catalog/` (`asr.ts`, `translate.ts`, `tts.ts`): ASR cards
(`ASR_MODELS`, one `_tc_row(...)` each), translation cards (`TRANSLATE_MODELS`,
`llmTranslateRow(...)` plus `GGUF_SOURCES`) and TTS cards (`TTS_MODELS`, `_tts_gguf_row(...)`).
Every card carries a `graph_family`, the key the op-coverage gate looks up in the recordings
baked from `native/src/ops/<stage>-<family>.ops`. For TTS it is the audio.cpp family name. For
ASR it is what `sk_asr_caps.arch` reports, i.e. the GGUF's `general.architecture` — read it with
`gguf_header.read_header(path).architecture`, never from the transcribe.cpp `src/arch/` directory
name (four differ: `cohere_asr`, `granite_speech`, `granite_speech_nar`, `granite_speech5_ctc`
— directory `granite5_ctc`). For translation it is
llama.cpp's `general.architecture` (`qwen2`, `qwen3`, `qwen35`, `gemma3`, `llama`,
`hunyuan-dense`, `lfm2`). A recording is per (stage, family), not per card; a missing ASR or translation
recording is a pass-through, and only the `tts` stage ever refuses a rung
(`planner._ABORTS_ON_UNSUPPORTED`). Model names and rung ids cross the wire as plain strings:
none of the cases below touches a locale, a renderer enum or `wire_schema.json`. Byte counts in
every row are the exact Hub file sizes: `python benchmark/qwen3-asr-webgpu/hub_sizes.py <org/repo>
<out.json>` writes every file's exact byte count to `<out.json>` (its console line is rounded MB —
never copy that); nothing re-checks them at runtime, so a wrong number is what the user sees.

> **Python names in the cases below.** These recipes were written when the catalog and planner were Python
> (`sidecar/sokuji_sidecar/`). They are now TypeScript under `electron/engine/` (`catalog/{asr,translate,tts}.ts`,
> `planner.ts`, `accel/`, `ggufHeader.ts`), ported row for row; read `_tc_row`, `_tts_gguf_row`, `test_catalog.py`,
> `test_tts_backend.py` and `test_accel.py` as the matching code and tests there (`catalog/catalog.test.ts`,
> `tts/backend.test.ts`, `accel/accel.test.ts`). Anywhere a case says "sidecar tag" or "wheels", the release is now
> a native tag plus a refresh of `nativeVersion` and `scripts/native-archives.json`. Rewriting the cases line by
> line is open (ledger: engine-switch, Task 5).

**An ASR model of an architecture already compiled in** — catalog only, ships with the next app release:
1. One `_tc_row(...)` in `ASR_MODELS`: `repo` must be `handy-computer/<x>-gguf`; `quants` keys
   are limited to `F16`/`Q8_0`/`Q6_K`/`Q5_K_M`/`Q4_K_M` and `default` must be one of them — any
   other key, or a default not in `quants`, makes `_tc_row` raise `ValueError` at import
   (which aborts collection of the whole sidecar suite; pinned by
   `test_tc_row_rejects_a_quant_key_outside_the_ladder`); `backend="native_asr_stream"`
   only for a streaming arch; `tiers=_TC_GPU_TIERS` when the model cannot run on CPU; `arch=`
   per the rule above. `asr_models()` re-sorts by `sort_order`, so place the row anywhere.
2. `sidecar/tests/test_catalog.py::test_roster_is_wer_ranked` pins the card count and the
   recommended count — bump them; add a `test_<card>_row` in the shape of `test_qwen3_asr_row`.
3. The only check of the `arch=` string: cache the GGUF under `~/.cache/sokuji-native-tests/`
   and add a `(file, card_id)` pair to `test_asr_graph_family_matches_native_arch` (it skips
   without the file, so CI never sees it).
4. A language code the picker does not emit needs an alias in
   `src/lib/local-inference/native/nativeCatalog.ts` `LANG_ALIASES`, or the card is silently
   marked incompatible. Nothing else in the renderer enumerates ASR cards.

**An ASR architecture new to Sokuji**: first check that the pinned transcribe.cpp registers it
(`ls native/build/cpu/_deps/transcribe-src/src/arch/`; some compiled-in archs have no card, e.g. `sortformer`, a
diarization arch, not ASR). Otherwise it is a
pin bump first: `GIT_TAG` and `SOKUJI_TRANSCRIBE_VERSION` in `native/cmake/upstreams.cmake`, the
anchors in `native/patches/transcribe.cpp.json`, the `transcribe=<version>` literal in
`native/tests/test_common.cpp` and `ev["transcribe"] == "<version>"` in
`native/python/tests/test_sokuji_native.py`, then `native/README.md` "Bumping a pin" end to end
and a `native-v` release. Then the card as above. An op recording is optional for ASR
(diagnostics only): `record_ops … asr <arch> …` on the CPU record tree (`-DSOKUJI_RECORD_OPS=ON`,
see the TTS steps for the driver) writes `native/src/ops/asr-<arch>.ops`; its header says
`recorded-on: gpu` because the recorder device advertises itself as one — leave it. Land it in
ONE commit with its `CASES[]` row in `native/tests/test_ops_coverage.cpp`, the export in
`native/ci/ops-env.sh` and, if CI should gate it, the env var, curl line and cache key in
`.github/workflows/native-build.yml` (a `CASES[]` row whose env var is set but has no `.ops` fails
the gate; with the env var unset the row is silently SKIPPED, so the CI env var is what gives it
teeth).

**A translation model** — catalog only (TypeScript names; this case is rewritten for the port). In
`electron/engine/catalog/translate.ts`: add each `'<card_id>|<quant>': [repo, exact filename]` to `GGUF_SOURCES`
FIRST (`ggufArtifact` throws on a missing pair at import), then one `llmTranslateRow(...)` in `TRANSLATE_MODELS`, in
`sortOrder` order (renumber the rows after it):
- `family` — a key of `STRATEGIES` in `electron/engine/translate/strategies.ts`: `qwen` for any ChatML template
  (EuroLLM, Index-Translate), `hunyuan` for the 7B Hunyuan cards, `hunyuan-1.8b` for the 1.8B ones (llama.cpp's
  formatter takes their template for the VL one and drops the assistant turn, so the strategy renders it and calls
  `complete()`), `gemma` (TranslateGemma), `plamo` (PLaMo 3 Translate's tag format), `lfm2-enjp` (LFM2 EN↔JA's fixed
  system line), `milmmt` (MiLMMT-46's plain-text prompt, its own language names). A model whose template llama.cpp cannot render, or that needs a fixed input format, gets a new
  strategy, not a catalog flag; prefer rendering the prompt yourself (`complete()`) to trusting the formatter's
  template detection.
- the thinking flags: `disableThinking` for `<think>` models (Qwen3.5, Index-Translate), `appendNoThink` only for
  plain Qwen3.
- `arch` — llama.cpp's `general.architecture` (`(await readHeader(path)).architecture`, `ggufHeader.ts`).
- `altQuant` — `null` for a model published in one quant only.
- `languages` — the model's own list in the app's codes when it is narrower than the picker
  (`getLocalInferenceLanguages()`); `['multi']` otherwise. The renderer offers the card for a pair only when both
  languages are in it, in either direction.
- `license` — for anything but a permissive licence (`LFM_LICENSE`, … in `ttsOverrides.ts`; `PLAMO_LICENSE` in
  `translate.ts`); the consent dialog gates the download on it, quoting `notice` verbatim. A licence that requires a line
  in the user interface ("Built with PLaMo") sets `credit`, shown verbatim on the card.

A strategy that ignores the app's prompt (`honoursCustomPrompt: false`) needs its card id in `TEMPLATE_OWNS_PROMPT`
(`src/lib/local-inference/native/nativeCatalog.ts`), or the settings offer a prompt box whose text is dropped;
`catalog.test.ts` "the renderer knows which cards ignore a custom prompt" checks the two agree. Then in
`catalog.test.ts`: the card id in `POST_PORT_TRANSLATE`, any change to a ported card in `TRANSLATE_SINCE_PORT` (and in
`characterization.test.ts` when it changes a plan's config), the row count, the sort-order list, and a pinned test of
the row. Context is fixed at 4096 (`translateLoad` is called without `nCtx`); a model that needs more is a new card
field, not a catalog edit. A recording (`translate-<arch>.ops`, flash_attn on and off merged) is optional; only `qwen3`
has one.

Run the opt-in real-model check after adding a card AND after any llama.cpp bump — a chat-template change only shows
up there: cache the card's default GGUF, then
`SOKUJI_RUN_TRANSLATE_MODEL=1 SOKUJI_NATIVE_DIR=$PWD/resources/native npx vitest run electron/engine/translate/engine.test.ts`
(every cached card, en↔ja on the default prompt; uncached cards skip).

**A TTS family** — native + sidecar, needs a `native-v` release and a real GPU box. Fix the card
id first: the test model lives at `~/.cache/sokuji-native-tests/tts/<card-id>/` (one GGUF) and
every gate keys on that path.
1. Native: the family must be in the pinned audio.cpp (else a pin bump first: `GIT_TAG` and
   `SOKUJI_AUDIOCPP_VERSION` in `native/cmake/upstreams.cmake`, the anchors in
   `native/patches/audio.cpp.json`, the `audiocpp=0.8.2` literal in `native/tests/test_common.cpp`
   and `ev["audiocpp"] == "0.8.2"` in `native/python/tests/test_sokuji_native.py`, then every
   existing TTS recording re-recorded and the parity reference rebuilt). Add it to
   `AUDIOCPP_MODELS` in `native/cmake/upstreams.cmake` and a `kFamilies[]` row in
   `native/src/sk_tts.cpp` (streaming, clones, transcript_required, default rate, sample_decode,
   strict_options — read off audio.cpp's `src/models/<family>/` sources (moss_tts_nano's sit one
   level down, `src/models/moss/moss_tts_nano/`), or `src/community_models/<family>/` for a
   community model such as voxcpm1, not the model card;
   check `build_request` for a family that takes its language as a request option or validates
   options against its spec). Add the env var, a `NEW_CPU_TTS_FAMILIES` row and a
   `GPU_TTS_FAMILIES` row (+ `GPU_TTS_BF16_ENV` if a bf16 rung ships) in
   `native/python/tests/test_sokuji_native.py`, and the export in
   `native/ci/ops-env.sh`. Build the CPU lane and run the CPU synth cases: this is where you learn
   whether a bare `synth()` works (→ `VOICE_REQUIRED_FAMILIES`), whether a preset must be applied
   at load (→ `tts_backend._DEFAULT_PRESET_FAMILIES`, `tts_voices._LOAD_FREE_PRESETS`) and
   whether the family rejects request options.
2. Record on a real GPU (GB10 Vulkan or M4 Metal), never on the CPU tree — audio.cpp builds a
   different graph on a host backend, so a CPU recording refuses ops the GPU is never asked for:
   `cmake -S native -B native/build/record-vk -DSOKUJI_GPU=vulkan -DSOKUJI_RECORD_OPS=ON &&
   cmake --build native/build/record-vk -j`; a clone-only family first joins `needs_voice` in
   `native/tests/record_common.h`; then `native/build/record-vk/lib/record_ops
   native/build/record-vk/lib tts <family> <model-dir> native/src/ops/tts-<family>.ops
   <supertonic-dir>` — the header must read
   `# recorded-on: vulkan` (or `metal`). In the SAME commit: the `CASES[]` row in
   `native/tests/test_ops_coverage.cpp`, and in `native/tests/test_common.cpp` the `n_tts` and
   `n_swept` counts and the `want[]` roster — the counts iterate the baked blobs, so a tenth
   `.ops` without them fails CTest on every lane. Rebuild the same tree after the `.ops` lands (the
   glob is `CONFIGURE_DEPENDS`, a rebuild suffices), then gate: `bash native/ci/ops-env.sh ctest
   --test-dir native/build/record-vk -R test_ops_coverage`. CI runs that gate CPU-only and with
   supertonic and moss only; a new family's recording is proven on the fleet, not in CI.
3. Sidecar: one `_tts_gguf_row(...)` (quants with the exact `lfs.size` bytes from the
   `audio-cpp/audio.cpp-gguf` tree, languages from audio.cpp's `model_specs/<family>.json`);
   `VOICE_REQUIRED_FAMILIES` only if a bare synth raises — families that clone but speak with
   nothing set stay out. The card starts cpu-only (`_TTS_TIERS`): carve it out of
   `test_tts_quant_ladder_shape` the way `NEW_2026_09_03_TTS_CARD_IDS` once did, and add it to
   `_TTS_TIER_OVERRIDES` with its measured RTF table only after step 4. Tests: `test_catalog.py`
   (`TTS_CARD_IDS`, the card count, the voice-required tuples, a per-card shape test),
   `test_tts_backend.py` (an R16 gated or not-gated case), `test_accel.py` (`voice.required` on
   the wire if required). `test_every_tts_family_has_an_op_recording` is why step 2 comes first.
4. Fleet: `SK_TEST_TTS_GPU=1 SK_TEST_TTS_<FAMILY>_DIR=… pytest native/python/tests -k
   tts_synthesises_on_a_gpu_device` on GB10/Vulkan, the RTX 4070 SUPER and the M4, with the wheels
   from a `native-build.yml` dry run; optionally a loopback leg in
   `sidecar/tests/test_tts_engine.py` and a parity case. Only then the GPU tiers.
5. Prose nothing guards: the family lists and counts in `native/README.md`, the native bullets in
   this file (nine families, voice rules), the device-profile spec's §3.2.1, and the comments in
   `native/include/sokuji_native.h` and `src/lib/local-inference/native/nativeProtocol.ts`. Two
   renderer values to check: the per-card `MODEL_CLIP_LIMITS` in
   `src/lib/local-inference/native/nativeVoiceStores.ts` (reference-clip ceiling) and the single
   global `TTS_ASSUMED_RTF` in `NativeTtsClient.ts` (raise it if the family is slower than
   index_tts2 on CPU).
6. Release, in the order the Versions bullet fixes: native version + tag → archives → `nativeVersion` and
   `scripts/native-archives.json` in one commit → an ordinary app release.

**A quant rung or weight dtype**: add it to the card (ASR: the `quants` dict AND the order tuple
inside `_tc_row`; translation: `_GGUF_SOURCES`, and widen `_llm_translate_row` for a third rung;
TTS: the `quants` dict) and give it a `RUNG_FALLBACK_DTYPES` entry — weight-capable ggml
spellings only (`q4_K`, not `q4_k_m`); a rung without one silently queries coverage over `{f32}`.
If the `q4_k_m` set changes length, `WIDEST_FALLBACK` in `native/cmake/gen_ops_data.py` moves with
it (`test_widest_fallback_matches_gen_ops_data`); the generated `static_assert` against
`SK_OP_COVERAGE_MAX` is the hard cap, and raising that is an ABI change. A dtype ggml 0.25 lacks
is a ggml pin bump; one it has but `gguf_header.GGML_TYPE_NAMES` lacks is one dict entry. No new
recording is needed — WEIGHT expands over the caller's dtype set at query time — unless the test
cache is repointed at the new rung's file, which drifts `dtypes-in-file` and forces a
re-recording. Update the per-card pins in `test_catalog.py`, the rung tuple in
`test_rung_fallback_sets_cover_cached_ggufs`, and regenerate the affected
`test_characterization.py` rows. A GPU-tiered TTS rung earns its tiers the way bf16 did: fleet
run first.

If prose and code disagree, the code wins: `gguf_header.read_header` for `arch=`,
`_TTS_TIER_OVERRIDES` for which families have GPU tiers (all nine, since 2f2b28bc), the
`# recorded-on:` header of a `.ops` file for where it was recorded. The comments that used to contradict these were
corrected on 2026-09-05.

### Modifying Audio Pipeline
1. Audio processing modules in `src/lib/modern-audio/` (the recorders; TypeScript) and `src/lib/audio/` (sources and playback)
2. Test with both regular and passthrough audio
3. Ensure echo cancellation is working properly
4. Handle browser security restrictions and permissions
5. Test AudioWorklet and ScriptProcessor fallback paths

### Debugging Audio Issues
- Check DevTools console for audio errors
- Verify device permissions granted
- Test echo cancellation settings in browser
- Monitor LogsPanel for real-time diagnostics
- Check AudioWorklet/ScriptProcessor processing callbacks
- Watch for infinite loops in device switching - use deviceId in React dependencies, not device objects
- Verify audio context state (suspended/running)

### Reporting UI Bugs (React Grab, development builds only)
- `npm run dev`, `npm run electron:dev` and the extension's dev build load React Grab before React
  (`vite.react-grab.ts` → `src/dev/reactGrab.ts`); release builds contain none of it.
- Press Ctrl+Shift+G (⌘⇧G) to start picking, point at an element, click it; the same keys stop picking. The
  clipboard gets the element and the components that rendered it, e.g. `in SetupWizard (at SetupWizard.tsx:226:10)`: the line where
  that component placed the next one. Every `.tsx` base name is unique, so `git ls-files '*/SetupWizard.tsx'` finds it.
- In the extension's dev build the components come without lines: React Grab maps positions through source maps it
  fetches over http(s) only, and extension pages are `chrome-extension://`.
- No version check is sent to react-grab.com (`telemetry: false`), and its open-file action stays local. The only
  outside request it makes is its UI font from fonts.googleapis.com.

### Dynamic Audio Device Switching
1. Recording devices can be switched during active sessions without interrupting the session
2. The microphone source (`openMic`, `src/lib/audio/capture/mic.ts`) reads its device and
   noise suppression live (`MicSettings`, bound to `audioStore` in `src/lib/audio/appCapture.ts`);
   when the device changes it ends the recorder and begins it again on the new one
3. A switch in flight finishes before the source stops; a switch that fails ends the source
   with its reason
4. Important: Use `selectedInputDevice?.deviceId` string in React dependencies, not the full device object

## UI Components

### Main Components
- **SpeechOutputSection** (`src/components/Settings/sections/SpeechOutputSection.tsx`, on the settings page's device categories, `src/components/SettingsPage/DeviceCategories.tsx`): the Speech block — who hears what, each row with its own output device and channel; `textOnly` shows inverted as Translation the other side hears, the monitor as I hear it too, the participant-speech switch as Translation I hear. The mode popover's rows mirror the Speech block (a pick in an outlet row writes the outlet and never flips its switch); the face-to-face ears strip and the conversation's ear tags read the outlets (a centred outlet gives no tag); the wizard's Both scenarios write Translation I hear (voice on, text off). Sentence segmentation is hidden and held at Off while `SENTENCE_SEGMENTATION_SHOWN` in `settingsStore.ts` is false
- **ModelsPage** (`src/components/SettingsPage/ModelsPage.tsx`, Local models and storage): where Local Native is offered (the desktop) it shows the two engines' libraries as tabs, the native engine first and opened first (`NativeModelsGroup.tsx`: its engine card and each stage's models under the anchors `native-models-asr|translation|tts`), then the WASM/WebGPU engine (LocalInference's own list, anchors `models-asr|translation|tts`). Each tab's label says how many models its library holds and what they take. The helper models and the imported voices sit under the tabs, shared by both, with a link to them at the page's head. Switching a tab only changes the list: it never changes what a session runs on. A finished native download says where to choose the model (Languages and line-up) and changes nothing itself. A navigation target opens the tab its anchor is in. Elsewhere (the extension, or Local Native not offered) the page is the one list it was. Where both engines are offered, Accounts and keys has one row for each, and their names read "This device (Native)" and "This device (WASM/WebGPU)" (`providerNameKey`, `src/providers/nameKey.ts`); no "Recommended" label goes on either: that label is for Kizuna AI's own service.
- **Importing a native model by hand** (`NativeImportModal.tsx`, the Import button on a native card; engine side `electron/engine/models/import.ts`, the `model_files` and `model_import` messages, the `native-models:pick-files` IPC): the window names the file(s) the card is made of and where each is published; the person downloads them and chooses them in the system's Open dialog; the engine checks that each is the file named, a GGUF with a readable header, and — where `@handy-computer/models` lists its hash — the published bytes, then puts it in the hub cache exactly as a download would (blob named by sha256, snapshot link, `main` ref), so a later online download reuses the blob. A refused file shows as the card's error. Where the catalog lists no hash (translation and speech cards), a damaged file whose header is intact cannot be told apart.
- **MainPanel**: Unified conversation panel: bubble messages and, for everyone, the full footer (waveform and controls); a stored `uiMode` is still read but nothing writes it
- **Tooltip**: @floating-ui/react powered tooltips with hover/click/focus triggers

### UI Design System
- Two schemes, dark (the default, R1) and light, and an Appearance setting in Help
  (`settings.common.theme`: `system` | `light` | `dark`). Spec:
  `docs/superpowers/specs/2026-10-22-light-theme-design.md`.
- Every chrome colour is a `--sk-*` custom property that `src/styles/theme.scss` defines once
  per scheme (dark on `:root`, light on `:root[data-theme="light"]`); `src/lib/theme/theme.ts`
  resolves the setting (and the OS preference while it is `system`) and writes `data-theme` on
  every document the app owns, child-window popovers included; `public/theme-boot.js` paints the
  cached scheme before the first stylesheet. Components never write `var(--sk-…)`: they use the
  Sass aliases in `src/styles/_tokens.scss` (brand, people, status) and
  `src/components/Settings/shared/_variables.scss` (surfaces, text, lines, overlays), and a tint
  is `color-mix(in srgb, $token N%, transparent)`, never Sass's `rgba($token, a)` (a `var()` is not
  a colour). TypeScript that must name a colour (an icon prop, a canvas) uses `var(--sk-…)`.
- A user-coloured surface (the conversation, the subtitle view) keeps the user's colours in both
  schemes and carries `data-tone` from its own background (`toneOf` in `src/lib/view/tone.ts`);
  `theme.scss` repeats the token set under `[data-tone]`, so the palette inside follows the
  surface, not the app. A conversation colour the user never set is `null` in
  `conversationDisplayStore` and follows the scheme (`CONVERSATION_SCHEME_COLOURS`,
  `useConversationColours`, over `useScheme` in `src/lib/theme/`); the display popover's first
  chip in each conversation row is "Follow theme". The subtitle's defaults are fixed.
- Guards: `src/styles/theme.consistency.test.ts` (the four blocks agree, the dark block is pinned,
  the light block clears the contrast floors, every `--sk-` a stylesheet references is defined) and
  `src/styles/colourLedger.consistency.test.ts` (an exact count of colour literals per file; the
  allow-list is brand marks, the user colour presets and defaults, the viewer and the dev
  previews). Light accent `#007255` as a fill and `#006d51` as text; dark accent `#0fbb8f`; error `#e74c3c` / `#ad3327`. Light status text also clears 4.5:1 on its own 10–15% tint.
- Component styles defined in colocated SCSS files (e.g., `SettingsPage.scss`)
- Lucide React icons with consistent sizing (14-16px)

## Platform Requirements

### Electron App
- Works on all platforms (Windows, macOS, Linux)
- Node.js LTS version
- Electron 34+
- Virtual audio devices require Linux with PulseAudio or PipeWire

### Browser Extension
- Chrome/Edge/Chromium browsers version 116+
- Manifest V3 compatible
- Side panel API support
- Content scripts for video conferencing platforms (Google Meet, Teams, Zoom, etc.)

## Extension-Specific Information

### Content Scripts
- Injected into supported video conferencing platforms
- Virtual microphone injection for seamless integration
- Separate content scripts for different platforms (zoom-content.js for Zoom)

### Adding a Supported Meeting Platform
1. Add one row to `extension/platforms.ts` (`PLATFORMS`): hostname, matchPattern
   `https://<host>/*`, contentProfile (`standard` | `jitsi` | `zoom`), displayName,
   shortName, icon (base64), and — if applicable — group/groupLabel, guidanceKey, pluginKey.
2. If the platform needs a site plugin, add its plugin object to `site-plugins.js`
   and register the key in that file's `PLUGIN_BY_KEY` **and** `HOST_TO_PLUGIN_KEY`
   (this one map can't be generated — `site-plugins.js` runs in the page's MAIN
   world and can't see the isolated-world registry global; a consistency test
   parses the file and fails loudly if it drifts from the registry).
3. Add `<guidanceKey>Title` / `<guidanceKey>Guidance` to `_locales/*/messages.json`.
4. `manifest.json` stays hand-authored but is pinned by `extension/manifest.consistency.test.ts`
   against `deriveContentScripts()` / `deriveSubtitleWebAccessibleMatches()` — update its
   content_scripts and subtitle web_accessible_resources matches to match, or the test fails.

popup, the subtitle overlay surface, background.js, and content.js's guidance lookup all
derive from the registry automatically (via direct import for bundled surfaces, via the
build-emitted `platforms.generated.js` for vanilla copied scripts). Only steps 2-4 above
are still manual.

### Web Accessible Resources
- Worklets for audio processing
- Device emulator for virtual devices
- Site-specific plugins for platform integration

### Security Policy
- Strict CSP configuration for extension pages
- Allowed connections to AI provider APIs (OpenAI, Google, Doubao, Qwen, Soniox, Palabra, Kizuna AI)
- PostHog analytics integration for usage tracking

## Authentication and API Key Management

### Authentication System
- **Better Auth Integration**: User authentication using Better Auth service
- **Backend-Managed Keys**: Kizuna AI API keys are automatically managed by the backend
- **Mixed Authentication**: Supports both user-managed and backend-managed API keys
- **Cross-Platform**: Authentication works across Electron and browser extension

### API Key Types
1. **User-Managed Keys**: OpenAI (Realtime, Translate, Live), Gemini, Doubao AST 2.0, Qwen LiveTranslate, Soniox, Palabra AI - users input their own keys
2. **Backend-Managed Keys**: Kizuna AI - keys fetched from authenticated backend service

### Authentication Flow for Kizuna AI
1. User signs in via Better Auth authentication (`src/lib/auth-client.ts`)
2. The managed provider (`src/providers/soniox/kizuna.ts`) asks for the sign-in in place of
   a key, and for the balance floor its budget sets
3. At Start its lease (`src/providers/soniox/lease.ts`) buys the session's keys from the
   backend, one per stream; the run ends when the grant does, and the lease tells the
   backend when the session is over
4. It is offered where `isKizunaAIEnabled()` holds: every development build, and a release
   built with `VITE_ENABLE_KIZUNA_AI=true`

### Key Services
- **Lease** (`src/providers/soniox/lease.ts`): the managed session's keys, per run
- **Auth client** (`src/lib/auth-client.ts`, `src/lib/auth/`): authentication state and
  session (Better Auth)