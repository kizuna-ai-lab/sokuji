import { describe, it, expect } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';

// Asserted on the compiled CSS, never by reading SCSS source.
const css = '\n' + compile(resolve(__dirname, 'ViewMenuButton.scss'), { silenceDeprecations: ['import', 'global-builtin'] }).css;
const ruleBody = (selector: string): string => {
  const i = css.indexOf(`\n${selector} {`);
  if (i === -1) return '';
  const open = css.indexOf('{', i);
  return css.slice(open + 1, css.indexOf('}', open));
};

describe('the view menu’s styles', () => {
  // OCR review: the app ships right-to-left languages; the check belongs at the item's end in either direction.
  it('pushes the check to the item’s end, whichever way the text runs', () => {
    const check = ruleBody('.view-menu__item .view-menu__check');
    expect(check).toMatch(/margin-inline-start:\s*auto/);
    expect(check).not.toMatch(/margin-left/);
  });
});
