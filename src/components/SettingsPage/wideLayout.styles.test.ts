// The settings page on a wide window (owner, 2026-12-07, after Magpie): every category's content is one 1200px column
// centred right of the navigation, so a full-screen window no longer leaves its right half empty; the scroll area keeps
// room for its scrollbar, so the column does not shift when a category starts to scroll.
import { describe, expect, it } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';

const page = compile(resolve(__dirname, 'SettingsPage.scss')).css;

/** The declarations of every plain rule whose selector list includes exactly `selector`. */
function rule(sheet: string, selector: string): string {
  const flat = sheet.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, '');
  return [...flat.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(',').some((s) => s.trim() === selector)).map((m) => m[2]).join(';');
}

describe('the settings page on a wide window', () => {
  it('the content column is 1200px wide and centred', () => {
    for (const selector of ['.settings-page__content header', '.settings-page__body']) {
      expect(rule(page, selector)).toMatch(/max-width:\s*1256px/);
      expect(rule(page, selector)).toMatch(/margin-inline:\s*auto/);
    }
  });

  it('the scroll area keeps room for its scrollbar, so the column does not shift', () => {
    expect(rule(page, '.settings-page__content')).toMatch(/scrollbar-gutter:\s*stable/);
  });

  it('settings of a name and a control stay within 760px', () => {
    // History's root is `general-category history-category`, so it is covered by the first.
    for (const selector of ['.general-category', '.display-category', '.audio-category']) {
      expect(rule(page, selector)).toMatch(/max-width:\s*760px/);
    }
  });

  it('groups of settings sit in a box like the speech card', () => {
    for (const selector of ['.general-list', '.display-category__rows']) {
      const box = rule(page, selector);
      expect(box).toMatch(/padding:\s*0 12px/);
      expect(box).toMatch(/border:\s*1px solid var\(--sk-line-subtle\)/);
      expect(box).toMatch(/border-radius:\s*8px/);
      expect(box).toMatch(/background:\s*var\(--sk-bg-surface\)/);
    }
  });

  it('the box edge closes the list', () => {
    expect(rule(page, '.general-list > :last-child')).toMatch(/border-bottom:\s*none/);
    expect(rule(page, '.display-category__rows > :first-child')).toMatch(/border-top:\s*none/);
  });

  it("a jump to a row inside a box marks the row without spilling over the box's edge", () => {
    expect(rule(page, '.settings-page .general-list > .general-row.highlight::after')).toMatch(/inset:\s*2px -6px/);
  });
});
