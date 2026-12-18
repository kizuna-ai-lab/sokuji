/**
 * A mixed Both run on Soniox (spec 2026-12-12 per-side Translate §9): one side translates and is read aloud, the other
 * only transcribes. With an own key and on Kizuna AI's lease, through the runner: each leg opens its own socket, though
 * the settings ask for one shared socket in Both; only the translating leg's socket asks for a translation; only its
 * voice opens. Sockets are fake and the service is a stub `fetch`; nothing reaches a network.
 */
import { beforeAll, describe, it, expect, vi } from 'vitest';
import { createVirtualClock } from '../../lib/contract/clock';
import { FakeSocket, fakeSockets } from '../../lib/contract/testing/fakeSocket';
import { flush } from '../../lib/contract/testing/drive';
import type { LegName } from '../../lib/conversation/types';
import { registerReleasedCatalog } from '../../lib/lineup/catalog.testing';
import type { PlannedUnit, RunPlan } from '../../lib/plan/types';
import { wholePlan } from '../../lib/plan/wholeUnit';
import type { AnyProvider } from '../../lib/provider/types';
import { createRunner } from '../../lib/session/runner';
import type { RunShape } from '../../lib/session/types';
import { createFakeSource } from '../fake/source';
import { createSonioxAdapter } from './adapter';
import { kizunaSonioxProvider } from './kizuna';
import { createKizunaLease } from './lease';
import { PARTICIPANT_SPEECH_FIELD, requestedRoles, type LeaseRequest } from './leaseRequest';
import { sonioxProvider } from './provider';
import { SONIOX_DEFAULTS } from './settings';
import { b64, END, isStt, msg, orig, tr, type Json } from './testing';
import type { SonioxToken } from './sttStream';
import { createSonioxTtsUnit } from './ttsUnit';
import { sonioxSttUnitFor, sonioxTranscriptionUnitFor } from './units';

const API = 'https://api.test';
type Sides = Record<LegName, boolean>;

/** A token of a socket asked for no translation. */
const heard = (text: string, language: string): SonioxToken => ({ text, is_final: true, language, start_ms: 0, end_ms: 500 });
const frameOf = (s: FakeSocket) => s.sentJson<Json>()[0];

function mixedRun(o: { hosted: boolean; sides: Sides }) {
  const sockets = fakeSockets();
  const clock = createVirtualClock(0);
  const adapter = createSonioxAdapter({ openSocket: sockets.create });
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  /** The service: a session-key answer with a key for each role the request expands to, and a 200 for everything else. */
  const service = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice(API.length);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    requests.push({ path, body });
    if (path !== '/soniox/session-key') return new Response('{}', { status: 200 });
    const roles = requestedRoles({ ...body, participantSpeaks: body[PARTICIPANT_SPEECH_FIELD] === true } as unknown as LeaseRequest);
    return new Response(JSON.stringify({
      leaseId: 'lease-1', clientReferenceId: `ref-${roles[0]}`, region: 'us', maxSessionDurationSeconds: 600,
      streams: roles.map((role) => ({ role, apiKey: `k-${role}`, clientReferenceId: `ref-${role}` })),
    }), { status: 200 });
  });
  const units = [sonioxSttUnitFor({ start: adapter.start }), sonioxTranscriptionUnitFor({ start: adapter.start }), createSonioxTtsUnit({ openSocket: sockets.create })];
  const provider = (o.hosted
    ? {
      ...kizunaSonioxProvider,
      units,
      session: {
        ...kizunaSonioxProvider.session,
        startBoth: adapter.startBoth,
        acquire: createKizunaLease({ participantSpeech: true, fetch: service as unknown as typeof fetch, apiUrl: () => API }),
      },
    }
    : { ...sonioxProvider, units, session: { startBoth: adapter.startBoth } }) as AnyProvider;
  // The translating side's plan is Soniox's whole one; the other side's, its transcription alone (§7.1).
  const full = wholePlan(provider);
  const aloneUnit: PlannedUnit = { provider, unit: units[1], stages: ['transcription'] };
  const alone: RunPlan = { units: [aloneUnit], byStage: { transcription: aloneUnit } };
  const id = provider.id;
  const shape: RunShape = {
    plan: full,
    legPlans: { speaker: o.sides.speaker ? full : alone, participant: o.sides.participant ? full : alone },
    translateSides: o.sides,
    // The settings ask for the shared session in Both: a run whose sides differ never has it.
    accounts: { [id]: { settings: { ...SONIOX_DEFAULTS, bothModeSharedSession: true }, credentials: o.hosted ? {} : { apiKey: 'k-own' } } },
    lineUp: { transcription: id, translation: id, speech: id },
    lineUpStored: false,
    pair: { source: 'en', target: 'ja' },
    legs: ['speaker', 'participant'],
    turnMode: 'auto',
    textOnly: false,
    participantSpeech: true,
    keepReplayAudio: true,
    shared: { pauses: { sourceSeconds: 1, translationSeconds: 1 }, reversed: () => false, segmentation: { mode: 'off', sentencesPerRow: 0 } },
    auth: o.hosted ? { signedIn: true, userId: 'u1', getToken: async () => 'tok' } : { signedIn: false, getToken: async () => null },
  };
  const played: LegName[] = [];
  const runner = createRunner({
    clock,
    platform: 'electron',
    readShape: () => shape,
    ensureReady: async () => ({ state: 'ready', models: [] }),
    persistIfUnchanged: () => {},
    openSource: async () => createFakeSource(clock),
    playback: { audio: (leg) => { played.push(leg); return []; }, held: () => {}, clear: () => {}, live: () => {} },
    analytics: { track: () => {} },
    newSessionId: () => 'run1',
    timeoutMs: 1000,
  });
  const openAll = () => { for (const s of sockets.all) if (s.readyState === FakeSocket.CONNECTING) s.open(); };
  const start = async () => {
    let done = false;
    const starting = runner.start().finally(() => { done = true; });
    while (!done) {
      openAll();
      await flush();
    }
    await starting;
    openAll();
    await flush();
  };
  const settle = async () => {
    await flush();
    clock.advance(1);
    await flush();
  };
  const stt = () => sockets.all.filter(isStt);
  const tts = () => sockets.all.filter((s) => !isStt(s));
  const keyOf = (s: FakeSocket) => (s.protocols as string[])[1];
  const sent = (path: string) => requests.filter((r) => r.path === path).map((r) => r.body);
  /** A voice's answer to the last text it was asked to read. */
  const answer = (s: FakeSocket) => {
    const streamId = s.sentJson<Json>().filter((m) => m.model !== undefined).map((m) => m.stream_id as string).pop();
    s.receive(JSON.stringify({ stream_id: streamId, audio: b64(2400) }));
    s.receive(JSON.stringify({ stream_id: streamId, terminated: true }));
  };
  return { sockets, runner, played, start, settle, stt, tts, keyOf, sent, answer };
}

