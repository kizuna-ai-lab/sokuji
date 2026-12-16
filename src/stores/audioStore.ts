import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import { useMemo } from 'react';
import { ServiceFactory } from '../services/ServiceFactory';
import { persistSetting } from '../services/persistSetting';
import { reportError, reportWarning, describeCause } from '../lib/diagnostics/report';
import { listAudioDevices, listSystemAudioSources, type DeviceLists } from '../lib/audio/devices';
import { currentNativeOutputs } from '../lib/audio/nativeOutputs';
import { isVirtualDevice } from '../components/Settings/shared/hooks';
import { isLoopbackInput } from '../utils/audioDevices';
import { pickDefaultInputDevice, chooseInput, chooseOutput } from '../lib/audio/deviceChoice';
import { DEFAULT_OUTLET_CHOICE, isChannelChoice, OUTLET_NAMES, type ChannelChoice, type OutletChoice, type OutletName } from '../lib/audio/outlets';
import type { FormFactor, OutputForm, Transport } from '../lib/audio/formFactor';

export { pickDefaultInputDevice };

export type NoiseSuppressionMode = 'off' | 'standard' | 'enhanced';
/** What the microphone's echo cancellation removes: what this app plays, or every sound the system plays. */
export type EchoCancellationMode = 'app' | 'all';
export type AudioMode = 'speaker' | 'participant' | 'both';
/** Where Both's other side is: on the far end of a meeting (system audio), or beside me on my microphone (face-to-face). */
export type OtherSide = 'meeting' | 'beside';

// Storage keys for persisting audio device preferences
export const STORAGE_KEYS = {
  SELECTED_INPUT_DEVICE_ID: 'audio.selectedInputDeviceId',
  SELECTED_MONITOR_DEVICE_ID: 'audio.selectedMonitorDeviceId',
  // The chosen application, stored by a restart-stable key rather than by
  // deviceId: deviceId embeds a pid, which is different every launch.
  SELECTED_PARTICIPANT_APP_KEY: 'audio.selectedParticipantAppKey',
  IS_INPUT_DEVICE_ON: 'audio.isInputDeviceOn',
  IS_MONITOR_DEVICE_ON: 'audio.isMonitorDeviceOn',
  IS_NOISE_SUPPRESS_ENABLED: 'audio.isNoiseSuppressEnabled',
  NOISE_SUPPRESSION_MODE: 'audio.noiseSuppressionMode',
  ECHO_CANCELLATION_MODE: 'audio.echoCancellationMode',
  WEBGPU_HALLUCINATION_FILTER: 'audio.webgpuHallucinationFilter',
  IS_REAL_VOICE_PASSTHROUGH_ENABLED: 'audio.isRealVoicePassthroughEnabled',
  REAL_VOICE_PASSTHROUGH_VOLUME: 'audio.realVoicePassthroughVolume',
  IS_SYSTEM_AUDIO_CAPTURE_ENABLED: 'audio.isSystemAudioCaptureEnabled',
  // New fields (Phase 2 additions)
  MODE: 'audio.mode',
  OTHER_SIDE: 'audio.otherSide',
  BOTH_POPOVER_SEEN: 'audio.bothPopoverSeen',
  IS_MIC_MUTED: 'audio.isMicMuted',
  IS_MONITOR_MUTED: 'audio.isMonitorMuted',
  IS_PARTICIPANT_MUTED: 'audio.isParticipantMuted',
  // Set once a per-application capture has delivered audible audio on this
  // machine. Gates the "System Audio Recording" permission modal (#492).
  PARTICIPANT_TAP_AUDIO_SEEN: 'audio.participantTapAudioSeen',
};

/** Per outlet (spec 2026-10-10 §3): `audio.outlet.<name>.device` and `.channel`. */
export const outletKey = (name: OutletName, field: 'device' | 'channel') => `audio.outlet.${name}.${field}`;
const defaultOutlets = (): Record<OutletName, OutletChoice> => ({ other: { ...DEFAULT_OUTLET_CHOICE }, me: { ...DEFAULT_OUTLET_CHOICE }, them: { ...DEFAULT_OUTLET_CHOICE } });

export interface AudioDevice {
  deviceId: string;
  label: string;
  isVirtual?: boolean;
  /**
   * Restart-stable identity of a per-application capture source (executable
   * name, bundle id, or binary name). Absent on ordinary devices and on
   * whole-system capture.
   */
  appKey?: string | null;
  /**
   * Titles of the windows this capture source owns.
   *
   * A source is a process tree, and neither Windows nor macOS can capture one
   * window of it separately - two Chrome windows are one source. Naming the row
   * after one of them hid that, so the row carries the application name and the
   * titles are shown on hover instead. Empty when the platform cannot read them
   * (macOS gates window titles behind Screen Recording).
   */
  windowTitles?: string[];
  /**
   * Outputs only: what the system says the device is, and how it is connected
   * (spec 2026-11-05). Read it through `getOutputFormFactor`: a selected device
   * keeps its object while only these change, so its copy can be behind.
   */
  formFactor?: FormFactor;
  transport?: Transport;
}

/**
 * Whole-system capture - the participant source used unless the user picks a
 * specific application. Its deviceId is the sentinel every platform module has
 * always returned for "capture everything".
 */
export const DEFAULT_PARTICIPANT_SOURCE: AudioDevice = {
  deviceId: 'desktop-audio-loopback',
  label: 'System Audio (All Applications)',
};

interface AudioStore {
  // State
  audioInputDevices: AudioDevice[];
  audioMonitorDevices: AudioDevice[];
  selectedInputDevice: AudioDevice | null;
  selectedMonitorDevice: AudioDevice | null;
  participantSources: AudioDevice[];
  selectedParticipantSource: AudioDevice | null;
  /** Saved app key from a previous run, used to re-find the app on startup. */
  persistedParticipantAppKey: string | null;
  /** The user's own picks, as persisted: the devices the choice returns to (spec 2026-10-04 §1). */
  savedInputDeviceId: string | null;
  savedMonitorDeviceId: string | null;
  /** Inputs that failed to open this session; never persisted. A mark clears when its device leaves the list or the user picks it. */
  unusableInputIds: readonly string[];
  /** Set once the first `refreshDevices` has loaded the saved devices; `syncDevices` waits for it. */
  devicesLoaded: boolean;
  /** The last listing named every output by its own label, not a placeholder: until then no output can be told apart (VB-CABLE's presence reads it). */
  outputLabelsKnown: boolean;
  /** The browser default output's form factor, kept apart because the `default` entry never reaches the device lists. */
  defaultOutputForm: OutputForm;
  /**
   * The forms in the lists were joined from the system's answer that is still
   * current (spec 2026-11-05 §6). While false every lookup reads unknown, so a
   * stale join is never returned. Always false with no native reader (the
   * extension): it has no answer to be current, and its forms are unknown anyway.
   */
  nativeFormsCurrent: boolean;
  isLoading: boolean;
  isRealVoicePassthroughEnabled: boolean;
  realVoicePassthroughVolume: number;
  noiseSuppressionMode: NoiseSuppressionMode;
  echoCancellationMode: EchoCancellationMode;
  /** Filter near-silent segments, Qwen3 decode loops, and non-speech-only outputs in WebGPU local recognition. On by default. */
  webgpuHallucinationFilter: boolean;

