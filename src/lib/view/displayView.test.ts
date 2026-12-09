import { describe, expect, it } from 'vitest';
import { DISPLAY_VIEWS, nextView, viewFrom } from './displayView';

describe('viewFrom', () => {
  it('lists the three views in menu order', () => {
    expect(DISPLAY_VIEWS).toEqual(['expanded', 'compact', 'focus']);
  });

  it('reads the old compact switch when no view was stored', () => {
    expect(viewFrom(undefined, true)).toBe('compact');
    expect(viewFrom(undefined, false)).toBe('expanded');
    expect(viewFrom(null, false)).toBe('expanded');
  });

  it('keeps a stored view', () => {
    expect(viewFrom('focus', true)).toBe('focus');
    expect(viewFrom('expanded', false)).toBe('expanded');
  });

  it('falls back to the compact switch for a view this version does not know', () => {
    expect(viewFrom('wide', true)).toBe('compact');
    expect(viewFrom(3, false)).toBe('expanded');
  });
});

describe('nextView', () => {
  it('steps through the three views in order and comes back to the first', () => {
    expect(nextView('expanded')).toBe('compact');
    expect(nextView('compact')).toBe('focus');
    expect(nextView('focus')).toBe('expanded');
  });
});
