import { describe, expect, it } from 'vitest';
import type { ClipEnd } from '../audio/clipQueue';
import { createVirtualClock } from '../contract/clock';
import { PLAYED_GRACE_MS, SpeechOutcomes, type SpeechOutcome } from './speechOutcomes';

function setup() {
  const clock = createVirtualClock(0);
  const said: Array<[string, SpeechOutcome]> = [];
  const outcomes = new SpeechOutcomes(clock, (id, outcome) => { said.push([id, outcome]); });
  const queue = (ref: number, unnamed?: number) => outcomes.queued('speaker', ref, () => `s${ref}`, unnamed === undefined ? undefined : `speaker:none:${unnamed}`);
  const end = (key: `speaker:${number | 'none'}:${number}`, how: ClipEnd = 'played') => outcomes.ended('speaker', key, how);
  return { clock, said, outcomes, queue, end, last: () => said[said.length - 1] };
}

describe('SpeechOutcomes', () => {
  it('says played only once every clip has played out, however long playback takes', () => {
    const { clock, said, queue, end } = setup();
    queue(2); queue(2);
    end('speaker:2:0');
    clock.advance(60_000);
    expect(said).toEqual([['s2', 'queued']]);
    end('speaker:2:1');
    clock.advance(PLAYED_GRACE_MS - 1);
    expect(said).toHaveLength(1);
    clock.advance(1);
    expect(said[1]).toEqual(['s2', 'played']);
  });

  it('goes back to queued when more of a played sentence comes', () => {
    const { clock, said, queue, end } = setup();
    for (const key of ['speaker:2:0', 'speaker:2:1'] as const) {
      queue(2); end(key);
      clock.advance(PLAYED_GRACE_MS);
    }
    expect(said.map(([, o]) => o)).toEqual(['queued', 'played', 'queued', 'played']);
  });

  it('counts clips without a ref for the sentence they were queued for', () => {
    const { clock, said, queue, end } = setup();
    queue(2); queue(2, 0); queue(4, 1);
    end('speaker:2:0');
    clock.advance(4000);
    expect(said).toEqual([['s2', 'queued'], ['s4', 'queued']]);
    end('speaker:none:0');
    clock.advance(PLAYED_GRACE_MS);
    expect(said[2]).toEqual(['s2', 'played']);
    end('speaker:none:1');
    clock.advance(PLAYED_GRACE_MS);
    expect(said[3]).toEqual(['s4', 'played']);
  });

  it('takes a clip that may be the end of the sentence before for a piece of both, once it does not play', () => {
    const { clock, said, outcomes, queue, end } = setup();
    queue(2); end('speaker:2:0');
    clock.advance(PLAYED_GRACE_MS);
    outcomes.queued('speaker', 4, () => 's4', 'speaker:none:0', 2);
    end('speaker:none:0', 'dropped');
    expect(said.slice(1)).toEqual([['s2', 'played'], ['s4', 'queued'], ['s2', 'partial'], ['s4', 'unsent']]);
    outcomes.queued('speaker', 6, () => 's6', 'speaker:none:1', 4);
    end('speaker:none:1');
    clock.advance(PLAYED_GRACE_MS);
    expect(said.slice(5)).toEqual([['s6', 'queued'], ['s6', 'played']]);
  });

  it('gives a clip playback could not take to its own sentence, though an earlier one still plays', () => {
    const { clock, said, queue, end } = setup();
    queue(2, 0); queue(4, 1);
    end('speaker:none:1', 'dropped');
    expect(said[2]).toEqual(['s4', 'unsent']);
    end('speaker:none:0');
    clock.advance(PLAYED_GRACE_MS);
    expect(said[3]).toEqual(['s2', 'played']);
  });

  it('says unsent once the row opens, for speech dropped before it had one', () => {
    const { said, outcomes } = setup();
    outcomes.dropped('speaker', 2, undefined);
    outcomes.opened('speaker', 4, () => 's4');
    expect(said).toEqual([]);
    outcomes.opened('speaker', 2, () => 's2');
    outcomes.opened('speaker', 2, () => 's2');
    expect(said).toEqual([['s2', 'unsent']]);
  });

  it('never calls a sentence that may miss a piece played, whether the piece went before Send, before the end or after', () => {
    const { clock, said, last, outcomes, queue, end } = setup();
    outcomes.lostPiece('speaker', 2);
    expect(said).toEqual([]);
    queue(2); end('speaker:2:0');
    clock.advance(PLAYED_GRACE_MS);
    expect(last()).toEqual(['s2', 'partial']);

    queue(4);
    outcomes.lostPiece('speaker', 4);
    expect(last()).toEqual(['s4', 'queued']);
    end('speaker:4:0');
    clock.advance(PLAYED_GRACE_MS);
    expect(last()).toEqual(['s4', 'partial']);

    queue(6); end('speaker:6:0');
    clock.advance(PLAYED_GRACE_MS);
    expect(last()).toEqual(['s6', 'played']);
    outcomes.lostPiece('speaker', 6);
    expect(last()).toEqual(['s6', 'partial']);
  });

  it('says unsent for dropped speech of a sentence never sent, and partial once some of it is sent after all', () => {
    const { clock, said, outcomes, queue, end } = setup();
    outcomes.dropped('speaker', 2, 's2');
    outcomes.dropped('speaker', 2, 's2');
    expect(said).toEqual([['s2', 'unsent']]);
    outcomes.dropped('speaker', 9, undefined);
    queue(2); end('speaker:2:0');
    clock.advance(PLAYED_GRACE_MS);
    expect(said.slice(1)).toEqual([['s2', 'queued'], ['s2', 'partial']]);
  });

  it('waits for clips that may be the sentence\'s end to find their owner', () => {
    const { clock, last, outcomes, queue, end } = setup();
    queue(2); end('speaker:2:0');
    outcomes.tail('speaker', 2, true);
    clock.advance(10_000);
    expect(last()).toEqual(['s2', 'queued']);
    outcomes.tail('speaker', 2, false);
    expect(last()).toEqual(['s2', 'played']);
  });

  it('tells apart what was playing and what had not begun when playback is cleared', () => {
    const { said, clock, outcomes, queue, end } = setup();
    for (const ref of [2, 4, 6]) queue(ref);
    end('speaker:2:0');
    end('speaker:4:0', 'cut'); end('speaker:6:0', 'dropped');
    outcomes.close();
    expect(said.slice(3)).toEqual([['s4', 'partial'], ['s6', 'unsent'], ['s2', 'played']]);
    clock.advance(10_000);
    expect(said).toHaveLength(6);
  });

  it('leaves no sentence queued when the run ends with a clip playback never answered for', () => {
    const { last, outcomes, queue } = setup();
    queue(2);
    outcomes.close();
    expect(last()).toEqual(['s2', 'unsent']);
  });

  it('ignores the other voice', () => {
    const { clock, said, outcomes, queue } = setup();
    queue(2);
    outcomes.ended('participant', 'speaker:2:0', 'played');
    clock.advance(5000);
    expect(said).toEqual([['s2', 'queued']]);
  });
});
