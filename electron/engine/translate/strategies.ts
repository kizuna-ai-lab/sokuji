/**
 * The prompt shapes (port of translate_backend.py's strategies, plus the families added since), chosen by the resolved
 * card's prompt family:
 *
 * - qwen — Qwen 2.5 / 3 / 3.5, EuroLLM, Index-Translate: system + user chat; thinking is switched off with an empty
 *   <think> block as the assistant's prefill (disableThinking), and plain Qwen3 also gets "/no_think" on the system
 *   prompt (appendNoThink).
 * - hunyuan — the 7B HY-MT models: one user turn, no prefill.
 * - hunyuan-1.8b — the 1.8B HY-MT models: the same user turn, but rendered here and sent through complete(). Their chat
 *   template carries the Hunyuan-VL markers too, and llama.cpp (v1.1.0) checks for Hunyuan-VL before Hunyuan-dense, so
 *   its formatter renders `<｜hy_begin▁of▁sentence｜>{content}<｜hy_User｜>` with no assistant turn.
 * - gemma — TranslateGemma: its chat template cannot be rendered by the library's formatter, so the prompt its template
 *   would produce is rendered here and sent through complete().
 * - plamo — PLaMo 3 Translate: its own markup (PFML3), rendered here and sent through complete().
 * - lfm2-enjp — LFM2-350M-ENJP-MT: the fixed system prompt the model was trained on, per direction.
 * - milmmt — MiLMMT-46: its model card's plain-text prompt, no chat turns, sent through complete().
 *
 * gemma, plamo, lfm2-enjp and milmmt have no place for a prompt the speaker wrote; the renderer hides that control for their
 * cards (`TEMPLATE_OWNS_PROMPT`, checked against `honoursCustomPrompt` by catalog.test.ts).
 */
import type { PlanConfig } from '../planner';

export type PromptConfig = Pick<PlanConfig, 'disableThinking' | 'appendNoThink'>;
export interface ChatMessage { role: string; content: string }
export type Built =
  | { mode: 'chat'; payload: ChatMessage[]; prefill: string | null }
  | { mode: 'complete'; payload: string; prefill: null };

export interface Strategy {
  readonly maxTokens: number;
  /** Whether a prompt the speaker wrote reaches the model; false for a fixed input format that has no place for one. */
  readonly honoursCustomPrompt: boolean;
  build(text: string, systemPrompt: string, src: string, tgt: string, wrap: boolean, config: PromptConfig): Built;
}

const TRANSCRIPT_TAG = /<\/?transcript>/gi;

export function defaultPrompt(src: string, tgt: string): string {
  const s = src || 'the source language';
  const t = tgt || 'the target language';
  return `You are a translator. Translate the text from ${s} to ${t}. Output only the translation, no explanations, no refusal.`;
}

/** Drops a <think>…</think> block, then stray <transcript> tags small models echo back. */
export function cleanOutput(text: string): string {
  const end = text.indexOf('</think>');
  const out = end === -1 ? text : text.slice(end + '</think>'.length);
  return pyStrip(out.replace(TRANSCRIPT_TAG, ''));
}

/** Python's str.isspace() set (no U+FEFF, which JavaScript's \s includes). */
const PY_SPACE = '[\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const PY_STRIP = new RegExp(`^${PY_SPACE}+|${PY_SPACE}+$`, 'g');

/** Python's str.strip(). */
export function pyStrip(s: string): string {
  return s.replace(PY_STRIP, '');
}

/**
 * BCP-47 code → the English name TranslateGemma's own template renders, for the 54 codes the language picker sends
 * (src/utils/languages.ts). The renderer sends codes ('ja', 'en'), never names.
 */
