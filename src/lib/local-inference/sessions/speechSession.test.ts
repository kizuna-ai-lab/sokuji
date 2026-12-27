import { describe, expect, it } from 'vitest';
import type { Ref, SessionContext } from '../../contract/adapter';
import { createVirtualClock } from '../../contract/clock';
import { checkSpeech, recordSpeech, type SpeechLog } from '../../contract/speechConformance';
import { flush } from '../../contract/testing/drive';
import { FakeTts } from '../../../providers/localInference/fakeEngines';
import { startLocalSpeech } from './speechSession';
import type { LocalTtsConfig } from './speech';

const EN_JA: SessionContext = { direction: { source: 'en', target: 'ja' }, speech: true, turns: 'auto' };
const TTS_CFG: LocalTtsConfig = { modelId: 'fake-tts-model', speakerId: 0, speed: 1 };

function setup(initialCounts: Array<[Ref, number]> = []) {
  const tts = new FakeTts();
  tts.samplesPerSentence = 2400;
  const counts = new Map<Ref, number>(initialCounts);
  const { session, log } = recordSpeech(
    (request, events) => startLocalSpeech(() => tts, request, events),
    { leg: 'participant', context: EN_JA, config: TTS_CFG, credentials: {}, clock: createVirtualClock(0), signal: new AbortController().signal, counts },
  );
  const of = (kind: string) => (log as SpeechLog).filter((r) => r.kind === kind).map((r) => (r as { payload: unknown }).payload);
  return { session, tts, log, of };
}

async function opened() {
  const h = setup();
  const opening = h.session.open();
  h.tts.ready({ sampleRate: 24000 });
  await opening;
  await flush();
  return h;
}

describe('local speechSession round-4 completion home and synthesis epoch', () => {
  it('includes home on cross-leg speechEnded for normal completion and omits it for own-leg rows', async () => {
    const h = await opened();
    h.session.speak(7, 'Cross leg.', [0, 10], 'en', 'speaker');
    await flush();
    h.session.endUtterance(7);
    await flush();

    h.session.speak(9, 'Own leg.', [0, 8], 'en');
    await flush();
    h.session.endUtterance(9);
    await flush();

    expect(h.of('speechEnded')).toEqual([{ ref: 7, home: 'speaker' }, { ref: 9 }]);
    expect(checkSpeech(h.log)).toEqual([]);
    h.session.close();
  });

  it('includes home on speechEnded emitted by speech-off cut and terminal voice loss', async () => {
    const h = await opened();
    h.session.speak(7, 'Cut by switch.', [0, 13], 'en', 'speaker');
    h.session.setOn(false); // off while stretch still pending -> row completion on speech-off cut
    expect(h.of('speechEnded')).toEqual([{ ref: 7, home: 'speaker' }]);
    h.session.setOn(true);

    h.tts.holdGenerate = true; // the row is still being synthesized when the engine dies
    h.session.speak(8, 'Dies mid-row.', [0, 12], 'en', 'speaker');
    await flush();
    h.session.endUtterance(8);
    await flush();
    expect(h.of('speechEnded')).toHaveLength(1); // row 8 is not complete yet
    h.tts.die(); // terminal engine failure -> completes pending row with its home
    await flush();
    expect(h.of('speechEnded')[1]).toEqual({ ref: 8, home: 'speaker' });
    expect(h.of('degraded')[0]).toMatchObject({ terminal: true });
    h.session.close();
  });

  it('keeps pending counts scoped to the synthesis epoch so an old read settling cannot finish a new stretch early', async () => {
    const h = await opened();
    h.tts.holdGenerate = true;
    h.tts.holdPastDeath = true;

    h.session.speak(7, 'Old held stretch.', [0, 16], 'en'); // epoch 0 read begins and holds in generate()
    await flush();
    expect(h.tts.generateCalls).toHaveLength(1);

    h.session.setOn(false); // bumps epoch to 1, clears counters (row 7 not ended yet so emits completion for open row)
    h.session.setOn(true);
    h.of('speechEnded'); // clear nothing; inspect incremental assertions below
    const endedBefore = h.of('speechEnded').length;

    h.session.speak(7, 'New stretch.', [0, 11], 'en'); // new stretch in epoch 1 for same ref 7
    h.session.endUtterance(7); // row end requested while epoch 1 stretch is pending behind old stretch

    // Old epoch 0 read settles: its finally must NOT decrement epoch 1's count and finish row 7 before new stretch speaks.
    h.tts.release();
    await flush();
    expect(h.of('speechEnded')).toHaveLength(endedBefore); // still waiting for new stretch
    expect(h.tts.generateCalls).toHaveLength(2); // new stretch has started synthesizing

    h.tts.release(); // new stretch finishes with its clip
    await flush();
    expect(h.of('speechEnded')).toHaveLength(endedBefore + 1);
    expect(h.of('speechEnded')[h.of('speechEnded').length - 1]).toEqual({ ref: 7 });
    const audioCount = h.log.filter((r) => r.kind === 'audio').length;
    expect(audioCount).toBe(1); // only the epoch 1 clip was emitted (old epoch's clip dropped as stale)
    h.session.close();
  });
});
