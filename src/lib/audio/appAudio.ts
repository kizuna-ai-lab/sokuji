/**
 * The page's playback — the one module in `src/lib/audio` that reads the
 * stores, as `session/appShape.ts` is for the runner. One graph per page, on
 * a 24 kHz context; a context per outlet and an `<audio>` element for the
 * virtual bus as its outputs; the tap worklet from the platform's URL; the
 * virtual output per platform (Electron's virtual speaker, the extension's
 * tabs, nothing on the web); the routing settings read live from `audioStore`,
 * `routingStore` and `turnModeStore`.
 */
import { SAMPLE_RATE } from '../contract/adapter';
import type { Platform } from '../provider/types';
import { subscribePlan } from '../plan/fromStores';
import { faceToFaceFromStores, mineTranscribesOnlyFromStores, speechFromStores } from '../session/appShape';
import type { TurnMode } from '../run/types';
import useAudioStore from '../../stores/audioStore';
import { useRoutingStore } from '../../stores/routingStore';
import { realClock } from '../contract/clock';
import { useSettingsStore } from '../../stores/settingsStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import { getEnvironment } from '../../utils/environment';
import { createContextSink } from './contextSink';
import { createAudioGraph, type SinkElement, type VirtualOutput } from './graph';
import { OUTLET_NAMES, resolveOutlet, type OutletContext, type OutletName, type OutletSink, type Speak } from './outlets';
import { createPlayback, type Playback, type RoutingSource } from './playback';
import { createStretchWorker } from './speed/stretch/stretchWorker';
import type { PreviewClip } from './previewClip';
import type { RoutingSettings } from './routes';
import { sendToTabs, targetTabIdFromSearch, toPcmDataMessage, type TabsApi } from './tabMicrophone';
import { earTone } from './earTone';
import { loadTestTone } from './testTone';
import { findVirtualSpeaker } from './virtualSpeaker';
import { normalizeSpeed } from './speed/setting';

type AudioState = ReturnType<typeof useAudioStore.getState>;

export interface AppAudio {
  playback: Playback;
  /**
   * Plays the bundled test tone on I hear it too's outlet: a fixed route, never into
   * the meeting. A `signal` that aborts before the tone has decoded plays
   * nothing — a stop pressed during the first decode; once playing,
   * `playback.stopPreview()` ends it.
   */
  testTone(signal?: AbortSignal): Promise<void>;
  /** Plays the synthesized chime on an outlet, as its row's Preview (face-to-face's ear preview today). */
  earPreview(outlet: OutletName): Promise<void>;
}

/** What `resolveOutlet` needs from the stores; the form-factor log resolves outlets with the same one. */
export function outletContext(audio: Pick<AudioState, 'selectedMonitorDevice' | 'audioMonitorDevices'>, faceToFace: boolean): OutletContext {
  return {
    defaultDevice: audio.selectedMonitorDevice?.deviceId,
    // A stored outlet device that is the virtual speaker must never route the user's outlet into the meeting.
    present: new Set(audio.audioMonitorDevices.filter((d) => !d.isVirtual).map((d) => d.deviceId)),
    faceToFace,
  };
}

export function readRouting(
  audio: Pick<AudioState, 'isRealVoicePassthroughEnabled' | 'realVoicePassthroughVolume' | 'selectedMonitorDevice' | 'audioMonitorDevices' | 'outlets'>,
  speak: Speak,
  meeting: boolean,
  platform: Platform,
  turnMode: TurnMode,
  faceToFace = false,
  mineTranscribesOnly = false,
): RoutingSettings {
  const context = outletContext(audio, faceToFace);
  const sinks = {
    virtual: platform === 'electron' ? findVirtualSpeaker(audio.audioMonitorDevices) : undefined,
  } as { virtual?: string } & Record<OutletName, OutletSink>;
  for (const name of OUTLET_NAMES) sinks[name] = resolveOutlet(name, audio.outlets[name], context);
  return {
    meeting,
    faceToFace,
    speak,
    mineTranscribesOnly,
    // 1e-3 ruling 4, today's rule (`isPassthroughActive`): under push-to-translate
    // the original voice is on at full level whenever the key is not held (the
    // route closes while held), whatever the passthrough toggle says. Under
    // push-to-talk it follows the toggle but only while the key is held: 0.41.1
    // ran the recorder only during a hold, and the owner kept that (2026-10-02).
    passthrough: turnMode === 'push-to-translate'
      ? { on: true, ratio: 1, gate: 'idle' }
      : turnMode === 'push-to-talk'
        ? { on: audio.isRealVoicePassthroughEnabled, ratio: audio.realVoicePassthroughVolume, gate: 'held' }
        : { on: audio.isRealVoicePassthroughEnabled, ratio: audio.realVoicePassthroughVolume },
    sinks,
  };
}

