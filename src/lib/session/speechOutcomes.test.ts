import { describe, expect, it } from 'vitest';
import { createVirtualClock } from '../contract/clock';
import { PLAYED_GRACE_MS, SpeechOutcomes, type SpeechOutcome } from './speechOutcomes';

function setup() {
  const clock = createVirtualClock(0);
  const said: Array<[string, SpeechOutcome]> = [];
  const outcomes = new SpeechOutcomes(clock, (id, outcome) => { said.push([id, outcome]); });
  const queue = (ref: number, named = true) => outcomes.queued('speaker', ref, () => `s${ref}`, named);
  const report = (key: `speaker:${number | 'none'}:${number}`, endAt: number, outS = 1) => outcomes.report({ voice: 'speaker', key, outS, endAt });
  return { clock, said, outcomes, queue, report, last: () => said[said.length - 1] };
}

describe('SpeechOutcomes', () => {
  it('says played only once every clip has played out', () => {
    const { clock, said, queue, report } = setup();
    queue(2); queue(2);
    report('speaker:2:0', 1000);
    clock.advance(5000);
    expect(said).toEqual([['s2', 'queued']]);
    report('speaker:2:1', 7000);
    clock.advance(2000 + PLAYED_GRACE_MS - 1);
    expect(said).toHaveLength(1);
    clock.advance(1);
    expect(said[1]).toEqual(['s2', 'played']);
  });

  it('goes back to queued when more of a played sentence comes', () => {
    const { clock, said, queue, report } = setup();
    queue(2); report('speaker:2:0', 1000);
    clock.advance(1000 + PLAYED_GRACE_MS);
    queue(2); report('speaker:2:1', 4000);
    clock.advance(5000);
    expect(said.map(([, o]) => o)).toEqual(['queued', 'played', 'queued', 'played']);
  });

  it('counts clips without a ref for the sentence they were queued for, in order', () => {
    const { clock, said, queue, report } = setup();
    queue(2); queue(2, false); queue(4, false);
    report('speaker:2:0', 1000);
    clock.advance(4000);
    expect(said).toEqual([['s2', 'queued'], ['s4', 'queued']]);
    report('speaker:none:0', 5000);
    clock.advance(1000 + PLAYED_GRACE_MS);
    expect(said[2]).toEqual(['s2', 'played']);
    report('speaker:none:1', 7000);
    clock.advance(2000 + PLAYED_GRACE_MS);
    expect(said[3]).toEqual(['s4', 'played']);
  });

  it('never calls a sentence that may miss a piece played', () => {
    const { clock, last, outcomes, queue, report } = setup();
    queue(2); report('speaker:2:0', 1000);
    outcomes.lostPiece('speaker', 2);
    expect(last()).toEqual(['s2', 'queued']);
    clock.advance(1000 + PLAYED_GRACE_MS);
    expect(last()).toEqual(['s2', 'partial']);

    queue(4); report('speaker:4:0', 3000);
    clock.advance(3000);
    expect(last()).toEqual(['s4', 'played']);
    outcomes.lostPiece('speaker', 4);
    expect(last()).toEqual(['s4', 'partial']);
  });

  it('says unsent for dropped speech of a sentence never sent, and partial once some of it is sent after all', () => {
    const { clock, said, outcomes, queue, report } = setup();
    outcomes.lostPiece('speaker', 2);
    expect(said).toEqual([]);
    outcomes.dropped('speaker', 2, 's2');
    outcomes.dropped('speaker', 2, 's2');
    expect(said).toEqual([['s2', 'unsent']]);
    outcomes.dropped('speaker', 9, undefined);
    queue(2); report('speaker:2:0', 1000);
    clock.advance(1000 + PLAYED_GRACE_MS);
    expect(said.slice(1)).toEqual([['s2', 'queued'], ['s2', 'partial']]);
  });

  it('a cut tells apart what had played, what was playing and what had not begun', () => {
    const { clock, said, outcomes, queue, report } = setup();
    for (const ref of [2, 4, 6, 8]) queue(ref);
    report('speaker:2:0', 1000); report('speaker:4:0', 2000); report('speaker:6:0', 3000);
    clock.advance(1500);
    outcomes.cut();
    expect(said.slice(4)).toEqual([['s2', 'played'], ['s4', 'partial'], ['s6', 'unsent'], ['s8', 'unsent']]);
    clock.advance(10_000);
    expect(said).toHaveLength(8);
  });

  it('ignores the other voice', () => {
    const { clock, said, outcomes, queue } = setup();
    queue(2);
    outcomes.report({ voice: 'participant', key: 'speaker:2:0', outS: 1, endAt: 0 });
    clock.advance(5000);
    expect(said).toEqual([['s2', 'queued']]);
  });
});