/** What each leg's socket hears in its own language, and its translation where that leg translates. */
const SAID: Record<LegName, { language: string; text: string; translated: SonioxToken[] }> = {
  speaker: { language: 'en', text: 'Hello.', translated: [orig('Hello.'), tr('こんにちは。')] },
  participant: { language: 'ja', text: '大丈夫。', translated: [{ ...orig('大丈夫。'), language: 'ja' }, tr('It is fine.', 'en', 'ja')] },
};

describe('a mixed Both run on Soniox', () => {
  beforeAll(() => registerReleasedCatalog());

  describe.each([false, true])('on Kizuna AI: %s', (hosted) => {
    it.each([
      ['participant', 'speaker'],
      ['speaker', 'participant'],
    ] as const)('with the %s side off: two sockets, only the %s side asks for a translation and is read aloud', async (off, on) => {
      const h = mixedRun({ hosted, sides: { speaker: off !== 'speaker', participant: off !== 'participant' } });
      await h.start();
      expect(h.runner.state.getState()).toMatchObject({ phase: 'running', legs: { speaker: 'live', participant: 'live' } });
      // Two sockets, never the shared one: the speaker's first.
      const legOf: LegName[] = ['speaker', 'participant'];
      expect(h.stt()).toHaveLength(2);
      const socket = (leg: LegName) => h.stt()[legOf.indexOf(leg)];
      expect(frameOf(socket(on))).toHaveProperty('translation');
      expect(frameOf(socket(off))).not.toHaveProperty('translation');
      for (const s of h.stt()) expect(frameOf(s)).not.toHaveProperty('enable_agent_text_input');
      // One voice: the translating side's.
      expect(h.tts()).toHaveLength(1);
      if (hosted) {
        const request = h.sent('/soniox/session-key');
        expect(request).toEqual([{ mode: 'both', textOnly: off === 'speaker', bothSplit: true, region: 'us', participantSpeech: on === 'participant' }]);
        expect(h.stt().map(h.keyOf)).toEqual(['k-spk_stt', 'k-par_stt']);
        expect(h.tts().map(h.keyOf)).toEqual([on === 'speaker' ? 'k-spk_tts' : 'k-par_tts']);
      } else {
        expect(h.sockets.all.map(h.keyOf)).toEqual(['k-own', 'k-own', 'k-own']);
      }

      socket(on).receive(msg(...SAID[on].translated, END));
      socket(off).receive(msg(heard(SAID[off].text, SAID[off].language), END));
      await h.settle();
      h.answer(h.tts()[0]);
      const rows = Object.fromEntries(h.runner.conversation.snapshot().map((r) => [r.leg, r.segments.map((s) => s.side)]));
      expect(rows[on]).toEqual(['source', 'translation']);
      expect(rows[off]).toEqual(['source']);
      expect(h.played).toEqual([on]);
      expect(h.runner.conversation.info).toMatchObject({ transcribedOnlySides: [off], models: { asrModel: 'stt-rt-v6', ttsModel: 'tts-rt-v2' } });
      if (hosted) expect(h.sent('/soniox/session-started').map((b) => b.role).sort()).toEqual(['par_stt', 'spk_stt']);

      await h.runner.stop();
      expect(h.sockets.all.every((s) => s.closedByClient !== null)).toBe(true);
      if (hosted) expect(h.sent('/soniox/session-end')).toEqual([{ leaseId: 'lease-1' }]);
    });
  });
});
