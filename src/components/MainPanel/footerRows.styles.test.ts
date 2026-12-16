import { describe, it, expect } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';

// The advanced footer chooses its layout by the main panel's width alone (container queries on
// `.main-panel-wrapper`), never by its content: with a preset button the metadata moves to a row of its own below
// 1030px, without one below 770px; the hold and session buttons drop their words below 1010px; the meters narrow below
// 500px, 400px and 360px. The widths were measured in the app (e2e/specs/footer-layout.spec.ts sweeps them); here the
// compiled CSS is held to them.
const css = compile(resolve(__dirname, 'MainPanel.scss')).css;
const presetCss = compile(resolve(__dirname, '../SessionPresets/SessionPresets.scss')).css;
const settingsCss = compile(resolve(__dirname, '../SettingsPage/SettingsPage.scss')).css;

/** The text of every `@container <condition> { ... }` block, joined. */
function containerBlock(condition: string, from = css): string {
  const head = `@container ${condition}`;
  let out = '';
  let at = from.indexOf(head);
  while (at >= 0) {
    const open = from.indexOf('{', at);
    let depth = 1;
    let i = open + 1;
    while (depth > 0 && i < from.length) {
      if (from[i] === '{') depth++;
      else if (from[i] === '}') depth--;
      i++;
    }
    out += from.slice(open + 1, i - 1);
    at = from.indexOf(head, i);
  }
  return out;
}
const rule = (text: string, selector: string) => text.match(new RegExp(`(?:^|[}\\s,])${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
/** The container widths (`max-width: Npx`) that hold a rule for `selector`. */
const widthsOf = (selector: string) => [...css.matchAll(/@container \(max-width: (\d+)px\)/g)]
  .map((m) => Number(m[1]))
  .filter((w) => rule(containerBlock(`(max-width: ${w}px)`), selector) !== '');

describe('the advanced footer in one row', () => {
  it('lets the metadata give way: it shrinks, the pair ends in "…", the clock does not shrink', () => {
    const metadata = rule(css, '\\.control-footer\\.advanced \\.footer-metadata');
    expect(metadata).toMatch(/flex:\s*0 1 auto/);
    expect(metadata).toMatch(/min-width:\s*0/);
    const pair = rule(css, '\\.control-footer\\.advanced \\.footer-metadata \\.language-pair');
    expect(pair).toMatch(/min-width:\s*0/);
    expect(pair).toMatch(/overflow:\s*hidden/);
    expect(pair).toMatch(/text-overflow:\s*ellipsis/);
    expect(pair).toMatch(/white-space:\s*nowrap/);
    expect(css).toMatch(/\.control-footer\.advanced \.footer-metadata \.session-duration,\s*\.control-footer\.advanced \.footer-metadata \.session-remaining-time\s*\{\s*flex-shrink:\s*0/);
  });
});

describe('the advanced footer in two rows', () => {
  it('puts the metadata on its own right-aligned row below 1030px when the advanced footer has a preset', () => {
    expect(widthsOf('\\.control-footer\\.advanced\\.control-footer--preset')).toEqual([1029]);
    const block = containerBlock('(max-width: 1029px)');
    expect(rule(block, '\\.control-footer\\.advanced\\.control-footer--preset')).toMatch(/flex-wrap:\s*wrap/);
    const metadata = rule(block, '\\.control-footer\\.advanced\\.control-footer--preset \\.footer-metadata');
    expect(metadata).toMatch(/order:\s*99/);
    expect(metadata).toMatch(/flex:\s*1 0 100%/);
    expect(metadata).toMatch(/justify-content:\s*flex-end/);
    expect(metadata).toMatch(/min-width:\s*0/);
  });

  it('does the same below 770px without a preset', () => {
    const block = containerBlock('(max-width: 769px)');
    expect(rule(block, '\\.control-footer\\.advanced')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule(block, '\\.control-footer\\.advanced \\.footer-metadata')).toMatch(/order:\s*99/);
  });

  it('ends row two on row one\'s right edge: border-box, no padding on the right', () => {
    for (const [width, footer] of [[1029, '\\.control-footer\\.advanced\\.control-footer--preset'], [769, '\\.control-footer\\.advanced']] as const) {
      const metadata = rule(containerBlock(`(max-width: ${width}px)`), `${footer} \\.footer-metadata`);
      expect(metadata).toMatch(/box-sizing:\s*border-box/);
      expect(metadata).toMatch(/padding-right:\s*0/);
    }
  });

  // Hidden from view only: the words are each button's name for a screen reader, which `display: none` would take away.
  it('hides the hold, session and Debug buttons\' words from view below 1010px, keeping them as names; the basic footer\'s at 768px as before', () => {
    const words = containerBlock('(max-width: 1009px)');
    for (const hidden of [
      rule(words, '\\.control-footer\\.advanced \\.push-to-talk-button > span,\\s*\\.control-footer\\.advanced \\.session-button > span'),
      rule(words, '\\.control-footer\\.advanced \\.debug-button span'),
    ]) {
      expect(hidden).toMatch(/position:\s*absolute/);
      expect(hidden).toMatch(/width:\s*1px/);
      expect(hidden).toMatch(/clip:\s*rect\(0,\s*0,\s*0,\s*0\)/);
      expect(hidden).not.toMatch(/display:\s*none/);
    }
    const basic = containerBlock('(max-width: 768px)');
    expect(basic).toMatch(/\.control-footer \.push-to-talk-btn,\s*\.control-footer \.main-action-btn\s*\{/);
    expect(basic).not.toMatch(/\.session-button|\.push-to-talk-button/);
  });

  it('narrows the meters to 64px below 500px, 44px below 400px and 32px below 360px, closing the gaps there', () => {
    const wide = containerBlock('(max-width: 499px)');
    expect(rule(wide, '\\.control-footer\\.advanced \\.waveform-input-group')).toMatch(/width:\s*64px/);
    expect(rule(wide, '\\.control-footer\\.advanced > \\.waveform-strip--full')).toMatch(/width:\s*64px/);
    expect(rule(wide, '\\.control-footer\\.advanced \\.waveform-input-group \\.waveform-strip--full')).toMatch(/width:\s*100%/);
    const narrow = containerBlock('(max-width: 399px)');
    expect(rule(narrow, '\\.control-footer\\.advanced \\.waveform-input-group')).toMatch(/width:\s*44px/);
    expect(rule(narrow, '\\.control-footer\\.advanced > \\.waveform-strip--full')).toMatch(/width:\s*44px/);
    const narrowest = containerBlock('(max-width: 359px)');
    expect(rule(narrowest, '\\.control-footer\\.advanced')).toMatch(/gap:\s*4px/);
    expect(rule(narrowest, '\\.control-footer\\.advanced \\.footer-spacer')).toMatch(/min-width:\s*4px/);
    expect(rule(narrowest, '\\.control-footer\\.advanced \\.waveform-input-group')).toMatch(/width:\s*32px/);
    expect(rule(narrowest, '\\.control-footer\\.advanced > \\.waveform-strip--full')).toMatch(/width:\s*32px/);
  });

  it('never lets Start shrink in two rows', () => {
    expect(rule(css, '\\.control-footer\\.advanced \\.action-cluster')).toMatch(/flex-shrink:\s*0/);
    for (const c of ['(max-width: 1029px)', '(max-width: 769px)']) {
      expect(containerBlock(c)).not.toMatch(/\.action-cluster\s*\{[^}]*flex-shrink:\s*1/);
    }
  });
});

describe('the footer preset button', () => {
  it('frames the preset button like the debug button, 72px to 180px', () => {
    const button = rule(presetCss, '\\.preset-footer-button');
    expect(button).toMatch(/height:\s*28px/);
    expect(button).toMatch(/border-radius:\s*6px/);
    expect(button).toMatch(/border:\s*1px solid/);
    expect(button).toMatch(/background:\s*transparent/);
    expect(button).toMatch(/max-width:\s*180px/);
    expect(button).toMatch(/min-width:\s*72px/);
    expect(button).not.toMatch(/box-shadow/);
  });

  it('gives way before the language pair does', () => {
    const shrink = Number(rule(presetCss, '\\.preset-footer-button').match(/flex:\s*0 (\d+) auto/)?.[1]);
    expect(shrink).toBeGreaterThanOrEqual(100);
  });

  it('dims when locked and never cuts the chevron', () => {
    expect(rule(presetCss, '\\.preset-footer-button:disabled')).toMatch(/opacity:\s*0?\.5\b/);
    expect(rule(presetCss, '\\.preset-footer-button svg')).toMatch(/flex-shrink:\s*0/);
    expect(rule(presetCss, '\\.preset-footer-button__name')).toMatch(/text-overflow:\s*ellipsis/);
  });
});

describe('the settings title row\'s preset control', () => {
  it('is no taller than the title\'s line', () => {
    expect(rule(presetCss, '\\.session-presets__button')).toMatch(/height:\s*28px/);
    expect(rule(presetCss, '\\.session-presets__button')).toMatch(/margin-block:\s*-2px/);
  });

  it('gives way before the title, down to 72px, except the "+ Save as preset…" button', () => {
    expect(rule(presetCss, '\\.session-presets')).toMatch(/min-width:\s*72px/);
    expect(rule(presetCss, '\\.session-presets--empty')).toMatch(/flex-shrink:\s*0/);
    expect(rule(settingsCss, '\\.settings-page__title-row > h2')).toMatch(/flex-shrink:\s*0/);
    expect(rule(settingsCss, '\\.settings-page__title-row > h2')).toMatch(/max-width:\s*calc\(100% - 84px\)/);
    expect(settingsCss).toMatch(/\.settings-page__title-row:has\(> \.session-presets--empty\) > h2\s*\{[^}]*flex-shrink:\s*1/);
  });

  it('drops the "Preset" word and shortens the name in a title row of 400px or less', () => {
    expect(rule(settingsCss, '\\.settings-page__title-row')).toMatch(/container:\s*preset-title\s*\/\s*inline-size/);
    const block = containerBlock('preset-title (max-width: 400px)', presetCss);
    expect(rule(block, '\\.settings-page__title-row \\.session-presets__label')).toMatch(/display:\s*none/);
    expect(rule(block, '\\.settings-page__title-row \\.session-presets__name')).toMatch(/max-width:\s*96px/);
  });

  it('draws Delete in the delete question as the app\'s destructive button', () => {
    const danger = rule(presetCss, '\\.session-presets__panel-actions \\.session-presets__danger');
    expect(danger).toMatch(/color:\s*var\(--sk-error\)/);
    expect(danger).toMatch(/border-color:/);
  });
});
