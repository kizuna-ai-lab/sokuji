// A dim or locked switch on the sound drawing fades to about 45 %. Only its pill fades: the page-coloured rect under
// the pill, which breaks the line the switch sits on, stays opaque, so the line stops at a dim switch as it does at
// every other and never shows through the pill or its lock (owner, 2026-12-08).
import { describe, expect, it } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';

const css = compile(resolve(__dirname, 'SettingsPage.scss')).css;
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
  selectors: selector.split(',').map((s) => s.trim()),
  body,
}));
const opacityOf = (body: string) => /(?:^|;|\s)opacity:\s*([\d.]+)/.exec(body)?.[1] ?? null;

describe('a dim or locked switch on the sound drawing', () => {
  it.each(['is-dim', 'is-locked'])('fades its pill to opacity 0.45 (%s)', (state) => {
    const rule = rules.find((r) => r.selectors.includes(`.sound-flow__switch.${state} .sound-flow__switch-pill`));
    expect(rule).toBeDefined();
    expect(opacityOf(rule!.body)).toBe('0.45');
  });

  // The switch's own group in any state (`.sound-flow__switch.is-on.is-dim`, …), and either rect under the pill.
  it('fades neither the whole switch nor the rect under its pill', () => {
    const faded = rules.filter((r) => opacityOf(r.body) !== null && r.selectors.some((s) =>
      /^\.sound-flow__switch(\.[\w-]+)*$/.test(s) || /sound-flow__switch-(bg|hit)\b/.test(s)));
    expect(faded.map((r) => r.selectors.join(', '))).toEqual([]);
  });
});