  // Symmetric mode + per-channel mute flags
  mode: AudioMode;
  /** Both mode's other side; read only where the provider offers face-to-face. */
  otherSide: OtherSide;
  /** The device popover has opened by itself once on picking Both. */
  bothPopoverSeen: boolean;
  isMicMuted: boolean;
  isMonitorMuted: boolean;
  isParticipantMuted: boolean;

  /**
   * Whether a per-application capture has ever delivered audible audio on this
   * machine. macOS denies an audio tap with silence rather than an error, so
   * the helper's `silent_no_permission` warning is the only signal — but it
   * also fires for a source that is merely quiet. Until a tap has proven the
   * permission once, that warning earns a modal; afterwards only a notice.
   * Persisted, so the modal is a first-run experience, not a per-session one.
   */
  participantTapAudioSeen: boolean;
  /**
   * The participant capture has widened to the whole system although an
   * application was chosen (its monitor never appeared, or the helper died):
   * the other's translation played on the real device would be recaptured,
   * so `heardFromStores` answers false while this is on. Raised by the
   * system-audio source through `appCapture`'s binding, cleared when it
   * closes; never persisted.
   */
  participantCaptureWidened: boolean;

  // Actions
  setInputDevices: (devices: AudioDevice[]) => void;
  setMonitorDevices: (devices: AudioDevice[]) => void;
  selectInputDevice: (device: AudioDevice) => void;
  selectMonitorDevice: (device: AudioDevice) => void;
  /**
   * A fresh list of the other side's sources, and the choice in it. `keepChoice` (a read as the picker opens, spec
   * §7.4): a chosen application missing from the list stays chosen and listed; without it (start-up, the refresh
   * buttons) it falls back to the whole system.
   */
  setParticipantSources: (sources: AudioDevice[], options?: { keepChoice?: boolean }) => void;
  selectParticipantSource: (source: AudioDevice) => void;
  toggleRealVoicePassthrough: () => void;
  setRealVoicePassthroughVolume: (volume: number) => void;
  setNoiseSuppressionMode: (mode: NoiseSuppressionMode) => void;
  setEchoCancellationMode: (mode: EchoCancellationMode) => void;
  setWebgpuHallucinationFilter: (enabled: boolean) => void;
  setIsLoading: (loading: boolean) => void;

  // Mode + mute setters
  setMode: (mode: AudioMode) => void;
  setOtherSide: (side: OtherSide) => void;
  setBothPopoverSeen: (seen: boolean) => void;
  /** Each spoken row's output: a device (null: the default playback device) and a channel. */
  outlets: Record<OutletName, OutletChoice>;
  setOutletDevice: (name: OutletName, device: string | null) => void;
  setOutletChannel: (name: OutletName, channel: ChannelChoice) => void;
  setMicMuted: (muted: boolean) => void;
  setMonitorMuted: (muted: boolean) => void;
  setParticipantMuted: (muted: boolean) => void;
  /** Record that a tap has delivered audio; idempotent, persisted. */
  markParticipantTapAudioSeen: () => void;
  setParticipantCaptureWidened: (on: boolean) => void;

  // Complex actions
  /**
   * Reads the other side's sources again as the picker is about to open (owner, 2026-12-08), so an application started
   * later is listed. Unlike `refreshDevices` it never spins the refresh buttons and never drops the choice: a chosen
   * application missing from the fresh list is kept and listed. A call while one runs joins it; a failure changes nothing.
   */
  readParticipantSources: () => Promise<void>;
  /**
   * Lists the devices and reads the saved choices and audio settings (start-up, the refresh buttons). `reread`: a
   * session preset was applied, so the saved devices and application decide, not the ones selected before (a saved
   * one not plugged in falls to the default and stays saved); the refresh buttons do not spin and the microphone is
   * not warmed up.
   */
  refreshDevices: (options?: { reread?: boolean }) => Promise<{ defaultInputDevice: AudioDevice | null; defaultMonitorDevice: AudioDevice | null }>;
  /**
   * Follows the OS (spec 2026-10-04 §1): re-lists the devices and applies the choice. Never persists, never mutes, never prompts.
   * `retryUnusable`: the OS reported a change (`devicechange`, the audio system recovering), so every unusable mark is cleared and the user's device tried again.
   */
  syncDevices: (options?: { retryUnusable?: boolean }) => Promise<void>;
  /** The native reader's `onUpdate`: its answer changed (arrived, went stale, went away). A stale one reads unknown at once; the re-list joins a new one. */
  nativeOutputsChanged: () => void;
  /** The microphone could not open this device: leave it out of the choice, and choose again now. */
  markInputUnusable: (deviceId: string) => void;
}

/** The same form: `syncDevices` keeps the object it has. */
const sameForm = (a: Pick<AudioDevice, 'formFactor' | 'transport'>, b: Pick<AudioDevice, 'formFactor' | 'transport'>) =>
  a.formFactor === b.formFactor && a.transport === b.transport;

/** The same devices, in the same order, with the same names and forms: `syncDevices` keeps the array it has. */
const sameDevices = (current: readonly AudioDevice[], next: readonly AudioDevice[]) =>
  current.length === next.length &&
  current.every((device, i) => device.deviceId === next[i].deviceId && device.label === next[i].label && device.isVirtual === next[i].isVirtual && sameForm(device, next[i]));

/** Spelled out, not `UNKNOWN_FORM`: formFactor.ts imports this store, so its constants may not exist yet while this module loads. */
const unknownForm = (): OutputForm => ({ formFactor: 'unknown', transport: 'unknown' });

/** The listing joined the answer that is current now: one that went stale while the browser listed does not count. */
const joinedCurrent = (listing: DeviceLists) => listing.native !== null && listing.native === currentNativeOutputs();

/** The read of the other side's sources that is running, so a second call joins it. */
let participantSourcesRead: Promise<void> | null = null;
/**
 * A read that finished this recently answers the next open intent: the picker fires several (pointer, focus, mouse
 * down, key) for one opening, and an application started in the last seconds can wait for the next opening.
 */
