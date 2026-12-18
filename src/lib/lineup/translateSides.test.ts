import { describe, expect, it } from 'vitest';
import { bothTranslate, translateSidesOf, withTranslateSides } from './translateSides';
import type { LineUp } from './types';

const base: LineUp = { transcription: 'soniox', translation: 'bing', speech: 'edge', summarisation: null };

describe('translateSidesOf', () => {
  it('reads no flag as both sides on', () => {
    expect(translateSidesOf(base)).toEqual({ speaker: true, participant: true });
  });
  it('reads transcriptionOnly true as both off, whatever the new field says', () => {
    expect(translateSidesOf({ ...base, transcriptionOnly: true })).toEqual({ speaker: false, participant: false });
    expect(translateSidesOf({ ...base, transcriptionOnly: true, translateBySide: { speaker: true, participant: true } })).toEqual({ speaker: false, participant: false });
  });
  it('reads transcriptionOnly false with both sides off in the new field as both on (an older app turned it back on)', () => {
    expect(translateSidesOf({ ...base, transcriptionOnly: false, translateBySide: { speaker: false, participant: false } })).toEqual({ speaker: true, participant: true });
  });
  it('reads a mixed field as it says', () => {
    expect(translateSidesOf({ ...base, transcriptionOnly: false, translateBySide: { speaker: false, participant: true } })).toEqual({ speaker: false, participant: true });
    expect(translateSidesOf({ ...base, translateBySide: { speaker: true, participant: false } })).toEqual({ speaker: true, participant: false });
  });
});

describe('withTranslateSides', () => {
  it('writes only the v0.56.0 flag when both sides agree', () => {
    expect(withTranslateSides(base, { speaker: true, participant: true })).toEqual({ ...base, transcriptionOnly: false });
    expect(withTranslateSides(base, { speaker: false, participant: false })).toEqual({ ...base, transcriptionOnly: true });
  });
  it('writes the per-side field and transcriptionOnly false when the sides differ', () => {
    expect(withTranslateSides(base, { speaker: false, participant: true })).toEqual({
      ...base, transcriptionOnly: false, translateBySide: { speaker: false, participant: true },
    });
  });
  it('round-trips through translateSidesOf, and bothTranslate clears a mixed setting', () => {
    const mixed = withTranslateSides(base, { speaker: true, participant: false });
    expect(translateSidesOf(mixed)).toEqual({ speaker: true, participant: false });
    expect(translateSidesOf(bothTranslate(mixed))).toEqual({ speaker: true, participant: true });
  });
});
