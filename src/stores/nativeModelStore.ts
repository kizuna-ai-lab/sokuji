import { create } from 'zustand';
import { NativeModelClient } from '../lib/local-inference/native/NativeModelClient';
import type { NativeModelState, ModelFileInfo, NativeModelInfo, NativeVoiceInfo, VariantInfo, HardwareInfoResultMsg, NativeDeviceProfile } from '../lib/local-inference/native/nativeProtocol';
import {
  statusReposFor, speakerCard,
  nativeAsrCards, nativeTranslationCards, nativeTtsCards,
  requiredNativeModels, resolveNativeTts, pinsFromSelections, offeredVariant,
  type NativeReadinessInput, type NativeReadinessResult, type NativeReadinessReason,
} from '../lib/local-inference/native/nativeCatalog';
import { isElectron } from '../utils/environment';
import { resolveDirection } from '../lib/local-inference/selection/resolveStage';
import { nativeCandidates } from '../lib/local-inference/selection/candidates.native';
import { directionKey, type DirectionResult, type ResolutionNote, type Selections } from '../lib/local-inference/selection/types';
import { reportWarning } from '../lib/diagnostics/report';
import useLogStore from './logStore';

export type NativeModelStatus = NativeModelState | 'downloading';

/** sokuji-native identity as last reported by hardware_info on a ready sidecar. */
export interface NativeEngineInfo {
  nativeVersion: string | null;
  engineVersions: Record<string, string> | null;
  lane: string | null;
  preferredDevice: { kind: string; name: string; description: string } | null;
}

/**
 * One-line diagnostic for the moment a sidecar becomes ready, e.g.:
 *   sidecar 0.2.0 ready: sokuji-native 1.0.1 (ggml 0.22.0, transcribe 0.2.2, llama 0.3.0, audiocpp 0.7.0) lane=cpu-vulkan device="NVIDIA GB10"
 * Exported for direct unit testing of the formatting rules (dev-venv fallback,
 * omitted parenthesis/device segments) without going through the full
 * ensureCatalog() async flow.
 */
export function formatEngineReadyLog(
  bundleVersion: string | null, bundleDevVenv: boolean, engineInfo: NativeEngineInfo | null,
): string {
  const sidecarVersion = bundleVersion ?? (bundleDevVenv ? 'dev venv' : 'unknown');
  let line = `sidecar ${sidecarVersion} ready`;
  if (engineInfo?.nativeVersion) {
    let native = `sokuji-native ${engineInfo.nativeVersion}`;
    if (engineInfo.engineVersions) {
      // The binding's engine_versions() carries its build lane as a key; the sidecar
      // strips it into the top-level `lane`, and this guard keeps the pins list clean
      // even if a bundle predating that strip is running.
      const parts = Object.entries(engineInfo.engineVersions)
        .filter(([k]) => k !== 'lane')
        .map(([k, v]) => `${k} ${v}`).join(', ');
      native += ` (${parts})`;
    }
    line += `: ${native}`;
  }
  if (engineInfo?.lane) line += ` lane=${engineInfo.lane}`;
  if (engineInfo?.preferredDevice?.description) line += ` device="${engineInfo.preferredDevice.description}"`;
  return line;
}

