import { describe, expect, it } from 'vitest';
import { scaleOf } from './useTimelineScale';

const across = (lengthMs: number, running = false, zoom: 'whole' | 'near' | null = null, width = 900) => scaleOf(width, lengthMs, running, zoom);

describe('the scale of the timeline', () => {
  it('a short try fills the width, with a little room after its last sound', () => {
    for (const ms of [6000, 8300, 20_000, 28_000]) {
      const { viewMs, zoom } = across(ms);
      expect(zoom).toBe('whole');
      expect(viewMs).toBeGreaterThan(ms);
      expect(viewMs).toBeLessThan(ms * 1.25);
    }
  });

  it('a longer one shows 30 s, or the whole when asked', () => {
    expect(across(60_000).viewMs).toBeCloseTo(30_000);
    expect(across(60_000).other).toBe('whole');
    expect(across(60_000, false, 'whole').viewMs).toBeGreaterThan(60_000);
  });

  it('offers a closer look only where it shows more', () => {
    expect(across(20_000).other).toBe('near');
    expect(across(20_000, false, 'near').viewMs).toBeCloseTo(10_000);
    expect(across(6000).other).toBeNull();
    expect(across(6000, false, 'near').zoom).toBe('whole');
  });

  it('in a narrow tab a long try is never squeezed: it scrolls', () => {
    const { viewMs, narrow, zoom } = across(28_000, false, null, 344);
    expect([narrow, zoom]).toEqual([true, 'near']);
    expect(viewMs).toBeLessThan(28_000);
  });

  it('while it runs the scale changes in few steps', () => {
    const seen = new Set(Array.from({ length: 300 }, (_, i) => across(i * 1000, true).pxPerMs));
    expect(seen.size).toBeLessThanOrEqual(4);
  });
});
