// A choice on the line-up page no longer moves the other stages to make the line-up run, so the line that said
// "… moved to … too" is gone: from all 30 interface languages and from the page.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const LOCALES = join(__dirname);
const codes = readdirSync(LOCALES).filter((name) => statSync(join(LOCALES, name)).isDirectory()).sort();
const lineUpIn = (code: string): Record<string, unknown> => JSON.parse(readFileSync(join(LOCALES, code, 'translation.json'), 'utf8')).settingsPage.lineup;

describe('the note that another stage moved with a line-up choice', () => {
  it('is checked in every interface language', () => {
    expect(codes).toHaveLength(30);
  });
  it.each(codes)('%s: is gone', (code) => {
    expect(lineUpIn(code)).not.toHaveProperty('moved');
  });
  it('is gone from the page', () => {
    const page = readFileSync(join(LOCALES, '..', 'components', 'SettingsPage', 'LineUpCategory.tsx'), 'utf8');
    expect(page).not.toContain('settingsPage.lineup.moved');
    expect(page).not.toContain('lineup-stage__moved');
  });
});

// When the voice cannot stay beside a newly chosen text side, speech follows it and the speech card says so.
describe('the note that speech followed a line-up choice', () => {
  it.each(codes)('%s: names the service speech switched to, once, and no other', (code) => {
    const text = lineUpIn(code).voiceFollowed;
    expect(typeof text).toBe('string');
    expect((text as string).match(/\{\{[^}]+\}\}/g)?.sort()).toEqual(['{{provider}}']);
  });
  it.each(codes.filter((code) => code !== 'en'))('%s: is translated', (code) => {
    expect(lineUpIn(code).voiceFollowed).not.toBe(lineUpIn('en').voiceFollowed);
  });
});

// An option that cannot be combined with the other stages says why in a few words after its name, as an option
// with no key does; the whole sentence is the notice's.
describe('the short reasons on a line-up option that cannot be chosen', () => {
  const REASONS = ['voiceNotAlone', 'voiceNotTaken', 'twoManaged'] as const;
  const noticesIn = (code: string): Record<string, string> => JSON.parse(readFileSync(join(LOCALES, code, 'translation.json'), 'utf8')).notices;
  it.each(codes)('%s: each is a few words with no placeholder, much shorter than its notice', (code) => {
    const lineUp = lineUpIn(code);
    const notices = noticesIn(code);
    const notice = { voiceNotAlone: 'lineup_voice_not_alone', voiceNotTaken: 'lineup_voice_not_taken', twoManaged: 'lineup_two_managed' } as const;
    for (const key of REASONS) {
      const text = lineUp[key] as string;
      expect(typeof text, key).toBe('string');
      expect(text, key).not.toMatch(/\{\{|[.。।]$/);
      expect(text.length, key).toBeLessThan(notices[notice[key]].length * 0.6);
    }
    expect(lineUp.twoManaged, 'twoManaged').toContain('Kizuna AI');
  });
  it.each(codes.filter((code) => code !== 'en'))('%s: are translated', (code) => {
    for (const key of REASONS) expect(lineUpIn(code)[key], key).not.toBe(lineUpIn('en')[key]);
  });
});

// One category holds the session and its audio (owner, 2026-12-08): no interface language still names the two old ones.
describe('the old name of the line-up category', () => {
  const OLD = { en: 'Languages and line-up', zh_CN: '语言与会话组成' } as const;
  const textOf = (code: string): string => readFileSync(join(LOCALES, code, 'translation.json'), 'utf8');
  it.each(Object.entries(OLD))('%s: no string names the old category', (code, old) => {
    expect(textOf(code)).not.toContain(old);
  });
  it.each(codes)('%s: the category and the strings that name it say one name', (code) => {
    const json = JSON.parse(textOf(code));
    const name = json.settingsPage.categories.lineup as string;
    for (const path of ['setup.lineup.later', 'models.page.sessionHint', 'models.page.webgpuHintNamed', 'models.page.downloadedChoose', 'notices.text_model_unset', 'settingsPage.intro.accounts', 'history.notesFailure.no-service', 'history.notesFailure.no-model', 'history.notesModelLineUp']) {
      const value = path.split('.').reduce((o: any, k) => o[k], json) as string;
      expect(value, path).toContain(name);
    }
  });
  // A quote around the name holds the name and nothing more, so no word of the old name is left inside it ("Сеанс и
  // звук сеанса"). A quote that holds a path to the category opens before it ("「设置 → 会话与音频」").
  it.each(codes)('%s: a string that quotes the category quotes its name alone', (code) => {
    const json = JSON.parse(textOf(code));
    const name = json.settingsPage.categories.lineup as string;
    const strings = (o: unknown, at: string): [string, string][] => (typeof o === 'string' ? [[at, o]]
      : o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => strings(v, at ? `${at}.${k}` : k)) : []);
    for (const [path, text] of strings(json, '')) {
      for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
        const before = text.slice(0, at).trimEnd();
        const after = text.slice(at + name.length).trimStart();
        const opens = /["“”„«»‘’「」']$/.test(before);
        const closes = /^["“”„«»‘’「」']/.test(after);
        if (opens) expect(closes, `${path}: ${text}`).toBe(true);
        else if (closes) expect(before, `${path}: ${text}`).toMatch(/[→←]$/);
      }
    }
  });
  it.each(codes.filter((code) => code !== 'en'))('%s: the name is translated', (code) => {
    expect(JSON.parse(textOf(code)).settingsPage.categories.lineup).not.toBe('Session and audio');
  });
});
