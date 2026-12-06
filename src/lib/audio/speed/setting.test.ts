import { describe, expect, it } from 'vitest';
import { engineSpeedFor, fixedClientRate, normalizeSpeed, SPEED_DEFAULTS, SPEED_OFF } from './setting';

describe('normalizeSpeed', () => {
  it('reads nothing as the defaults', () => {
    expect(normalizeSpeed({})).toEqual(SPEED_DEFAULTS);
  });
  it('clamps out-of-range numbers', () => {
    expect(normalizeSpeed({ mode: 'fixed', max: 9, fixed: 0.1 })).toEqual({ mode: 'fixed', max: 2, fixed: 0.5 });
    expect(normalizeSpeed({ mode: 'auto', max: 0.2, fixed: 7 })).toEqual({ mode: 'auto', max: 1.1, fixed: 2 });
  });
  it('reads a value of the wrong kind, or not finite, as the default', () => {
    expect(normalizeSpeed({ mode: 'x', max: NaN, fixed: 'a' })).toEqual(SPEED_DEFAULTS);
    expect(normalizeSpeed({ max: Infinity })).toEqual(SPEED_DEFAULTS);
  });
  it('keeps a stored value in range', () => {
    expect(normalizeSpeed({ mode: 'fixed', max: 1.7, fixed: 0.6 })).toEqual({ mode: 'fixed', max: 1.7, fixed: 0.6 });
  });
  it('SPEED_OFF is the old switch off: fixed at 1', () => {
    expect(SPEED_OFF).toEqual({ mode: 'fixed', max: 1.5, fixed: 1 });
  });
});

describe('engineSpeedFor', () => {
  it('fixed asks the engine for the fixed speed within its range', () => {
    expect(engineSpeedFor({ mode: 'fixed', max: 1.5, fixed: 1.8 }, { min: 0.7, max: 1.3 })).toBe(1.3);
  });
  it('auto asks for 1', () => {
    expect(engineSpeedFor({ mode: 'auto', max: 2, fixed: 1.8 }, { min: 0.7, max: 1.3 })).toBe(1);
  });
});

describe('fixedClientRate', () => {
  it.each([
    [1.5, undefined, undefined, 1.5],
    [1.5, 1.5, undefined, 1],
    [1.5, 1, 1, 1],
    [0.8, 1, 1, 0.8],
    [1.0005, 1, undefined, 1],
    [1.5, 0, undefined, 1.5],
  ])('u=%s stated=%s limit=%s gives %s', (u, stated, limit, want) => {
    expect(fixedClientRate(u, stated, limit)).toBeCloseTo(want, 6);
  });
  it('divides the limited speed by what the engine already applied', () => {
    expect(fixedClientRate(2, 1.3, 1.6)).toBeCloseTo(1.2308, 4);
  });
});
