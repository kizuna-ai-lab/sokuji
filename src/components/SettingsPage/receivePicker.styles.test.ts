// The sentence's rules are scoped to `.session-sentence`, the box it sits in above the tabs (owner, 2026-12-08); under
// `.lineup-category` they no longer reached it.
// The sentence's hear-or-read words open the app's own list, as every other select does, not the system's (owner,
// 2026-11-19, #124): where the browser draws customizable selects, the word takes them, keeps its own small chevron
// (the picker's icon is left out), and its list and options take the shared picker look.
import { describe, expect, it } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';

const page = compile(resolve(__dirname, 'SettingsPage.scss')).css;
const settings = compile(resolve(__dirname, '../Settings/Settings.scss')).css;

/** The body of the `@supports (appearance: base-select)` blocks, joined. */
const supported = (sheet: string) =>
  [...sheet.matchAll(/@supports \(appearance: base-select\)\s*\{((?:[^{}]*\{[^}]*\})*)\s*\}/g)].map((m) => m[1]).join('\n');
/** The declarations of every rule in `scope` whose selector list includes exactly `selector`. */
const rule = (scope: string, selector: string) =>
  [...scope.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(',').some((s) => s.trim() === selector)).map((m) => m[2]).join(';');

/**
 * Every selector of `sheet` that has `.lineup-category` and then `.<name>` further along the same compound selector,
 * however they are joined (a space, `>`, `+`, `~`, or none), so a rule left under the line-up is found whichever way
 * it was written.
 */
const underLineUp = (sheet: string, name: string) =>
  [...sheet.matchAll(new RegExp(`\\.lineup-category(?![\\w-])[^{},]*\\.${name}`, 'g'))].map((m) => m[0]);

describe('the check for rules left under the line-up', () => {
  it('finds a descendant, a child, a sibling and a bare join alike', () => {
    for (const joined of ['.lineup-category .language-x', '.lineup-category > .language-x', '.lineup-category>.language-x', '.lineup-category + .language-x', '.lineup-category.is-on .a .language-x']) {
      expect(underLineUp(`${joined} { gap: 1px; }`, 'language-'), joined).toHaveLength(1);
    }
    expect(underLineUp('.lineup-category .lineup-stage { gap: 1px; }\n.session-sentence .language-x { gap: 1px; }', 'language-')).toEqual([]);
  });
});

describe('the hear-or-read word\'s list', () => {
  it('is the customizable select, on the word itself, which keeps its own chevron', () => {
    const own = supported(page);
    expect(rule(own, '.session-sentence .language-receive')).toMatch(/appearance:\s*base-select/);
    expect(rule(own, '.session-sentence .language-receive::picker(select)')).toMatch(/appearance:\s*base-select/);
    expect(rule(own, '.session-sentence .language-receive::picker-icon')).toMatch(/display:\s*none/);
  });

  it('takes the shared picker and option look, as the language and provider selects do', () => {
    const shared = supported(settings);
    expect(rule(shared, '.language-receive::picker(select)')).toMatch(/border-radius:/);
    expect(rule(shared, '.language-receive::picker(select)')).toMatch(/box-shadow:/);
    expect(rule(shared, '.language-receive option')).toMatch(/padding:\s*8px 10px/);
    expect(rule(shared, '.language-receive option:disabled')).toMatch(/cursor:\s*not-allowed/);
  });
});

describe('the hear-or-read word\'s sentence', () => {
  // Owner, 2026-11-19: only the verb is the choice; the subject is text beside it, its space kept ("they hear").
  it('keeps the spaces either side of the choice', () => {
    expect(rule(page, '.session-sentence .language-receive-label')).toMatch(/white-space:\s*pre/);
  });
});

describe('the hear-or-read word as a label', () => {
  // Owner, 2026-11-19: the subject lost the label look once the verb alone became the choice; the whole word is one
  // label, in its neighbours' size and colour (the tertiary text), only the verb marked as the choice. The size is a
  // setting's name's, 13px (owner, 2026-12-09: one type scale on the settings pages; was 12px).
  it('is set in the labels\' size and colour, the verb taking them from it', () => {
    const label = rule(page, '.session-sentence .language-receive-label');
    expect(label).toMatch(/font-size:\s*13px/);
    expect(label).toMatch(/color:\s*var\(--sk-text-tertiary\)/);
    expect(rule(page, '.session-sentence .language-pair-row .language-select-group label')).toMatch(/font-size:\s*13px;\s*color:\s*var\(--sk-text-tertiary\)/);
    const verb = rule(page, '.session-sentence .language-receive');
    expect(verb).toMatch(/color:\s*inherit/);
    expect(verb).toMatch(/font:\s*inherit/);
    expect(verb).not.toMatch(/font-size:/);
  });
});

// The reason's rules were written under `.lineup-category`, which the sentence left when it moved above the
// tabs (owner, 2026-12-08), so its button ("Change the other side's audio", or "Audio settings") ran into the text
// wherever the line wrapped. They apply wherever the sentence is: the text and the button with a gap between them.
describe('the reason under a greyed hear-or-read word', () => {
  it('sets its text and its button apart, on one line or wrapped, wherever the sentence is', () => {
    const reason = rule(page, '.language-receive-reason');
    expect(reason).toMatch(/display:\s*flex/);
    expect(reason).toMatch(/flex-wrap:\s*wrap/);
    expect(reason).toMatch(/gap:\s*4px 8px/);
    expect(rule(page, '.language-receive-reason__link')).toMatch(/border:\s*none/);
  });
});

// The pair row, mirror line and swap button were written under `.lineup-category`
// too, so at a narrow window the swap buttons became full-width bordered boxes (owner, 2026-12-08).
describe('the sentence\'s pair row, mirror line and swap buttons', () => {
  it('are scoped to the sentence\'s own box, and nothing of the sentence is left under the line-up', () => {
    expect(rule(page, '.session-sentence .config-section')).toMatch(/border:\s*none/);
    expect(rule(page, '.session-sentence .language-pair-row')).toMatch(/gap:\s*8px/);
    expect(rule(page, '.session-sentence .language-pair-row .language-select')).toMatch(/min-height:\s*30px/);
    expect(rule(page, '.session-sentence .language-pair-row .language-swap-btn')).toMatch(/border:\s*none/);
    expect(rule(page, '.session-sentence .language-pair-row + .language-pair-row')).toMatch(/margin-top:\s*8px/);
    expect(rule(page, '.session-sentence .language-mirror-line')).toMatch(/flex-wrap:\s*wrap/);
    expect(underLineUp(page, 'language-')).toEqual([]);
  });

  // The line-up tab still draws its own `.config-section` blocks (Speech Mode, the line-up cards); they keep today's
  // look, so the reset has to apply under the line-up as well as under the sentence (owner, 2026-12-08).
  it('keeps the line-up tab\'s own config sections free of the base border and spacing', () => {
    const reset = rule(page, '.lineup-category .config-section');
    expect(reset).toMatch(/border:\s*none/);
    expect(reset).toMatch(/margin:\s*0(?:[;\s]|$)/);
    expect(reset).toMatch(/padding:\s*0(?:[;\s]|$)/);
  });
});
