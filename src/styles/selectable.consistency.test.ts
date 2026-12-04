/**
 * Interface text is not selectable; content the user may copy is
 * (src/index.scss, src/styles/_selectable.scss). Pinned on the COMPILED
 * stylesheet, and on the components: a class renamed in a component would
 * otherwise drop its content out of the list without a sound.
 */
import { describe, it, expect } from 'vitest';
import { compile } from 'sass';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SRC = resolve(__dirname, '..');
const css = compile(resolve(SRC, 'index.scss')).css;

/** Every top-level rule as [selector list, body]. */
const rules = [...css.matchAll(/(?:^|\n)([^{}@]+?)\s*\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]] as const);
const bodyOf = (selector: string) => {
  const found = rules.find(([sel]) => sel.split(/,\s*/).includes(selector));
  if (!found) throw new Error(`no rule for ${selector}`);
  return found[1];
};

/** The selectors that opt content back in. */
const selectable = rules
  .filter(([, body]) => /user-select:\s*text/.test(body))
  .flatMap(([sel]) => sel.split(/,\s*/));

function components(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry !== 'node_modules') components(path, out);
    } else if (entry.endsWith('.tsx') && !entry.includes('.test.')) {
      out.push(path);
    }
  }
  return out;
}

describe('text selection', () => {
  it('the page is not selectable, and neither is a button label', () => {
    expect(bodyOf('body')).toMatch(/user-select:\s*none/);
    expect(bodyOf('button')).toMatch(/user-select:\s*none/);
  });

  it('what the user types is', () => {
    for (const field of ['input', 'textarea', '[contenteditable]:not([contenteditable=false])']) {
      expect(selectable).toContain(field);
    }
  });

  it('the conversation, a record\'s sentences and the logs are', () => {
    for (const content of ['.row-text', '.record-row__text', '.record-row__translation', '.log-entry']) {
      expect(selectable).toContain(content);
    }
  });

  it('a model download command is, for when the clipboard refuses Copy', () => {
    expect(selectable).toContain('.import-cmd__term pre');
  });

  it('so are captions in a caption bar, compact or expanded: only its toolbar drags', () => {
    expect(selectable).toContain('.subtitle-stream__line');
    expect(rules.some(([sel, body]) => sel.includes('.subtitle-stream') && sel.includes('.row-text') && /user-select:\s*none/.test(body))).toBe(false);
  });

  it('every class it lets select is one a component renders', () => {
    const tsx = components(SRC).map((p) => readFileSync(p, 'utf8')).join('\n');
    const classes = new Set(selectable.flatMap((sel) => [...sel.matchAll(/\.([\w-]+)/g)].map((m) => m[1])));
    expect(classes.size).toBeGreaterThan(30);
    const missing = [...classes].filter((c) => !new RegExp(String.raw`(?:^|[^\w-])${c}(?:[^\w-]|$)`).test(tsx));
    expect(missing).toEqual([]);
  });
});