export const PARTICIPANT_SOURCES_FRESH_MS = 3000;
let participantSourcesReadAt = Number.NEGATIVE_INFINITY;
/**
 * Numbers each refresh as it starts, and the last one whose list was applied. Only a refresh supersedes a read, never
 * the reverse: a refresh also restores the saved application and resets a vanished one, which a read must not undo.
 * A refresh's list applies unless a later refresh's already has; a read's applies only if no refresh started after it.
 */
let refreshGeneration = 0;
let refreshApplied = 0;

/**
 * The other side's sources after a fresh list, and the choice among them, worked out at once so the store moves
 * in one step: a running capture follows the whole store, and a choice that passed through the whole system on its
 * way back would close it, open the whole system, then close that and open the application again.
 */
function participantListing(
  state: Pick<AudioStore, 'selectedParticipantSource' | 'persistedParticipantAppKey'>,
  sources: AudioDevice[],
  keepChoice: boolean,
): Pick<AudioStore, 'participantSources' | 'selectedParticipantSource'> {
  const current = state.selectedParticipantSource;
  // The default is a sentinel that is always present in the list, so an
  // exact-match-first rule would match it on every fresh launch and never
  // reach the saved application below.
  const hasRealSelection = !!current
    && current.deviceId !== DEFAULT_PARTICIPANT_SOURCE.deviceId;

  if (hasRealSelection) {
    const sameDevice = sources.find((s) => s.deviceId === current!.deviceId);
    if (sameDevice) {
      return { participantSources: sources, selectedParticipantSource: sameDevice };
    }
  }

  // The pid changed - the app restarted, or so did Sokuji - so re-find it
  // by its stable key. Without this the selection silently reverted to
  // whole-system capture on every launch, which on macOS then demanded
  // Screen Recording for a feature that does not need it.
  // The saved key is for start-up and the refresh buttons only: a read as the picker opens keeps the whole system
  // when it stands in for a saved application, and the key stays for the next refresh (spec §7.4).
  const wantedKey = (hasRealSelection ? current!.appKey : null)
    || (keepChoice ? null : state.persistedParticipantAppKey);
  if (wantedKey) {
    const byKey = sources.find((s) => s.appKey && s.appKey === wantedKey);
    if (byKey) {
      console.info(`[Sokuji] [AudioStore] Re-matched participant source by key: ${byKey.label} (${byKey.deviceId})`);
      return { participantSources: sources, selectedParticipantSource: byKey };
    }
  }

  // Only start-up and the refresh buttons may reset the choice to the whole system (spec §7.4): a read as the
  // picker opens keeps an application that is neither listed by id nor re-found by key (it may simply not be
  // playing now), and lists it.
  if (keepChoice && hasRealSelection) {
    return { participantSources: [...sources, current!], selectedParticipantSource: current };
  }

  // Genuinely gone: keeping a stale selection would fail the next session.
  return { participantSources: sources, selectedParticipantSource: DEFAULT_PARTICIPANT_SOURCE };
}

/**
 * What the audio store holds before anything is stored. One object: the store's initial state spreads it and a
 * session preset reads its fallbacks from it, so the two cannot drift.
 */
export const AUDIO_SETTING_DEFAULTS = {
  mode: 'speaker' as AudioMode,
  otherSide: 'meeting' as OtherSide,
  isMicMuted: false,
  isMonitorMuted: true, // opt-in audio
  isParticipantMuted: false,
  noiseSuppressionMode: 'enhanced' as NoiseSuppressionMode,
  echoCancellationMode: 'all' as EchoCancellationMode,
  isRealVoicePassthroughEnabled: false,
  realVoicePassthroughVolume: 0.2,
  webgpuHallucinationFilter: true,
};