interface NativeModelStore {
  statuses: Record<string, NativeModelStatus>;
  progress: Record<string, { downloaded: number; total: number }>;
  sizes: Record<string, number>;
  errors: Record<string, string>;
  /** A refusal the engine coded (an import it turned down): lets the card say it in the interface's language. */
  errorInfo: Record<string, { code: string; params: Record<string, string> }>;
  /** Per-machine model catalog from the sidecar (languages, recommended, tier availability). */
  catalog: Record<string, NativeModelInfo>;
  /** Sidecar lifecycle. Drives every native UI surface that depends on the catalog. */
  sidecarStatus: 'idle' | 'starting' | 'ready' | 'unavailable';
  /** sokuji-native identity (version, per-engine versions, lane, preferred device) from
   *  hardware_info, populated best-effort on the ready transition. Reset to null whenever
   *  sidecarStatus goes back to 'idle'/'unavailable' — a stale identity from a previous
   *  sidecar instance must not survive past that instance. */
  engineInfo: NativeEngineInfo | null;
  /** Spec A: per-device profiles + the bench-cache generation from the same hardware_info call
   *  that fills engineInfo. Kept BESIDE engineInfo (whose shape is pinned by tests). */
  deviceProfiles: NativeDeviceProfile[] | null;
  profileGeneration: string | null;
  /** "stage/family/compute_type" keys already reported this session (once per key; dedupeKey only throttles bursts). */
  reportedUnsupportedOps: Set<string>;
  /** Detected bundle SKU for this machine (linux-x64 | linux-arm64 | win-x64 | mac-arm64 | mac-x64). */
  bundleSku: string | null;
  /** Self-contained sidecar bundle lifecycle (distribution spec S2/S7/S10). */
  bundleStatus: 'unknown' | 'unsupported' | 'absent' | 'mismatch' | 'paused' | 'installing' | 'ready' | 'error';
  /** Install pipeline phase while `bundleStatus === 'installing'`. */
  bundlePhase: 'download' | 'verify' | 'extract' | null;
  /** Installed bundle version (from its bundle.json marker), if any. */
  bundleVersion: string | null;
  /** Engine version this app build requires (package.json sidecarVersion). */
  bundleRequiredVersion: string | null;
  /** Bytes already staged from an interrupted download (drives 'paused'). */
  bundleStagedBytes: number;
  /** True when a dev venv python exists — dev checkout, quiet card note. */
  bundleDevVenv: boolean;
  /** Download / unpacked sizes from the manifest peek (null while unknown). */
  bundleSize: number | null;
  bundleInstalledSize: number | null;
  /** What the installed engine takes on disk, measured (B-19); null until read or when it cannot be. */
  bundleUsage: number | null;
  /** Live download progress while `bundleStatus === 'installing'`. */
  bundleProgress: { downloaded: number; total: number };
  /** Last bundle install error (empty when none). */
  bundleError: string;
  /** Query the main process for SKU + install/mismatch/staged state. */
  refreshBundle: () => Promise<void>;
  /** Download + unpack the machine's bundle via IPC, streaming phased progress. */
  installBundle: () => Promise<void>;
  /** Abort the in-flight download; staging is kept so install resumes later. */
  cancelBundle: () => Promise<void>;
  /** Delete the installed engine (frees disk) and re-read status. */
  removeBundle: () => Promise<void>;
  /** Measure what the installed engine takes on disk (B-19); leaves `bundleUsage` as it was when it cannot. */
  refreshBundleUsage: () => Promise<void>;
  /** Best-effort manifest peek for exact sizes on the absent/mismatch card. */
  fetchBundleEntry: () => Promise<void>;
  /** Warm the sidecar and load the full model catalog (asr+translate+tts) + hardware.
   *  Idempotent: returns immediately when already `ready`. Sets `unavailable` on any
   *  failure (no silent catch) so surfaces can show an error + retry. */
  ensureCatalog: () => Promise<void>;
  /** Re-attempt catalog load after `unavailable` (user-triggered retry). */
  retrySidecar: () => Promise<void>;
  /** Query the sidecar for the per-machine model catalog (best-effort). */
  refreshCatalog: (models?: string[]) => Promise<void>;
  /** Cached per-model repo overrides (variant repos) pushed by the management section,
   *  so every refresh() caller (gate, ProviderSection) is automatically variant-aware. */
  statusRepos: Record<string, string>;
  setStatusRepos: (repos: Record<string, string>) => void;
  /**
   * The direction ("src→tgt") a slot's "Browse library…" opened the native library for, or null for the session's own
   * (the pair's forward direction): the other direction's recognition, translation and speech models are not the same.
   */
  libraryDirection: string | null;
  setLibraryDirection: (direction: string | null) => void;
  /** Query the sidecar for the cache status of these models (no-op if sidecar down). */
  refresh: (models: string[], repos?: Record<string, string>) => Promise<void>;
  /** Download one model, streaming progress into the store. `repo` selects a chosen
   *  variant's repo (the sidecar fetches it instead of the model's default repo). */
  download: (model: string, repo?: string) => Promise<void>;
  /** Import files the person downloaded themselves, streaming progress into the store like a download; a refused file
   *  lands as the model's error, in the engine's words. */
  importFiles: (model: string, paths: string[], repo?: string) => Promise<void>;
  /** The files a model is made of and where each is published (for downloading by hand). */
  modelFiles: (model: string, repo?: string) => Promise<ModelFileInfo[]>;
  /** Ask the sidecar to stop an in-flight download (takes effect at a file boundary). */
  cancelDownload: (model: string) => Promise<void>;
  /** Delete one model from the sidecar cache (flips its status to absent). */
  deleteModel: (model: string, repo?: string) => Promise<void>;
  /** True only if every listed model is cached. */
  isReady: (models: string[]) => boolean;
  /**
   * Full LOCAL_NATIVE session-readiness gate: warm the sidecar, check the
   * lifecycle, refresh both directions' candidate statuses (variant-aware),
   * resolve the speaker (src→tgt) AND participant (tgt→src) directions
   * against the catalog, and apply the session-gate table:
   *   - missing speaker ASR or translation → blocks (`ready: false`) — a
   *     session that can't hear or translate the speaker is pointless.
   *   - missing speaker TTS → never blocks — a missing voice degrades to
   *     subtitles.
   *   - missing participant ASR/translation/TTS → never blocks — that
   *     channel is simply skipped at connect time.
   * Returns ready + a reason, and `notes` (both directions, blocking or not)
   * for the UI to render instead of the generic `localNative*`-family
   * strings. resolve() output IS the answer, and nothing is written back — not
   * even a dead id: the caller owns its settings (#578 ruling 6). Mirrors the WASM
   * useModelStore.ensureSelectionReady in shape (peers, not a shared layer).
   * `read` is a thunk, called only once the sidecar is warm — see
   * NativeReadinessInput for why a snapshot would be wrong.
   */
  ensureSelectionReady: (read: () => NativeReadinessInput) => Promise<NativeReadinessResult>;
  /**
   * Resolve one direction against the sidecar catalog and current download
   * statuses. Pure: `selections` comes in as a parameter rather than being
   * read from settingsStore, so the result is a computed value with no
   * dependency of its own on settings — the caller (which already has
   * settingsStore in scope, or reaches it via a dynamic import) decides what
   * "current" selections means. Never written back — that distinction is what
   * lets the system tell a user's choice from a machine's guess. Mirrors
   * modelStore.ts's `resolve`, substituting the sidecar catalog for the WASM
   * manifest.
   */
  resolve: (src: string, tgt: string, selections: Selections) => DirectionResult;
  /** Every note the last {@link ensureSelectionReady} call produced (speaker +
   *  participant directions), for the UI to render in place of the generic
   *  `localNative*`-family strings. Plan 2 owns the rendering; this store
   *  only stashes the value so it has somewhere to live in the meantime. */
  lastResolutionNotes: ResolutionNote[];
  /** True while a native ASR session is loading its model (init→ready). */
  asrLoading: boolean;
  /** The resolved ASR plan from the last session `ready` (device + measured rtf + memory). */
  asrResolved: { model: string; device: string; backend?: string; computeType?: string; rtf?: number; memoryBytes?: number; fallbackReason?: string } | null;
  /** The resolved translation plan from the last session `ready` (model + device + memory). */
  translationResolved: { model: string; device: string; backend?: string; computeType?: string; tokensPerSec?: number; memoryBytes?: number; fallbackReason?: string } | null;
  /** True while a native TTS session is loading its model (init→ready). */
  ttsLoading: boolean;
  /** The resolved TTS plan from the last session `ready` (device + measured rtf + memory). */
  ttsResolved: { model: string; device: string; backend?: string; computeType?: string; rtf?: number; memoryBytes?: number; fallbackReason?: string } | null;
  setAsrLoading: (v: boolean) => void;
  setAsrResolved: (r: { model: string; device: string; backend?: string; computeType?: string; rtf?: number; memoryBytes?: number; fallbackReason?: string } | null) => void;
  setTranslationResolved: (r: { model: string; device: string; backend?: string; computeType?: string; tokensPerSec?: number; memoryBytes?: number; fallbackReason?: string } | null) => void;
  setTtsLoading: (v: boolean) => void;
  setTtsResolved: (r: { model: string; device: string; backend?: string; computeType?: string; rtf?: number; memoryBytes?: number; fallbackReason?: string } | null) => void;
}

