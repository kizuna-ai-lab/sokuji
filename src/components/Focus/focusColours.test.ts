import { describe, expect, it } from 'vitest';
import { FOCUS_DEFAULTS } from '../../lib/view/focusView';
import { focusColours } from './focusColours';

// What the Focus view draws for colours it was not given (spec 2026-12-09, Settings and Light theme).
describe('focusColours', () => {
  const main = FOCUS_DEFAULTS.conversation;
  const caption = FOCUS_DEFAULTS.subtitle;

  it("follows the scheme the main window's background reads as, not the Detailed translation colour", () => {
    expect(focusColours('conversation', main, '#1e1e1e')).toMatchObject({ big: '#e8e8e8', bigFollows: true });
    expect(focusColours('conversation', main, '#ffffff')).toMatchObject({ big: '#1a1a1a', bigFollows: true });
  });

  it('draws caption mode white until a colour is set, over its own background', () => {
    expect(focusColours('subtitle', caption, '#ffffff')).toMatchObject({ big: '#ffffff', bigFollows: true, background: '#000000' });
    expect(focusColours('subtitle', { ...caption, bigColor: '#ffd27d' }, '#ffffff')).toMatchObject({ big: '#ffd27d', bigFollows: false });
  });

  it('makes the small colour, unset, the big colour at 58 % over the background', () => {
    expect(focusColours('subtitle', caption, '#123456')).toMatchObject({ small: '#949494', smallAuto: true });
    expect(focusColours('subtitle', { ...caption, smallColor: '#9aa0a6' }, '#123456')).toMatchObject({ small: '#9aa0a6', smallAuto: false });
  });
});
