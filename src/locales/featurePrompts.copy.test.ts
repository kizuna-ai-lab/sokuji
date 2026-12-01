// The prompts' words (spec 2026-12-01): English and Chinese exactly as the spec's Copy table has them, and every other
// interface language with words of its own. Each task that adds a prompt string adds its row here.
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
  'notices.saved_to_history': ['Saved to History: you can view the transcript and write notes.', '已保存到历史：可查看转写并写纪要。'],
  'notices.saved_to_history_audio': ['Saved to History: you can play it back, view the transcript and write notes.', '已保存到历史：可回放、查看转写并写纪要。'],
  'prompts.savedRow.open': ['Open this record', '打开这条记录'],
  'prompts.historyDot': ['History — open it to write notes or import a recording', '历史 — 打开即可写纪要或导入录音'],
  'prompts.historyTip': ['Open a record to write notes, or import a recording you already have.', '打开一条记录即可写纪要，也可以导入已有的录音。'],
  'prompts.recordHint': [
    'Misheard a word? Select it to fix it everywhere and add it to the word list; speakers can be merged from the side panel.',
    '听错了某个词？选中它即可全局修正，并加入词表；说话人可以在侧边栏合并。',
  ],
  'prompts.importNeeds': ['What import needs', '导入需要什么'],
  'prompts.liveNotesIdle.text': [
    'About to meet? Turn on live notes and the key points, decisions and to-dos are noted as you talk.',
    '马上要开会？打开实时纪要，你说话时就会自动记下要点、决定和待办事项。',
  ],
  'prompts.liveNotesIdle.turnOn': ['Turn on live notes', '打开实时纪要'],
};

/** A platform's own name: the same word in every language. */
const BRAND_ONLY = new Set(['prompts.platforms.ios', 'prompts.platforms.android']);

describe("the prompts' words", () => {
  it.each(Object.entries(COPY))('%s says what the spec says, in English and Chinese', (key, [english, chinese]) => {
    expect(at(en, key)).toBe(english);
    expect(at(zhCN, key)).toBe(chinese);
  });

  it('are checked in the 28 other interface languages', () => {
    expect(OTHER_28).toHaveLength(28);
  });

  it.each(OTHER_28)('%s has its own words for every prompt string', (lang, catalog) => {
    for (const key of Object.keys(COPY).filter((k) => !BRAND_ONLY.has(k))) {
      expect(typeof at(catalog, key), `${lang} ${key}`).toBe('string');
      expect(at(catalog, key), `${lang} ${key}`).not.toBe(at(en, key));
    }
  });
});
