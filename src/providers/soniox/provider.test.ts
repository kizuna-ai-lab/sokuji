/**
 * Soniox's definition (Stage 2 Soniox, Task 11): what generic code reads —
 * its identity under the old enum's id and slice, its capabilities, its
 * own components and functions — and the two things only the whole
 * definition decides: the start gate over its languages and turn modes
 * (D20, ruling 5), and a cancelled start that opens nothing.
 */
import { describe, it, expect, vi } from 'vitest';
import { createVirtualClock } from '../../lib/contract/clock';
import type { SessionContext } from '../../lib/contract/adapter';
import { recordEvents } from '../../lib/contract/events';
import { planOf } from '../../lib/plan/testing';
import { capabilitiesAlone } from '../../lib/plan/wholeUnit';
import { gate } from '../../lib/session/shape';
import { buildSoniox, describeSoniox } from './config';
import { leaseRequest } from './leaseRequest';
import { sonioxAdapter, sonioxProvider } from './provider';
import { migrateSonioxSettings, SONIOX_DEFAULTS, sonioxCredentials, sonioxLanguages, sonioxSharedBoth } from './settings';
import { SonioxSettingsView } from './SonioxSettings';
import { SonioxTurnDetectionControls, SonioxTurnDetectionSummary } from './SonioxTurnDetection';
import { KEY, SHARED } from './testing';
import { SonioxIcon } from '../../components/Icons/ProviderIcons';

// The definition's `check` wraps the module's: seen through a spy, not the network.
const { checkSpy } = vi.hoisted(() => ({ checkSpy: vi.fn() }));
vi.mock('./check', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./check')>()),
  checkSoniox: checkSpy,
}));

const stt = sonioxProvider.units.find((u) => u.id === 'stt')!;
const tts = sonioxProvider.units.find((u) => u.id === 'tts')!;

