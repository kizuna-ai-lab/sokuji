// src/lib/plan/composite.test.ts
import { describe, expect, it, vi } from 'vitest';
import { AdapterStartError } from '../contract/adapter';
import type { AdapterEvents, AdapterSession, SessionContext, StartRequest } from '../contract/adapter';
import { createVirtualClock } from '../contract/clock';
import { recordEvents } from '../contract/events';
import type { SharedSettings } from '../run/types';
import { buildPlan, describePlan, startComposite } from './composite';
import { planOf, stubProvider, stubSpeechUnit, stubTextUnit, stubTranslationUnit, transcribingPlan, type StubCalls } from './testing';
import type { TypedRoute } from './typed';
import type { PlanConfigs, PlannedUnit, RunPlan } from './types';

const context: SessionContext = { direction: { source: 'en', target: 'ja' }, speech: true, turns: 'auto' };
const shared = { pauses: { sourceSeconds: 1, translationSeconds: 1 }, reversed: () => false, segmentation: { mode: 'off', sentencesPerRow: 0 } } as unknown as SharedSettings;

/** One leg's request over a plan: these configs, these credentials by unit. */
const request = (configs: PlanConfigs, credentials: (unit: PlannedUnit) => unknown): StartRequest<PlanConfigs, (unit: PlannedUnit) => unknown> =>
  ({ context, config: configs, credentials, clock: createVirtualClock(0), signal: new AbortController().signal });

/** A plan of two units by hand: transcription and translation on one provider, speech on another; each unit's start is a spy. */
function twoUnits() {
  const starts = [vi.fn(), vi.fn()];
  const text: PlannedUnit = { ...planOf(stubProvider('soniox', { start: starts[0], describe: () => ({ asrModel: 'stt', translationModel: 'mt', ttsModel: 'not this' }) })).units[0], stages: ['transcription', 'translation'] };
  const voice: PlannedUnit = { ...planOf(stubProvider('local_inference', { start: starts[1], describe: () => ({ asrModel: 'not this', ttsModel: 'tts' }) })).units[0], stages: ['speech'] };
  const plan: RunPlan = { units: [text, voice], byStage: { transcription: text, translation: text, speech: voice } };
  return { plan, text, voice, starts };
}

describe('startComposite over one unit', () => {
  it("starts the unit once with its own config and credentials, hands it the same events, and answers with the unit's own session", async () => {
    const session = { info: {} } as AdapterSession;
    let unitEvents: AdapterEvents | undefined;
    const start = vi.fn(async (_request: unknown, events: AdapterEvents) => { unitEvents = events; return session; });
    const plan = planOf(stubProvider('soniox', { start }));
    const [unit] = plan.units;
    const config = { model: 'm' };
    const key = { apiKey: 'k' };
    const credentials = vi.fn((_unit: PlannedUnit) => key);
    const asked = request(new Map([[unit, config]]), credentials);
    const { events, log } = recordEvents();

    const started = await startComposite(plan, asked, events);

    expect(started).toBe(session);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith({ ...asked, config, credentials: key }, events);
    expect(credentials).toHaveBeenCalledWith(unit);
    expect(unitEvents).toBe(events);
    const payload = { ref: 1, text: 'hello' };
    unitEvents!.segmentText(payload);
    expect(log).toHaveLength(1);
    expect(log[0].payload).toBe(payload);
  });
});

