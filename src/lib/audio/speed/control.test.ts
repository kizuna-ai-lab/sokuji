import { describe, expect, it } from 'vitest';
import {
  ENGINE_GAIN_PER_S,
  ENGINE_TARGET_LAG_S,
  ENTER_MIN_AHEAD_S,
  DEFAULT_MAX_SPEED,
  RATE_SLEW_PER_S,
} from './constants';
import { blockTarget, autoFactor, engineFactor, engineSpeed, mayEnter, slew } from './control';

describe('autoFactor', () => {
  it.each([
    [0, 1],
    [2, 1],
    [2.2, 1.1],
    [3, 1.5],
    [10, 1.5],
  ])('backlog %s s -> %s', (b, want) => {
    expect(autoFactor(b, DEFAULT_MAX_SPEED)).toBeCloseTo(want, 6);
  });
  it("is bounded by the user's maximum", () => {
    expect(autoFactor(10, 2)).toBe(2);
    expect(autoFactor(10, 1.2)).toBe(1.2);
  });
});

describe('blockTarget', () => {
  it.each([
    [{ backlogS: 10, engine: 1.3 }, DEFAULT_MAX_SPEED / 1.3],
    [{ backlogS: 0, hint: 1.4, engine: 1.2 }, 1.4 / 1.2],
    [{ backlogS: 0, hint: 0.8 }, 1],
    [{ backlogS: 0 }, 1],
    [{ backlogS: 2.2 }, 1.1],
    [{ backlogS: 2.2, hint: 1.05 }, 1.1],
    [{ backlogS: 0, hint: 3 }, DEFAULT_MAX_SPEED],
    [{ backlogS: 0, hint: NaN, engine: NaN }, 1],
    [{ backlogS: 10, engine: 0.5 }, DEFAULT_MAX_SPEED],
    [{ backlogS: 10, engine: 1 }, DEFAULT_MAX_SPEED],
  ])('%j -> %s', (o, want) => {
    expect(blockTarget({ ...o, cap: DEFAULT_MAX_SPEED })).toBeCloseTo(want, 6);
  });

  it("reads the user's maximum: engine 1.3 under a cap of 2 targets 2 ÷ 1.3", () => {
    expect(blockTarget({ backlogS: 10, engine: 1.3, cap: 2 })).toBeCloseTo(1.538, 3);
  });

  it('never lets engine x target exceed the cap, for any inputs on a grid', () => {
    const backlogs = [0, 0.5, 1, 2, 2.2, 3, 5, 10, 20];
    const hints = [undefined, 0, 0.5, 1, 1.4, 2, NaN];
    const engines = [undefined, 1, 1.1, 1.3, 1.5, 1.6, NaN];
    for (const backlogS of backlogs)
      for (const hint of hints)
        for (const engine of engines) {
          const e = engine === undefined || Number.isNaN(engine) || engine < 1 ? 1 : engine;
          const t = blockTarget({ backlogS, hint, engine, cap: DEFAULT_MAX_SPEED });
          expect(Number.isFinite(t)).toBe(true);
          expect(e * t).toBeLessThanOrEqual(DEFAULT_MAX_SPEED + 1e-9);
        }
  });
});

describe('slew', () => {
  it.each([
    [1, 1.5, 0.01, 1.0003],
    [1.5, 1, 0.01, 1.4997],
    [1.2, 1.2, 0.01, 1.2],
    [1, 1.0001, 0.01, 1.0001],
    [1, 0.9999, 0.01, 0.9999],
    [1, 1.5, 0, 1],
  ])('slew(%s, %s, %s) -> %s', (a, t, s, want) => {
    expect(slew(a, t, s)).toBeCloseTo(want, 9);
  });

  it('is exact at the target and never overshoots', () => {
    expect(slew(1.4999, 1.5, 0.01)).toBe(1.5);
    expect(slew(1.5001, 1.5, 0.01)).toBe(1.5);
  });

  it('takes about 16.7 s from 1.0 to 1.5', () => {
    let r = 1;
    let steps = 0;
    while (r !== 1.5 && steps < 10000) {
      r = slew(r, 1.5, 0.01);
      steps++;
    }
    const seconds = steps * 0.01;
    const ideal = (1.5 - 1) / RATE_SLEW_PER_S;
    expect(Math.abs(seconds - ideal)).toBeLessThanOrEqual(0.01 + 1e-9);
    expect(seconds).toBeCloseTo(16.67, 1);
  });
});

describe('mayEnter', () => {
  const E = ENTER_MIN_AHEAD_S;
  it.each([
    [{ target: 1, aheadS: 5, clipS: 5 }, false],
    [{ target: 1.2, aheadS: E, clipS: 0 }, true],
    [{ target: 1.2, aheadS: 0, clipS: E }, true],
    [{ target: 1.2, aheadS: E - 0.01, clipS: E - 0.01 }, false],
    [{ target: 1.2, aheadS: 0, clipS: 0 }, false],
  ])('%j -> %s', (o, want) => {
    expect(mayEnter(o)).toBe(want);
  });
});

describe('engineFactor', () => {
  it.each([
    [0, 1],
    [3, 1],
    [4, 1.1],
    [6, 1.3],
    [50, 1.5],
  ])('lag %s s -> %s', (lag, want) => {
    expect(engineFactor(lag, DEFAULT_MAX_SPEED)).toBeCloseTo(want, 6);
  });
  it("is bounded by the user's maximum", () => {
    expect(engineFactor(100, 1.2)).toBe(1.2);
  });
  it('uses the named constants', () => {
    expect(engineFactor(ENGINE_TARGET_LAG_S + 1, DEFAULT_MAX_SPEED)).toBeCloseTo(1 + ENGINE_GAIN_PER_S, 9);
  });
});

describe('engineSpeed', () => {
  it.each([
    [{ userSpeed: 1, lagS: 50 }, 1.3, 1.3],
    [{ userSpeed: 1.2, lagS: 50 }, 1.3, 1.3 / 1.2],
    [{ userSpeed: 1.3, lagS: 50 }, 1.3, 1],
    [{ userSpeed: 0.8, lagS: 6 }, 1.04, 1.3],
    [{ userSpeed: 1, lagS: 0 }, 1, 1],
    [{ userSpeed: 0.5, lagS: 0 }, 0.7, 1.4],
    // user above the engine max: the clamp pulls the speed down, so the factor applied is below 1 (kept honest).
    [{ userSpeed: 1.5, lagS: 50 }, 1.3, 1.3 / 1.5],
  ])('%j -> speed %s, applied %s', (o, speed, applied) => {
    const r = engineSpeed({ ...o, min: 0.7, max: 1.3, cap: DEFAULT_MAX_SPEED });
    expect(r.speed).toBeCloseTo(speed, 6);
    expect(r.applied).toBeCloseTo(applied, 6);
  });

  it('with the client part never exceeds the cap, on a grid', () => {
    for (const userSpeed of [0.7, 0.8, 1, 1.2, 1.3])
      for (let lagS = 0; lagS <= 60; lagS += 1.5)
        for (const backlogS of [0, 2.5, 20]) {
          const { applied } = engineSpeed({ userSpeed, lagS, min: 0.7, max: 1.3, cap: DEFAULT_MAX_SPEED });
          const t = blockTarget({ backlogS, hint: 2, engine: applied, cap: DEFAULT_MAX_SPEED });
          expect(applied * t).toBeLessThanOrEqual(DEFAULT_MAX_SPEED + 1e-9);
        }
  });
});
