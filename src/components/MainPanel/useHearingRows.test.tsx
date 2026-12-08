// `wantsHear`: what "I hear" would be without the whole-system capture (owner, 2026-12-08), so "not in effect yet"
// can say it takes effect once an application is the source; `themOn` is that, unless the capture blocks it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';

const unit = vi.hoisted(() => ({ value: { capabilities: { speech: 'optional', participantSpeech: true } } as unknown }));
vi.mock('../../lib/plan/fromStores', () => ({ useStageUnit: () => unit.value }));
vi.mock('./useFaceToFace', () => ({ useFaceToFace: () => ({ active: false }) }));
vi.mock('../../app/useRun', () => ({ useRunParticipantSpeech: () => null }));
vi.mock('../../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/environment')>()),
  getEnvironment: () => 'electron', isElectron: () => true,
}));

import { useHearingRows } from './useHearingRows';
import useAudioStore from '../../stores/audioStore';
import { useRoutingStore } from '../../stores/routingStore';

const SYSTEM = { deviceId: 'default', label: 'Entire system' };
const speech = (value: 'optional' | 'always' | 'never', participantSpeech = true) => {
  unit.value = { capabilities: { speech: value, participantSpeech } };
};

beforeEach(() => {
  speech('optional');
  useAudioStore.setState({ mode: 'both', selectedParticipantSource: SYSTEM, participantCaptureWidened: false } as never);
  useRoutingStore.setState({ participantSpeech: true });
});

describe('useHearingRows — wantsHear', () => {
  it('follows the stored choice, and themOn is off only because the whole system is captured', () => {
    const { result } = renderHook(() => useHearingRows(false));
    expect(result.current).toMatchObject({ recaptured: true, wantsHear: true, themOn: false });
    useRoutingStore.setState({ participantSpeech: false });
    expect(renderHook(() => useHearingRows(false)).result.current).toMatchObject({ wantsHear: false, themOn: false });
  });

  it('is on for a speech stage that always speaks and off for one that never does, whatever the stored choice', () => {
    useRoutingStore.setState({ participantSpeech: false });
    speech('always');
    expect(renderHook(() => useHearingRows(false)).result.current.wantsHear).toBe(true);
    useRoutingStore.setState({ participantSpeech: true });
    speech('never');
    expect(renderHook(() => useHearingRows(false)).result.current.wantsHear).toBe(false);
  });

  it('is off where the other side\'s speech is not offered', () => {
    speech('optional', false);
    expect(renderHook(() => useHearingRows(false)).result.current.wantsHear).toBe(false);
  });

  it('is themOn once an application is the source', () => {
    useAudioStore.setState({ selectedParticipantSource: { deviceId: 'app:pid:7', label: 'Zoom' } } as never);
    expect(renderHook(() => useHearingRows(false)).result.current).toMatchObject({ recaptured: false, wantsHear: true, themOn: true });
  });
});
