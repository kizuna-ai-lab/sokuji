import { describe, expect, it } from 'vitest';
import type { Timeline } from '../../lib/trial/timeline';
import { leadOf, without } from './lead';
import { itemsOf } from './timelineItems';

const timeline = (change: Partial<Timeline>): Timeline => ({ kind: 'cut', lanes: ['speech', 'heard'], blocks: [], cuts: [], held: [], speech: [], lengthMs: 9000, rows: [], ...change });

describe('the silence before the first word', () => {
  it('is all of it up to the speech, in whole bars', () => {
    expect(leadOf(timeline({ speech: [{ startMs: 3260, endMs: 5000 }] }))).toBe(3200);
  });

  it('is not known while nothing was said', () => {
    expect(leadOf(timeline({}))).toBe(0);
  });

  it('ends with the first thing that happened, but for the own voice that is sent between the holds', () => {
    const speech = [{ startMs: 3000, endMs: 5000 }];
    expect(leadOf(timeline({ speech, blocks: [{ lane: 'heard', fromMs: 1000, toMs: 1500 }] }))).toBe(1000);
    expect(leadOf(timeline({ speech, blocks: [{ lane: 'heard', fromMs: 0, toMs: 3500, original: true }] }))).toBe(3000);
  });

  it('is taken off every place, and a hold that began in it begins at 0', () => {
    const cut = without(3000, timeline({
      speech: [{ startMs: 3000, endMs: 5000 }], held: [{ startMs: 2500, endMs: 5200 }],
      blocks: [{ lane: 'heard', fromMs: 6000, toMs: 7000, tickMs: 6500 }],
      cuts: [{ atMs: 5200, about: false, kind: 'release', row: 1, midSentence: false }],
    }));
    expect(cut).toMatchObject({ speech: [{ startMs: 0, endMs: 2000 }], held: [{ startMs: 0, endMs: 2200 }], blocks: [{ fromMs: 3000, toMs: 4000, tickMs: 3500 }], cuts: [{ atMs: 2200 }], lengthMs: 6000 });
  });

  it('can change without a block losing its key, which is how it stays picked', () => {
    const all = timeline({ blocks: [{ lane: 'heard', fromMs: 7100, toMs: 8000 }, { lane: 'polish', fromMs: 7100, toMs: 7300, row: 1 }] });
    const keys = (leadMs: number) => itemsOf(without(leadMs, all), leadMs).map((i) => i.key);
    expect(keys(200)).toEqual(keys(6000));
  });
});