// Singleton management connection (separate from session-stage clients).
const client = new NativeModelClient();

/**
 * Catalog-derived statusRepos defaults: each multi-variant card's CHOSEN
 * (pinned ?? recommended) quant repo. Populated the moment the catalog lands,
 * so every bare refresh() caller — ProviderSection's chips before the Settings
 * panel ever mounts, and any future one — is variant-aware from cold start.
 * Before this, the Settings panel was the only cache writer: a card whose
 * downloaded quant is the recommended one (Fun-ASR: default Q6_K, downloaded
 * Q8_0) read 'absent' from the default-repo check and the ASR chip showed
 * "None" until a variant-aware caller happened to run.
 */
/** A card's CHOSEN (pinned ?? downloaded ?? recommended) variant repo, for each
 * multi-variant card in `cards`. Single-variant cards are skipped (their status
 * uses the default-repo cache). Pure: no store/settings reads — pins are
 * injected, and download state rides along on the card's own variant rows.
 * Exported for direct unit testing (avoids routing through the store's async
 * settingsStore-import path in tests).
 *
 * A persisted pin can outlive its variant's support on this machine (e.g.
 * pinned bf16, then the box loses CUDA) — the variant picker already shows it
 * disabled, but a stale pin here would still drive the readiness gate to
 * validate a repo the sidecar's runnable-filter never loads. An unsupported
 * pin is therefore ignored here (falls back to the recommended variant),
 * mirroring what the picker itself already enforces visually. */
export function deriveVariantRepos(cards: NativeModelInfo[], pins: Record<string, string>): Record<string, string> {
  const vd: Record<string, {
    variants: { id: string; repo: string; downloaded?: boolean; supported?: boolean }[];
    recommended: string;
  }> = {};
  const effectivePins: Record<string, string> = { ...pins };
  for (const m of cards) {
    const vs = m.variants;
    if (!vs || vs.length < 2) continue;
    vd[m.id] = {
      // `downloaded`/`supported` ride along: without them statusReposFor
      // cannot prefer a rung that is actually on disk, and this is the copy
      // that feeds the readiness gate (ASR and translation included, where an
      // unselectable card also blocks Start).
      variants: vs.map((v) => ({
        id: v.id, repo: v.repo ?? '', downloaded: v.downloaded, supported: v.supported,
      })),
      // The quant the card offers, which is what its Download button fetches: asking about the engine's own pick
      // instead read a fresh download as 'absent' (offeredVariant).
      recommended: offeredVariant(m),
    };
    const pinned = pins[m.id];
    if (pinned !== undefined && vs.find((v) => v.id === pinned)?.supported === false) {
      delete effectivePins[m.id];
    }
  }
  return statusReposFor(Object.keys(vd), vd, effectivePins);
}

/**
 * Catalog-wide pins: Local Native's own settings (#578 ruling 6), across every
 * direction the user has touched — this runs before any direction is current.
 * Reached through a dynamic import, as the old slice was: the provider store
 * loads the registry, which imports this store. No entry yet, no pins.
 */
async function catalogStatusRepos(list: NativeModelInfo[]): Promise<Record<string, string>> {
  let pins: Record<string, string> = {};
  try {
    const { useProviderStore } = await import('./providerStore');
    const settings = useProviderStore.getState().entries.local_native?.settings as { selections?: Selections } | undefined;
    const selections = settings?.selections ?? {};
    pins = pinsFromSelections(selections, Object.keys(selections));
  } catch { /* provider store unavailable — fall back to recommendations */ }
  return deriveVariantRepos(list, pins);
}

// Direct main-process IPC for the self-contained bundle flow. The bundle is
// downloaded by the main process (the sidecar it provides is not yet running),
// so this bypasses the WS NativeModelClient and talks to window.electron.
function bundleInvoke(channel: string, data?: unknown): Promise<any> {
  // isElectron() does not check window.electron specifically (that's the preload's
  // custom invoke bridge, distinct from the electronAPI/require/userAgent/process
  // signals it does check) — gate on isElectron() per the project's centralized
  // detection convention, then defensively re-check window.electron itself.
  const e = isElectron() ? (window as unknown as { electron?: { invoke(c: string, d?: unknown): Promise<any> } }).electron : undefined;
  if (!e) throw new Error('window.electron unavailable (not running in Electron)');
  return e.invoke(channel, data);
}

