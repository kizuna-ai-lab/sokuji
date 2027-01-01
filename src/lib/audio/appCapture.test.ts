import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createVirtualClock } from '../contract/clock';
import { createFakeSource, type FakeSource } from '../../providers/fake/source';

vi.mock('../../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (_key: string, def: unknown) => def,
      setSetting: async () => ({ success: true }),
    }),
  },
}));

const opened = vi.hoisted(() => ({ calls: [] as string[], sources: [] as FakeSource[] }));
vi.mock('./capture/mic', () => ({ openMic: vi.fn(async () => { opened.calls.push('mic'); return opened.sources[opened.sources.length - 1]; }) }));
vi.mock('./capture/systemAudio', () => ({ openSystemAudio: vi.fn(async () => { opened.calls.push('system'); return opened.sources[opened.sources.length - 1]; }) }));
vi.mock('./capture/tab', () => ({ openTab: vi.fn(async () => { opened.calls.push('tab'); return opened.sources[opened.sources.length - 1]; }) }));

const watch = vi.hoisted(() => ({ attached: [] as string[], detached: [] as string[] }));
vi.mock('./capture/echoWatch', () => ({
  createEchoWatch: () => ({
    attach: (leg: string) => { watch.attached.push(leg); return () => { watch.detached.push(leg); }; },
    onNotice: () => {},
    setDiagnostics: () => {},
  }),
}));

import useAudioStore from '../../stores/audioStore';
import { useScreenContextStore } from '../../stores/screenContextStore';
import { createSampler } from '../screen/sampler';
import { createAppCapture, micSettings, openAppSource, systemAudioSettings, tabSettings } from './appCapture';
import { LEVEL_BARS } from './levelMeter';
import type { Playback } from './playback';

function fakePlayback() {
  return { passthrough: vi.fn(), ttsTap: { read: () => new Float32Array(0) } } as unknown as Playback & { passthrough: ReturnType<typeof vi.fn> };
}

const clock = createVirtualClock(0);
const live = () => new AbortController().signal;

beforeEach(() => {
  opened.calls = [];
  opened.sources = [createFakeSource(clock, { voiced: true })];
  watch.attached = [];
  watch.detached = [];
});

describe('createAppCapture', () => {
  it('opens the microphone for the speaker and feeds its chunks to passthrough', async () => {
    const playback = fakePlayback();
    const capture = createAppCapture(playback, 'electron');
    await capture.openSource('speaker', live());
    clock.advance(100);
    expect(opened.calls).toEqual(['mic']);
    expect(playback.passthrough).toHaveBeenCalledTimes(1);
    expect(watch.attached).toEqual(['speaker']);
  });

  it("opens the system audio for the participant in Electron and the tab in the extension, and never passes it through", async () => {
    const playback = fakePlayback();
    await createAppCapture(playback, 'electron').openSource('participant', live());
    await createAppCapture(playback, 'extension').openSource('participant', live());
    clock.advance(100);
    expect(opened.calls).toEqual(['system', 'tab']);
    expect(playback.passthrough).not.toHaveBeenCalled();
    expect(watch.attached).toEqual(['participant', 'participant']);
  });

  it('refuses a participant source in the web build', async () => {
    await expect(createAppCapture(fakePlayback(), 'web').openSource('participant', live())).rejects.toThrow('no participant source');
  });

  it('detaches passthrough and the echo watch before it stops the capture', async () => {
    const playback = fakePlayback();
    const source = await createAppCapture(playback, 'electron').openSource('speaker', live());
    await source.stop();
    await source.stop();
    clock.advance(300);
    expect(watch.detached).toEqual(['speaker']);
    expect(opened.sources[0].stopped).toBe(true);
    expect(playback.passthrough).not.toHaveBeenCalled();
  });
});

