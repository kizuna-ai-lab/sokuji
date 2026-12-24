import { floodScript, framedScript, longScript, reflessStreamScript } from './generate';
import { exchange, type FakeScript, type ScriptStep } from './script';
import { msForText } from './synth';

export type FakeScriptName = 'exchange' | 'cjk' | 'rewrite' | 'long' | 'notices' | 'refless-stream' | 'framed' | 'rangeless' | 'reconnect' | 'late-ranges' | 'proximity' | 'flood' | 'sentences';

/** In the order the fake's settings list them. */
export const FAKE_SCRIPT_NAMES: readonly FakeScriptName[] = ['exchange', 'cjk', 'rewrite', 'long', 'notices', 'refless-stream', 'framed', 'rangeless', 'reconnect', 'late-ranges', 'proximity', 'flood', 'sentences'];

/** The `sentences` script's one source, said in one go, and its translations, one per sentence. */
export const SENTENCES_SOURCE = ['Are you planning to live in this room?', 'Tidy it up quickly.', 'When I heard the club would be disbanded, my chest tightened.'] as const;
export const SENTENCES_TRANSLATIONS = ['この部屋で暮らすつもりなの？', '早く片付けなさい。', '部活が廃部になると聞いた時、胸が締め付けられた。'] as const;

/** The scripts the fake can play (spec: "Testing" — script playback and the shape knobs). */
export function fakeScript(name: FakeScriptName): FakeScript {
  switch (name) {
    case 'exchange':
      // Two English → Japanese exchanges with stated origins and ranged audio.
      return {
        blocks: [
          exchange({ startAt: 500, ref: 1, source: ['Hello', 'Hello, how are', 'Hello, how are you?'], translation: 'こんにちは、お元気ですか？', origin: 'x1', audioChunks: 3 }),
          exchange({ startAt: 5000, ref: 3, source: ['I am fine.', 'I am fine. Thank you.'], translation: '元気です。ありがとう。', origin: 'x2', audioChunks: 2 }),
        ],
      };
    case 'cjk':
      // Several sentences with no spaces between them, so rows must tile the text.
      return {
        blocks: [
          exchange({ startAt: 500, ref: 1, source: ['今日は', '今日は天気がいいですね。公園に行きましょう。'], translation: '今天天气很好。我们去公园吧。', origin: 'c1', audioChunks: 2 }),
        ],
      };
    case 'rewrite':
      // The second partial changes letters rather than growing; the translation
      // has no terminal punctuation, so punctuation fill-in runs.
      return {
        blocks: [
          exchange({ startAt: 500, ref: 1, source: ['I scream', 'Ice cream'], translation: 'アイスクリーム', origin: 'r1', audioChunks: 1 }),
        ],
      };
    case 'long':
      // Enough segments to load the projection.
      return longScript(500, 3000);
    case 'notices':
      // A degradation between two exchanges: the list draws a notice among the rows.
      return {
        blocks: [
          exchange({ startAt: 500, ref: 1, source: ['Testing', 'Testing notices.'], translation: 'お知らせのテストです。', origin: 'n1', audioChunks: 1 }),
          { startAt: 3500, steps: [{ at: 0, degraded: { code: 'tts_degraded', message: 'The fake degraded its speech (script).' } }] },
          exchange({ startAt: 4500, ref: 3, source: ['Still here.'], translation: 'まだいます。', origin: 'n2', audioChunks: 1 }),
        ],
      };
    case 'refless-stream':
      return reflessStreamScript();
    case 'framed':
      return framedScript();
    case 'rangeless':
      // Gemini's shape: a turn's audio attributed to its segment, but no range: replay, no karaoke.
      return {
        blocks: [
          exchange({ startAt: 500, ref: 1, source: ['Hello', 'Hello, how are you?'], translation: 'こんにちは、お元気ですか？', origin: 'g1', audioChunks: 3, ranged: false }),
          exchange({ startAt: 5000, ref: 3, source: ['I am fine.'], translation: '元気です。', origin: 'g2', audioChunks: 2, ranged: false }),
        ],
      };
    case 'reconnect':
      // a transport that drops and comes back mid-run: the leg shows reconnecting, then goes on; refs are never reused across a reconnect.
      return {
        blocks: [
          exchange({ startAt: 500, ref: 1, source: ['Hello', 'Hello there.'], translation: 'こんにちは。', origin: 'c1', audioChunks: 2 }),
          { startAt: 3000, steps: [{ at: 0, reconnecting: true }, { at: 1500, reconnected: true }] },
          exchange({ startAt: 5000, ref: 3, source: ['Still here?'], translation: 'まだいますか？', origin: 'c2', audioChunks: 1 }),
        ],
      };
    case 'late-ranges':
      // Soniox's shape (Stage 2 Soniox, ruling 2): the translation closes at the
      // endpoint, its speech streams as rangeless chunks, and the ranges are
      // filled in once the speech segment has ended — no karaoke before, a sweep after.
      return {
        blocks: [{
          startAt: 500,
          steps: [
            { at: 0, open: { ref: 1, side: 'source', origin: 'l1' } },
            { at: 0, text: { ref: 1, text: 'Hello, how are you?' } },
            { at: 200, close: { ref: 1, origin: 'l1' } },
            { at: 400, open: { ref: 2, side: 'translation', origin: 'l1' } },
            { at: 400, text: { ref: 2, text: 'こんにちは、お元気ですか？' } },
            { at: 400, close: { ref: 2, origin: 'l1' } },
            { at: 600, audio: { ref: 2, ms: msForText('こんにちは、') } },
            { at: 600, audio: { ref: 2, ms: msForText('お元気ですか？') } },
            { at: 800, ranges: { ref: 2, ranges: [{ index: 0, range: [0, 6] }, { index: 1, range: [6, 13] }] } },
          ],
        }],
      };
    case 'proximity':
      // Doubao AST 2.0's shape (Stage 2 Volcengine AST2): no stated origin
      // and no timing, so the projection pairs by how soon each translation
      // opened after its source (F16's proximity window); each spoken
      // sentence is one rangeless clip after its translation closes —
      // replay, no karaoke. The second exchange's translation opens 1.5 s
      // after its source, still inside the 4 s window.
      return {
        blocks: [
          {
            startAt: 500,
            steps: [
              { at: 0, open: { ref: 1, side: 'source' } },
              { at: 0, text: { ref: 1, text: '你好' } },
              { at: 300, text: { ref: 1, text: '你好，今天怎么样？' } },
              { at: 600, close: { ref: 1 } },
              { at: 700, open: { ref: 2, side: 'translation' } },
              { at: 700, text: { ref: 2, text: 'Hello, how are you today?' } },
              { at: 900, close: { ref: 2 } },
              { at: 1_100, audio: { ref: 2, ms: msForText('Hello, how are you today?') } },
            ],
          },
          {
            startAt: 5_000,
            steps: [
              { at: 0, open: { ref: 3, side: 'source' } },
              { at: 0, text: { ref: 3, text: '我很好。谢谢。' } },
              { at: 800, close: { ref: 3 } },
              { at: 1_500, open: { ref: 4, side: 'translation' } },
              { at: 1_500, text: { ref: 4, text: 'I am fine. Thank you.' } },
              { at: 1_700, close: { ref: 4 } },
              { at: 1_900, audio: { ref: 4, ms: msForText('I am fine.') } },
              { at: 1_900, audio: { ref: 4, ms: msForText('Thank you.') } },
            ],
          },
        ],
      };
    case 'flood':
      // Speech that arrives at 1.3 times real time for two minutes (auto speed's check): see `FLOOD`.
      return floodScript();
    case 'sentences': {
      // Local Native's live text (pseudo-streaming): one source said in one go, each of its sentences translated as
      // soon as it settles, so the source carries a translation per sentence; then an exchange of one sentence.
      const steps: ScriptStep[] = [
        { at: 0, open: { ref: 1, side: 'source', origin: 'p1' } },
        { at: 0, text: { ref: 1, text: SENTENCES_SOURCE[0] } },
      ];
      SENTENCES_TRANSLATIONS.forEach((text, i) => {
        const at = 600 * (i + 1);
        const ref = i + 2;
        if (i + 1 < SENTENCES_SOURCE.length) steps.push({ at, text: { ref: 1, text: SENTENCES_SOURCE.slice(0, i + 2).join(' ') } });
        else steps.push({ at, close: { ref: 1, origin: 'p1' } });
        steps.push(
          { at, open: { ref, side: 'translation', origin: 'p1' } },
          { at, text: { ref, text } },
          { at: at + 200, close: { ref, origin: 'p1' } },
          { at: at + 200, audio: { ref, range: [0, text.length], ms: msForText(text) } },
        );
      });
      return {
        blocks: [
          { startAt: 500, steps },
          exchange({ startAt: 8000, ref: 10, source: ['Thank you.'], translation: 'ありがとう。', origin: 'p2', audioChunks: 1 }),
        ],
      };
    }
  }
}