const useAudioStore = create<AudioStore>()(
  subscribeWithSelector((set, get) => ({
    // Initial state
    audioInputDevices: [],
    audioMonitorDevices: [],
    selectedInputDevice: null,
    selectedMonitorDevice: null,
    participantSources: [],
    selectedParticipantSource: DEFAULT_PARTICIPANT_SOURCE,
    persistedParticipantAppKey: null,
    savedInputDeviceId: null,
    savedMonitorDeviceId: null,
    unusableInputIds: [],
    devicesLoaded: false,
    outputLabelsKnown: false,
    defaultOutputForm: unknownForm(),
    nativeFormsCurrent: false,
    isLoading: true,
    ...AUDIO_SETTING_DEFAULTS,

    // Mode + per-channel mute flags
    bothPopoverSeen: false,
    outlets: defaultOutlets(),
    participantTapAudioSeen: false,
    participantCaptureWidened: false,

    // Basic setters
    setParticipantCaptureWidened: (on) => {
      if (get().participantCaptureWidened !== on) set({ participantCaptureWidened: on });
    },

    markParticipantTapAudioSeen: () => {
      if (get().participantTapAudioSeen) return;
      set({ participantTapAudioSeen: true });
      void persistSetting(STORAGE_KEYS.PARTICIPANT_TAP_AUDIO_SEEN, true);
    },
    setInputDevices: (devices) => set({ audioInputDevices: devices }),
    setMonitorDevices: (devices) => set({ audioMonitorDevices: devices }),
    setParticipantSources: (sources, options) => set((state) => participantListing(state, sources, options?.keepChoice === true)),

    selectParticipantSource: (source) => {
      console.info(`[Sokuji] [AudioStore] Selected participant source: ${source.label} (${source.deviceId})`);
      // Mirror the key in memory too, so a refresh right after selecting does
      // not fall back to a stale value loaded at startup.
      set({ selectedParticipantSource: source, persistedParticipantAppKey: source.appKey ?? null });
      // Persist the stable key, not the deviceId: its pid is gone next launch.
      void persistSetting(STORAGE_KEYS.SELECTED_PARTICIPANT_APP_KEY, source.appKey ?? '');
    },
    selectInputDevice: (device) => {
      console.info(`[Sokuji] [AudioStore] Selected input device: ${device.label} (${device.deviceId})`);
      set({
        selectedInputDevice: device,
        savedInputDeviceId: device.deviceId,
        // The user asked for this one: try it again even if it failed before.
        unusableInputIds: get().unusableInputIds.filter((id) => id !== device.deviceId),
      });

      // Persist the selected device ID
      void persistSetting(STORAGE_KEYS.SELECTED_INPUT_DEVICE_ID, device.deviceId);
    },
    selectMonitorDevice: (device) => {
      console.info(`[Sokuji] [AudioStore] Selected monitor device: ${device.label} (${device.deviceId})`);
      set({ selectedMonitorDevice: device, savedMonitorDeviceId: device.deviceId });

      // Persist the selected device ID
      void persistSetting(STORAGE_KEYS.SELECTED_MONITOR_DEVICE_ID, device.deviceId);
    },
    setIsLoading: (loading) => set({ isLoading: loading }),
    
    toggleRealVoicePassthrough: () => {
      set((state) => {
        const newState = !state.isRealVoicePassthroughEnabled;
        console.info('[Sokuji] [AudioStore] Toggling real voice passthrough:', newState);
        void persistSetting(STORAGE_KEYS.IS_REAL_VOICE_PASSTHROUGH_ENABLED, newState);
        return { isRealVoicePassthroughEnabled: newState };
      });
    },

    setRealVoicePassthroughVolume: (volume) => {
      // Clamp volume between 0 and 0.6 (60%)
      const clampedVolume = Math.max(0, Math.min(0.6, volume));
      console.info('[Sokuji] [AudioStore] Setting real voice passthrough volume:', clampedVolume);
      set({ realVoicePassthroughVolume: clampedVolume });
      void persistSetting(STORAGE_KEYS.REAL_VOICE_PASSTHROUGH_VOLUME, clampedVolume);
    },

    setNoiseSuppressionMode: (mode) => {
      console.info('[Sokuji] [AudioStore] Setting noise suppression mode:', mode);
      set({ noiseSuppressionMode: mode });
      void persistSetting(STORAGE_KEYS.NOISE_SUPPRESSION_MODE, mode);
    },

    setEchoCancellationMode: (mode) => {
      set({ echoCancellationMode: mode });
      void persistSetting(STORAGE_KEYS.ECHO_CANCELLATION_MODE, mode);
    },

    setWebgpuHallucinationFilter: (enabled) => {
      set({ webgpuHallucinationFilter: enabled });
      void persistSetting(STORAGE_KEYS.WEBGPU_HALLUCINATION_FILTER, enabled);
    },

    // Mode + per-channel mute setters

    setOtherSide: (side) => {
      set({ otherSide: side });
      void persistSetting(STORAGE_KEYS.OTHER_SIDE, side);
    },
    setBothPopoverSeen: (seen) => {
      set({ bothPopoverSeen: seen });
      void persistSetting(STORAGE_KEYS.BOTH_POPOVER_SEEN, seen);
    },
    setOutletDevice: (name, device) => {
      set((state) => ({ outlets: { ...state.outlets, [name]: { ...state.outlets[name], device } } }));
      void persistSetting(outletKey(name, 'device'), device);
    },
    setOutletChannel: (name, channel) => {
      set((state) => ({ outlets: { ...state.outlets, [name]: { ...state.outlets[name], channel } } }));
      void persistSetting(outletKey(name, 'channel'), channel);
    },

    setMode: (target) => {
      set((state) => {
        const prev = state.mode;
        const prevSpeakerInScope = prev === 'speaker' || prev === 'both';
        const nextSpeakerInScope = target === 'speaker' || target === 'both';
        const nextParticipantInScope = target === 'participant' || target === 'both';

        const patch: Partial<AudioStore> = { mode: target };

        // Reset mute flags for newly-in-scope channels. The plan's
        // "Mode-Switch Behavior" section narrows the spec's "reset all three"
        // rule: only channels newly coming into scope reset their mute flag.
        if (nextSpeakerInScope && !prevSpeakerInScope) {
          patch.isMicMuted = false;
        }
        // Participant mute tracks mode scope (one-directional): auto-unmute
        // when participant is in scope (Participant/Both), auto-mute when it
        // leaves (Speaker). Manual setParticipantMuted toggles never touch
        // mode, so the binding only flows mode -> participant, never reverse.
        patch.isParticipantMuted = !nextParticipantInScope;

        // The monitor (I hear it too) is gated by `speakFor` (src/lib/session/shape.ts):
        // off under Text Only, in face-to-face, and in Both when the other
        // side's source would recapture it. The stored isMonitorMuted is left
        // as it is (the user's sticky preference); nothing needs to happen in
        // this action beyond the mode change itself.

        // Auto-pick first device for channels newly in scope without a selection.
        // Prefer non-virtual devices so we don't accidentally pick a Sokuji
        // loopback as the user's mic. Persist the selection so it survives
        // restart (otherwise setting would only live in memory until the user
        // explicitly picks a device via the popover or settings).
        if (nextSpeakerInScope && !state.selectedInputDevice && state.audioInputDevices.length > 0) {
          // Only a real microphone may be picked silently. Auto-selecting a
          // loopback or virtual input would wire this machine's own playback
          // into the speech pipeline with no warning shown anywhere — leaving
          // the selection empty makes the missing-mic state visible instead,
          // and the user can still pick such a device manually (with the
          // warning modal) when the routing is deliberate.
          const realMic = state.audioInputDevices.find(
            d => !isVirtualDevice(d as any) && !isLoopbackInput(d as any));
          if (realMic) {
            patch.selectedInputDevice = realMic;
            void persistSetting(STORAGE_KEYS.SELECTED_INPUT_DEVICE_ID, realMic.deviceId);
          } else {
            reportWarning('AudioStore', 'No real microphone available; leaving input unselected rather than auto-picking a loopback/virtual device');
          }
        }

        void persistSetting(STORAGE_KEYS.MODE, target);
        if ('isMicMuted' in patch) {
          void persistSetting(STORAGE_KEYS.IS_MIC_MUTED, patch.isMicMuted);
        }
        if ('isParticipantMuted' in patch) {
          void persistSetting(STORAGE_KEYS.IS_PARTICIPANT_MUTED, patch.isParticipantMuted);
        }

        return patch;
      });
    },

    setMicMuted: (muted) => {
      void persistSetting(STORAGE_KEYS.IS_MIC_MUTED, muted);
      set({ isMicMuted: muted });
    },

    setMonitorMuted: (muted) => {
      void persistSetting(STORAGE_KEYS.IS_MONITOR_MUTED, muted);
      set({ isMonitorMuted: muted });
    },

    setParticipantMuted: (muted) => {
      void persistSetting(STORAGE_KEYS.IS_PARTICIPANT_MUTED, muted);
      set({ isParticipantMuted: muted });
    },

    // Complex actions
    readParticipantSources: () => {
      if (participantSourcesRead) return participantSourcesRead;
      if (Date.now() - participantSourcesReadAt < PARTICIPANT_SOURCES_FRESH_MS) return Promise.resolve();
      const startedAt = refreshGeneration;
      const appliedAtStart = refreshApplied;
      participantSourcesRead = (async () => {
        try {
          const fresh = await listSystemAudioSources();
          // Nothing to list (web, extension, no system audio): there is nothing to update, and the next open intent
          // may read again. A failed read rejects instead, and is reported below.
          if (fresh.length === 0) return;
          // A refresh that started, or applied its list, since this read began owns the list (a refresh already running
          // when the read began may apply first and hold the newer one); this one stays unstamped so the next intent may read.
          if (startedAt !== refreshGeneration || appliedAtStart !== refreshApplied) return;
          get().setParticipantSources(fresh, { keepChoice: true });
          participantSourcesReadAt = Date.now();
        } catch (error) {
          reportWarning('AudioStore', `Failed to read participant sources: ${describeCause(error)}`, { cause: error });
        } finally {
          participantSourcesRead = null;
        }
      })();
      return participantSourcesRead;
    },

    refreshDevices: async (options) => {
      const reread = options?.reread === true;
      const generation = ++refreshGeneration;
      if (!reread) set({ isLoading: true });
      let participantError: unknown = null;

      try {
        const devices = reread ? await listAudioDevices({ warmUp: false }) : await listAudioDevices();
        // A re-read's listing that failed, or has no labels yet, is no evidence about the devices (as in `syncDevices`):
        // a failed one, taken as "no microphone", would mute the microphone and record that into the preset applied.
        // It changes no list, choice or mute; a re-read answers with an error below so the switch reports it.
        const evidence = !reread || devices.complete;

        if (evidence) {
          set({
            audioInputDevices: devices.inputs,
            audioMonitorDevices: devices.outputs,
            outputLabelsKnown: devices.outputLabelsKnown === true,
            defaultOutputForm: devices.defaultOutput ?? unknownForm(),
            nativeFormsCurrent: joinedCurrent(devices),
          });
        }

        // Only Electron can enumerate per-application sources; the extension
        // and the web build have none, and a per-app list is meaningless for
        // tab capture — listSystemAudioSources answers [] there itself.
        try {
          // Load the saved app key first: setParticipantSources uses it to
          // re-find the application, whose pid differs from last launch.
          // Also when none is saved: a key held from before (another preset's) must not re-find its application.
          const savedAppKey = await ServiceFactory.getSettingsService()
            .getSetting<string>(STORAGE_KEYS.SELECTED_PARTICIPANT_APP_KEY, '');
          if (get().persistedParticipantAppKey !== savedAppKey) set({ persistedParticipantAppKey: savedAppKey });
          // A failed read rejects, so it never stands for a list: it neither replaces the one shown nor counts as
          // applied below, and an earlier refresh still running applies its own.
          const listed = await listSystemAudioSources();
          // A later refresh whose list is already applied holds a newer one.
          if (generation > refreshApplied) {
            refreshApplied = generation;
            // A re-read takes the choice as the whole system, so the saved key decides, in one step.
            if (reread) set((state) => participantListing({ ...state, selectedParticipantSource: DEFAULT_PARTICIPANT_SOURCE }, listed, false));
            else get().setParticipantSources(listed);
          }
        } catch (error) {
          reportWarning('AudioStore', `Failed to list participant sources: ${describeCause(error)}`, { cause: error });
          if (reread) {
            // A failed read leaves the saved key without its application: the previous preset's application is not
            // this one's choice, and the next complete listing takes the whole system until it finds the saved one.
            participantError = error;
            set({ selectedParticipantSource: DEFAULT_PARTICIPANT_SOURCE });
          }
        }

        // Load saved device preferences and on/off states
        const settingsService = ServiceFactory.getSettingsService();
        if (await settingsService.getSetting<boolean>(STORAGE_KEYS.PARTICIPANT_TAP_AUDIO_SEEN, false)) {
          set({ participantTapAudioSeen: true });
        }
        const savedInputDeviceId = await settingsService.getSetting<string>(STORAGE_KEYS.SELECTED_INPUT_DEVICE_ID, '');
        const savedMonitorDeviceId = await settingsService.getSetting<string>(STORAGE_KEYS.SELECTED_MONITOR_DEVICE_ID, '');
        set({ savedInputDeviceId: savedInputDeviceId || null, savedMonitorDeviceId: savedMonitorDeviceId || null });
        const savedInputDeviceOn = await settingsService.getSetting<boolean | null>(STORAGE_KEYS.IS_INPUT_DEVICE_ON, null);
        const savedMonitorDeviceOn = await settingsService.getSetting<boolean | null>(STORAGE_KEYS.IS_MONITOR_DEVICE_ON, null);
        const savedPassthroughEnabled = await settingsService.getSetting<boolean | null>(STORAGE_KEYS.IS_REAL_VOICE_PASSTHROUGH_ENABLED, null);
        const savedPassthroughVolume = await settingsService.getSetting<number | null>(STORAGE_KEYS.REAL_VOICE_PASSTHROUGH_VOLUME, null);
        const savedSystemAudioCaptureEnabled = await settingsService.getSetting<boolean | null>(STORAGE_KEYS.IS_SYSTEM_AUDIO_CAPTURE_ENABLED, null);

        // Restore noise suppression mode (with migration from old boolean)
        const savedMode = await settingsService.getSetting<string | null>(STORAGE_KEYS.NOISE_SUPPRESSION_MODE, null);
        if (savedMode !== null && (savedMode === 'off' || savedMode === 'standard' || savedMode === 'enhanced')) {
          console.info('[Sokuji] [AudioStore] Restored noise suppression mode:', savedMode);
          set({ noiseSuppressionMode: savedMode as NoiseSuppressionMode });
        } else {
          // Migrate from old boolean setting
          const oldEnabled = await settingsService.getSetting<boolean | null>(STORAGE_KEYS.IS_NOISE_SUPPRESS_ENABLED, null);
          if (oldEnabled !== null) {
            const migratedMode: NoiseSuppressionMode = oldEnabled ? 'standard' : 'off';
            console.info('[Sokuji] [AudioStore] Migrated noise suppression:', oldEnabled, '→', migratedMode);
            set({ noiseSuppressionMode: migratedMode });
            void persistSetting(STORAGE_KEYS.NOISE_SUPPRESSION_MODE, migratedMode, { silent: true });
          }
        }

        // Restore real voice passthrough state if saved
        if (savedPassthroughEnabled !== null) {
          console.info('[Sokuji] [AudioStore] Restored real voice passthrough state:', savedPassthroughEnabled);
          set({ isRealVoicePassthroughEnabled: savedPassthroughEnabled });
        }

        // Restore real voice passthrough volume if saved
        if (savedPassthroughVolume !== null) {
          console.info('[Sokuji] [AudioStore] Restored real voice passthrough volume:', savedPassthroughVolume);
          set({ realVoicePassthroughVolume: savedPassthroughVolume });
        }

        // Migration: derive new mode + mute fields from legacy flags (Phase 2).
        // If the new keys were already persisted, use them directly; otherwise
        // derive them from the legacy flags so upgrades are seamless.
        const savedAudioMode = await settingsService.getSetting<AudioMode | null>(STORAGE_KEYS.MODE, null);
        if (savedAudioMode === 'speaker' || savedAudioMode === 'participant' || savedAudioMode === 'both') {
          set({ mode: savedAudioMode });
        } else {
          const micOn = savedInputDeviceOn === true;
          const partOn = savedSystemAudioCaptureEnabled === true;
          const derived: AudioMode =
            micOn && partOn ? 'both' :
            partOn ? 'participant' :
            'speaker'; // includes "all off" — default to speaker per spec
          set({ mode: derived });
          void persistSetting(STORAGE_KEYS.MODE, derived);

          // Once new keys are written, set the legacy on-disk keys to null
          // so a future cleanup pass can grep for residue. We don't delete
          // them now because (a) ISettingsService has no removeSetting method,
          // and (b) leaving them as null preserves rollback recoverability.
          // The storage key constants are retained here for the null-out to
          // compile; they will be removed in a future release once the
          // adoption window has closed.
          void persistSetting(STORAGE_KEYS.IS_INPUT_DEVICE_ON, null, { silent: true });
          void persistSetting(STORAGE_KEYS.IS_MONITOR_DEVICE_ON, null, { silent: true });
          void persistSetting(STORAGE_KEYS.IS_SYSTEM_AUDIO_CAPTURE_ENABLED, null, { silent: true });
        }

        const savedOtherSide = await settingsService.getSetting<string | null>(STORAGE_KEYS.OTHER_SIDE, null);
        set({ otherSide: savedOtherSide === 'beside' ? 'beside' : 'meeting' });
        const [savedEchoCancellation, savedHallucinationFilter] = await Promise.all([
          settingsService.getSetting<string | null>(STORAGE_KEYS.ECHO_CANCELLATION_MODE, null),
          settingsService.getSetting<boolean | null>(STORAGE_KEYS.WEBGPU_HALLUCINATION_FILTER, null),
        ]);
        set({
          echoCancellationMode: savedEchoCancellation === 'app' ? 'app' : 'all',
          webgpuHallucinationFilter: savedHallucinationFilter !== false,
        });

        const savedBothPopoverSeen = await settingsService.getSetting<boolean | null>(STORAGE_KEYS.BOTH_POPOVER_SEEN, null);
        set({ bothPopoverSeen: savedBothPopoverSeen === true });

        const outlets = defaultOutlets();
        for (const name of OUTLET_NAMES) {
          const device = await settingsService.getSetting<unknown>(outletKey(name, 'device'), null);
          const channel = await settingsService.getSetting<unknown>(outletKey(name, 'channel'), 'auto');
          // A device that is not plugged in stays stored: `resolveOutlet` follows the default until it returns.
          outlets[name] = { device: typeof device === 'string' && device !== '' ? device : null, channel: isChannelChoice(channel) ? channel : 'auto' };
        }
        set({ outlets });

        const savedIsMicMuted = await settingsService.getSetting<boolean | null>(STORAGE_KEYS.IS_MIC_MUTED, null);
        if (typeof savedIsMicMuted === 'boolean') {
          set({ isMicMuted: savedIsMicMuted });
        } else {
          const derivedMicMuted = savedInputDeviceOn === false;
          set({ isMicMuted: derivedMicMuted });
          void persistSetting(STORAGE_KEYS.IS_MIC_MUTED, derivedMicMuted);
        }

        const savedIsMonitorMuted = await settingsService.getSetting<boolean | null>(STORAGE_KEYS.IS_MONITOR_MUTED, null);
        if (typeof savedIsMonitorMuted === 'boolean') {
          set({ isMonitorMuted: savedIsMonitorMuted });
        } else {
          const derivedMonitorMuted = savedMonitorDeviceOn !== true;
          set({ isMonitorMuted: derivedMonitorMuted });
          void persistSetting(STORAGE_KEYS.IS_MONITOR_MUTED, derivedMonitorMuted);
        }

        const savedIsParticipantMuted = await settingsService.getSetting<boolean | null>(STORAGE_KEYS.IS_PARTICIPANT_MUTED, null);
        if (typeof savedIsParticipantMuted === 'boolean') {
          set({ isParticipantMuted: savedIsParticipantMuted });
        } else {
          const derivedParticipantMuted = savedSystemAudioCaptureEnabled === false;
          set({ isParticipantMuted: derivedParticipantMuted });
          void persistSetting(STORAGE_KEYS.IS_PARTICIPANT_MUTED, derivedParticipantMuted);
        }

        // A re-read that could not list the devices, or the participant sources, answers with an error after keeping
        // every setting restored above: the switch reports it, and the devices keep their old choice until one lands.
        if (!evidence) throw new Error('the audio device listing was incomplete');
        if (participantError !== null) throw participantError;

        // Restore the saved input device, or choose one (deviceChoice.ts: the
        // same rule the automatic sync applies).
        // A re-read: the device the previous preset selected is not this preset's choice.
        const input = chooseInput({
          devices: devices.inputs,
          savedId: savedInputDeviceId || null,
          currentId: reread ? null : get().selectedInputDevice?.deviceId ?? null,
          unusable: new Set(get().unusableInputIds),
        });
        if (input) {
          if (input.deviceId !== get().selectedInputDevice?.deviceId) set({ selectedInputDevice: input });
        } else {
          // No real microphone available — either no input devices were
          // enumerated at all, or the only ones present are virtual/loopback
          // (e.g. Sokuji's own "Sokuji_Virtual_Mic"). Clear the selection
          // AND mute: canStartSession (MainPanel.tsx) gates purely on
          // !!selectedInputDevice — by design "mute state does not block
          // start" — so leaving a stale device object in place would let
          // a session start (and later unmute) against a device that's
          // no longer connected or was never meant to be listened to.
          // The automatic sync never does this: only a refresh mutes.
          const currentlyMuted = get().isMicMuted;
          set({ selectedInputDevice: null, isMicMuted: true });
          if (!currentlyMuted) {
            reportWarning('AudioStore', 'No real microphone found — clearing selection and turning mic off');
            void persistSetting(STORAGE_KEYS.IS_MIC_MUTED, true);
          }
        }

        // Restore the saved monitor device, or choose one (deviceChoice.ts).
        const defaultMonitorDevice = chooseOutput({
          devices: devices.outputs,
          savedId: savedMonitorDeviceId || null,
          currentId: reread ? null : get().selectedMonitorDevice?.deviceId ?? null,
        });
        if (defaultMonitorDevice?.deviceId !== get().selectedMonitorDevice?.deviceId) set({ selectedMonitorDevice: defaultMonitorDevice });

        // Note the virtual device if one is already present. The former
        // `else if (service.supportsVirtualDevices())` branch — which created
        // devices and re-read the device list — was unreachable: the old
        // audio service's virtual-device support hard-returned false, because
        // the extension reaches its virtual microphone through messaging
        // instead. Removed rather than migrated to report(): a diagnostic on
        // a dead path reads as if the path is live.
        if (devices.outputs.some(device => device.isVirtual)) {
          console.info('[Sokuji] [AudioStore] Virtual audio device detected');
        }

        return { defaultInputDevice: null, defaultMonitorDevice };
      } catch (error) {
        reportError('AudioStore', `Failed to refresh audio devices: ${describeCause(error)}`, { cause: error });
        // A re-read's failure is the switch's to know; a first refresh still answers as it always did.
        if (reread) throw error;
        return { defaultInputDevice: null, defaultMonitorDevice: null };
      } finally {
        set(reread ? { devicesLoaded: true } : { isLoading: false, devicesLoaded: true });
      }
    },

    syncDevices: async ({ retryUnusable = false } = {}) => {
      // Before the first refresh the saved devices are unknown: a choice now
      // would bypass them. That refresh reads the devices itself.
      if (!get().devicesLoaded) return;
      const listing = await listAudioDevices({ warmUp: false });
      const state = get();
      // The poll lists every 3 s while off the user's device: an unchanged list
      // keeps its array, and a sync that changes nothing sets nothing, so no
      // subscriber (playback, the routing, the pickers) wakes for it.
      const inputs = sameDevices(state.audioInputDevices, listing.inputs) ? state.audioInputDevices : listing.inputs;
      const outputs = sameDevices(state.audioMonitorDevices, listing.outputs) ? state.audioMonitorDevices : listing.outputs;
      const listsChanged = inputs !== state.audioInputDevices || outputs !== state.audioMonitorDevices;
      const outputLabelsKnown = listing.outputLabelsKnown === true;
      const labelsChanged = outputLabelsKnown !== state.outputLabelsKnown;
      const nextDefault = listing.defaultOutput ?? unknownForm();
      const defaultOutputForm = sameForm(state.defaultOutputForm, nextDefault) ? state.defaultOutputForm : nextDefault;
      const defaultChanged = defaultOutputForm !== state.defaultOutputForm;
      const nativeFormsCurrent = joinedCurrent(listing);
      const formsCurrentChanged = nativeFormsCurrent !== state.nativeFormsCurrent;
      const listingChanged = listsChanged || labelsChanged || defaultChanged || formsCurrentChanged;
      if (!listing.complete) {
        // A failed listing, or one without labels (no microphone permission
        // yet): virtual and loopback inputs cannot be told from real ones, so
        // the lists may change but no choice does — and a failure that looks
        // like "every device is gone" changes nothing at all.
        if ((inputs.length > 0 || outputs.length > 0) && listingChanged) set({ audioInputDevices: inputs, audioMonitorDevices: outputs, outputLabelsKnown, defaultOutputForm, nativeFormsCurrent });
        return;
      }
      // A mark lasts until its device leaves the list (replugged, it is tried
      // again), or until the OS reports a change: then every device is tried again.
      const marks = retryUnusable ? [] : state.unusableInputIds.filter((id) => inputs.some((device) => device.deviceId === id));
      const unusableInputIds = marks.length === state.unusableInputIds.length && marks.every((id, i) => id === state.unusableInputIds[i]) ? state.unusableInputIds : marks;
      const input = chooseInput({
        devices: inputs,
        savedId: state.savedInputDeviceId,
        currentId: state.selectedInputDevice?.deviceId ?? null,
        unusable: new Set(unusableInputIds),
      });
      const monitor = chooseOutput({ devices: outputs, savedId: state.savedMonitorDeviceId, currentId: state.selectedMonitorDevice?.deviceId ?? null });
      // The same object when neither the choice nor its name changed; a device
      // whose label changed (a placeholder becoming its real name) is replaced.
      const keep = (current: AudioDevice | null, next: AudioDevice | null) =>
        current && next && current.deviceId === next.deviceId && current.label === next.label ? current : next;
      const selectedInputDevice = keep(state.selectedInputDevice, input);
      const selectedMonitorDevice = keep(state.selectedMonitorDevice, monitor);
      if (
        !listingChanged &&
        unusableInputIds === state.unusableInputIds &&
        selectedInputDevice === state.selectedInputDevice &&
        selectedMonitorDevice === state.selectedMonitorDevice
      ) return;
      set({ audioInputDevices: inputs, audioMonitorDevices: outputs, outputLabelsKnown, defaultOutputForm, nativeFormsCurrent, unusableInputIds, selectedInputDevice, selectedMonitorDevice });
    },

    nativeOutputsChanged: () => {
      // Stale reads unknown at once, not when the re-list lands: that waits on
      // the browser, and a failed one changes nothing at all. A new answer
      // counts only once a listing has joined it, which the re-list does.
      if (currentNativeOutputs() === null && get().nativeFormsCurrent) set({ nativeFormsCurrent: false });
      void get().syncDevices();
    },

    markInputUnusable: (deviceId) => {
      if (!get().unusableInputIds.includes(deviceId)) set({ unusableInputIds: [...get().unusableInputIds, deviceId] });
      void get().syncDevices();
    },
  }))
);

