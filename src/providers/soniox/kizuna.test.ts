/**
 * Kizuna AI's managed Soniox (Stage 2 Kizuna Soniox, rulings 2 and 6): the
 * definition `managed(soniox)` composes — Soniox's languages, builder and
 * adapter under the old enum's id and slice, the sign-in for a key, the
 * voice claim, the lease and the floor — and one run through the runner
 * over a stubbed `fetch` (ruling 12), a stand-in adapter keeping sockets out.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createVirtualClock } from '../../lib/contract/clock';
import type { AnyProvider } from '../../lib/provider/types';
import type { AuthContext } from '../../lib/run/types';
import { createRunner } from '../../lib/session/runner';
import type { RunShape } from '../../lib/session/types';
import { shapeWith } from '../../lib/plan/testing';
import { capabilitiesAlone } from '../../lib/plan/wholeUnit';
import { fakeProvider } from '../fake/provider';
import { FAKE_DEFAULTS } from '../fake/settings';
import { createFakeSource } from '../fake/source';
import { KIZUNA_PARTICIPANT_SPEECH, KizunaSonioxSettingsView, kizunaSonioxProvider } from './kizuna';
import { sonioxProvider } from './provider';
import { migrateSonioxSettings, SONIOX_DEFAULTS } from './settings';
import { SonioxSettingsView } from './SonioxSettings';

const getToken = async () => 'tok';
const signedIn: AuthContext = { signedIn: true, userId: 'u1', getToken };

afterEach(() => vi.unstubAllGlobals());

describe('kizunaSonioxProvider', () => {
  it('is Kizuna AI\'s Soniox: managed, under the old enum\'s id and slice, with the Kizuna AI quick start as its guide', () => {
    expect(kizunaSonioxProvider).toMatchObject({
      id: 'kizunaai_soniox',
      kind: 'managed',
      vendor: 'Soniox',
      platforms: ['electron', 'extension', 'web'],
    });
    expect(capabilitiesAlone(kizunaSonioxProvider, 'speech').participantSpeech).toBe(true);
    expect(capabilitiesAlone(kizunaSonioxProvider, 'transcription').faceToFace).toBe(true);
    expect(capabilitiesAlone(kizunaSonioxProvider, 'speech').speedLimit).toBe(1.6);
    expect(kizunaSonioxProvider.guideUrl).toBe('https://sokuji.kizuna.ai/docs/kizuna-ai/quick-start');
    expect(kizunaSonioxProvider.flagged).toBeUndefined();
    expect(kizunaSonioxProvider.settings).toEqual({ key: 'kizunaSoniox', defaults: SONIOX_DEFAULTS, migrate: migrateSonioxSettings });
    expect(kizunaSonioxProvider.icon).toBeTypeOf('function');
  });

  it('reads the sign-in and checks nothing', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect(kizunaSonioxProvider.credentials.read({}, { signedIn: false, getToken })).toEqual({ missing: 'Sign in to use Kizuna AI Soniox.', code: 'sign_in_required' });
    expect(kizunaSonioxProvider.credentials.read({}, { signedIn: true, loaded: false, getToken })).toMatchObject({ code: 'sign_in_pending' });
    expect(kizunaSonioxProvider.credentials.read({}, signedIn)).toEqual({ signedIn: true });
    await expect(kizunaSonioxProvider.check({ signedIn: true }, SONIOX_DEFAULTS, { pair: { source: 'en', target: 'ja' }, legs: ['speaker'] })).resolves.toEqual({ ok: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is Soniox's languages, units and turn detection", () => {
    for (const member of ['languages', 'TurnDetection'] as const) {
      expect(kizunaSonioxProvider[member], member).toBe(sonioxProvider[member]);
    }
    // Soniox's text units, over its builders and its adapter. The voice is made anew, with the twin's own flag.
    const [stt, alone] = kizunaSonioxProvider.units;
    const [ownStt, ownAlone] = sonioxProvider.units;
    for (const [unit, own] of [[stt, ownStt], [alone, ownAlone]]) {
      for (const member of ['build', 'describe', 'start'] as const) expect(unit[member], `${unit.id} ${member}`).toBe(own[member]);
    }
    expect(kizunaSonioxProvider.session!.startBoth).toBe(sonioxProvider.session!.startBoth);
    // Its file recognition is its own, never the base's: Soniox's needs the user's key, which the twin does not have.
    expect(kizunaSonioxProvider.fileRecognition).toBeTypeOf('function');
    expect(kizunaSonioxProvider.fileRecognition).not.toBe(sonioxProvider.fileRecognition);
  });

  it('transcribes a file through the Kizuna AI service, in the region its settings name, with the sign-in and no key', () => {
    const words = { entries: [{ written: 'Sokuji' }, { written: 'Kizuna', translation: '絆' }], background: 'A weekly meeting.' };
    const settings = { ...SONIOX_DEFAULTS, region: 'jp' as const };
    const spec = kizunaSonioxProvider.fileRecognition!(settings, {} as never, words);
    const own = sonioxProvider.fileRecognition!(settings, { apiKeyJp: 'sk-jp' } as never, words);
    if ('missing' in spec || 'missing' in own) throw new Error('no spec');
    // Soniox's own languages, codes and word list: the same definition, not a copy.
    expect(spec).toEqual({
      service: 'kizunaai_soniox', hosted: true, region: 'jp', languageHint: own.languageHint, languages: own.languages, context: own.context,
    });
    expect(spec).not.toHaveProperty('apiKey');
    expect(spec.context).toEqual({ terms: ['Sokuji', 'Kizuna'], translation_terms: [{ source: 'Kizuna', target: '絆' }], text: 'A weekly meeting.' });
    // The app's codes as Soniox writes them, as with the user's own key.
    expect(spec.languageHint?.('fil')).toBe('tl');
    expect(spec.languageHint?.('auto')).toBeNull();
    // No word list, no context; a region it does not know is Soniox's default.
    const plain = kizunaSonioxProvider.fileRecognition!({ ...SONIOX_DEFAULTS, region: 'mars' as never }, {} as never, { entries: [], background: '' });
    expect(plain).not.toHaveProperty('context');
    expect(plain).toMatchObject({ service: 'kizunaai_soniox', hosted: true, region: 'us' });
  });

  it('adds the voice claim, the lease and the floor', () => {
    const session = kizunaSonioxProvider.session!;
    expect(session.prepare).toBeTypeOf('function');
    expect(session.acquire).toBeTypeOf('function');
    // The flag is on: a voiced participant adds par_tts to split Both's floor.
    expect(session.minimumBalance!({ legs: ['speaker', 'participant'], textOnly: false, participantSpeech: true }, { ...SONIOX_DEFAULTS, bothModeSharedSession: false })).toBe(16_667); // two STT + two TTS: 1.50 $/h, capped at 1.00
    expect(KIZUNA_PARTICIPANT_SPEECH).toBe(true);
  });

  it("its Settings is Soniox's view in the managed flavour", () => {
    expect(kizunaSonioxProvider.Settings).toBe(KizunaSonioxSettingsView);
    expect(kizunaSonioxProvider.Settings).not.toBe(SonioxSettingsView);
  });

  it('runs through the runner: its lease mints, the budget shows, and Stop releases it', async () => {
    // A stand-in adapter keeps sockets out; the lease, the claim and the floor are Kizuna Soniox's own.
    const provider = {
      ...kizunaSonioxProvider,
      // One whole unit over the stand-in, not Soniox's own two.
      units: fakeProvider.units,
      session: { ...kizunaSonioxProvider.session, startBoth: undefined },
    } as AnyProvider;
    const fetch = vi.fn(async (url: string) => (url.endsWith('/soniox/session-key')
      ? new Response(JSON.stringify({
          leaseId: 'lease-1', clientReferenceId: 'ref-spk_stt', region: 'us', maxSessionDurationSeconds: 600,
          streams: [{ role: 'spk_stt', apiKey: 'k1', clientReferenceId: 'ref-spk_stt' }, { role: 'spk_tts', apiKey: 'k2', clientReferenceId: 'ref-spk_tts' }],
        }), { status: 200 })
      : new Response(JSON.stringify({ ok: true }), { status: 200 })));
    vi.stubGlobal('fetch', fetch);
    const clock = createVirtualClock(0);
    const shape: RunShape = shapeWith(provider, {
      // The claim skips the built-in voice Soniox's defaults name: nothing to claim, nothing called.
      settings: { ...FAKE_DEFAULTS, ...SONIOX_DEFAULTS },
      credentials: {},
      pair: { source: 'en', target: 'ja' },
      legs: ['speaker'],
      turnMode: 'auto',
      textOnly: false,
      participantSpeech: false,
      keepReplayAudio: true,
      shared: { pauses: { sourceSeconds: 1, translationSeconds: 1 }, reversed: () => false, segmentation: { mode: 'off', sentencesPerRow: 0 } },
      auth: signedIn,
    });
    const frames = { frame: vi.fn() };
    const runner = createRunner({
      clock, platform: 'electron', readShape: () => shape,
      ensureReady: async () => ({ state: 'ready', models: [] }),
      persistIfUnchanged: () => {},
      openSource: async () => createFakeSource(clock),
      playback: { audio: () => [], held: () => {}, clear: () => {}, live: () => {} },
      analytics: { track: () => {} },
      frames,
      newSessionId: () => 'run1',
      timeoutMs: 1000,
    });

    await runner.start();
    expect(runner.state.getState()).toMatchObject({ phase: 'running', budget: { totalMs: 600_000, endsAt: 600_000 } });
    expect(frames.frame).toHaveBeenCalledWith('speaker', expect.objectContaining({ type: 'session.lease_acquired' }));

    await runner.stop();
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/soniox\/session-end$/), expect.objectContaining({ keepalive: true, body: JSON.stringify({ leaseId: 'lease-1' }) }));
  });
});
