// The WASM/WebGPU engine is no longer updated where the native one is offered (owner, 2026-12-09): the words that say
// so and lead to the native engine, in English and Chinese as the owner wrote them, and in every other interface
// language with words of its own, naming the two engines only through their placeholders.
import { describe, it, expect } from 'vitest';
import en from './en/translation.json';
import zhCN from './zh_CN/translation.json';

type Tree = { [key: string]: unknown };
const at = (tree: unknown, key: string): unknown => key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Tree)[part] : undefined), tree);

const catalogs = import.meta.glob('./*/translation.json', { eager: true, import: 'default' }) as Record<string, Tree>;
const OTHER_28 = Object.entries(catalogs)
  .map(([path, catalog]) => [path.split('/')[1], catalog] as const)
  .filter(([lang]) => lang !== 'en' && lang !== 'zh_CN');

/** Key → [English, 简体中文]. */
const COPY: Record<string, [string, string]> = {
  'providers.local_inference.retiring': ['No longer updated', '不再更新'],
  'providers.local_inference.retiringHint': [
    'No longer updated. Switch to {{native}} in Session and audio.',
    '不再更新，建议在「会话与音频」里改用{{native}}。',
  ],
  'settingsPage.lineup.localEngine.notice': [
    '{{old}} is no longer updated. {{native}} is faster and can use more recognition models.',
    '「{{old}}」不再更新。「{{native}}」更快，能用的识别模型也更多。',
  ],
  'settingsPage.lineup.localEngine.switch': ['Switch to {{native}}', '改用{{native}}'],
};

/** The engines' names, as their own keys give them: never retyped in a sentence. */
const NAMES = /This device|本机|本機|このデバイス|WASM\/WebGPU|\bNative\b|原生|ネイティブ/;
/** The launch reminder's sentences, whose words the prompts' own test holds: they name the engines the same way. */
const NAMING = [...Object.keys(COPY), 'prompts.localEngine.title', 'prompts.localEngine.body'];

describe('the words about the engine no longer updated', () => {
  it.each(Object.entries(COPY))('%s says what the owner wrote, in English and Chinese', (key, [english, chinese]) => {
    expect(at(en, key)).toBe(english);
    expect(at(zhCN, key)).toBe(chinese);
  });

  it('are checked in the 28 other interface languages', () => {
    expect(OTHER_28).toHaveLength(28);
  });

  it.each(OTHER_28)('%s has its own words for each, naming no engine but through its placeholder', (lang, catalog) => {
    for (const key of NAMING) {
      const text = at(catalog, key);
      expect(typeof text, `${lang} ${key}`).toBe('string');
      expect(text, `${lang} ${key}`).not.toBe(at(en, key));
      expect(text, `${lang} ${key}`).not.toMatch(NAMES);
    }
  });

  it('the tag is a few words, not a sentence', () => {
    for (const catalog of Object.values(catalogs)) {
      const tag = at(catalog, 'providers.local_inference.retiring') as string;
      expect(tag).not.toMatch(/[.。।]$/);
      expect(tag.length).toBeLessThan(30);
    }
  });
});
