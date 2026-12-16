import { describe, it, expect } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';

// The advanced footer chooses its layout by the main panel's width alone (container queries on
// `.main-panel-wrapper`), never by its content: with a preset button the metadata moves to a row of its own below
// 820px, without one below 600px; the meters narrow below 480px and 400px. Asserted on the compiled CSS.
const css = compile(resolve(__dirname, 'MainPanel.scss')).css;
const presetCss = compile(resolve(__dirname, '../SessionPresets/SessionPresets.scss')).css;

/** The text of every `@container (<condition>) { ... }` block, joined. */
function containerBlock(condition: string): string {
  const head = `@container (${condition})`;
  let out = '';
  let from = 0;
  for (;;) {
    const at = css.indexOf(head, from);
    if (at < 0) break;
    const open = css.indexOf('{', at);
    let depth = 1;
    let i = open + 1;
    while (depth > 0 && i < css.length) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') depth--;
      i++;
    }
    out += css.slice(open + 1, i - 1);
    from = i;
  }
  return out;
}
const rule = (text: string, selector: string) => text.match(new RegExp(`(?:^|[}\\s,])${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

describe('the advanced footer in two rows', () => {
  it('puts the metadata on its own right-aligned row below 820px when the advanced footer has a preset', () => {
    const block = containerBlock('max-width: 819px');
    expect(rule(block, '\\.control-footer\\.advanced\\.control-footer--preset')).toMatch(/flex-wrap:\s*wrap/);
    const metadata = rule(block, '\\.control-footer\\.advanced\\.control-footer--preset \\.footer-metadata');
    expect(metadata).toMatch(/order:\s*99/);
    expect(metadata).toMatch(/flex:\s*1 0 100%/);
    expect(metadata).toMatch(/justify-content:\s*flex-end/);
    expect(metadata).toMatch(/min-width:\s*0/);
  });

  it('does the same below 600px without a preset', () => {
    const block = containerBlock('max-width: 599px');
    expect(rule(block, '\\.control-footer\\.advanced')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule(block, '\\.control-footer\\.advanced \\.footer-metadata')).toMatch(/order:\s*99/);
  });

  it('lets the language pair and the preset button shrink with an ellipsis in row two', () => {
    const block = containerBlock('max-width: 819px');
    const pair = rule(block, '\\.control-footer\\.advanced\\.control-footer--preset \\.footer-metadata \\.language-pair');
    expect(pair).toMatch(/min-width:\s*0/);
    expect(pair).toMatch(/text-overflow:\s*ellipsis/);
    expect(pair).toMatch(/overflow:\s*hidden/);
  });

  it('narrows the meters to 64px below 480px and 44px below 400px', () => {
    const wide = containerBlock('max-width: 479px');
    expect(rule(wide, '\\.control-footer\\.advanced \\.waveform-input-group')).toMatch(/width:\s*64px/);
    expect(rule(wide, '\\.control-footer\\.advanced > \\.waveform-strip--full')).toMatch(/width:\s*64px/);
    expect(rule(wide, '\\.control-footer\\.advanced \\.waveform-input-group \\.waveform-strip--full')).toMatch(/width:\s*100%/);
    const narrow = containerBlock('max-width: 399px');
    expect(rule(narrow, '\\.control-footer\\.advanced \\.waveform-input-group')).toMatch(/width:\s*44px/);
    expect(rule(narrow, '\\.control-footer\\.advanced > \\.waveform-strip--full')).toMatch(/width:\s*44px/);
  });

  it('never lets Start shrink in two rows', () => {
    expect(rule(css, '\\.control-footer\\.advanced \\.action-cluster')).toMatch(/flex-shrink:\s*0/);
    for (const c of ['max-width: 819px', 'max-width: 599px']) {
      expect(containerBlock(c)).not.toMatch(/\.action-cluster\s*\{[^}]*flex-shrink:\s*1/);
    }
  });
});

describe('the footer preset button', () => {
  it('frames the preset button like the debug button, capped at 180px', () => {
    const button = rule(presetCss, '\\.preset-footer-button');
    expect(button).toMatch(/height:\s*28px/);
    expect(button).toMatch(/border-radius:\s*6px/);
    expect(button).toMatch(/border:\s*1px solid/);
    expect(button).toMatch(/background:\s*transparent/);
    expect(button).toMatch(/max-width:\s*180px/);
    expect(button).toMatch(/min-width:\s*0/);
    expect(button).not.toMatch(/box-shadow/);
  });

  it('dims when locked and never cuts the chevron', () => {
    expect(rule(presetCss, '\\.preset-footer-button:disabled')).toMatch(/opacity:\s*0?\.5\b/);
    expect(rule(presetCss, '\\.preset-footer-button svg')).toMatch(/flex-shrink:\s*0/);
    expect(rule(presetCss, '\\.preset-footer-button__name')).toMatch(/text-overflow:\s*ellipsis/);
  });
});