describe('createAppCapture — levels', () => {
  it('has a level meter for each leg', () => {
    const capture = createAppCapture(fakePlayback(), 'electron');
    expect(capture.levels.speaker).toBeDefined();
    expect(capture.levels.participant).toBeDefined();
  });

  // The meter runs on the real clock, which barely moves between the latest
  // chunk landing and the read: the playhead sits at that chunk's start, so
  // the window is the chunk before it. Two chunks, then, for a window of the
  // fake source's tone.
  it("moves the leg's level meter as its source delivers chunks", async () => {
    const capture = createAppCapture(fakePlayback(), 'electron');
    await capture.openSource('speaker', live());
    clock.advance(200);
    expect([...capture.levels.speaker.read()].some((v) => v > 0)).toBe(true);
  });

  it('resets the level meter once the source stops', async () => {
    const capture = createAppCapture(fakePlayback(), 'electron');
    const source = await capture.openSource('speaker', live());
    clock.advance(200);
    expect([...capture.levels.speaker.read()].some((v) => v > 0)).toBe(true);
    await source.stop();
    expect([...capture.levels.speaker.read()]).toEqual(new Array(LEVEL_BARS).fill(0));
  });
});

describe('createAppCapture — the meter gate', () => {
  const flat = (levels: Float32Array) => [...levels].every((v) => v === 0);

  it("keeps a leg's meter flat while its gate is shut, and the other leg's moving", async () => {
    const capture = createAppCapture(fakePlayback(), 'electron', { meterGate: (leg) => leg !== 'speaker' });
    await capture.openSource('speaker', live());
    opened.sources.push(createFakeSource(clock, { voiced: true }));
    await capture.openSource('participant', live());
    clock.advance(200);
    expect(flat(capture.levels.speaker.read())).toBe(true);
    expect(flat(capture.levels.participant.read())).toBe(false);
  });

  // The meter's own staleness would keep the bars up for 300 ms of the real
  // clock, which barely moves here: flat at once means the gate reset it.
  it('flattens the meter at the first chunk after its gate shuts, and moves it again once the gate opens', async () => {
    let open = true;
    const capture = createAppCapture(fakePlayback(), 'electron', { meterGate: () => open });
    await capture.openSource('speaker', live());
    clock.advance(200);
    expect(flat(capture.levels.speaker.read())).toBe(false);
    open = false;
    clock.advance(100);
    expect(flat(capture.levels.speaker.read())).toBe(true);
    open = true;
    clock.advance(200);
    expect(flat(capture.levels.speaker.read())).toBe(false);
  });

  it('still passes a gated chunk through to playback', async () => {
    const playback = fakePlayback();
    const capture = createAppCapture(playback, 'electron', { meterGate: () => false });
    await capture.openSource('speaker', live());
    clock.advance(100);
    expect(playback.passthrough).toHaveBeenCalledTimes(1);
  });
});