// Export individual selectors for optimized subscriptions
export const useAudioInputDevices = () => useAudioStore((state) => state.audioInputDevices);
export const useAudioMonitorDevices = () => useAudioStore((state) => state.audioMonitorDevices);
export const useSelectedInputDevice = () => useAudioStore((state) => state.selectedInputDevice);
export const useSelectedMonitorDevice = () => useAudioStore((state) => state.selectedMonitorDevice);
export const useIsAudioLoading = () => useAudioStore((state) => state.isLoading);
export const useIsRealVoicePassthroughEnabled = () => useAudioStore((state) => state.isRealVoicePassthroughEnabled);
export const useRealVoicePassthroughVolume = () => useAudioStore((state) => state.realVoicePassthroughVolume);
export const useNoiseSuppressionMode = () => useAudioStore((state) => state.noiseSuppressionMode);
export const useSetNoiseSuppressionMode = () => useAudioStore((state) => state.setNoiseSuppressionMode);
export const useEchoCancellationMode = () => useAudioStore((state) => state.echoCancellationMode);
export const useSetEchoCancellationMode = () => useAudioStore((state) => state.setEchoCancellationMode);
export const useWebgpuHallucinationFilter = () => useAudioStore((state) => state.webgpuHallucinationFilter);
export const useSetWebgpuHallucinationFilter = () => useAudioStore((state) => state.setWebgpuHallucinationFilter);

