import { describe, it, expect } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';

// Asserted on the compiled CSS, never by reading SCSS source.
const css = '\n' + compile(resolve(__dirname, 'Focus.scss'), { silenceDeprecations: ['import', 'global-builtin'] }).css;
const ruleBody = (selector: string): string => {
  const i = css.indexOf(`\n${selector} {`);
  if (i === -1) return '';
  const open = css.indexOf('{', i);
  return css.slice(open + 1, css.indexOf('}', open));
};
const opacity = (selector: string): number => Number(/opacity:\s*([\d.]+)/.exec(ruleBody(selector))?.[1] ?? NaN);

describe('the Focus view’s styles', () => {
  // Review: absolutely placed, the time covered the end of a first line that fills the block's width.
  it('floats the time alone at the block’s top right, so the first line wraps around it', () => {
    const time = ruleBody('.focus-head.focus-head--time');
    expect(time).toMatch(/float:\s*right/);
    expect(time).not.toMatch(/position:\s*absolute/);
  });

  // Review: the later rule won, so with "Fade older sentences" on, dimming my side drew my older exchanges brighter
  // (0.55) than the other side's (0.45).
  it('dims my older exchanges below the other side’s older ones', () => {
    const older = opacity('.focus-ex.focus-ex--older');
    const dim = opacity('.focus-ex.focus-ex--dim');
    const both = opacity('.focus-ex.focus-ex--older.focus-ex--dim');
    expect(both).toBeLessThan(Math.min(older, dim));
  });

  // PR review: "Left" followed each line's own direction (text-align: start under dir="auto"), so an Arabic caption
  // sat on the right while an English one sat on the left.
  it('puts caption lines and notices on the left under Left, whatever their language', () => {
    expect(ruleBody('.focus-cap.focus-cap--start .focus-line')).toMatch(/text-align:\s*left/);
    expect(ruleBody('.focus-cap--start .focus-cap__notice')).toMatch(/text-align:\s*left/);
  });

  // Review: in caption mode the bar's stream already pads its content; the Focus box padding again cost 20px of a
  // bar about 160px tall.
  it('adds no padding of its own inside the caption bar’s stream', () => {
    expect(ruleBody('.subtitle-stream > .focus-cap')).toMatch(/padding:\s*0;/);
  });
});
