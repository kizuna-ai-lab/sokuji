import { describe, it, expect, vi } from 'vitest';
import { createVirtualClock } from '../contract/clock';
import { RUN_STAGES } from '../lineup/types';
import { stubSpeechUnit, stubStartBoth, stubTextUnit, stubTranslationUnit, transcribingPlan, type StubCalls } from '../plan/testing';
import type { PlannedUnit, RunPlan } from '../plan/types';
import type { AnyProvider, Readiness } from '../provider/types';
import type { SharedSettings, UnitCapabilities } from '../run/types';
import { FAKE_LANGUAGES } from '../../providers/fake/provider';
import { createFakeSource } from '../../providers/fake/source';
import { createRunner } from './runner';
import type { RunShape } from './types';

const STAGES = { transcription: 'stub_text', translation: 'stub_text', speech: 'stub_text' };

/**
 * A provider's members a stub reads: its credentials (`key`: what it reads; absent, a missing key; `fieldsThrow`: its
 * fields throw), its languages and its build.
 */
const member = (id: string, o: { key?: boolean; refuses?: string; throws?: string; fieldsThrow?: string } = {}) => ({
  credentials: {
    keys: [],
    fields: () => {
      if (o.fieldsThrow) throw new Error(o.fieldsThrow);
      return [];
    },
    read: () => (o.key === false ? { missing: `No key for ${id}.` } : { key: id }),
  },
  languages: FAKE_LANGUAGES,
  build: (_context: unknown, _s: unknown, _shared: SharedSettings) => {
    if (o.throws) throw new Error(o.throws);
    return o.refuses ? { refused: o.refuses } : { built: id };
  },
  describe: () => ({}),
});

/** `planned` whose unit answers these capabilities: a pair it translates or not, a target it speaks or not. */
const withCapabilities = (planned: PlannedUnit, capabilities: Partial<UnitCapabilities>): PlannedUnit => ({
  ...planned,
  unit: {
    ...planned.unit,
    capabilities: () => ({ speech: 'never', turns: ['auto'], boundaries: 'provider', textInput: false, faceToFace: false, participantSpeech: true, ...capabilities }),
  },
});

interface Options {
  legs?: RunShape['legs'];
  textOnly?: boolean;
  /** The typed translator: its key, its build, the pairs it translates, its provider's own run members. */
  translator?: { key?: boolean; refuses?: string; throws?: string; fieldsThrow?: string; translates?: boolean; session?: Record<string, unknown>; kind?: string };
  /**
   * The typed voice: its key, the targets it speaks; `none`: the plan has no typed voice. `of`: a unit of the plan's
   * own provider (`plan`), or of the typed translator's (`translator`), not of Edge.
   */
  voice?: { key?: boolean; speaks?: boolean; none?: boolean; of?: 'plan' | 'translator' };
  /** Readiness per provider id; absent, ready. A function that throws rejects; `hang`: no answer ever. */
  readiness?: Record<string, Readiness | (() => never) | 'hang'>;
  /** The typed providers whose accounts the shape leaves out. */
  noAccount?: string[];
  /** The whole provider starts both legs at once. */
  startBoth?: boolean;
  /** The plan only transcribes (Translate off). */
  transcribing?: boolean;
}

/**
 * A run over a whole stub unit (`stub_text`, every stage) that takes no text, with a typed translator (`bing`) and a
 * typed voice (`edge`) offered beside it. Each provider reads its own credentials and builds its own config.
 */
