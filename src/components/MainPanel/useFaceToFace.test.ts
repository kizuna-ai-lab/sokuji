import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import useAudioStore from '../../stores/audioStore';
import { useProviderStore } from '../../stores/providerStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { runsOn } from '../../stores/lineUpStore.testing';
import { bingProvider } from '../../providers/bing/provider';
import { edgeProvider } from '../../providers/edge/provider';
import { localInferenceProvider } from '../../providers/localInference/provider';
import { sonioxProvider } from '../../providers/soniox/provider';
import { useRoutingStore } from '../../stores/routingStore';
import { useSettingsStore } from '../../stores/settingsStore';
const runSpeech = vi.hoisted(() => ({ value: null as boolean | null }));
vi.mock('../../app/useRun', () => ({ useRunParticipantSpeech: () => runSpeech.value }));
const environment = vi.hoisted(() => ({ value: 'web' as 'web' | 'electron' | 'extension' }));
vi.mock('../../utils/environment', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../utils/environment')>()), getEnvironment: () => environment.value }));
// A plan whose transcribing unit offers face to face while nothing translates (a session that only transcribes): no
// shipped unit does both, so the test sets it up.
const onlyTranscribes = vi.hoisted(() => ({ value: false }));
vi.mock('../../lib/plan/fromStores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/plan/fromStores')>();
  return {
    ...actual,
    useStageUnit: (stage: Parameters<typeof actual.useStageUnit>[0]) => {
      const found = actual.useStageUnit(stage);
      if (!onlyTranscribes.value) return found;
      if (stage === 'translation') return null;
      return stage === 'transcription' && found ? { ...found, capabilities: { ...found.capabilities, faceToFace: true } } : found;
    },
  };
});
import { checkPlan } from '../../lib/plan/checks';
import { planFromStores } from '../../lib/plan/fromStores';
import { useFaceToFace, earsLegend, voicedEars, type FaceToFaceView } from './useFaceToFace';

