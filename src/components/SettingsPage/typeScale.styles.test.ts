// One type scale on the settings pages (owner, 2026-12-09): every text takes one of five sizes — 18 a page's title;
// 14 a heading, or a provider's, account's or group's name; 13 a setting's name, a field's value, body text; 12 a
// description, hint or state, a button or link; 11 a chip or tag. The sound drawing's text is sized with the drawing,
// and the display preview follows the conversation's own size.
import { describe, expect, it } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';

const page = compile(resolve(__dirname, 'SettingsPage.scss')).css;
const settings = compile(resolve(__dirname, '../Settings/Settings.scss')).css;

const SCALE = ['18px', '14px', '13px', '12px', '11px'];

/** Every rule of `sheet` (inside an at-rule too) as its selector and declarations, its comments left out. */
const rules = (sheet: string) =>
  [...sheet.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
/** The declarations of every rule whose selector list includes exactly `selector`. */
const rule = (sheet: string, selector: string) =>
  rules(sheet).filter((r) => r.selector.split(',').some((s) => s.trim() === selector)).map((r) => r.body).join(';');

describe('the settings pages\' type scale', () => {
  it('every size the page sets is on the scale, the drawing and the preview\'s readings aside', () => {
    const drawing = (selector: string) => selector.split(',').every((s) => s.trim().startsWith('.sound-flow'));
    const off = rules(page)
      .filter((r) => !drawing(r.selector))
      .flatMap((r) => [
        // A size in any unit, or a `font` shorthand that sets one (`font: inherit` sets none of its own).
        ...[...r.body.matchAll(/font-size:\s*([^;]+)/g)].map((m) => m[1].trim()),
        ...[...r.body.matchAll(/(?:^|;)\s*font:\s*([^;]+)/g)].map((m) => m[1].trim()).filter((v) => v !== 'inherit'),
      ].map((value) => ({ selector: r.selector, value })))
      .filter(({ selector, value }) => !SCALE.includes(value) && value !== 'inherit'
        // A reading over the preview's text is half its size: the preview follows the conversation's size.
        && !(selector === '.display-preview rt' && value === '0.5em'))
      .map(({ selector, value }) => `${selector} → ${value}`);
    expect(off).toEqual([]);
  });

  it('controls take the page\'s type with no weight of their own, so a button\'s own size wins wherever it loads', () => {
    const controls = rules(page).filter((r) => r.selector === ':where(.settings-page) :where(button, input, select, textarea)');
    expect(controls.map((r) => r.body).join(';')).toMatch(/font:\s*inherit/);
    expect(page).not.toMatch(/\.settings-page :where\(button/);
  });

  it('the shared provider rules the pages draw are on it too: a tag 11px, a state 12px, a button 12px', () => {
    expect(rule(settings, '.powered-by')).toMatch(/font-size:\s*11px/);
    expect(rule(settings, '.provider-recommended')).toMatch(/font-size:\s*11px/);
    expect(rule(settings, '.provider-retiring')).toMatch(/font-size:\s*11px/);
    expect(rule(settings, '.engine-status-line')).toMatch(/font-size:\s*12px/);
    expect(rule(settings, '.api-key-input-group .validate-button')).toMatch(/font-size:\s*12px/);
  });

  it('an account\'s button is a button\'s 12px, and a select shows its value at 13px', () => {
    expect(rule(page, '.accounts-row__toggle')).toMatch(/font-size:\s*12px/);
    expect(rule(page, '.settings-page .select-dropdown:not(.provider-select)')).toMatch(/font-size:\s*13px/);
  });
});