// Backward-compatible wrappers
export const useIsNoiseSuppressEnabled = () => useAudioStore((state) => state.noiseSuppressionMode !== 'off');
export const useToggleNoiseSuppression = () => {
  const mode = useAudioStore((state) => state.noiseSuppressionMode);
  const setMode = useAudioStore((state) => state.setNoiseSuppressionMode);
  return () => setMode(mode === 'off' ? 'standard' : 'off');
};

// Export individual action selectors to avoid recreating objects
export const useSelectInputDevice = () => useAudioStore((state) => state.selectInputDevice);
export const useSelectMonitorDevice = () => useAudioStore((state) => state.selectMonitorDevice);
export const useParticipantSources = () => useAudioStore((state) => state.participantSources);
export const useParticipantCaptureWidened = () => useAudioStore((state) => state.participantCaptureWidened);
export const useSelectedParticipantSource = () => useAudioStore((state) => state.selectedParticipantSource);
export const useSelectParticipantSource = () => useAudioStore((state) => state.selectParticipantSource);
export const useToggleRealVoicePassthrough = () => useAudioStore((state) => state.toggleRealVoicePassthrough);
export const useSetRealVoicePassthroughVolume = () => useAudioStore((state) => state.setRealVoicePassthroughVolume);
export const useReadParticipantSources = () => useAudioStore((state) => state.readParticipantSources);
export const useRefreshDevices = () => useAudioStore((state) => state.refreshDevices);