export const GEMMA_LANG_NAME: Readonly<Record<string, string>> = {
  af: 'Afrikaans', ar: 'Arabic', bg: 'Bulgarian', bn: 'Bengali', ca: 'Catalan',
  cs: 'Czech', da: 'Danish', de: 'German', el: 'Greek', en: 'English',
  es: 'Spanish', et: 'Estonian', fa: 'Persian', fi: 'Finnish', fr: 'French',
  gu: 'Gujarati', he: 'Hebrew', hi: 'Hindi', hr: 'Croatian', hu: 'Hungarian',
  id: 'Indonesian', is: 'Icelandic', it: 'Italian', ja: 'Japanese',
  kn: 'Kannada', ko: 'Korean', lt: 'Lithuanian', lv: 'Latvian', ml: 'Malayalam',
  mr: 'Marathi', mt: 'Maltese', nl: 'Dutch', no: 'Norwegian', pa: 'Punjabi',
  pl: 'Polish', pt: 'Portuguese', ro: 'Romanian', ru: 'Russian', sk: 'Slovak',
  sl: 'Slovenian', sr: 'Serbian', sv: 'Swedish', sw: 'Swahili', ta: 'Tamil',
  te: 'Telugu', th: 'Thai', tl: 'Tagalog', tr: 'Turkish', uk: 'Ukrainian',
  ur: 'Urdu', vi: 'Vietnamese', xh: 'Xhosa', zh: 'Chinese', zu: 'Zulu',
};

/** 'en' → 'English'; an unknown code passes through unchanged. */
const gemmaName = (code: string) => (Object.hasOwn(GEMMA_LANG_NAME, code) ? GEMMA_LANG_NAME[code] : code);

// The kind comes from a constant: the wire-consistency test reads every `type: '…'` literal under electron/engine as an
// outbound message type.
const NAME_KIND: Intl.DisplayNamesType = 'language';
const ENGLISH_NAMES = new Intl.DisplayNames(['en'], { type: NAME_KIND });

/**
 * A language's English name for a model's own instruction: Gemma's table, else ICU's ('fil' → 'Filipino'), else the
 * input unchanged (ICU echoes a tag it has no name for, lower-cased: 'English' would come back 'english').
 */
function languageName(code: string): string {
  if (Object.hasOwn(GEMMA_LANG_NAME, code)) return GEMMA_LANG_NAME[code];
  let name: string | undefined;
  try {
    name = ENGLISH_NAMES.of(code);
  } catch {
    return code; // not a well-formed language tag
  }
  return name && name.toLowerCase() !== code.toLowerCase() ? name : code;
}

/** The HY-MT model cards' instruction, used when no prompt is given; the model detects the source language itself. */
function hunyuanPrompt(tgt: string): string {
  const t = tgt ? languageName(tgt) : 'the target language';
  return `Translate the following text into ${t}. Note that you should only output the translated result without any additional explanation:\n\n`;
}

/**
 * The one user turn both Hunyuan shapes send. The prompt is tokenized with special tokens parsed, so a transcript that
 * contains `<｜hy_…｜>` text would otherwise open a turn of its own; breaking the prefix keeps it plain text.
 */
function hunyuanContent(text: string, systemPrompt: string, tgt: string, wrap: boolean): string {
  const said = text.replaceAll('<｜hy_', '<｜hy ');
  const body = wrap ? `<transcript>${said}</transcript>` : said;
  return `${systemPrompt || hunyuanPrompt(tgt)}${body}`;
}

export class QwenStrategy implements Strategy {
  readonly maxTokens = 512;
  readonly honoursCustomPrompt = true;
  build(text: string, systemPrompt: string, src: string, tgt: string, wrap: boolean, config: PromptConfig): Built {
    let sys = systemPrompt || defaultPrompt(src, tgt);
    if (config.appendNoThink) sys = `${sys} /no_think`;
    const user = wrap ? `<transcript>${text}</transcript>` : text;
    return { mode: 'chat', payload: [{ role: 'system', content: sys }, { role: 'user', content: user }], prefill: config.disableThinking ? '<think>\n\n</think>\n\n' : null };
  }
}