function setup(o: Options = {}) {
  const clock = createVirtualClock(0);
  const calls: StubCalls = [];
  const both = o.startBoth ? stubStartBoth(calls) : undefined;
  const text = stubTextUnit(calls, { provider: { ...member('stub_text'), textInput: () => false, ...(both ? { session: { startBoth: both.startBoth } } : {}) } });
  const translation = stubTranslationUnit(calls, { provider: { ...member('bing', o.translator), id: 'bing', ...(o.translator?.session ? { session: o.translator.session } : {}), ...(o.translator?.kind ? { kind: o.translator.kind } : {}) } });
  // The typed voice's unit, built by its own provider's members, and that provider: Edge, the plan's, or the translator's.
  const [voiceMembers, voiceProvider] = o.voice?.of === 'plan' ? [{ ...member('stub_text'), id: 'stub_text' }, text.planned.provider]
    : o.voice?.of === 'translator' ? [{ ...member('bing', o.translator), id: 'bing' }, translation.planned.provider]
    : [{ ...member('edge', o.voice), id: 'edge' }, undefined];
  const voice = stubSpeechUnit(calls, { answers: true, provider: voiceMembers });
  const voicePlanned: PlannedUnit = voiceProvider ? { ...voice.planned, provider: voiceProvider } : voice.planned;
  const translator = o.translator?.translates === false ? withCapabilities(translation.planned, { translates: () => false }) : translation.planned;
  const speaker = o.voice?.speaks === false ? withCapabilities(voicePlanned, { speech: 'always', speaks: () => false }) : voicePlanned;
  const whole: PlannedUnit = { ...text.planned, stages: RUN_STAGES };
  const plan: RunPlan = o.transcribing
    ? transcribingPlan({ ...text.planned, stages: ['transcription'] })
    : { units: [whole], byStage: { transcription: whole, translation: whole, speech: whole }, typed: { translation: translator, ...(o.voice?.none ? {} : { speech: speaker }) } };
  const accounts = Object.fromEntries(['stub_text', 'bing', 'edge']
    .filter((id) => !o.noAccount?.includes(id))
    .map((id) => [id, { settings: { of: id }, credentials: {} }]));
  const shape: RunShape = {
    plan,
    accounts,
    lineUp: STAGES,
    pair: { source: 'en', target: 'ja' },
    legs: o.legs ?? ['speaker'],
    turnMode: 'auto',
    textOnly: o.textOnly ?? false,
    participantSpeech: false,
    keepReplayAudio: true,
    shared: {
      pauses: { sourceSeconds: 1, translationSeconds: 1 },
      reversed: () => false,
      segmentation: { mode: 'off', sentencesPerRow: 0 },
    },
    auth: { signedIn: false, getToken: async () => null },
  };
  const tracked: Array<[string, Record<string, unknown>]> = [];
  const readied: string[] = [];
  const runner = createRunner({
    clock,
    platform: 'electron',
    readShape: () => shape,
    ensureReady: async (p: AnyProvider) => {
      readied.push(p.id);
      const answer = o.readiness?.[p.id];
      if (answer === 'hang') return new Promise<Readiness>(() => {});
      if (typeof answer === 'function') return answer();
      return answer ?? { state: 'ready', models: [{ id: `${p.id}-model` }] };
    },
    persistIfUnchanged: () => {},
    openSource: async () => createFakeSource(clock),
    playback: { audio: () => [], held: () => {}, clear: () => {}, live: () => {} },
    analytics: { track: (event, properties) => { tracked.push([event, properties as Record<string, unknown>]); } },
    newSessionId: () => 'run1',
    timeoutMs: 1000,
  });
  const events = (name: string) => tracked.filter(([event]) => event === name).map(([, properties]) => properties);
  const notices = (leg: 'speaker' | 'participant') => runner.conversation.get(leg)!.snapshot().notices;
  const typedNotices = () => (['speaker', 'participant'] as const).flatMap((leg) => (runner.conversation.get(leg)?.snapshot().notices ?? [])
    .filter((n) => n.code === 'typed_text_unavailable' || n.code === 'typed_speech_unavailable').map((n) => ({ leg, ...n })));
  const rows = (leg: 'speaker' | 'participant' = 'speaker') => runner.conversation.get(leg)!.snapshot().segments.map((r) => [r.side, r.text]);
  return { runner, calls, text, translation, voice, both, events, notices, typedNotices, rows, readied };
}

