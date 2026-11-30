// The Chinese interface addresses the user as 你, never 您: the desktop app, the extension and the mobile app
// (which reuses some of these strings) read as one voice. A new string translated with 您 fails here.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const FILES = [
  'src/locales/zh_CN/translation.json',
  'src/locales/zh_TW/translation.json',
  'extension/_locales/zh_CN/messages.json',
  'extension/_locales/zh_TW/messages.json',
];

describe('Chinese copy says 你, not 您', () => {
  it.each(FILES)('%s', (file) => {
    const lines = readFileSync(join(ROOT, file), 'utf8').split('\n');
    const formal = lines.map((line, i) => ({ line: i + 1, text: line.trim() })).filter((l) => l.text.includes('您'));
    expect(formal).toEqual([]);
  });
});
