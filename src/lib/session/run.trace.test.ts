// The trace port: every adapter event of a run, as it reaches the run, with the run clock's time.
import { describe, expect, it, vi } from 'vitest';
import type { AdapterEvents, AdapterSession, StartRequest } from '../contract/adapter';
import { createVirtualClock } from '../contract/clock';
import type { AdapterEvent } from '../contract/events';
import type { LegName } from '../conversation/types';
import { shapeWith, withWhole } from '../plan/testing';
import { FAKE_WHOLE, fakeProvider } from '../../providers/fake/provider';
import { FAKE_DEFAULTS } from '../../providers/fake/settings';
import { createFakeSource } from '../../providers/fake/source';
import type { TracePort } from './ports';
import { createRunner } from './runner';

const reportErrorSpy = vi.hoisted(() => vi.fn());
vi.mock('../diagnostics/report', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../diagnostics/report')>();
  return { ...actual, reportError: reportErrorSpy };
});

/** A run of both legs over sessions that only keep their events: the test speaks for each leg by hand. */
function setup(trace?: TracePort) {
  const clock = createVirtualClock(0);
  const kept: Partial<Record<LegName, AdapterEvents>> = {};
  const start = async (request: StartRequest<unknown, unknown>, events: AdapterEvents): Promise<AdapterSession> => {
    kept[request.context.direction.source === 'en' ? 'speaker' : 'participant'] = events;
    return { info: { transport: 'fake' }, appendAudio: () => {}, appendText: () => {}, beginTurn: () => {}, endTurn: () => {}, cancelTurn: () => {}, stop: async () => {} };
  };
  const shape = shapeWith(withWhole(fakeProvider, FAKE_WHOLE, { start }), {
    settings: FAKE_DEFAULTS,
    credentials: { apiKey: '' },
    pair: { source: 'en', target: 'ja' },
    legs: ['speaker', 'participant'],
    turnMode: 'auto',
    textOnly: false,
    participantSpeech: false,
    keepReplayAudio: true,
    shared: {
      pauses: { sourceSeconds: 1, translationSeconds: 1 },
      reversed: () => false,
      segmentation: { mode: 'off', sentencesPerRow: 0 },
    },
    auth: { signedIn: false, getToken: async () => null },
  });
  const runner = createRunner({
    clock,
    platform: 'electron',
    readShape: () => shape,
    ensureReady: async () => ({ state: 'ready', models: [] }),
    persistIfUnchanged: () => {},
    openSource: async () => createFakeSource(clock),
    playback: { audio: () => [], held: () => {}, clear: () => {}, live: () => {} },
    analytics: { track: () => {} },
    ...(trace ? { trace } : {}),
    newSessionId: () => 'run1',
    timeoutMs: 1000,
  });
  return { runner, clock, events: (leg: LegName) => kept[leg]! };
}

/** A trace port that keeps what it is given. */
function recording() {
  const seen: Array<[LegName, AdapterEvent, number]> = [];
  const port: TracePort = { event: (leg, event, at) => { seen.push([leg, event, at]); } };
  return { port, seen };
}

describe('run — the trace port', () => {
  it("the trace port gets every event of both legs with the run clock's time, frames too", async () => {
    const { port, seen } = recording();
    const h = setup(port);
    await h.runner.start();
    const [speaker, participant] = [h.events('speaker'), h.events('participant')];
    const audio = { ref: 1, pcm: new Int16Array(240) };
    const frame = { direction: 'in' as const, type: 'tokens' };
    const piece = { ref: 1, receivedAt: 1, freeAt: 1, completeAt: 2, firstAudioAt: 3 };

    speaker.segmentOpened({ ref: 1, side: 'translation' });
    h.clock.advance(100);
    participant.frame(frame);
    speaker.audio(audio);
    h.clock.advance(50);
    const before = h.runner.conversation.snapshot();
    speaker.speechPiece!(piece);
    expect(seen).toEqual([
      ['speaker', { kind: 'segmentOpened', payload: { ref: 1, side: 'translation' } }, 0],
      ['participant', { kind: 'frame', payload: frame }, 100],
      ['speaker', { kind: 'audio', payload: audio }, 100],
      ['speaker', { kind: 'speechPiece', payload: piece }, 150],
    ]);
    // A piece is for the trace alone: the conversation is as it was.
    expect(h.runner.conversation.snapshot()).toEqual(before);
    await h.runner.stop();
  });

  it('a trace port that throws does not stop the run', async () => {
    reportErrorSpy.mockClear();
    let failing = true;
    const h = setup({ event: () => { if (failing) throw new Error('trace gone'); } });
    await h.runner.start();
    const speaker = h.events('speaker');
    speaker.segmentOpened({ ref: 1, side: 'source' });
    speaker.segmentText({ ref: 1, text: 'Hello' });
    expect(h.runner.state.getState().phase).toBe('running');
    expect(h.runner.conversation.snapshot()[0].segments[0]).toMatchObject({ text: 'Hello' });
    const reports = () => reportErrorSpy.mock.calls.filter(([, message]) => String(message).includes('trace.event'));
    // Once per failing streak: it is reported again only after it worked.
    expect(reports()).toHaveLength(1);
    failing = false;
    speaker.busy(true);
    failing = true;
    speaker.busy(false);
    speaker.busy(true);
    expect(reports()).toHaveLength(2);
    await h.runner.stop();
  });

  it('nothing is traced after the run finished', async () => {
    const { port, seen } = recording();
    const h = setup(port);
    await h.runner.start();
    h.events('speaker').busy(true);
    await h.runner.stop();
    const traced = seen.length;
    expect(traced).toBe(1);
    h.events('speaker').segmentOpened({ ref: 1, side: 'source' });
    h.events('participant').frame({ direction: 'in', type: 'late' });
    expect(seen).toHaveLength(traced);
  });
});