describe('useFaceToFace', () => {
  const pick = (id: string) => {
    runsOn(id);
    useProviderStore.setState({ entries: { [id]: { settings: {}, credentials: {}, pair: { source: 'ja', target: 'en' } } } } as never);
  };
  beforeEach(() => {
    useLineUpStore.setState({ lineUp: null, stored: false });
    useAudioStore.setState({ mode: 'both', otherSide: 'beside' });
    useRoutingStore.setState({ participantSpeech: null });
    useAudioStore.setState({ audioMonitorDevices: [{ deviceId: 'out-1', label: 'AirPods Pro' }] as never, selectedMonitorDevice: { deviceId: 'out-1', label: 'AirPods Pro' } as never, outlets: { other: { device: null, channel: 'auto' }, me: { device: null, channel: 'auto' }, them: { device: null, channel: 'auto' } }, isMonitorMuted: true });
    useSettingsStore.setState({ textOnly: false });
    environment.value = 'web';
    runSpeech.value = null;
    useAudioStore.setState({ participantCaptureWidened: false, selectedParticipantSource: null });
  });

  // The gate refuses a plan that translates nothing whenever face to face is asked, whatever its transcribing unit offers.
  it('is refused where the unit offers face to face but the session only transcribes', () => {
    pick('soniox');
    onlyTranscribes.value = true;
    try {
      const { result } = renderHook(() => useFaceToFace());
      expect(result.current).toMatchObject({ offered: true, refused: true });
      act(() => useAudioStore.setState({ otherSide: 'meeting' }));
      expect(result.current.refused).toBe(false);
    } finally {
      onlyTranscribes.value = false;
    }
  });

  it('is offered and active under Soniox in Both, beside me, with my language and theirs', () => {
    pick('soniox');
    const { result } = renderHook(() => useFaceToFace());
    expect(result.current).toEqual({ offered: true, active: true, refused: false, me: 'ja', other: 'en', speaks: { speaker: true, participant: true }, ears: { speaker: 'right', participant: 'left' }, outletDevices: { other: 'AirPods Pro', them: 'AirPods Pro' } });
  });

  it('is refused, not offered, where Soniox transcribes and another service translates: "beside me" stays chosen and cannot run', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    const entry = { credentials: {}, pair: { source: 'ja', target: 'en' } };
    useProviderStore.setState({ entries: { soniox: { ...entry, settings: sonioxProvider.settings.defaults }, local_inference: { ...entry, settings: localInferenceProvider.settings.defaults }, bing: { ...entry, settings: bingProvider.settings.defaults }, edge: { ...entry, settings: edgeProvider.settings.defaults } } } as never);
    const { result } = renderHook(() => useFaceToFace());
    expect(result.current).toMatchObject({ offered: false, active: false, refused: true });
    // In a meeting: nothing is refused.
    act(() => useAudioStore.setState({ otherSide: 'meeting' }));
    expect(result.current).toMatchObject({ offered: false, active: false, refused: false });
    // Soniox translating too: offered again.
    act(() => { useAudioStore.setState({ otherSide: 'beside' }); useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'edge', summarisation: null }, stored: true }); });
    expect(result.current).toMatchObject({ offered: true, active: true, refused: false });
  });

  // `refused` is broader than the start check on purpose: it leaves out "could the transcribing service run face to
  // face at all", so "Other side" stays on show, the only visible way out of the "Not available face to face" lock on
  // Translate. Where the transcribing service cannot, the start check lets an ordinary meeting run, and `refused` holds.
  it('is refused where the start check lets the session run as an ordinary meeting: a transcriber that cannot do it, another service translating', () => {
    useLineUpStore.setState({ lineUp: { transcription: 'local_inference', translation: 'bing', speech: 'edge', summarisation: null }, stored: true });
    const entry = { credentials: {}, pair: { source: 'en', target: 'ja' } };
    useProviderStore.setState({ entries: { local_inference: { ...entry, settings: localInferenceProvider.settings.defaults }, bing: { ...entry, settings: bingProvider.settings.defaults }, edge: { ...entry, settings: edgeProvider.settings.defaults } } } as never);
    const state = planFromStores();
    expect(state.state).toBe('ready');
    if (state.state !== 'ready') return;
    const leg = (source: string, target: string) => ({ direction: { source, target }, speech: false });
    expect(checkPlan(state.plan, { accounts: state.accounts, contexts: { speaker: leg('en', 'ja'), participant: leg('ja', 'en') }, faceToFaceAsked: true })).toBeNull();
    const { result } = renderHook(() => useFaceToFace());
    expect(result.current).toMatchObject({ offered: false, active: false, refused: true });
  });

  // Transcription only has no unit that translates, so today's rule (another unit translates) would not see it: the
  // "beside me" choice would hide with no way to change it (owner, 2026-12-08).
  it('is refused with transcription only on and face to face asked: "beside me" stays on show to be changed', () => {
    pick('soniox');
    useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null, transcriptionOnly: true }, stored: true });
    const { result } = renderHook(() => useFaceToFace());
    expect(result.current).toMatchObject({ offered: false, active: false, refused: true });
    act(() => useAudioStore.setState({ otherSide: 'meeting' }));
    expect(result.current.refused).toBe(false);
    act(() => useAudioStore.setState({ otherSide: 'beside', mode: 'speaker' }));
    expect(result.current.refused).toBe(false);
    // Translate back on: Soniox offers it again.
    act(() => { useAudioStore.setState({ mode: 'both' }); useLineUpStore.setState({ lineUp: { transcription: 'soniox', translation: 'soniox', speech: 'soniox', summarisation: null }, stored: true }); });
    expect(result.current).toMatchObject({ offered: true, active: true, refused: false });
  });

  it('is neither under a provider without it (Review Focus 1)', () => {
    pick('openai');
    const { result } = renderHook(() => useFaceToFace());
    expect(result.current).toMatchObject({ offered: false, active: false });
  });

  it('voices both legs face-to-face on auto; Text Only silences mine, the switch theirs', () => {
    pick('soniox');
    const { result } = renderHook(() => useFaceToFace());
    expect(result.current.speaks).toEqual({ speaker: true, participant: true });
    act(() => { useSettingsStore.setState({ textOnly: true }); });
    expect(result.current.speaks).toEqual({ speaker: false, participant: true });
    act(() => { useRoutingStore.setState({ participantSpeech: false }); });
    expect(result.current.speaks).toEqual({ speaker: false, participant: false });
  });

  it('follows an application capture that widens to the whole system, live', () => {
    pick('soniox');
    environment.value = 'electron';
    useAudioStore.setState({ otherSide: 'meeting', selectedParticipantSource: { deviceId: 'app:42', label: 'App' } });
    useRoutingStore.setState({ participantSpeech: true });
    const { result } = renderHook(() => useFaceToFace());
    expect(result.current.speaks.participant).toBe(true);
    act(() => { useAudioStore.setState({ participantCaptureWidened: true }); });
    expect(result.current.speaks.participant).toBe(false);
  });

  it("speaks.participant is the run's frozen value while a run is live, the stores' when idle", () => {
    pick('soniox');
    environment.value = 'electron';
    useAudioStore.setState({ otherSide: 'meeting', selectedParticipantSource: { deviceId: 'app:42', label: 'App' } });
    useRoutingStore.setState({ participantSpeech: true });
    const { result, rerender } = renderHook(() => useFaceToFace());
    expect(result.current.speaks.participant).toBe(true);
    runSpeech.value = false;
    rerender();
    expect(result.current.speaks.participant).toBe(false);
  });

  it("in a run that speaks the other side, speaks.participant follows Translation I hear live (#595)", () => {
    pick('soniox');
    useRoutingStore.setState({ participantSpeech: true });
    runSpeech.value = true;
    const { result } = renderHook(() => useFaceToFace());
    expect(result.current.speaks.participant).toBe(true);
    act(() => { useRoutingStore.setState({ participantSpeech: false }); });
    expect(result.current.speaks.participant).toBe(false);
  });

  it("tells an outlet's own device from the default fallback, and a stale id falls back to the default", () => {
    pick('soniox');
    useAudioStore.setState({ audioMonitorDevices: [{ deviceId: 'out-1', label: 'AirPods Pro' }, { deviceId: 'out-2', label: 'USB Speakers' }] as never });
    const { result } = renderHook(() => useFaceToFace());
    act(() => { useAudioStore.getState().setOutletDevice('other', 'out-2'); });
    expect(result.current.outletDevices).toEqual({ other: 'USB Speakers', them: 'AirPods Pro' });
    act(() => { useAudioStore.getState().setOutletDevice('them', 'gone'); });
    expect(result.current.outletDevices.them).toBe('AirPods Pro');
  });

  it('reads the ears and the devices from the outlets, live', () => {
    pick('soniox');
    const { result } = renderHook(() => useFaceToFace());
    expect(result.current.ears).toEqual({ speaker: 'right', participant: 'left' });
    // A centred pick belongs to its device: `them` is centred on a present device.
    act(() => { useAudioStore.getState().setOutletChannel('them', 'both'); useAudioStore.getState().setOutletDevice('them', 'out-1'); useAudioStore.getState().setOutletDevice('other', 'out-1'); });
    expect(result.current.ears).toEqual({ speaker: 'right' });
    expect(result.current.outletDevices).toEqual({ other: 'AirPods Pro', them: 'AirPods Pro' });
  });

  it('reads a centred pick whose device is unplugged as auto, as the routing does', () => {
    pick('soniox');
    useAudioStore.setState({ outlets: { other: { device: null, channel: 'auto' }, me: { device: null, channel: 'auto' }, them: { device: 'gone', channel: 'both' } } });
    const { result } = renderHook(() => useFaceToFace());
    expect(result.current.ears.participant).toBe('left');
  });

  it('voices both legs under Kizuna AI too, now that its participant speaks', () => {
    pick('kizunaai_soniox');
    const { result } = renderHook(() => useFaceToFace());
    expect(result.current.active).toBe(true);
    expect(result.current.speaks).toEqual({ speaker: true, participant: true });
  });

  it("in a meeting, follows the participant's switch, live", () => {
    pick('soniox');
    useAudioStore.setState({ otherSide: 'meeting' });
    const { result } = renderHook(() => useFaceToFace());
    expect(result.current.speaks.participant).toBe(false);
    act(() => { useRoutingStore.setState({ participantSpeech: true }); });
    expect(result.current.speaks.participant).toBe(true);
  });
});