// Mode + per-channel mute flag selectors
export const useMode = () => useAudioStore((state) => state.mode);
export const useIsMicMuted = () => useAudioStore((state) => state.isMicMuted);
export const useIsMonitorMuted = () => useAudioStore((state) => state.isMonitorMuted);
export const useIsParticipantMuted = () => useAudioStore((state) => state.isParticipantMuted);
export const useSetMode = () => useAudioStore((state) => state.setMode);
export const useOtherSide = () => useAudioStore((state) => state.otherSide);
export const useBothPopoverSeen = () => useAudioStore((state) => state.bothPopoverSeen);
export const useSetBothPopoverSeen = () => useAudioStore((state) => state.setBothPopoverSeen);
export const useSetOtherSide = () => useAudioStore((state) => state.setOtherSide);
export const useOutlets = () => useAudioStore((state) => state.outlets);
export const useSetOutletDevice = () => useAudioStore((state) => state.setOutletDevice);
export const useSetOutletChannel = () => useAudioStore((state) => state.setOutletChannel);
export const useSetMicMuted = () => useAudioStore((state) => state.setMicMuted);
export const useSetMonitorMuted = () => useAudioStore((state) => state.setMonitorMuted);
export const useSetParticipantMuted = () => useAudioStore((state) => state.setParticipantMuted);