function onBundleProgress(cb: (p: { downloaded: number; total: number }) => void): (() => void) | null {
  const e = isElectron() ? (window as unknown as {
    electron?: {
      receive?: (c: string, f: (p: any) => void) => void;
      removeListener?: (c: string, f: (p: any) => void) => void;
    };
  }).electron : undefined;
  if (!e?.receive) return null;
  const handler = (p: any) => cb(p);
  e.receive('sidecar-bundle-progress', handler);
  return () => e.removeListener?.('sidecar-bundle-progress', handler);
}

export const useNativeModelStore = create<NativeModelStore>((set, get) => ({
  statuses: {},
  progress: {},
  sizes: {},
  errors: {},
  errorInfo: {},
  catalog: {},
  sidecarStatus: 'idle',
  engineInfo: null,
  deviceProfiles: null,
  profileGeneration: null,
  reportedUnsupportedOps: new Set(),
  statusRepos: {},
  libraryDirection: null,
  lastResolutionNotes: [],
  asrLoading: false,
  asrResolved: null,
  translationResolved: null,
  ttsLoading: false,
  ttsResolved: null,
  bundleSku: null,
  bundleStatus: 'unknown',
  bundlePhase: null,
  bundleVersion: null,
  bundleRequiredVersion: null,
  bundleStagedBytes: 0,
  bundleDevVenv: false,
  bundleSize: null,
  bundleInstalledSize: null,
  bundleUsage: null,
  bundleProgress: { downloaded: 0, total: 0 },
  bundleError: '',

  refreshBundle: async () => {
    if (get().bundleStatus === 'installing') return; // never clobber a live install
    try {
      const r = await bundleInvoke('sidecar-bundle:status');
      if (!r?.ok) return;
      if (get().bundleStatus === 'installing') return; // an install started while this status was asked
      const base = r.sku === null ? 'unsupported' : (r.state as 'absent' | 'mismatch' | 'ready');
      // Staged bytes from an interrupted download surface as 'paused' (spec S7)
      // so the card offers Resume instead of a from-scratch Download.
      const status = (base === 'absent' || base === 'mismatch') && r.stagedBytes > 0 ? 'paused' : base;
      set({
        bundleSku: r.sku ?? null,
        bundleStatus: status,
        bundleVersion: r.installedVersion ?? null,
        bundleRequiredVersion: r.requiredVersion ?? null,
        bundleStagedBytes: r.stagedBytes ?? 0,
        bundleDevVenv: !!r.devVenvPresent,
        bundleError: '',
        bundleProgress: { downloaded: 0, total: 0 },
        bundlePhase: null,
      });
    } catch {
      // best-effort; a dev checkout with no bundle simply stays 'unknown'
    }
  },

  installBundle: async () => {
    // Reentrancy guard: a double-click must not race two IPC installs.
    if (get().bundleStatus === 'installing') return;
    set({
      bundleStatus: 'installing', bundlePhase: 'download',
      bundleProgress: { downloaded: get().bundleStagedBytes, total: 0 }, bundleError: '',
    });
    const off = onBundleProgress((p) =>
      set({
        bundleProgress: { downloaded: p.downloaded ?? 0, total: p.total ?? 0 },
        bundlePhase: p.phase ?? 'download',
      }));
    try {
      const r = await bundleInvoke('sidecar-bundle:install');
      off?.();
      if (r?.ok) {
        set({
          bundleStatus: 'ready', bundleSku: r.sku ?? null, bundleVersion: r.version ?? null,
          bundlePhase: null, bundleStagedBytes: 0,
        });
      } else if (r?.cancelled) {
        set({
          bundleStatus: 'paused', bundlePhase: null,
          bundleStagedBytes: get().bundleProgress.downloaded,
        });
      } else {
        set({ bundleStatus: 'error', bundlePhase: null, bundleError: r?.error || 'bundle install failed' });
      }
    } catch (err) {
      off?.();
      set({
        bundleStatus: 'error', bundlePhase: null,
        bundleError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  cancelBundle: async () => {
    try { await bundleInvoke('sidecar-bundle:cancel'); } catch { /* main unreachable */ }
  },

  removeBundle: async () => {
    try {
      const r = await bundleInvoke('sidecar-bundle:remove');
      if (r?.ok) {
        // The remove handler stops the sidecar process and deletes the install
        // tree. A stale 'ready' would let ensureCatalog early-return and keep
        // the Start gate open against a nonexistent engine, so force the
        // lifecycle back to a state the next validation re-derives from.
        set({ sidecarStatus: 'idle', catalog: {}, statuses: {}, engineInfo: null, deviceProfiles: null, profileGeneration: null });
        await get().refreshBundle();
        await get().refreshBundleUsage();
      }
    } catch { /* best-effort */ }
  },

  refreshBundleUsage: async () => {
    try {
      const r = await bundleInvoke('sidecar-bundle:usage');
      if (r?.ok && typeof r.bytes === 'number') set({ bundleUsage: r.bytes });
    } catch { /* not the desktop, or main unreachable: the size stays unknown */ }
  },

  fetchBundleEntry: async () => {
    try {
      const r = await bundleInvoke('sidecar-bundle:manifest');
      if (r?.ok) set({ bundleSize: r.size ?? null, bundleInstalledSize: r.installedSize ?? null });
    } catch { /* offline — the card shows a placeholder size */ }
  },

  refreshCatalog: async (models) => {
    try {
      const [asr, translate, tts] = await Promise.all([
        client.modelsCatalog(models, 'asr'),
        client.modelsCatalog(models, 'translate'),
        client.modelsCatalog(models, 'tts'),
      ]);
      const list = [...asr, ...translate, ...tts];
      // Sizes ride along with the catalog response — merge them into `sizes` so
      // the panel no longer needs a separate model_sizes round-trip.
      const newSizes = Object.fromEntries(
        list.filter((m) => m.sizeBytes).map((m) => [m.id, m.sizeBytes as number]));
      const derivedRepos = await catalogStatusRepos(list);
      set((s) => ({
        catalog: { ...s.catalog, ...Object.fromEntries(list.map((m) => [m.id, m])) },
        sizes: { ...s.sizes, ...newSizes },
        statusRepos: { ...s.statusRepos, ...derivedRepos },
      }));
    } catch {
      // best-effort badge refresh; ensureCatalog owns the authoritative lifecycle
    }
  },

  ensureCatalog: async () => {
    const st = get().sidecarStatus;
    if (st === 'ready' || st === 'starting') return;
    // Flip to 'starting' synchronously (UI shows it immediately and re-entry is
    // blocked), THEN check the bundle. Strict matching (spec S2): never boot a
    // stale bundle — 'mismatch' surfaces as unavailable + the card's update CTA.
    set({ sidecarStatus: 'starting' });
    await get().refreshBundle();
    // A bundle still installing is not booted half-written. The install's end changes bundleStatus, which Local
    // Native's readiness watch keys on (nativeReadinessKey), so the next check boots the finished engine.
    if (get().bundleStatus === 'mismatch' || get().bundleStatus === 'installing') {
      set({ sidecarStatus: 'unavailable', engineInfo: null, deviceProfiles: null, profileGeneration: null });
      return;
    }
    try {
      // The first modelsCatalog call's connect() performs the native-host:start
      // handshake; tier availability comes from the catalog tiers array for each
      // model. Four catalog kinds populate the model map.
      const [asr, translate, tts, speakers] = await Promise.all([
        client.modelsCatalog(undefined, 'asr'),
        client.modelsCatalog(undefined, 'translate'),
        client.modelsCatalog(undefined, 'tts'),
        client.modelsCatalog(undefined, 'speakers'),
      ]);
      const list = [...asr, ...translate, ...tts, ...speakers];
      // Sizes arrive with the catalog (sizeBytes per model) — populate `sizes`
      // here too so cards show a download size immediately, no model_sizes call.
      const sizes = Object.fromEntries(
        list.filter((m) => m.sizeBytes).map((m) => [m.id, m.sizeBytes as number]));
      const derivedRepos = await catalogStatusRepos(list);
      // hardware_info identifies the engine (sokuji-native + per-component
      // versions + lane + preferred device) for the status line and the ready
      // log below. Best-effort and caught separately: a hardware_info failure
      // must not flip a working sidecar to 'unavailable' — engineInfo simply
      // stays null.
      let engineInfo: NativeEngineInfo | null = null;
      let deviceProfiles: NativeDeviceProfile[] | null = null;
      let profileGeneration: string | null = null;
      try {
        const hw = await client.hardwareInfo();
        engineInfo = {
          nativeVersion: hw.nativeVersion ?? null,
          engineVersions: hw.engineVersions ?? null,
          lane: hw.lane ?? null,
          preferredDevice: hw.preferredDevice ?? null,
        };
        deviceProfiles = hw.devices ?? null;
        profileGeneration = hw.generation ?? null;
      } catch { /* best-effort — the status line simply omits engine identity */ }
      set((s) => ({
        catalog: Object.fromEntries(list.map((m) => [m.id, m])),
        sizes,
        sidecarStatus: 'ready',
        statusRepos: { ...s.statusRepos, ...derivedRepos },
        engineInfo,
        deviceProfiles,
        profileGeneration,
      }));
      // Best-effort: a GPU tier the sidecar's own op-coverage probe refused for a
      // TTS rung degrades silently to CPU (the model still loads and speaks) — flag
      // it once per key per session so a user chasing "why is this on CPU" has a
      // line to find, without repeating it on every hardware_info re-probe.
      for (const dev of deviceProfiles ?? []) {
        for (const [key, cov] of Object.entries(dev.opCoverage ?? {})) {
          if (cov.allSupported || !key.startsWith('tts/')) continue;
          if (get().reportedUnsupportedOps.has(key)) continue;
          get().reportedUnsupportedOps.add(key);
          // One line, not a wall: the refused spellings repeat (voxcpm2's false refusal
          // listed the same MUL_MAT 16 times) and a genuinely missing op can produce
          // hundreds. Name the first few DISTINCT ones — enough to identify the op — and
          // count the rest.
          const distinct = [...new Set(cov.unsupported)];
          const shown = distinct.slice(0, 5).join(', ');
          const names = distinct.length > 5 ? `${shown} … and ${distinct.length - 5} more` : shown;
          reportWarning('NativeModelStore',
            `${key} cannot run on ${dev.description}: ${names} unsupported; it will load on CPU`,
            { dedupeKey: `native.ops.unsupported:${key}` });
        }
      }
      const { bundleVersion, bundleDevVenv } = get();
      // An info record, not a failure (diagnostics design #441): it rides the
      // events stream, which LogsPanel shows and 'copy logs' exports, never the
      // plain error/warning entries that report.ts owns.
      useLogStore.getState().addRealtimeEvent({
        type: 'local.engine.ready',
        data: {
          message: formatEngineReadyLog(bundleVersion, bundleDevVenv, engineInfo),
          sidecarVersion: bundleVersion ?? (bundleDevVenv ? 'dev venv' : null),
          nativeVersion: engineInfo?.nativeVersion ?? null,
          engineVersions: engineInfo?.engineVersions ?? null,
          lane: engineInfo?.lane ?? null,
          device: engineInfo?.preferredDevice?.description ?? null,
        },
      }, 'client', 'local.engine.ready');
    } catch {
      set({ sidecarStatus: 'unavailable', engineInfo: null, deviceProfiles: null, profileGeneration: null });
    }
  },

  retrySidecar: async () => {
    // After three crashes in a minute the main process refuses to start the engine; the person's Retry lifts that.
    try { await bundleInvoke('native-host:retry'); } catch { /* not in Electron: nothing to clear */ }
    set({ sidecarStatus: 'idle', engineInfo: null, deviceProfiles: null, profileGeneration: null });
    // The provider's readiness watch sees the lifecycle move and re-checks (#578 ruling 6).
    await get().ensureCatalog();
  },

  setStatusRepos: (repos) => set({ statusRepos: repos }),
  setLibraryDirection: (direction) => set({ libraryDirection: direction }),

  refresh: async (models, repos) => {
    if (!models.length) return;
    try {
      const result = await client.status(models, repos ?? get().statusRepos);
      // A running download keeps its status: the sidecar answers 'absent' until
      // its files are complete, and the download sets the final one (#578).
      set((s) => {
        const statuses = { ...s.statuses };
        for (const [model, status] of Object.entries(result)) {
          if (s.statuses[model] !== 'downloading') statuses[model] = status;
        }
        return { statuses };
      });
    } catch {
      // sidecar not available — leave statuses untouched
    }
  },


  download: async (model, repo) => {
    set((s) => ({
      statuses: { ...s.statuses, [model]: 'downloading' },
      progress: { ...s.progress, [model]: { downloaded: 0, total: 0 } },
      errors: { ...s.errors, [model]: '' },
      // An earlier import's coded refusal goes too: a download that fails shows its own cause.
      errorInfo: Object.fromEntries(Object.entries(s.errorInfo).filter(([k]) => k !== model)),
    }));
    try {
      const status = await client.download(model, (p) =>
        set((s) => ({ progress: { ...s.progress, [model]: { downloaded: p.downloaded, total: p.total } } })), repo);
      // 'cancelled' (or a partial fetch) leaves the model incomplete → absent.
      set((s) => ({
        statuses: { ...s.statuses, [model]: status === 'ready' ? 'ready' : 'absent' },
        errors: { ...s.errors, [model]: '' },
      }));
    } catch (err) {
      set((s) => ({
        statuses: { ...s.statuses, [model]: 'absent' },
        errors: { ...s.errors, [model]: err instanceof Error ? err.message : String(err) },
      }));
    }
  },

  importFiles: async (model, paths, repo) => {
    set((s) => ({
      statuses: { ...s.statuses, [model]: 'downloading' },
      progress: { ...s.progress, [model]: { downloaded: 0, total: 0 } },
      errors: { ...s.errors, [model]: '' },
      errorInfo: Object.fromEntries(Object.entries(s.errorInfo).filter(([k]) => k !== model)),
    }));
    try {
      const status = await client.importFiles(model, paths, (p) =>
        set((s) => ({ progress: { ...s.progress, [model]: { downloaded: p.downloaded, total: p.total } } })), repo);
      set((s) => ({ statuses: { ...s.statuses, [model]: status === 'ready' ? 'ready' : 'absent' }, errors: { ...s.errors, [model]: '' } }));
    } catch (err) {
      const coded = err as { code?: string; params?: Record<string, string> };
      set((s) => ({
        statuses: { ...s.statuses, [model]: 'absent' },
        errors: { ...s.errors, [model]: err instanceof Error ? err.message : String(err) },
        errorInfo: coded.code ? { ...s.errorInfo, [model]: { code: coded.code, params: coded.params ?? {} } } : s.errorInfo,
      }));
    }
  },

  modelFiles: (model, repo) => client.files(model, repo),

  cancelDownload: async (model) => {
    // Fire the signal; the in-flight download() resolves 'cancelled' and flips the
    // status to absent. (A single-file model already past its only file finishes
    // as 'ready' — cancellation is checked between files, not mid-file.)
    await client.cancel(model);
  },

  deleteModel: async (model, repo) => {
    // Optimistic: hide the model immediately. The sidecar delete is a WS round-trip
    // + an rm of a multi-GB dir, so awaiting it first would freeze the card on
    // "Downloaded" for a noticeable beat (mirrors download()'s optimistic 'downloading').
    set((s) => ({ statuses: { ...s.statuses, [model]: 'absent' } }));
    try {
      await client.delete(model, repo);
    } catch {
      // sidecar refused/unavailable — keep the best-effort 'absent' (the model is
      // hidden either way; readiness re-checks against the real cache on next refresh).
    }
  },

  isReady: (models) => models.length > 0 && models.every((m) => get().statuses[m] === 'ready'),

  ensureSelectionReady: async (read) => {
    if (!isElectron()) return { ready: false, reason: 'not-electron', notes: [] };
    await get().ensureCatalog();
    const status = get().sidecarStatus;
    if (status !== 'ready') {
      const bundle = get().bundleStatus;
      const reason: NativeReadinessReason =
        bundle === 'mismatch' ? 'engine-mismatch'
        // Installing reads as not installed yet: the engine card shows the download, and Start waits for it.
        : (bundle === 'absent' || bundle === 'paused' || bundle === 'installing') ? 'engine-absent'
        : status === 'unavailable' ? 'unavailable'
        : 'starting';
      return { ready: false, reason, notes: [] };
    }
    // Settings are read HERE, not at the call site: the warmup above can take
    // seconds on a cold start, during which the user may change the pair or
    // toggle text-only. The pre-facade gate read them at this same point.
    const { selection, selections, mode: audioMode, textOnly, needs = { asr: true, translation: true }, mandatory: named, alsoAsr } = read();
    // The leg whose direction gates: the caller's when it names one (a side that only transcribes), else the mode's.
    const participantGates = (named ?? (audioMode === 'participant' ? 'participant' : 'speaker')) === 'participant';
    const catalog = get().catalog;
    const speakerDir = directionKey(selection.sourceLanguage, selection.targetLanguage);
    const participantDir = directionKey(selection.targetLanguage, selection.sourceLanguage);
    // The mandatory leg follows the caller's mode (see the ready verdict
    // below): pin priority and the status refresh judge the SAME leg the gate does.
    const mandatoryFirst = participantGates
      ? [participantDir, speakerDir] : [speakerDir, participantDir];
    // Pins now live on the (direction, stage) that chose them — collect only
    // the two directions this gate actually resolves, not every direction the
    // user has ever touched (catalogStatusRepos does that broader collection
    // for the direction-agnostic catalog cache). First-wins, so the MANDATORY
    // leg's variant pin takes priority when both directions pin the same
    // model differently — the status refresh below must judge the repo the
    // gate's verdict actually depends on.
    const pins = pinsFromSelections(selections, mandatoryFirst);
    const asCards = (ids: string[]): NativeModelInfo[] =>
      ids.map((id) => catalog[id]).filter((c): c is NativeModelInfo => !!c);
    // FIRST refresh: BOTH directions' candidate statuses, variant-aware — so a
    // cold start doesn't read the default repo and wipe a valid pinned
    // selection, and so the participant-direction resolve() below (which never
    // blocks Start, but still needs to be accurate for its notes) isn't
    // judged against stale statuses either.
    const candidateIds = Array.from(new Set([
      ...nativeAsrCards(selection.sourceLanguage, catalog),
      ...nativeTranslationCards(selection.sourceLanguage, selection.targetLanguage, catalog),
      ...nativeTtsCards(selection.targetLanguage, catalog),
      ...nativeAsrCards(selection.targetLanguage, catalog),
      ...nativeTranslationCards(selection.targetLanguage, selection.sourceLanguage, catalog),
      ...nativeTtsCards(selection.sourceLanguage, catalog),
    ].map((c) => c.downloadId).filter((id): id is string => !!id)));
    // Never required, but a session asks for speaker labels only when their model is here.
    const speakers = speakerCard(catalog);
    if (speakers) candidateIds.push(speakers.id);
    const candidateRepos = deriveVariantRepos(asCards(candidateIds), pins);
    await get().refresh(candidateIds, Object.keys(candidateRepos).length > 0 ? candidateRepos : undefined);

    // Helper to strip TTS when textOnly is enabled.
    const stripTts = (r: DirectionResult): DirectionResult =>
      ({ ...r, tts: null, notes: r.notes.filter((n) => n.stage !== 'tts') });

    // Resolve BOTH the speaker (src→tgt) and participant (tgt→src) directions
    // against the sidecar catalog + the live download statuses just refreshed
    // above. A dead id only produces a note: nothing is written back (#578 ruling 6).
    const rawSpeaker = get().resolve(selection.sourceLanguage, selection.targetLanguage, selections);
    const speaker = textOnly ? stripTts(rawSpeaker) : rawSpeaker;
    const rawParticipant = get().resolve(selection.targetLanguage, selection.sourceLanguage, selections);
    const participant = textOnly ? stripTts(rawParticipant) : rawParticipant;

    // requiredNativeModels/the SECOND refresh below need the SPEAKER direction's
    // resolved ids directly — resolve() already folds explicit-vs-auto,
    // language compatibility, download status, and hardware gating into a
    // single verdict per stage, so there is no separate corrections/effective
    // bridge left to build: a null stage simply means "nothing to require".
    const mandatoryLeg = participantGates ? participant : speaker;
    const [mandatorySrc, mandatoryTgt] = participantGates
      ? [selection.targetLanguage, selection.sourceLanguage]
      : [selection.sourceLanguage, selection.targetLanguage];
    const resolvedAsr = mandatoryLeg.asr?.modelId ?? '';
    const resolvedTranslation = mandatoryLeg.translation?.modelId ?? '';
    const resolvedTts = mandatoryLeg.tts?.modelId ?? '';
    const models = requiredNativeModels(
      resolvedAsr, resolvedTranslation, resolvedTts,
      mandatorySrc, mandatoryTgt, catalog, textOnly);
    // SECOND refresh: the selected models' chosen variant repos (pin ?? recommended).
    // Includes TTS alongside ASR/translation — omitting it here meant a pinned
    // non-recommended TTS variant (e.g. fp32 on a box where bf16 is
    // recommended) was checked against the recommended/default repo instead of
    // the pin, so status tracking could report ready/missing against the wrong
    // repo. Kept even though TTS no longer gates readiness (below): the Models
    // UI still needs accurate per-model status for the resolved TTS pick.
    // resolvedTts is run through resolveNativeTts FIRST, not passed raw: ''
    // means Auto, and asCards() below drops '' (catalog[''] is undefined) —
    // passing it raw would silently drop the pin lookup for Auto-TTS users.
    // Mirrors LocalNativeProviderConfig's ttsModelId resolution (same "not the
    // raw stage choice, which can be '' for Auto" reasoning).
    const resolvedTtsId = resolveNativeTts(resolvedTts, mandatoryTgt, catalog) ?? '';
    const resolved = deriveVariantRepos(asCards([resolvedAsr, resolvedTranslation, resolvedTtsId]), pins);
    const statusRepos = Object.keys(resolved).length > 0 ? resolved : undefined;
    await get().refresh(models, statusRepos);

    // The session-gate table, mode-aware since 2026-08-23 (mirrors
    // modelStore.ensureSelectionReady — peers, not a shared layer): the
    // mandatory leg is the current audio mode's primary channel — speaker/
    // both block on the speaker leg, participant-only blocks on the
    // PARTICIPANT leg (before this, a participant-only session could start
    // with no participant models and silently do nothing). TTS never blocks.
    // resolve() already folds language compatibility, download status, and
    // hardware gating into a single null/non-null verdict per stage.
    // Audio mode was read up front (pins/refresh use it too); the picker
    // position is what Start will use — lockedMode only differs mid-session,
    // when Start is moot.
    // A stage the caller's start would not load never blocks (#578 ruling 20).
    const mandatory = mandatoryLeg;
    // A side that only transcribes beside the gating one still needs its recognition (per-side Translate).
    const otherAsrMissing = alsoAsr !== undefined && !(alsoAsr === 'participant' ? participant : speaker).asr;
    const asrMissing = (needs.asr && !mandatory.asr) || otherAsrMissing;
    const translationMissing = needs.translation && !mandatory.translation;
    const ready = !asrMissing && !translationMissing;
    const reason: NativeReadinessReason = ready ? 'ready'
      : asrMissing ? 'asr-incompatible'
      : 'translation-incompatible';
    const notes = [...speaker.notes, ...participant.notes];
    // Skip the write when nothing changes: a fresh [] reference on every call
    // would re-trigger every subscriber keyed on this field even when there
    // is nothing new to show — reference identity is what drives them, not
    // content.
    if (notes.length > 0 || get().lastResolutionNotes.length > 0) {
      set({ lastResolutionNotes: notes });
    }
    return { ready, reason, notes };
  },

  resolve: (src, tgt, selections) => {
    const { catalog, statuses } = get();
    return resolveDirection(directionKey(src, tgt), selections, nativeCandidates({ catalog, statuses }));
  },

  setAsrLoading: (v) => set({ asrLoading: v }),
  setAsrResolved: (r) => set({ asrResolved: r }),
  setTranslationResolved: (r) => set({ translationResolved: r }),
  setTtsLoading: (v) => set({ ttsLoading: v }),
  setTtsResolved: (r) => set({ ttsResolved: r }),
}));

/** Best-effort call to the sidecar's list_variants endpoint.
 *  Exported at this module boundary so the renderer can mock it in tests. */
export async function nativeListVariants(
  model: string, asrId: string | null, ttsId: string | null, pin?: string,
): Promise<{ variants: VariantInfo[]; recommended: string }> {
  return client.listVariants(model, asrId, ttsId, pin);
}

/** Best-effort built-in TTS voice names for a voice-capable model. Returns []
 *  when the model isn't downloaded or the sidecar is unavailable (the voice
 *  picker then shows a "download the model first" hint instead of crashing).
 *  Exported at this module boundary so the renderer can mock it in tests. */
export async function nativeListTtsVoices(model?: string): Promise<NativeVoiceInfo[]> {
  try {
    return await client.listTtsVoices(model);
  } catch {
    return [];
  }
}

/** Best-effort detected hardware (CPU/GPU + installed backends) for the Logs
 *  panel. Returns null when the sidecar is unavailable (e.g. not running in
 *  Electron) so callers can skip the log line rather than crash. Exported at
 *  this module boundary so the renderer can mock it in tests. */
export async function nativeHardwareInfo(): Promise<HardwareInfoResultMsg | null> {
  try {
    return await client.hardwareInfo();
  } catch {
    return null;
  }
}

export const useNativeSidecarStatus = () => useNativeModelStore((s) => s.sidecarStatus);
export const useNativeEngineInfo = () => useNativeModelStore((s) => s.engineInfo);
export const useNativeModelStatuses = () => useNativeModelStore((s) => s.statuses);
export const useNativeModelProgress = () => useNativeModelStore((s) => s.progress);
export const useNativeModelSizes = () => useNativeModelStore((s) => s.sizes);
export const useNativeModelErrors = () => useNativeModelStore((s) => s.errors);
export const useNativeModelErrorInfo = () => useNativeModelStore((s) => s.errorInfo);
export const useNativeCatalog = () => useNativeModelStore((s) => s.catalog);
export const useNativeLastResolutionNotes = () => useNativeModelStore((s) => s.lastResolutionNotes);
export const useNativeAsrLoading = () => useNativeModelStore((s) => s.asrLoading);
export const useNativeAsrResolved = () => useNativeModelStore((s) => s.asrResolved);
export const useNativeTranslationResolved = () => useNativeModelStore((s) => s.translationResolved);
export const useNativeTtsLoading = () => useNativeModelStore((s) => s.ttsLoading);
export const useNativeTtsResolved = () => useNativeModelStore((s) => s.ttsResolved);
export const useNativeBundleStatus = () => useNativeModelStore((s) => s.bundleStatus);
export const useNativeBundleProgress = () => useNativeModelStore((s) => s.bundleProgress);
export const useNativeBundlePhase = () => useNativeModelStore((s) => s.bundlePhase);
