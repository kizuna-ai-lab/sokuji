import { describe, it, expect } from 'vitest';
import {
  SMART_TURN_CHECK_AFTER_RANGE,
  SMART_TURN_MAX_WAIT_MIN,
  SMART_TURN_THRESHOLD_RANGE,
  effectiveCheckAfter,
} from './smartTurn';

describe('effectiveCheckAfter', () => {
  it('keeps a value well under Max Wait', () => {
    expect(effectiveCheckAfter(0.3, 1.4)).toBe(0.3);
  });

  it('holds it 0.2 s under Max Wait', () => {
    expect(effectiveCheckAfter(0.5, 0.5)).toBeCloseTo(0.3, 10);
  });

  it('goes down to 0.10 s', () => {
    expect(effectiveCheckAfter(0.3, 0.3)).toBeCloseTo(0.1, 10);
  });

  it('drops Smart under 0.10 s', () => {
    expect(effectiveCheckAfter(0.3, 0.25)).toBeNull();
    expect(effectiveCheckAfter(0.3, 0.05)).toBeNull();
  });

  it('keeps a Turn Check After down to the range minimum, 0.03 s', () => {
    expect(effectiveCheckAfter(SMART_TURN_CHECK_AFTER_RANGE.min, 1.0)).toBe(0.03);
    expect(effectiveCheckAfter(0.03, 0.3)).toBe(0.03);
  });
});

describe('SMART_TURN_CHECK_AFTER_RANGE', () => {
  it('runs from 0.03 s to 0.5 s in 0.01 s steps, so the 0.3 s default is on it', () => {
    expect(SMART_TURN_CHECK_AFTER_RANGE).toEqual({ min: 0.03, max: 0.5, step: 0.01 });
    const steps = (0.3 - SMART_TURN_CHECK_AFTER_RANGE.min) / SMART_TURN_CHECK_AFTER_RANGE.step;
    expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-9);
  });
});

describe('SMART_TURN_THRESHOLD_RANGE', () => {
  it('runs from 0.3 to 0.98 in 0.01 steps, so the 0.5 default is on it', () => {
    expect(SMART_TURN_THRESHOLD_RANGE).toEqual({ min: 0.3, max: 0.98, step: 0.01 });
    const steps = (0.5 - SMART_TURN_THRESHOLD_RANGE.min) / SMART_TURN_THRESHOLD_RANGE.step;
    expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-9);
  });
});

describe('SMART_TURN_MAX_WAIT_MIN', () => {
  it('is the lowest Max Wait that still leaves Smart its 0.10 s of room', () => {
    expect(effectiveCheckAfter(SMART_TURN_CHECK_AFTER_RANGE.max, SMART_TURN_MAX_WAIT_MIN)).toBeCloseTo(0.1, 10);
    // One step of the Max Wait slider lower.
    expect(effectiveCheckAfter(SMART_TURN_CHECK_AFTER_RANGE.max, SMART_TURN_MAX_WAIT_MIN - 0.05)).toBeNull();
  });
});