describe('a run whose transcribing unit takes no text: typed units prepared softly, typed text sent by its route', () => {
  it('a whole unit without text: typed text is translated by the typed unit and the event names the route', async () => {
    const h = setup();
    await h.runner.start();
    expect(h.runner.state.getState()).toMatchObject({ phase: 'running', legs: { speaker: 'live' } });
    h.runner.sendText('hi');
    expect(h.calls).toContainEqual(['translation.start', 'speaker']);
    expect(h.calls).toContainEqual(['voice.start', 'speaker']);
    expect(h.events('text_input_sent')).toEqual([expect.objectContaining({ typed_via: 'own', typed_translation: 'bing', typed_speech: 'edge' })]);
    expect(h.events('text_input_sent')[0]).toMatchObject({ session_id: 'run1', provider: 'stub_text', text_length: 2 });
    // The typed row is the speaker's, and the whole unit never saw the text.
    expect(h.rows()).toEqual([['source', 'hi']]);
    expect(h.calls.filter((c) => c[0] === 'text.appendText')).toEqual([]);
    expect(h.typedNotices()).toEqual([]);
  });

  it('takes typed text while the speaker leg is reconnecting: the run asks that it runs, not that the leg is live', async () => {
    const h = setup();
    await h.runner.start();
    h.text.starts[0].events.reconnecting({ attempt: 1 });
    expect(h.runner.state.getState()).toMatchObject({ phase: 'running', legs: { speaker: 'reconnecting' } });
    h.runner.sendText('hi');
    expect(h.calls).toContainEqual(['translation.start', 'speaker']);
    expect(h.rows()).toEqual([['source', 'hi']]);
    expect(h.events('text_input_sent')).toEqual([expect.objectContaining({ typed_via: 'own' })]);
  });

  it("files a typed unit's failure under its own provider, not the plan's", async () => {
    const h = setup();
    await h.runner.start();
    h.runner.sendText('hi');
    await new Promise((resolve) => setTimeout(resolve, 0));
    h.translation.sessions[0].events.failed({ message: 'gone' });
    expect(h.events('api_error')).toEqual([expect.objectContaining({ provider: 'bing', error_code: 'typed_text_failed', channel: 'speaker' })]);
    // The typed voice's own degradation: Edge's.
    h.voice.voices[0].events.degraded({ code: 'tts_degraded', message: 'slow', reason: 'tts_408' });
    expect(h.events('api_error').slice(1)).toEqual([expect.objectContaining({ provider: 'edge', error_code: 'tts_408', channel: 'speaker' })]);
    expect(h.runner.state.getState()).toMatchObject({ phase: 'running' });
  });

  it("each typed unit runs on its own provider's config and credentials, built for the speaker leg, and its provider is checked", async () => {
    const h = setup();
    await h.runner.start();
    h.runner.sendText('hi');
    expect(h.translation.sessions[0].request).toMatchObject({
      leg: 'speaker',
      config: { built: 'bing' },
      credentials: { key: 'bing' },
      context: { direction: { source: 'en', target: 'ja' }, speech: false },
    });
    expect(h.voice.voices[0].request).toMatchObject({ leg: 'speaker', config: { built: 'edge' }, credentials: { key: 'edge' }, context: { speech: true } });
    expect(h.readied).toEqual(['stub_text', 'bing', 'edge']);
    // The plan's own unit is started as before, with its own config and key.
    expect(h.text.starts[0].request).toMatchObject({ config: { built: 'stub_text' }, credentials: { key: 'stub_text' } });
  });

  it('a typed translator with no key leaves the run running, typing off, with a notice', async () => {
    const h = setup({ translator: { key: false } });
    await h.runner.start();   // resolves: no RefusedError
    expect(h.runner.state.getState()).toMatchObject({ phase: 'running', legs: { speaker: 'live' } });
    expect(h.notices('speaker')).toContainEqual(expect.objectContaining({ code: 'typed_text_unavailable', severity: 'warning', message: expect.stringContaining('No key for bing.') }));
    h.runner.sendText('hi');
    expect(h.events('text_input_sent')).toEqual([]);
    expect(h.calls.filter((c) => c[0] === 'translation.start')).toEqual([]);
    expect(h.rows()).toEqual([]);
    // Typing is off: its voice is never prepared.
    expect(h.readied).toEqual(['stub_text']);
  });

  it('a pair the typed translator does not translate: typing off, the run starts', async () => {
    const h = setup({ translator: { translates: false } });
    await h.runner.start();
    expect(h.runner.state.getState()).toMatchObject({ phase: 'running', legs: { speaker: 'live' } });
    expect(h.typedNotices()).toEqual([expect.objectContaining({ leg: 'speaker', code: 'typed_text_unavailable', message: expect.stringContaining('en into ja') })]);
    h.runner.sendText('hi');
    expect(h.events('text_input_sent')).toEqual([]);
    expect(h.calls.filter((c) => c[0] === 'translation.start' || c[0] === 'voice.start')).toEqual([]);
  });

  it('a typed voice with no voice for the target: typed text is translated, not spoken, and a notice says so', async () => {
    const h = setup({ voice: { speaks: false } });
    await h.runner.start();
    expect(h.runner.state.getState()).toMatchObject({ phase: 'running', legs: { speaker: 'live' } });
    expect(h.typedNotices()).toEqual([expect.objectContaining({ leg: 'speaker', code: 'typed_speech_unavailable', message: expect.stringContaining('no voice for ja') })]);
    h.runner.sendText('hi');
    expect(h.calls).toContainEqual(['translation.start', 'speaker']);
    expect(h.calls.filter((c) => c[0] === 'voice.start')).toEqual([]);
    const [sent] = h.events('text_input_sent');
    expect(sent).toMatchObject({ typed_via: 'own', typed_translation: 'bing' });
    expect(sent).not.toHaveProperty('typed_speech');
  });

  it('a participant-only run prepares no typed units', async () => {
    const h = setup({ legs: ['participant'] });
    await h.runner.start();
    expect(h.runner.state.getState()).toMatchObject({ phase: 'running', legs: { participant: 'live' } });
    h.runner.sendText('hi');
    expect(h.calls.filter((c) => c[0] === 'translation.start' || c[0] === 'voice.start')).toEqual([]);
    expect(h.typedNotices()).toEqual([]);
    expect(h.readied).toEqual(['stub_text']);
    expect(h.events('text_input_sent')).toEqual([]);
  });

  it('a typed provider whose account was not frozen (its entry had not loaded) is a soft refusal: typing off', async () => {
    const h = setup({ noAccount: ['bing'] });
    await h.runner.start();
    expect(h.runner.state.getState()).toMatchObject({ phase: 'running' });
    expect(h.typedNotices()).toEqual([expect.objectContaining({ code: 'typed_text_unavailable' })]);
    h.runner.sendText('hi');
    expect(h.events('text_input_sent')).toEqual([]);
  });

  it('a typed voice whose account, key or check is missing leaves typed text translated and unspoken', async () => {
    const cases: Options[] = [
      { noAccount: ['edge'] },
      { voice: { key: false } },
      { readiness: { edge: { state: 'not-ready', reason: 'Edge is offline.' } } },
      { readiness: { edge: () => { throw new Error('the check threw'); } } },
    ];
    for (const o of cases) {
      const h = setup(o);
      await h.runner.start();
      expect(h.runner.state.getState(), JSON.stringify(o)).toMatchObject({ phase: 'running' });
      expect(h.typedNotices(), JSON.stringify(o)).toEqual([expect.objectContaining({ code: 'typed_speech_unavailable' })]);
      h.runner.sendText('hi');
      expect(h.calls, JSON.stringify(o)).toContainEqual(['translation.start', 'speaker']);
      expect(h.calls.filter((c) => c[0] === 'voice.start'), JSON.stringify(o)).toEqual([]);
    }
  });

  it("a typed translator whose check fails, or whose build refuses or throws, turns typing off; the run's own start goes on", async () => {
    const cases: Options[] = [
      { readiness: { bing: { state: 'not-ready', reason: 'Bing is offline.' } } },
      { readiness: { bing: { state: 'checking' } } },
      { readiness: { bing: () => { throw new Error('the check threw'); } } },
      { translator: { refuses: 'no such pair' } },
      { translator: { throws: 'bad settings' } },
    ];
    for (const o of cases) {
      const h = setup(o);
      await h.runner.start();
      expect(h.runner.state.getState(), JSON.stringify(o)).toMatchObject({ phase: 'running', legs: { speaker: 'live' } });
      expect(h.typedNotices(), JSON.stringify(o)).toEqual([expect.objectContaining({ code: 'typed_text_unavailable' })]);
      h.runner.sendText('hi');
      expect(h.events('text_input_sent'), JSON.stringify(o)).toEqual([]);
    }
  });

  it("a typed unit of one of the plan's own providers is not checked again and runs on the plan's key; its config is still built", async () => {
    const h = setup({ voice: { of: 'plan' } });
    await h.runner.start();
    expect(h.runner.state.getState()).toMatchObject({ phase: 'running', legs: { speaker: 'live' } });
    expect(h.typedNotices()).toEqual([]);
    // The plan's provider is checked once, by the plan; typed text checks Bing alone, which the plan does not use.
    expect(h.readied).toEqual(['stub_text', 'bing']);
    h.runner.sendText('hi');
    expect(h.voice.voices[0].request).toMatchObject({ leg: 'speaker', config: { built: 'stub_text' }, credentials: { key: 'stub_text' }, context: { speech: true } });
    expect(h.events('text_input_sent')).toEqual([expect.objectContaining({ typed_via: 'own', typed_translation: 'bing', typed_speech: 'stub_text' })]);
  });

  it('one provider that is both the typed translator and the typed voice is made ready once, and runs both units on its key', async () => {
    const h = setup({ voice: { of: 'translator' } });
    await h.runner.start();
    expect(h.typedNotices()).toEqual([]);
    expect(h.readied).toEqual(['stub_text', 'bing']);
    h.runner.sendText('hi');
    expect(h.translation.sessions[0].request).toMatchObject({ config: { built: 'bing' }, credentials: { key: 'bing' } });
    expect(h.voice.voices[0].request).toMatchObject({ config: { built: 'bing' }, credentials: { key: 'bing' } });
  });

  it('a typed unit that throws (its build, its key fields, its check) is reported to diagnostics; a refusal is said by its notice alone', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const typedLines = () => warn.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('typed'));
    const thrown: Array<[Options, string]> = [
      [{ translator: { throws: 'bad settings' } }, '[SessionRunner] The typed translation unit of bing could not be built: bad settings'],
      [{ translator: { fieldsThrow: 'no fields' } }, "[SessionRunner] The credentials of bing, a typed unit's provider, could not be read: no fields"],
      [{ readiness: { bing: () => { throw new Error('the check threw'); } } }, "[SessionRunner] The readiness check of bing, a typed unit's provider, failed: the check threw"],
    ];
    for (const [o, line] of thrown) {
      warn.mockClear();
      const h = setup(o);
      await h.runner.start();
      expect(h.typedNotices(), JSON.stringify(o)).toEqual([expect.objectContaining({ code: 'typed_text_unavailable' })]);
      expect(typedLines(), JSON.stringify(o)).toEqual([expect.stringContaining(line)]);
    }
    const refused: Options[] = [
      { translator: { refuses: 'no such pair' } },
      { translator: { key: false } },
      { translator: { translates: false } },
      { readiness: { bing: { state: 'not-ready', reason: 'Bing is offline.' } } },
      { voice: { speaks: false } },
    ];
    for (const o of refused) {
      warn.mockClear();
      const h = setup(o);
      await h.runner.start();
      expect(h.typedNotices(), JSON.stringify(o)).toHaveLength(1);
      expect(typedLines(), JSON.stringify(o)).toEqual([]);
    }
    warn.mockRestore();
  });

  it('a typed provider that starts both legs, leases, or is hosted is never prepared', async () => {
    const cases: Options[] = [
      { translator: { session: { startBoth: async () => { throw new Error('not asked'); } } } },
      { translator: { session: { acquire: async () => { throw new Error('not asked'); } } } },
      { translator: { kind: 'managed' } },
    ];
    for (const o of cases) {
      const h = setup(o);
      await h.runner.start();
      expect(h.runner.state.getState(), JSON.stringify(o)).toMatchObject({ phase: 'running' });
      expect(h.readied, JSON.stringify(o)).toEqual(['stub_text']);
      expect(h.typedNotices(), JSON.stringify(o)).toEqual([expect.objectContaining({ code: 'typed_text_unavailable' })]);
    }
  });

  it('a speaker leg that does not speak never prepares the typed voice: typed text is translated, unspoken, and nothing is said of it', async () => {
    const h = setup({ textOnly: true });
    await h.runner.start();
    expect(h.readied).toEqual(['stub_text', 'bing']);
    expect(h.typedNotices()).toEqual([]);
    h.runner.sendText('hi');
    expect(h.calls).toContainEqual(['translation.start', 'speaker']);
    expect(h.calls.filter((c) => c[0] === 'voice.start')).toEqual([]);
    expect(h.events('text_input_sent')[0]).not.toHaveProperty('typed_speech');
  });

  it('both legs started together: the speaker takes typed text by its route, the participant never', async () => {
    const h = setup({ legs: ['speaker', 'participant'], startBoth: true });
    await h.runner.start();
    expect(h.runner.state.getState()).toMatchObject({ phase: 'running', legs: { speaker: 'live', participant: 'live' } });
    expect(h.calls).toContainEqual(['text.startBoth']);
    // Each leg on the whole unit's own config and key, as before.
    expect(h.both!.started[0].requests.speaker).toMatchObject({ config: { built: 'stub_text' }, credentials: { key: 'stub_text' } });
    expect(h.both!.started[0].requests.participant).toMatchObject({ config: { built: 'stub_text' }, credentials: { key: 'stub_text' } });
    h.runner.sendText('hi');
    expect(h.calls.filter((c) => c[0] === 'translation.start')).toEqual([['translation.start', 'speaker']]);
    expect(h.calls.filter((c) => c[0] === 'text.appendText')).toEqual([]);
    expect(h.rows('speaker')).toEqual([['source', 'hi']]);
    expect(h.rows('participant')).toEqual([]);
    expect(h.events('text_input_sent')).toEqual([expect.objectContaining({ typed_via: 'own', typed_translation: 'bing', typed_speech: 'edge' })]);
    await h.runner.stop();
  });

  it('both legs each on its own: typed text goes by the speaker\'s route alone', async () => {
    const h = setup({ legs: ['speaker', 'participant'] });
    await h.runner.start();
    expect(h.runner.state.getState()).toMatchObject({ phase: 'running', legs: { speaker: 'live', participant: 'live' } });
    h.runner.sendText('hi');
    expect(h.calls.filter((c) => c[0] === 'translation.start')).toEqual([['translation.start', 'speaker']]);
    expect(h.rows('participant')).toEqual([]);
  });

  it('Translate off: typed text is a source row only, and no typed unit is prepared', async () => {
    const h = setup({ transcribing: true });
    await h.runner.start();
    h.runner.sendText('hi');
    expect(h.rows()).toEqual([['source', 'hi']]);
    expect(h.readied).toEqual(['stub_text']);
    expect(h.calls.filter((c) => c[0] === 'translation.start' || c[0] === 'voice.start')).toEqual([]);
    expect(h.events('text_input_sent')).toEqual([expect.objectContaining({ typed_via: 'source' })]);
    expect(h.events('text_input_sent')[0]).not.toHaveProperty('typed_translation');
  });

  it('a stop while a typed provider is being checked ends the start as any stop does, with no typed notice', async () => {
    const h = setup({ readiness: { bing: 'hang' } });
    const starting = h.runner.start();
    await vi.waitFor(() => expect(h.readied).toContain('bing'));
    await h.runner.stop();
    await starting;
    // Ended as a stop ends a start: the user's, with no notice of any code, and no unit started.
    expect(h.runner.state.getState()).toEqual({ phase: 'idle', lastEnd: { reason: 'user' } });
    expect(h.text.starts).toEqual([]);
    // No conversation opened, so none holds a typed notice.
    expect(h.runner.conversation.get('speaker')).toBeUndefined();
    expect(h.typedNotices()).toEqual([]);
  });
});