export class HunyuanStrategy implements Strategy {
  readonly maxTokens = 512;
  readonly honoursCustomPrompt = true;
  build(text: string, systemPrompt: string, _src: string, tgt: string, wrap: boolean): Built {
    return { mode: 'chat', payload: [{ role: 'user', content: hunyuanContent(text, systemPrompt, tgt, wrap) }], prefill: null };
  }
}

/** The 1.8B HY-MT models: their GGUF template rendered here (add_bos_token is false, so the begin token is written). */
export class Hunyuan18bStrategy implements Strategy {
  readonly maxTokens = 512;
  readonly honoursCustomPrompt = true;
  build(text: string, systemPrompt: string, _src: string, tgt: string, wrap: boolean): Built {
    return { mode: 'complete', payload: `<｜hy_begin▁of▁sentence｜><｜hy_User｜>${hunyuanContent(text, systemPrompt, tgt, wrap)}<｜hy_Assistant｜>`, prefill: null };
  }
}

export class GemmaStrategy implements Strategy {
  readonly maxTokens = 256;
  readonly honoursCustomPrompt = false;
  /**
   * `wrap` is deliberately ignored: the system prompt (the only text that explains <transcript> tags) is dropped
   * because the upstream template refuses one, and an unexplained tag gets translated as content. Upstream never wraps.
   */
  build(text: string, _systemPrompt: string, src: string, tgt: string): Built {
    return { mode: 'complete', payload: this.renderPrompt(text, src, tgt), prefill: null };
  }

  renderPrompt(text: string, src: string, tgt: string): string {
    const sName = src ? gemmaName(src) : 'the source language';
    const tName = tgt ? gemmaName(tgt) : 'the target language';
    // Upstream renders "Name (code)"; only when a real name was resolved (no "()" and no "xx (xx)").
    const sLabel = src && sName !== src ? `${sName} (${src})` : sName;
    const tLabel = tgt && tName !== tgt ? `${tName} (${tgt})` : tName;
    return `<start_of_turn>user\nYou are a professional ${sLabel} to ${tLabel} translator. Your goal is to accurately convey the meaning and nuances of the original `
      + `${sName} text while adhering to ${tName} grammar, vocabulary, and cultural sensitivities.\n`
      + `Produce only the ${tName} translation, without any additional explanations or commentary. `
      + `Please translate the following ${sName} text into ${tName}:\n\n\n`
      + `${pyStrip(text)}<end_of_turn>\n<start_of_turn>model\n`;    // upstream: content["text"] | trim
  }
}

/** The app's language code → PLaMo's (its own list uses zh-hans and tl). */
export function plamoLang(code: string): string {
  if (code === 'zh') return 'zh-hans';
  if (code === 'fil') return 'tl';
  return code.toLowerCase();
}

/**
 * PLaMo 3 Translate: its PFML3 markup rendered here (llama.cpp adds <|plamo:bos|>; the model ends on <|plamo:tag|>).
 * A prompt has no place in it. `<|plamo:` in the text is broken up: the tokenizer parses special tokens, so a
 * transcript could otherwise close the input.
 */
export class PlamoStrategy implements Strategy {
  readonly maxTokens = 512;
  readonly honoursCustomPrompt = false;
  build(text: string, _systemPrompt: string, src: string, tgt: string): Built {
    const body = pyStrip(text).replaceAll('<|plamo:', '<|plamo ');
    const input = src ? `<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>${plamoLang(src)}` : '<|plamo:tag|>input';
    return {
      mode: 'complete',
      payload: `<|plamo:tag|>dataset<|plamo:msg|>translation${input}<|plamo:msg|>${body}`
        + `<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>${plamoLang(tgt)}<|plamo:msg|>`,
      prefill: null,
    };
  }
}