export function createAppRouting(platform: Platform): RoutingSource {
  const read = () => readRouting(useAudioStore.getState(), speechFromStores(), useRoutingStore.getState().meeting, platform, useTurnModeStore.getState().turnMode, faceToFaceFromStores(), mineTranscribesOnlyFromStores());
  return {
    get: read,
    subscribe(listener) {
      // The provider decides whether "beside me" is face-to-face and what
      // speaks, and only once its entry has loaded, which lands after the pick;
      // my side's Translate decides whether Passthrough stands alone.
      const key = () => { const s = speechFromStores(); return `${faceToFaceFromStores()}:${s.other}:${s.me}:${s.them}:${mineTranscribesOnlyFromStores()}`; };
      let last = key();
      const notify = () => {
        last = key();
        listener();
      };
      const offAudio = useAudioStore.subscribe(notify);
      const offSwitches = useRoutingStore.subscribe(notify);
      const offSettings = useSettingsStore.subscribe(notify);
      const offTurnMode = useTurnModeStore.subscribe(notify);
      const offProvider = subscribePlan(() => { if (key() !== last) notify(); });
      return () => {
        offAudio();
        offSwitches();
        offSettings();
        offTurnMode();
        offProvider();
      };
    },
  };
}

interface ChromeLike {
  tabs?: Omit<TabsApi, 'lastError'>;
  runtime?: { lastError?: unknown; getURL?(path: string): string };
}

const chromeApi = (): ChromeLike | undefined => (globalThis as unknown as { chrome?: ChromeLike }).chrome;

/** The extension serves worklets from its own origin (its CSP forbids blob: and data: modules); elsewhere Vite resolves the file. */
function tapModuleUrl(platform: Platform): string {
  const getURL = chromeApi()?.runtime?.getURL;
  if (platform === 'extension' && getURL) return getURL('worklets/pcm-tap-processor.js');
  return new URL('./worklets/pcm-tap-processor.js', import.meta.url).href;
}

function virtualOutput(platform: Platform): VirtualOutput {
  if (platform === 'electron') return { kind: 'device' };
  const api = platform === 'extension' ? chromeApi() : undefined;
  const chromeTabs = api?.tabs;
  if (!chromeTabs) return { kind: 'none' };
  const tabs: TabsApi = {
    get: (tabId, callback) => chromeTabs.get(tabId, callback),
    query: (info, callback) => chromeTabs.query(info, callback),
    sendMessage: (tabId, message, callback) => chromeTabs.sendMessage(tabId, message, callback),
    lastError: () => api?.runtime?.lastError,
  };
  const target = targetTabIdFromSearch(window.location.search);
  return {
    kind: 'tabs',
    send(chunk) {
      const message = toPcmDataMessage(chunk, Date.now());
      if (message) sendToTabs(tabs, target, message);
    },
  };
}

function elementSink(stream: MediaStream): SinkElement {
  const element = new Audio();
  element.srcObject = stream;
  return element;
}

async function build(): Promise<AppAudio> {
  const platform = getEnvironment();
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  const sinks: SinkElement[] = [];
  let graph;
  try {
    graph = await createAudioGraph({
      context,
      replaceContext: () => new AudioContext({ sampleRate: SAMPLE_RATE }),
      addTapModule: (ctx) => ctx.audioWorklet.addModule(tapModuleUrl(platform)),
      createTapNode: (ctx, chunk) => new AudioWorkletNode(ctx, 'pcm-tap-processor', { processorOptions: { chunk } }),
      createSink: (stream, bus) => {
        const sink = bus === 'virtual'
          ? elementSink(stream)
          : createContextSink(stream, { label: bus, createContext: () => new AudioContext({ sampleRate: SAMPLE_RATE }) });
        sinks.push(sink);
        return sink;
      },
      virtual: virtualOutput(platform),
    });
  } catch (error) {
    // The graph could not be built: nothing else opened these contexts, so
    // nothing else will close them. Without this, every retry through
    // getAppAudio leaks another set.
    for (const sink of sinks) sink.srcObject = null;
    void context.close();
    throw error;
  }
  const playback = createPlayback(graph, createAppRouting(platform), realClock, {
    // The store normalizes at load and in its setters; normalized here too, so a value written any other way still plays in range.
    speed: () => {
      const s = useSettingsStore.getState();
      return normalizeSpeed({ mode: s.playbackSpeedMode, max: s.autoMaxSpeed, fixed: s.fixedSpeed });
    },
    // Starts its worker on the first push, so a session that never falls behind never loads it.
    stretcher: createStretchWorker(),
  });
  let tone: Promise<PreviewClip> | null = null;
  return {
    playback,
    async testTone(signal) {
      // Not on `context`: a rebuild (#246) may have closed it before the first
      // decode, and browsers have differed on decoding on a closed context. An
      // offline context of the same rate decodes to the same samples and is
      // never closed.
      tone ??= loadTestTone(new OfflineAudioContext(1, 1, SAMPLE_RATE)).catch((error: unknown) => {
        tone = null;
        throw error;
      });
      const clip = await tone;
      if (signal?.aborted) return;
      await playback.preview(clip);
    },
    earPreview: (outlet) => playback.preview(earTone(), outlet),
  };
}

let appAudio: Promise<AppAudio> | null = null;

/** The page's one playback, built on first use; a failed build is retried on the next call. */
export function getAppAudio(): Promise<AppAudio> {
  appAudio ??= build().catch((error: unknown) => {
    appAudio = null;
    throw error;
  });
  return appAudio;
}
