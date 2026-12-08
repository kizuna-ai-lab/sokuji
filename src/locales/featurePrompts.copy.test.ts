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
  'prompts.card.title': ['Try these features', '试试这些功能'],
  'prompts.card.subtitle': ['Reopen any time in Settings → General · Sokuji {{version}}', '随时可在 设置 → 通用 中重新打开 · Sokuji {{version}}'],
  'prompts.card.liveNotes': [
    "Live notes. While you meet, the right side notes the key points, decisions and to-dos.",
    '实时纪要。开会时右边会边听边整理要点、决定和待办。',
  ],
  'prompts.card.setUpLiveNotes': ['Set up live notes', '设置实时纪要'],
  'prompts.card.import': [
    'Import a recording. Turn a recording or video you already have into text, then write notes.',
    '导入录音。把你已有的录音或视频转成文字，再写纪要。',
  ],
  'prompts.card.seeAll': ['See all updates', '查看全部更新'],
  'prompts.reopen.name': ['Feature introductions', '功能介绍'],
  'prompts.reopen.line': ['See the “Try these features” card again.', '再看一次“试试这些功能”卡片。'],
  'prompts.reopen.show': ['Show', '查看'],
  'prompts.platforms.ios': ['iPhone', 'iPhone'],
  'prompts.platforms.android': ['Android', 'Android'],
  'prompts.card.beta': [
    'Sokuji on your phone (beta). Open on {{platforms}}. Kizuna AI hosted service only.',
    '手机上的 Sokuji（测试版）。已开放：{{platforms}}。仅限 Kizuna AI 托管服务。',
  ],
  'prompts.beta.howToJoin': [
    'How to join',
    '如何加入',
  ],
  'prompts.beta.title': [
    'Sokuji on your phone (beta)',
    '手机上的 Sokuji（测试版）',
  ],
  'prompts.beta.line': [
    'Scan with your phone to open the join page. Kizuna AI hosted service only; sign in with the same account.',
    '用手机扫码打开加入页面。仅限 Kizuna AI 托管服务；请使用同一个账号登录。',
  ],
  'prompts.beta.qr': [
    'QR code of the join page',
    '加入页面的二维码',
  ],
  'prompts.beta.iosSteps': [
    '1. Install TestFlight from the App Store. 2. Open the invite link and follow the prompts.',
    '1. 在 App Store 安装 TestFlight。2. 打开邀请链接，按提示操作。',
  ],
  'prompts.beta.androidSteps': [
    "1. Join the testers' Google group. 2. Open the testing link, follow the page to become a tester, then install from Google Play.",
    '1. 加入测试人员的 Google 群组。2. 打开测试链接，按页面提示成为测试者，然后从 Google Play 安装。',
  ],
  'prompts.beta.androidNeeds': [
    'Needs a Google account',
    '需要 Google 账号',
  ],
  'prompts.beta.copy': [
    'Copy link',
    '复制链接',
  ],
  'prompts.beta.copied': [
    'Copied',
    '已复制',
  ],
  'prompts.betaHint': [
    'Sokuji for {{platforms}} is open for testing (Kizuna AI hosted service only).',
    'Sokuji 的 {{platforms}} 版已开放测试（仅限 Kizuna AI 托管服务）。',
  ],
  'prompts.platforms.both': [
    'iPhone and Android',
    'iPhone 和 Android',
  ],
  // The reminder that the WASM/WebGPU engine is no longer updated, as the owner wrote it (2026-12-09): the engines'
  // names come from their own keys.
  'prompts.localEngine.title': ['{{old}} is no longer updated', '「{{old}}」不再更新'],
  'prompts.localEngine.body': [
    'Your line-up uses it. {{native}} is faster and can use more recognition models.',
    '你的会话组成在用它。「{{native}}」更快，能用的识别模型也更多。',
  ],
  'prompts.localEngine.showMe': ['Show me', '去看看'],
  'prompts.localEngine.notNow': ['Not now', '知道了'],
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