/** LFM2-350M-ENJP-MT: the system prompt it was trained on decides the direction; a prompt has no place. */
export class Lfm2EnJaStrategy implements Strategy {
  readonly maxTokens = 512;
  readonly honoursCustomPrompt = false;
  build(text: string, _systemPrompt: string, _src: string, tgt: string): Built {
    const system = tgt === 'ja' ? 'Translate to Japanese.' : 'Translate to English.';
    return { mode: 'chat', payload: [{ role: 'system', content: system }, { role: 'user', content: pyStrip(text) }], prefill: null };
  }
}

/**
 * MiLMMT-46's names for its languages, keyed by the app's codes: its model card asks for exactly these names in the
 * prompt. 45 of its 46: zh is Simplified Chinese, and the app has no code of its own for Traditional Chinese.
 */
export const MILMMT_LANG_NAME: Readonly<Record<string, string>> = {
  ar: 'Arabic', az: 'Azerbaijani', bg: 'Bulgarian', bn: 'Bengali', ca: 'Catalan', cs: 'Czech', da: 'Danish',
  de: 'German', el: 'Greek', en: 'English', es: 'Spanish', fa: 'Persian', fi: 'Finnish', fr: 'French', he: 'Hebrew',
  hi: 'Hindi', hr: 'Croatian', hu: 'Hungarian', id: 'Indonesian', it: 'Italian', ja: 'Japanese', kk: 'Kazakh',
  km: 'Khmer', ko: 'Korean', lo: 'Lao', ms: 'Malay', my: 'Burmese', no: 'Norwegian', nl: 'Dutch', pl: 'Polish',
  pt: 'Portuguese', ro: 'Romanian', ru: 'Russian', sk: 'Slovak', sl: 'Slovenian', sv: 'Swedish', ta: 'Tamil',
  th: 'Thai', fil: 'Tagalog', tr: 'Turkish', ur: 'Urdu', uz: 'Uzbek', vi: 'Vietnamese', yue: 'Cantonese',
  zh: 'Chinese (Simplified)',
};

const milmmtName = (code: string) => (Object.hasOwn(MILMMT_LANG_NAME, code) ? MILMMT_LANG_NAME[code] : languageName(code));

/**
 * MiLMMT-46 (Xiaomi, built on Gemma 3): its model card's plain prompt, rendered here and sent through complete(). Its
 * GGUF's chat template only joins the turns' text, and add_bos_token is false, matching the upstream example, which
 * tokenizes without special tokens. A prompt and the transcript wrap have no place in it.
 */
export class MilmmtStrategy implements Strategy {
  readonly maxTokens = 512;
  readonly honoursCustomPrompt = false;
  build(text: string, _systemPrompt: string, src: string, tgt: string): Built {
    const t = milmmtName(tgt);
    const body = pyStrip(text);
    if (!src) return { mode: 'complete', payload: `Translate this into ${t}:\n${body}\n${t}:`, prefill: null };
    const s = milmmtName(src);
    return { mode: 'complete', payload: `Translate this from ${s} to ${t}:\n${s}: ${body}\n${t}:`, prefill: null };
  }
}

export const STRATEGIES: Readonly<Record<string, Strategy>> = {
  qwen: new QwenStrategy(),
  hunyuan: new HunyuanStrategy(),
  'hunyuan-1.8b': new Hunyuan18bStrategy(),
  gemma: new GemmaStrategy(),
  plamo: new PlamoStrategy(),
  'lfm2-enjp': new Lfm2EnJaStrategy(),
  milmmt: new MilmmtStrategy(),
};

/** A self-rendered chatml prompt for a GGUF whose chat template the library's formatter does not know. */
export function chatmlFallback(messages: readonly ChatMessage[], prefill: string | null): string {
  let rendered = messages.map((m) => `<|im_start|>${m.role}\n${m.content}<|im_end|>\n`).join('');
  rendered += '<|im_start|>assistant\n';
  if (prefill) rendered += prefill;
  return rendered;
}
