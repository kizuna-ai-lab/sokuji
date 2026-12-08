// The settings page on a wide window (owner, 2026-12-07): every category's content is one 900px column centred right of
// the navigation, so a full-screen window no longer leaves its right half empty; every category uses that same width
// (owner, 2026-12-08), with settings that are each a name and a control in boxes. Only the wide settings page: the
// narrow form (the extension, windows under 768px) and the history list, which shares the page's classes, keep their
// own rules.
import { describe, expect, it } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';

const page = compile(resolve(__dirname, 'SettingsPage.scss')).css;

/** The declarations of every plain rule whose selector list includes exactly `selector`. */
function rule(sheet: string, selector: string): string {
  const flat = sheet.replace(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, '');
  return [...flat.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(',').some((s) => s.trim() === selector)).map((m) => m[2]).join(';');
}

const WIDE = '.settings-page--wide:not(.history-list)';

describe('the settings page on a wide window', () => {
  it('the content column is 900px wide and centred', () => {
    for (const selector of [`${WIDE} .settings-page__content header`, `${WIDE} .settings-page__body`]) {
      expect(rule(page, selector)).toMatch(/max-width:\s*956px/);
      expect(rule(page, selector)).toMatch(/margin-inline:\s*auto/);
    }
  });

  it('the scroll area keeps room for its scrollbar, so the column does not shift', () => {
    expect(rule(page, `${WIDE} .settings-page__content`)).toMatch(/scrollbar-gutter:\s*stable/);
  });

  it('every category is as wide as the column: none has a width cap of its own', () => {
    // History's root is `general-category history-category`, so it is covered by the first.
    for (const selector of ['.general-category', '.display-category', '.audio-category']) {
      expect(rule(page, `${WIDE} ${selector}`)).not.toMatch(/max-width/);
    }
    expect(page).not.toMatch(/max-width:\s*760px/);
  });

  it('groups of settings sit in a box like the speech card', () => {
    for (const selector of ['.general-list', '.display-category__rows']) {
      const box = rule(page, `${WIDE} ${selector}`);
      expect(box).toMatch(/padding:\s*0 12px/);
      expect(box).toMatch(/border:\s*1px solid var\(--sk-line-subtle\)/);
      expect(box).toMatch(/border-radius:\s*8px/);
      expect(box).toMatch(/background:\s*var\(--sk-bg-surface\)/);
    }
  });

  it('the box edge closes the list', () => {
    expect(rule(page, `${WIDE} .general-list > :last-child`)).toMatch(/border-bottom:\s*none/);
    expect(rule(page, `${WIDE} .display-category__rows > :first-child`)).toMatch(/border-top:\s*none/);
  });

  it("a jump to a row inside a box marks the row without spilling over the box's edge", () => {
    expect(rule(page, `${WIDE} .general-list > .general-row.highlight::after`)).toMatch(/inset:\s*2px -6px/);
  });
});

describe('the narrow form and the history list keep their rules', () => {
  it('the shared content and body stay 720px, not centred, with no scrollbar gutter', () => {
    for (const selector of ['.settings-page__content header', '.settings-page__body']) {
      expect(rule(page, selector)).toMatch(/max-width:\s*776px/);
      expect(rule(page, selector)).not.toMatch(/margin-inline/);
    }
    expect(rule(page, '.settings-page__content')).not.toMatch(/scrollbar-gutter/);
  });

  it('lists are plain rows, not boxes, and the categories have no width cap of their own', () => {
    expect(rule(page, '.general-list')).toMatch(/border-top:\s*1px solid var\(--sk-line-subtle\)/);
    for (const selector of ['.general-list', '.display-category__rows']) {
      expect(rule(page, selector)).not.toMatch(/background|border-radius/);
    }
    for (const selector of ['.general-category', '.display-category', '.audio-category']) {
      expect(rule(page, selector)).not.toMatch(/max-width/);
    }
  });

  it('every wide-form rule is scoped to the wide settings page', () => {
    for (const decl of ['scrollbar-gutter', 'max-width:\\s*956px', 'background:\\s*var\\(--sk-bg-surface\\)']) {
      const selectors = [...page.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => new RegExp(decl).test(m[2])).map((m) => m[1].trim());
      for (const s of selectors.filter((x) => /settings-page__(content|body)|general-|display-category|audio-category/.test(x))) {
        expect(s.split(',').every((part) => part.trim().startsWith(WIDE)), s).toBe(true);
      }
    }
  });
});
