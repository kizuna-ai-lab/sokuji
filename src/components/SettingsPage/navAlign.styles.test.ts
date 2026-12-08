// The settings and History navs line up with Back and the search box (owner, 2026-11-19): their items, one level with
// no headings (owner, 2026-12-09), and History's footer start where the Back arrow and the search glass do (the nav's
// 12px padding plus 12px, measured in the built app). An item's highlight keeps the search box's left edge.
import { describe, expect, it } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';

const page = compile(resolve(__dirname, 'SettingsPage.scss')).css;
const history = compile(resolve(__dirname, '../History/History.scss')).css;

/** The declarations of every plain rule whose selector list includes exactly `selector`. */
function rule(sheet: string, selector: string): string {
  const flat = sheet.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, '');
  return [...flat.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(',').some((s) => s.trim() === selector)).map((m) => m[2]).join(';');
}

describe('the settings and History navs line up', () => {
  it('the nav keeps its 12px padding, the edge the search box and an item\'s highlight start at', () => {
    expect(rule(page, '.settings-page__nav')).toMatch(/padding:\s*12px/);
  });

  it('the items (the settings categories and History\'s) start on the Back arrow\'s line, their highlight at the search box\'s edge', () => {
    expect(rule(page, '.settings-page__item')).toMatch(/padding:\s*6px 12px;/);
  });

  it('a lock note starts under the category\'s title, past its 16px icon and 8px gap', () => {
    expect(rule(page, '.settings-page__item-name + small')).toMatch(/padding-inline-start:\s*24px/);
  });

  it('no group heading is styled: the list has one level', () => {
    expect(page).not.toMatch(/\.settings-page__group h3/);
  });

  it('History\'s items keep the settings items\' padding (no override of their own)', () => {
    expect(rule(history, '.settings-page__item.history-nav__item')).toBe('');
  });

  it('History\'s footer (its records and space) starts on the same line', () => {
    expect(rule(history, '.history-nav__space')).toMatch(/padding:\s*8px 12px/);
  });
});