const view: FaceToFaceView = { offered: true, active: true, me: 'ja', other: 'en', speaks: { speaker: true, participant: true }, ears: { speaker: 'right', participant: 'left' }, outletDevices: { other: 'AirPods Pro', them: 'AirPods Pro' } };

describe('earsLegend', () => {
  it('one entry per voiced leg, the left ear first, each with its device', () => {
    expect(earsLegend(view)).toEqual([
      { who: 'me', lang: 'ja', ear: 'left', device: 'AirPods Pro' },
      { who: 'other', lang: 'en', ear: 'right', device: 'AirPods Pro' },
    ]);
    expect(earsLegend({ ...view, ears: { speaker: 'left', participant: 'right' } })![0]).toMatchObject({ who: 'other', ear: 'left' });
  });
  it('centred outlets: entries without ears, me first (Review Focus 1)', () => {
    expect(earsLegend({ ...view, ears: {} })).toEqual([
      { who: 'me', lang: 'ja', device: 'AirPods Pro' },
      { who: 'other', lang: 'en', device: 'AirPods Pro' },
    ]);
  });
  it('leaves out a silent leg, and is absent when nothing is voiced or outside face-to-face', () => {
    expect(earsLegend({ ...view, speaks: { speaker: true, participant: false } })).toEqual([{ who: 'other', lang: 'en', ear: 'right', device: 'AirPods Pro' }]);
    expect(earsLegend({ ...view, speaks: { speaker: false, participant: false } })).toBeNull();
    expect(earsLegend({ ...view, active: false })).toBeNull();
  });
});

describe('voicedEars', () => {
  it("gives each voiced leg its ear, and 'centre' (no letter) to a centred outlet", () => {
    expect(voicedEars(view)).toEqual({ speaker: 'right', participant: 'left' });
    expect(voicedEars({ ...view, ears: { participant: 'left' } })).toEqual({ speaker: 'centre', participant: 'left' });
    expect(voicedEars({ ...view, ears: {} })).toEqual({ speaker: 'centre', participant: 'centre' });
    expect(voicedEars({ ...view, speaks: { speaker: true, participant: false } })).toEqual({ speaker: 'right' });
    expect(voicedEars({ ...view, ears: {}, speaks: { speaker: false, participant: true } })).toEqual({ participant: 'centre' });
  });
  it('is absent outside face-to-face, and when no leg is voiced', () => {
    expect(voicedEars({ ...view, active: false })).toBeNull();
    expect(voicedEars({ ...view, speaks: { speaker: false, participant: false } })).toBeNull();
  });
});