describe('startComposite over one unit: typed text by its route', () => {
  /**
   * A leg over one stub unit that serves every stage, given `typed`; a stub typed translation (`tl`) and typed voice
   * (`sp`) beside it, on the same list of calls.
   */
  function whole(typed?: (tl: PlannedUnit, sp: PlannedUnit) => TypedRoute | null) {
    const calls: StubCalls = [];
    const text = stubTextUnit(calls);
    const tl = stubTranslationUnit(calls);
    const sp = stubSpeechUnit(calls);
    const unit: PlannedUnit = { ...text.planned, stages: ['transcription', 'translation', 'speech'] };
    const plan: RunPlan = { units: [unit], byStage: { transcription: unit, translation: unit, speech: unit } };
    const configs: PlanConfigs = new Map<PlannedUnit, unknown>([[unit, { unit: 'whole' }], [tl.planned, { unit: 'translation' }], [sp.planned, { unit: 'voice' }]]);
    const rec = recordEvents();
    const starting = typed
      ? startComposite(plan, request(configs, () => ({})), rec.events, 'speaker', typed(tl.planned, sp.planned))
      : startComposite(plan, request(configs, () => ({})), rec.events);
    return { calls, text, tl, sp, rec, starting };
  }

  it("a whole unit without text: typed text takes the typed path, not the unit's appendText", async () => {
    const h = whole((tl, sp) => ({ via: 'own', translation: tl, speech: sp }));
    const session = await h.starting;
    session.appendText('hi');
    expect(h.calls).not.toContainEqual(['text.appendText', 'hi']);
    expect(h.calls).toContainEqual(['translation.start', 'speaker']);
    expect(h.calls).toContainEqual(['voice.start', 'speaker']);
    expect(h.rec.log[0]).toEqual({ kind: 'segmentOpened', payload: { ref: -1, side: 'source', origin: 'typed-1', typed: true } });
    // The rest is the unit's own.
    session.endTurn();
    expect(h.calls.slice(-1)).toEqual([['text.endTurn']]);
  });

  it('case 5: typed text is translated and spoken while the unit is reconnecting, without waiting for its return', async () => {
    const h = whole((tl, sp) => ({ via: 'own', translation: tl, speech: sp }));
    const session = await h.starting;
    h.text.starts[0].events.reconnecting({ attempt: 1 });
    session.appendText('hi');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.calls).toContainEqual(['translation.source', 'speaker', 'typed-1', 'hi', 2, true]);
    expect(h.calls).not.toContainEqual(['text.appendText', 'hi']);
    // Its translation is read by the typed voice, the connection still away.
    const e = h.tl.sessions[0].events;
    e.translationOpened({ ref: 9, origin: 'typed-1' });
    e.translationText({ ref: 9, text: 'やあ', stableLen: 2 });
    e.translationClosed({ ref: 9 });
    expect(h.calls).toContainEqual(['voice.speak', 'speaker', -2, 'やあ', [0, 2], 'ja', undefined]);
    expect(h.calls).toContainEqual(['voice.endUtterance', 'speaker', -2]);
    expect(h.rec.log.map((entry) => entry.kind)).toEqual(['reconnecting', 'segmentOpened', 'segmentText', 'segmentClosed', 'segmentOpened', 'segmentText', 'segmentClosed']);
  });

  it('a unit that ends by itself stops the typed path: nothing typed follows its failed or closed', async () => {
    for (const ending of ['failed', 'closed'] as const) {
      const h = whole((tl, sp) => ({ via: 'own', translation: tl, speech: sp }));
      const session = await h.starting;
      session.appendText('hi');
      await new Promise((resolve) => setTimeout(resolve, 0));
      const unit = h.text.starts[0].events;
      if (ending === 'failed') unit.failed({ message: 'gone' });
      else unit.closed({ reason: 'done' });
      expect(h.rec.log.slice(-1).map((e) => e.kind)).toEqual([ending]);
      // Its typed translation and voice are stopped with it.
      expect(h.calls).toContainEqual(['translation.stop', 'speaker']);
      expect(h.calls).toContainEqual(['voice.close', 'speaker']);
      const said = h.rec.log.length;
      // What the typed translation and voice say afterwards, and another typed text: none of it reaches the leg.
      const e = h.tl.sessions[0].events;
      e.translationOpened({ ref: 9, origin: 'typed-1' });
      e.translationText({ ref: 9, text: 'やあ', stableLen: 2 });
      e.translationClosed({ ref: 9 });
      e.failed({ message: 'late' });
      h.sp.voices[0].audio(-2, [0, 2]);
      h.sp.voices[0].events.degraded({ code: 'tts_degraded', message: 'late' });
      session.appendText('again');
      expect(h.rec.log.slice(said)).toEqual([]);
      expect(h.tl.sessions).toHaveLength(1);
    }
  });

  it('a unit that takes text keeps getting it', async () => {
    const h = whole(() => ({ via: 'unit' }));
    const session = await h.starting;
    session.appendText('hi');
    expect(h.calls).toEqual([['text.start'], ['text.appendText', 'hi']]);
    expect(session).toBe(h.text.starts[0].session);
  });

  it('no route: the unit decides, as today, and its own session is the answer', async () => {
    for (const h of [whole(), whole(() => null)]) {
      const session = await h.starting;
      session.appendText('hi');
      expect(h.calls).toEqual([['text.start'], ['text.appendText', 'hi']]);
      expect(session).toBe(h.text.starts[0].session);
    }
  });

  it('Translate off: typed text is a marked source row only, no translation, no speech', async () => {
    const h = whole(() => ({ via: 'source' }));
    const session = await h.starting;
    session.appendText('hi');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.rec.log).toEqual([
      { kind: 'segmentOpened', payload: { ref: -1, side: 'source', origin: 'typed-1', typed: true } },
      { kind: 'segmentText', payload: { ref: -1, text: 'hi' } },
      { kind: 'segmentClosed', payload: { ref: -1, origin: 'typed-1' } },
    ]);
    expect(h.calls).toEqual([['text.start']]);
  });

  it("a route to a translation unit the leg does not have leaves typed text to the unit", async () => {
    const h = whole(() => ({ via: 'translation' }));
    const session = await h.starting;
    session.appendText('hi');
    expect(h.calls).toEqual([['text.start'], ['text.appendText', 'hi']]);
  });

  it('stopping the leg stops its typed path: the unit first, then the typed translation and voice', async () => {
    const h = whole((tl, sp) => ({ via: 'own', translation: tl, speech: sp }));
    const session = await h.starting;
    session.appendText('hi');
    h.calls.length = 0;
    await session.stop();
    expect(h.calls).toEqual([['text.stop'], ['translation.stop', 'speaker'], ['voice.close', 'speaker']]);
  });
});