describe('the settings the sources follow', () => {
  it("reads the microphone's label and listing from the audio store, and marks a device unusable through it", () => {
    const markInputUnusable = vi.fn();
    useAudioStore.setState({
      selectedInputDevice: { deviceId: 'mic-1', label: 'USB Mic' },
      audioInputDevices: [{ deviceId: 'mic-1', label: 'USB Mic' }],
      unusableInputIds: ['mic-2'],
      markInputUnusable,
    } as never);
    const settings = micSettings();
    expect(settings.deviceLabel()).toBe('USB Mic');
    expect(settings.isListed('mic-1')).toBe(true);
    expect(settings.isListed('mic-2')).toBe(false);
    expect(settings.isUnusable('mic-2')).toBe(true);
    expect(settings.isUnusable('mic-1')).toBe(false);
    settings.markUnusable('mic-1');
    expect(markInputUnusable).toHaveBeenCalledWith('mic-1');
  });
  describe('who is using the microphone (Windows desktop, spec 2026-10-13 §1)', () => {
    const bridge = window as unknown as { electron?: unknown };
    const onWindows = (invoke: (channel: string, data?: unknown) => Promise<unknown>) => {
      bridge.electron = { invoke: vi.fn(invoke), osInfo: { platform: 'win32' } };
      return bridge.electron as { invoke: ReturnType<typeof vi.fn> };
    };
    afterEach(() => { delete bridge.electron; });

    it('is not asked off Windows, or outside the desktop app', () => {
      expect(micSettings().appsUsing).toBeUndefined();
      bridge.electron = { invoke: vi.fn(), osInfo: { platform: 'darwin' } };
      expect(micSettings().appsUsing).toBeUndefined();
    });

    it('asks the main process about the device by its label', async () => {
      const electron = onWindows(async () => ({ ok: true, users: ['Zoom Meetings', 42] }));
      expect(await micSettings().appsUsing!('Microphone (AU05)')).toEqual(['Zoom Meetings']);
      expect(electron.invoke).toHaveBeenCalledWith('list-microphone-users', 'Microphone (AU05)');
    });

    it.each([
      ['the probe failed', async () => ({ ok: false, error: 'timeout' })],
      ['no device by that name was found', async () => ({ ok: true, users: null })],
      ['the call itself failed', async () => { throw new Error('no handler'); }],
    ])('cannot tell when %s', async (_case, answer) => {
      onWindows(answer);
      expect(await micSettings().appsUsing!('Mic')).toBeNull();
    });
  });

  it("reads the microphone's device, noise suppression, echo cancellation and mute from the audio store, live", () => {
    const settings = micSettings();
    useAudioStore.setState({ selectedInputDevice: { deviceId: 'mic-1', label: 'Mic' }, noiseSuppressionMode: 'standard', echoCancellationMode: 'app', isMicMuted: false });
    expect([settings.deviceId(), settings.noiseSuppression(), settings.echoCancellation(), settings.muted()]).toEqual(['mic-1', 'standard', 'app', false]);
    useAudioStore.setState({ isMicMuted: true, echoCancellationMode: 'all' });
    expect([settings.muted(), settings.echoCancellation()]).toEqual([true, 'all']);
  });

  it('reads the participant source, whole-system when none is chosen, and remembers audible audio', () => {
    const settings = systemAudioSettings();
    useAudioStore.setState({ selectedParticipantSource: null, participantTapAudioSeen: false });
    expect(settings.sourceId()).toBe('desktop-audio-loopback');
    useAudioStore.setState({ selectedParticipantSource: { deviceId: 'app:42', label: 'Zoom' } });
    expect(settings.sourceId()).toBe('app:42');
    settings.audioSeen();
    expect(useAudioStore.getState().participantTapAudioSeen).toBe(true);
  });

  it('marks the participant capture widened, and unmarks it', () => {
    const settings = systemAudioSettings();
    useAudioStore.setState({ participantCaptureWidened: false });
    settings.widened(true);
    expect(useAudioStore.getState().participantCaptureWidened).toBe(true);
    settings.widened(false);
    expect(useAudioStore.getState().participantCaptureWidened).toBe(false);
  });

  it("takes the tab's video with its audio exactly while screen context holds a sampler, live, whatever the switch says", () => {
    const settings = tabSettings();
    useScreenContextStore.setState({ sampler: null });
    // No sampler (switched off, or the screen path failed or the tab showed nothing): audio alone.
    expect(settings.video()).toBe(false);
    const sampler = createSampler(clock);
    useScreenContextStore.getState().set(sampler);
    expect(settings.video()).toBe(true);
    useScreenContextStore.getState().set(null);
    expect(settings.video()).toBe(false);
    sampler.close();
  });

  it('tells the sources when the audio store changes', () => {
    const listener = vi.fn();
    const off = micSettings().subscribe(listener);
    useAudioStore.setState({ isMicMuted: false });
    off();
    useAudioStore.setState({ isMicMuted: true });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('opens a silent source for a participant beside me, on every platform, and no capture (Review Focus 5)', async () => {
    for (const platform of ['electron', 'extension', 'web'] as const) {
      opened.calls.length = 0;
      const source = await createAppCapture(fakePlayback(), platform, { participantBeside: () => true }).openSource('participant', live());
      expect(opened.calls).toEqual([]);
      const pcm = vi.fn();
      source.onPcm(pcm);
      expect(pcm).not.toHaveBeenCalled();
      await source.stop();
    }
  });

  it('captures as usual when the participant is not beside me (Review Focus 1)', async () => {
    opened.sources.push(createFakeSource(clock));
    opened.calls.length = 0;
    await createAppCapture(fakePlayback(), 'electron', { participantBeside: () => false }).openSource('participant', live());
    expect(opened.calls).toEqual(['system']);
  });
});

describe('openAppSource', () => {
  it("opens each platform's source of a side alone, with no echo watch over it", async () => {
    await openAppSource('speaker', live(), 'web');
    await openAppSource('participant', live(), 'electron');
    await openAppSource('participant', live(), 'extension');
    expect(opened.calls).toEqual(['mic', 'system', 'tab']);
    expect(watch.attached).toEqual([]);
    await expect(openAppSource('participant', live(), 'web')).rejects.toThrow('no participant source');
  });
});