// Scope-derivation selectors: pure derivations from mode.
// "In scope" means the channel is active for the current AudioMode.
export const useIsParticipantChannelInScope = () =>
  useAudioStore((state) => state.mode === 'participant' || state.mode === 'both');
/** The predicate behind `useIsSpeakerChannelInScope`, exported plain so callers
 *  outside a component (settingsStore's native-readiness gate) ask the same
 *  question as the hook rather than re-spelling the mode comparison. */
export const speakerChannelInScope = (mode: AudioMode) => mode === 'speaker' || mode === 'both';
export const useIsSpeakerChannelInScope = () =>
  useAudioStore((state) => speakerChannelInScope(state.mode));

// Export actions with memoization to prevent recreating objects.
// Grouped by channel (matches useAudioContext ordering).
export const useAudioActions = () => {
  // Mic
  const selectInputDevice = useSelectInputDevice();
  const setMicMuted = useSetMicMuted();
  // Monitor
  const selectMonitorDevice = useSelectMonitorDevice();
  const setMonitorMuted = useSetMonitorMuted();
  // Participant
  const setParticipantMuted = useSetParticipantMuted();
  // Ancillary
  const toggleRealVoicePassthrough = useToggleRealVoicePassthrough();
  const setRealVoicePassthroughVolume = useSetRealVoicePassthroughVolume();
  const setNoiseSuppressionMode = useSetNoiseSuppressionMode();
  // Mode
  const setMode = useSetMode();
  // Globals
  const refreshDevices = useRefreshDevices();

  return useMemo(
    () => ({
      // Mic
      selectInputDevice, setMicMuted,
      // Monitor
      selectMonitorDevice, setMonitorMuted,
      // Participant
      setParticipantMuted,
      // Ancillary
      toggleRealVoicePassthrough, setRealVoicePassthroughVolume, setNoiseSuppressionMode,
      // Mode
      setMode,
      // Globals
      refreshDevices,
    }),
    [
      selectInputDevice, setMicMuted,
      selectMonitorDevice, setMonitorMuted,
      setParticipantMuted,
      toggleRealVoicePassthrough, setRealVoicePassthroughVolume, setNoiseSuppressionMode,
      setMode,
      refreshDevices,
    ]
  );
};

// Compound hook returning every audio-store field consumers need —
// kept flat for backwards compatibility with existing destructures.
// Grouped logically: 4 channels (mic, monitor, participant source,
// extension passthrough) + ancillary streams + globals.
export const useAudioContext = () => {
  // --- Channel: Mic ---
  const audioInputDevices = useAudioInputDevices();
  const selectedInputDevice = useSelectedInputDevice();
  const isMicMuted = useIsMicMuted();

  // --- Channel: Monitor ---
  const audioMonitorDevices = useAudioMonitorDevices();
  const selectedMonitorDevice = useSelectedMonitorDevice();
  const isMonitorMuted = useIsMonitorMuted();

  // --- Channel: Participant ---
  const isParticipantMuted = useIsParticipantMuted();

  // --- Mode ---
  const mode = useMode();

  // --- Ancillary: real-voice passthrough + noise suppression ---
  const isRealVoicePassthroughEnabled = useIsRealVoicePassthroughEnabled();
  const realVoicePassthroughVolume = useRealVoicePassthroughVolume();
  const noiseSuppressionMode = useNoiseSuppressionMode();

  // --- Globals ---
  const isLoading = useIsAudioLoading();

  // Actions bundle (memoized in useAudioActions; spread below)
  const actions = useAudioActions();

  return useMemo(
    () => ({
      // Mic
      audioInputDevices, selectedInputDevice, isMicMuted,
      // Monitor
      audioMonitorDevices, selectedMonitorDevice, isMonitorMuted,
      // Participant
      isParticipantMuted,
      // Mode
      mode,
      // Ancillary
      isRealVoicePassthroughEnabled, realVoicePassthroughVolume, noiseSuppressionMode,
      // Globals
      isLoading,
      // All actions (mic / monitor / participant / ancillary / mode)
      ...actions,
    }),
    [
      audioInputDevices, selectedInputDevice, isMicMuted,
      audioMonitorDevices, selectedMonitorDevice, isMonitorMuted,
      isParticipantMuted,
      mode,
      isRealVoicePassthroughEnabled, realVoicePassthroughVolume, noiseSuppressionMode,
      isLoading,
      actions,
    ]
  );
};

export default useAudioStore;