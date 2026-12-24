import { describe, expect, it, vi } from 'vitest';
import { PIECES_KEPT, SpeakerRows } from './speakerRows';

describe('SpeakerRows', () => {
  const at = (seg: number, piece = 0) => ({ seg, piece });

  it("says a piece's rows again with who spoke it, and only its own", () => {
    const say = vi.fn();
    const rows = new SpeakerRows(say);
    rows.own('u1', at(1));
    rows.own('u2', at(1, 1));
    rows.opened(1, 'u1');
    rows.opened(2, 'u2');
    rows.text({ ref: 1, text: 'one' });
    rows.text({ ref: 2, text: 'two' });
    rows.speaker(at(1), '1');
    expect(say.mock.calls).toEqual([[{ ref: 1, text: 'one', person: '1' }]]);
    // A row that opens later has it from the start, and the same speaker again says nothing.
    expect(rows.opened(3, 'u1')).toEqual({ person: '1' });
    rows.speaker(at(1), '1');
    expect(say).toHaveBeenCalledTimes(1);
  });

  it('leaves out rows with no text: just opened, or taken back', () => {
    const say = vi.fn();
    const rows = new SpeakerRows(say);
    rows.own('u1', at(1));
    rows.opened(1, 'u1');
    rows.opened(2, 'u1');
    rows.text({ ref: 2, text: '' });
    rows.speaker(at(1), '1');
    expect(say).not.toHaveBeenCalled();
  });

  it('knows nothing of utterances without a piece', () => {
    const rows = new SpeakerRows(vi.fn());
    expect(rows.opened(1, 'u1')).toEqual({});
    rows.text({ ref: 1, text: 'one' });
  });

  it('forgets the oldest pieces', () => {
    const say = vi.fn();
    const rows = new SpeakerRows(say);
    for (let seg = 1; seg <= PIECES_KEPT + 1; seg++) {
      rows.own(`u${seg}`, at(seg));
      rows.opened(seg, `u${seg}`);
      rows.text({ ref: seg, text: `t${seg}` });
    }
    rows.speaker(at(1), '1');
    expect(say).not.toHaveBeenCalled();
    rows.speaker(at(PIECES_KEPT + 1), '1');
    expect(say).toHaveBeenCalledTimes(1);
  });
});