describe('sonioxProvider', () => {
  it('offers face-to-face (a shared two_way socket with diarization)', () => {
    expect(capabilitiesAlone(sonioxProvider, 'transcription').faceToFace).toBe(true);
  });

  it("is Soniox with the user's own key, on every platform, not flagged, under the old enum's id and slice", () => {
    expect(sonioxProvider).toMatchObject({
      id: 'soniox',
      kind: 'own-key',
      platforms: ['electron', 'extension', 'web'],
      guideUrl: 'https://sokuji.kizuna.ai/docs/tutorials/soniox-setup',
    });
    expect(sonioxProvider.flagged).toBeUndefined();
    expect(sonioxProvider.icon).toBe(SonioxIcon);
    // An own key names no vendor: that is a managed provider's (Kizuna Soniox, Plan B).
    expect(sonioxProvider).not.toHaveProperty('vendor');
    expect(sonioxProvider.settings.key).toBe('soniox');
    expect(sonioxProvider.settings.defaults).toBe(SONIOX_DEFAULTS);
    expect(sonioxProvider.settings.migrate).toBe(migrateSonioxSettings);
  });

  it('reads split Both by the one rule (sonioxSharedBoth) in its builder and its lease (the settings view reads it too: SonioxSettings.test)', () => {
    // The settings view greys agent text where `inBoth && !sonioxSharedBoth(...)`: the lease's `bothSplit`, and in Both the builder's `sharedBoth` inverted.
    const context: SessionContext = { direction: { source: 'en', target: 'ja' }, speech: true, turns: 'auto' };
    for (const legs of [['speaker'], ['participant'], ['speaker', 'participant']] as const) {
      for (const faceToFace of [false, true]) {
        for (const bothModeSharedSession of [false, true]) {
          const s = { ...SONIOX_DEFAULTS, bothModeSharedSession };
          const split = legs.length === 2 && !sonioxSharedBoth(faceToFace, s);
          expect(leaseRequest({ legs, textOnly: false, participantSpeech: false, faceToFace }, s, false).bothSplit).toBe(split);
          if (legs.length === 2) expect(buildSoniox(context, s, { ...SHARED, faceToFace }).sharedBoth).toBe(!split);
        }
      }
    }
    // The agent text setting is Soniox's own, in its settings view: no provider member for it.
    expect(sonioxProvider).not.toHaveProperty('agentText');
    expect(sonioxProvider).not.toHaveProperty('splitBoth');
  });

  it('speaks optionally, takes no typed text, keeps the provider\'s boundaries, and offers both turn modes', () => {
    expect(tts.capabilities(SONIOX_DEFAULTS).speech).toBe('optional');
    expect(stt.capabilities(SONIOX_DEFAULTS).textInput).toBe(false);
    expect(stt.capabilities(SONIOX_DEFAULTS).boundaries).toBe('provider');
    expect(stt.capabilities(SONIOX_DEFAULTS).turns).toEqual(['auto', 'manual']);
  });

  it('declares a speed limit of 1.6 on its speech unit, and none on its text units', () => {
    expect(tts.capabilities(SONIOX_DEFAULTS).speedLimit).toBe(1.6);
    expect(stt.capabilities(SONIOX_DEFAULTS).speedLimit).toBeUndefined();
  });

  it("its components, check, builder and adapter are Soniox's own", async () => {
    const answer = { ok: false as const, reason: 'The key was refused.', code: 'auth' };
    checkSpy.mockResolvedValueOnce(answer);
    const signal = new AbortController().signal;
    const ctx = { pair: { source: 'en', target: 'ja' }, legs: ['speaker'] as const, signal };
    await expect(sonioxProvider.check(KEY, SONIOX_DEFAULTS, ctx)).resolves.toBe(answer);
    expect(checkSpy).toHaveBeenCalledWith(KEY, SONIOX_DEFAULTS, ctx);
    expect(sonioxProvider.Settings).toBe(SonioxSettingsView);
    expect(sonioxProvider.TurnDetection).toEqual({ Summary: SonioxTurnDetectionSummary, Controls: SonioxTurnDetectionControls });
    expect(sonioxProvider.TurnDetection).not.toHaveProperty('Help');
    expect(sonioxProvider.credentials).toBe(sonioxCredentials);
    expect(sonioxProvider.languages).toBe(sonioxLanguages);
    expect(stt.build).toBe(buildSoniox);
    expect(stt.describe).toBe(describeSoniox);
    expect(stt.start).toBe(sonioxAdapter.start);
    expect(sonioxProvider.session?.startBoth).toEqual(expect.any(Function));
    expect(sonioxProvider.session).not.toHaveProperty('prepare');
    expect(sonioxProvider.session).not.toHaveProperty('admit');
    expect(sonioxProvider.session).not.toHaveProperty('acquire');
  });

  it('the gate refuses Both on an auto source, and lets manual turns through (D20, ruling 5)', () => {
    const both = { plan: planOf(sonioxProvider), accounts: { soniox: { settings: SONIOX_DEFAULTS, credentials: {} } }, pair: { source: 'auto', target: 'en' }, legs: ['speaker', 'participant'] as const, turnMode: 'auto' as const };
    // An auto source never reverses, so the participant leg has no pair.
    expect(gate(both, 'electron')).toMatchObject({ code: 'participant_unsupported' });
    expect(gate({ ...both, pair: { source: 'ja', target: 'en' } }, 'electron')).toBeNull();
    // Manual turns: endpoint detection stays on, `endTurn` finalizes.
    expect(gate({ ...both, legs: ['speaker'], turnMode: 'push-to-talk' }, 'electron')).toBeNull();
  });

  it('its start refuses a cancelled request before opening any socket', async () => {
    const WebSocket = vi.fn();
    vi.stubGlobal('WebSocket', WebSocket);
    try {
      const context: SessionContext = { direction: { source: 'en', target: 'ja' }, speech: true, turns: 'auto' };
      const starting = stt.start!(
        { context, config: buildSoniox(context, SONIOX_DEFAULTS, SHARED), credentials: KEY, clock: createVirtualClock(0), signal: AbortSignal.abort(new Error('cancelled')) },
        recordEvents().events,
      );
      await expect(starting).rejects.toThrow(/cancelled/);
      expect(WebSocket).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
