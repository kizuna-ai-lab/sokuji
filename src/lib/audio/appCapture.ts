/**
 * The page's capture — with `appAudio.ts`, the only modules in `src/lib/audio`
 * that read the stores. Opens each leg's source for the platform, feeds the
 * microphone into playback's passthrough route and both legs into the echo
 * watch, and reads the settings the sources follow, live, from `audioStore`.
 */
import type { LegName } from '../conversation/types';
import type { Platform } from '../provider/types';
import type { OpenSource, Source } from '../session/source';
import useAudioStore from '../../stores/audioStore';
import { useScreenContextStore } from '../../stores/screenContextStore';
import { getEnvironment } from '../../utils/environment';
import { createEchoWatch, type EchoWatch } from './capture/echoWatch';
import { openMic, type MicSettings } from './capture/mic';
import { silentSource } from './capture/silent';
import { openSystemAudio, type SystemAudioSettings } from './capture/systemAudio';
import { openTab, type TabSettings } from './capture/tab';
import { createLevelMeter, type LevelMeter } from './levelMeter';
import type { Playback } from './playback';
import { targetTabIdFromSearch } from './tabMicrophone';

export interface AppCapture {
  openSource: OpenSource;
  /** For the echo notice (plan 1d): `useEchoNotice`'s one-listener contract. */
  echo: EchoWatch;
  /** Each leg's input spectrum for the footer's waveform: the output strip's frequency bars, over the chunks it delivers while `meterGate` lets them through. */
  levels: Readonly<Record<LegName, LevelMeter>>;
}

const audio = () => useAudioStore.getState();
const onAudioChange = (listener: () => void) => useAudioStore.subscribe(() => listener());

/** Asks the main process which applications are using a microphone (spec 2026-10-13 §1); null when it cannot tell. */
async function appsUsing(label: string): Promise<string[] | null> {
  try {
    const answer = (await window.electron.invoke('list-microphone-users', label)) as { ok?: unknown; users?: unknown } | undefined;
    if (answer?.ok !== true || !Array.isArray(answer.users)) return null;
    return answer.users.filter((user): user is string => typeof user === 'string');
  } catch {
    return null;
  }
}

export function micSettings(): MicSettings {
  // Windows desktop: the preload's `osInfo` says so (it is absent in the extension and on the web).
  const windowsDesktop = (window as { electron?: { osInfo?: { platform?: unknown } } }).electron?.osInfo?.platform === 'win32';
  return {
    deviceId: () => audio().selectedInputDevice?.deviceId,
    deviceLabel: () => audio().selectedInputDevice?.label,
    isListed: (id) => audio().audioInputDevices.some((device) => device.deviceId === id),
    isUnusable: (id) => audio().unusableInputIds.includes(id),
    markUnusable: (id) => audio().markInputUnusable(id),
    noiseSuppression: () => audio().noiseSuppressionMode,
    echoCancellation: () => audio().echoCancellationMode,
    muted: () => audio().isMicMuted,
    subscribe: onAudioChange,
    ...(windowsDesktop ? { appsUsing } : {}),
  };
}

export function systemAudioSettings(): SystemAudioSettings {
  return {
    sourceId: () => audio().selectedParticipantSource?.deviceId ?? 'desktop-audio-loopback',
    muted: () => audio().isParticipantMuted,
    subscribe: onAudioChange,
    audioSeen: () => audio().markParticipantTapAudioSeen(),
    widened: (on) => audio().setParticipantCaptureWidened(on),
  };
}

export function tabSettings(): TabSettings {
  return {
    tabId: () => targetTabIdFromSearch(window.location.search),
    outputDeviceId: () => audio().selectedMonitorDevice?.deviceId,
    muted: () => audio().isParticipantMuted,
    // While screen context holds the tab's picture its audio and video are one capture (Chrome allows one per tab): the
    // participant leg joins it. Without a held sampler (switched off, or the screen path failed or showed nothing) the
    // audio asks for no video, so the screen path can never take the participant leg down.
    video: () => useScreenContextStore.getState().sampler !== null,
  };
}

/** The source, with `cleanup` run once before it stops. */
function withCleanup(source: Source, cleanup: () => void): Source {
  let cleaned = false;
  return {
    onPcm: (listener) => source.onPcm(listener),
    onEnded: (listener) => source.onEnded(listener),
    onDegraded: (listener) => source.onDegraded(listener),
    async stop() {
      if (!cleaned) {
        cleaned = true;
        cleanup();
      }
      await source.stop();
    },
  };
}

export interface AppCaptureOptions {
  /** Checked per chunk: false, and the leg's meter reads flat. Absent: every chunk moves it. */
  meterGate?(leg: LegName): boolean;
  /** Read at open: the participant is beside me (face-to-face) and captures nothing. Absent: never. */
  participantBeside?(): boolean;
}

/** A side's source alone, over the settings it follows: no passthrough, no meter, no echo watch. */
export function openAppSource(leg: LegName, signal: AbortSignal, platform: Platform = getEnvironment()): Promise<Source> {
  if (leg === 'speaker') return openMic(micSettings(), signal);
  if (platform === 'electron') return openSystemAudio(systemAudioSettings(), signal);
  if (platform === 'extension') return openTab(tabSettings(), signal);
  return Promise.reject(new Error('This build has no participant source.'));
}

export function createAppCapture(playback: Playback, platform: Platform = getEnvironment(), options: AppCaptureOptions = {}): AppCapture {
  const { meterGate, participantBeside } = options;
  const echo = createEchoWatch(playback.ttsTap);
  const levels: Record<LegName, LevelMeter> = { speaker: createLevelMeter(), participant: createLevelMeter() };

  const open = (leg: LegName, signal: AbortSignal): Promise<Source> =>
    (leg === 'participant' && participantBeside?.() ? Promise.resolve(silentSource()) : openAppSource(leg, signal, platform));

  return {
    echo,
    levels,
    async openSource(leg, signal) {
      const source = await open(leg, signal);
      // The processed microphone is the original voice under the translation.
      const offPassthrough = leg === 'speaker' ? source.onPcm((pcm) => playback.passthrough(pcm)) : () => {};
      // A gate that shuts flattens the meter at its next chunk, not a stale
      // spell later: reset once on the way in, never per chunk.
      let metering = true;
      const offLevel = source.onPcm((pcm) => {
        if (!meterGate || meterGate(leg)) {
          metering = true;
          levels[leg].push(pcm);
        } else if (metering) {
          metering = false;
          levels[leg].reset();
        }
      });
      const detach = echo.attach(leg, source);
      return withCleanup(source, () => {
        offPassthrough();
        offLevel();
        levels[leg].reset();
        detach();
      });
    },
  };
}
