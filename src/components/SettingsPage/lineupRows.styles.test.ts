// The line-up drawn as the General page's rows (owner, 2026-12-09): the service chosen for a stage is the page's
// compact dropdown in the control column, every option of a provider a row with its control in the same column, and
// in a narrow panel (the extension, a narrow window) the rows stack again.
import { describe, expect, it } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';

const css = compile(resolve(__dirname, 'SettingsPage.scss')).css;

/** The declarations of every rule whose selector list includes exactly `selector`, joined. */
const rule = (sheet: string, selector: string) =>
  [...sheet.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(',').some((s) => s.trim() === selector)).map((m) => m[2]).join(';');
/** The body of every `@container lineup (max-width: …)` block, joined. */
const narrow = [...css.matchAll(/@container lineup \(max-width: 600px\)\s*\{((?:[^{}]*\{[^}]*\})*)\s*\}/g)].map((m) => m[1]).join('\n');

describe("the line-up's service dropdown", () => {
  it('is the compact dropdown the rest of the page uses, its icon at the navigation\'s size', () => {
    const select = rule(css, '.settings-page .lineup-stage .provider-select');
    expect(select).toMatch(/min-height:\s*30px/);
    expect(select).toMatch(/padding:\s*5px 10px/);
    expect(select).toMatch(/border-radius:\s*6px/);
    // (The icon's selector holds a comma inside `:is()`, so it is found whole, not through `rule`.)
    expect(css).toMatch(/\.provider-select selectedcontent \.provider-select__icon :is\(svg, img\)\s*\{\s*width:\s*16px;\s*height:\s*16px/);
    expect(rule(css, '.settings-page .lineup-stage .provider-select selectedcontent .provider-select__name')).toMatch(/font-size:\s*13px/);
  });

  it("sits on its stage's row, in the control column", () => {
    expect(rule(css, '.lineup-stage__row')).toMatch(/display:\s*flex/);
    expect(rule(css, '.lineup-stage__row > .provider-select')).toMatch(/width:\s*320px/);
  });
});

describe("a provider's options", () => {
  it('are rows: the name\'s column, then the control column', () => {
    for (const row of ['.lineup-stage__options-body .settings-section', '.lineup-stage__options-body .setting-item:has(> .setting-label)']) {
      expect(rule(css, row), row).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) 320px/);
    }
  });
});

describe('a narrow line-up', () => {
  it('answers to its own width', () => {
    expect(rule(css, '.lineup-category')).toMatch(/container:\s*lineup\s*\/\s*inline-size/);
  });

  it("stacks a stage's row and its options; a switch stays beside its name", () => {
    expect(narrow).toMatch(/\.lineup-stage__row\s*\{[^}]*flex-direction:\s*column/);
    expect(narrow).toMatch(/\.lineup-stage__options-body \.settings-section[^{]*\{[^}]*display:\s*block/);
    expect(narrow).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) auto/);
  });
});