describe('startComposite over one unit that is a speech unit', () => {
  it('rejects with plan_unsupported: a voice alone is no session', async () => {
    const [whole] = planOf(stubProvider('edge')).units;
    const voice: PlannedUnit = { ...whole, unit: { ...whole.unit, start: undefined, startSpeech: vi.fn() } };
    const plan: RunPlan = { units: [voice], byStage: { transcription: voice, translation: voice, speech: voice } };
    const started = startComposite(plan, request(new Map(), () => ({})), recordEvents().events);
    await expect(started).rejects.toBeInstanceOf(AdapterStartError);
    await expect(started).rejects.toMatchObject({ code: 'plan_unsupported' });
    expect(voice.unit.startSpeech).not.toHaveBeenCalled();
  });
});

describe('startComposite over several units', () => {
  it('rejects with plan_unsupported and starts no unit', async () => {
    const { plan, starts } = twoUnits();
    const started = startComposite(plan, request(new Map(), () => ({})), recordEvents().events);
    await expect(started).rejects.toBeInstanceOf(AdapterStartError);
    await expect(started).rejects.toMatchObject({ code: 'plan_unsupported' });
    for (const start of starts) expect(start).not.toHaveBeenCalled();
  });
});

describe('buildPlan', () => {
  it("builds each unit with its own provider's settings, keyed by the planned unit", () => {
    const build = vi.fn(() => ({ built: true }));
    const plan = planOf(stubProvider('soniox', { build }));
    const settings = { region: 'eu' };
    const configs = buildPlan(plan, context, { accounts: { soniox: { settings, credentials: {} } } }, shared) as PlanConfigs;
    expect([...configs]).toEqual([[plan.units[0], { built: true }]]);
    expect(build).toHaveBeenCalledWith(context, settings, shared);
  });

  it("returns the unit's refusal unchanged", () => {
    const refusal = { refused: 'No model for this pair.', code: 'model_missing', params: { pair: 'en-ja' } };
    const plan = planOf(stubProvider('soniox', { build: () => refusal }));
    expect(buildPlan(plan, context, { accounts: { soniox: { settings: {}, credentials: {} } } }, shared)).toBe(refusal);
  });
});

describe('describePlan', () => {
  it("over one unit equals the unit's own describe", () => {
    for (const described of [{ asrModel: 'a', translationModel: 'b', ttsModel: 'c' }, { asrModel: 'a' }, {}]) {
      const plan = planOf(stubProvider('soniox', { describe: () => described }));
      const [unit] = plan.units;
      const config = {};
      expect(describePlan(plan, new Map([[unit, config]]))).toStrictEqual(unit.unit.describe(config));
    }
  });

  it('takes each model from the unit of its stage', () => {
    const { plan, text, voice } = twoUnits();
    expect(describePlan(plan, new Map([[text, {}], [voice, {}]]))).toEqual({ asrModel: 'stt', translationModel: 'mt', ttsModel: 'tts' });
  });
});

describe('describePlan over a plan that only transcribes', () => {
  it('names only the transcription model', () => {
    const unit: PlannedUnit = { ...planOf(stubProvider('soniox', { describe: () => ({ asrModel: 'stt', translationModel: 'not this', ttsModel: 'not this' }) })).units[0], stages: ['transcription'] };
    const plan = transcribingPlan(unit);
    expect(describePlan(plan, new Map([[unit, {}]]))).toEqual({ asrModel: 'stt' });
  });
});
