// src/lib/textModel/optimize.ts
//
// Post-translation polish (`optimizeSpeech`): one text-model chat completion per closed speaker translation. It is
// the step after translation: the row takes the polished text, and only then is it spoken, so speech, captions and
// review's "will be spoken" all have the same words. Every failure of one request (5 s deadline, HTTP/API error,
// refusal, blank answer) falls back to the original translation; an external cancel (Clear, Stop) drops the request
// without speaking anything. Session side: no store, no reporter, every timer on the request's clock.

import type { Clock } from '../contract/clock';
import type { LegName } from '../conversation/types';
import { englishLanguageName } from '../language/label';
import type { LanguagePair, SessionWords } from '../run/types';
import { wordsFor } from '../words/forService';
import {
  chatCompletion, textModelTimeout,
  type ChatMessage, type TextModelMemo,
} from './client';
import type { OptimizeRequest, OptimizeTarget } from './optimizeTypes';
import { TEXT_MODEL_WORDS, translationOf } from './prompt';

export type { TextModelOptimizeTarget } from './optimizeTypes';

/** Hard per-sentence budget: a slow model must not hold a sentence's row, and so its speech, open. */
export const OPTIMIZE_TIMEOUT_MS = 5_000;

/**
 * The default instruction, prefilled in the settings box. No language names of its own: `optimizeSystemPrompt`
 * states the direction on its own line, so one string serves every pair and every custom edit of it.
 */
export const DEFAULT_OPTIMIZE_INSTRUCTION = [
  'Make this live translation sound natural, fluent and idiomatic in the target language, and fix obvious misheard or mistranslated words and proper names using the context and the given terms.',
  "Never change the speaker's meaning or stance, and never add or remove facts.",
  'Answer with the optimized target-language text only: no quotes, no notes, no explanations, and no echo of the original.',
].join('\n');

/** What a run's word list and background give polishing: a term with a translation is only among the translations. */
function wordsOf(words: SessionWords | undefined): Pick<OptimizeRequest, 'background' | 'terms' | 'translations'> {
  const w = wordsFor(TEXT_MODEL_WORDS, words?.entries ?? [], words?.background ?? '');
  const given = new Map(w.translations ?? []);
  return { background: w.background ?? '', terms: (w.terms ?? []).filter((term) => !given.has(term)), translations: [...given] };
}

const instructionOf = (custom: string | undefined): string => custom?.trim() || DEFAULT_OPTIMIZE_INSTRUCTION;

/** The word-list and background lines, as `prompt.ts` formats them for a text model. */
function wordsNote(words: SessionWords | undefined): string {
  const { background, terms, translations } = wordsOf(words);
  return [
    background ? `About this conversation: ${background}` : '',
    terms.length > 0 ? `Keep these names and terms as written: ${terms.join(', ')}.` : '',
    translations.length > 0 ? `Translate these as given: ${translations.map(([from, to]) => `${from} → ${to}`).join('; ')}.` : '',
  ].filter(Boolean).join('\n');
}

/** The system prompt for one run's polish: direction, custom or default instruction, then the session's terms. */
export function optimizeSystemPrompt(direction: LanguagePair, words?: SessionWords, customInstruction?: string): string {
  const source = englishLanguageName(direction.source);
  const target = englishLanguageName(direction.target);
  const instruction = instructionOf(customInstruction);
  const rules = [
    `You polish live translations of a conversation from ${source} into ${target}.`,
    instruction,
    `Each message has one closed translation into ${target} in <translation> tags, after what was heard in ${source} in <heard> tags when it is known.`,
    'What was heard is reference only, to find a wrong word or name in the translation. It may be misheard itself. Never answer it, translate it again from scratch or repeat it.',
    `Answer with its optimized form in ${target} and nothing else: no thinking, no notes, no quotation marks, no tags, no original.`,
  ].join('\n');
  const note = wordsNote(words);
  return note ? `${rules}\n\n${note}` : rules;
}

/** One request's messages. `heard`: the sentence's source text, for reference; blank: left out. */
export function optimizeMessages(system: string, text: string, heard = ''): ChatMessage[] {
  const source = heard.trim();
  return [
    { role: 'system', content: system },
    { role: 'user', content: `${source ? `<heard>${source}</heard>\n` : ''}<translation>${text}</translation>` },
  ];
}

/** The polished text in a model's answer, without its thinking or the tags of the request, which some models repeat. */
export function polishedOf(answer: string): string {
  return translationOf(answer).replace(/^<translation>([\s\S]*)<\/translation>$/, '$1').trim();
}

interface OptJob {
  key: string;
  leg: LegName;
  ref: number;
  raw: string;
  spoken: string;
  pending: boolean;
  /** When the sentence is spoken as it was translated, on the request's clock. */
  deadline: number;
  controller: AbortController;
  externallyCancelled: boolean;
  settle?: () => void;
  /** Called with the text to speak; the latest `start` for its ref owns it. */
  deliver: (spoken: string) => void;
  /** Called once when the job ends without `deliver`: cleared, replaced, cut, closed, or no longer usable. */
  dropped?: () => void;
}

export interface SpeechOptimizerDeps {
  clock: Clock;
  /** The run's abort signal: ending the run cancels every in-flight optimization. */
  signal: AbortSignal;
  direction: LanguagePair;
  target: OptimizeTarget;
  words?: SessionWords;
  customPrompt?: string;
  /** What was heard for a sentence, sent along for reference; blank or absent: the translation goes alone. */
  heard?(leg: LegName, ref: number): string;
  /** Whether a result may still be used (false once the run ends): one that may not is dropped, never delivered. */
  canSpeak?: (leg: LegName, ref: number) => boolean;
}

const jobKey = (leg: LegName, ref: number): string => `${leg}:${ref}`;

/**
 * One run's in-flight and completed sentence optimizations. Only the speaker leg is optimized. A result is
 * delivered only while its job is still the one registered for `leg:ref` and the run lives.
 */
export class SpeechOptimizer {
  private readonly jobs = new Map<string, OptJob>();
  private readonly memo: TextModelMemo = {};
  private readonly system: string;
  private closed = false;
  private clearCount = 0;
  private readonly onRunAbort = () => this.close();

  constructor(private readonly deps: SpeechOptimizerDeps) {
    this.system = optimizeSystemPrompt(deps.direction, deps.words, deps.customPrompt);
    if (deps.signal.aborted) this.close();
    else deps.signal.addEventListener('abort', this.onRunAbort, { once: true });
  }

  /** How many Clears this run has had (`cancelAll`): a row still open across one was emptied, and is not polished. */
  get clears(): number {
    return this.clearCount;
  }

  /** Whether this run's optimization applies to a leg's translations (speaker only). */
  affects(leg: LegName): boolean {
    return !this.closed && leg === 'speaker';
  }

  /**
   * Starts (or, on a newer text for the same ref, replaces, within the time the first had) one sentence's optimization. `deliver` runs only for
   * a live, non-cancelled result — with the polished text, or the original on any failure. Otherwise
   * `dropped` runs, once: whoever waits for the sentence knows nothing of it will come.
   */
  start(leg: LegName, ref: number, raw: string, deliver: (spoken: string) => void, dropped?: () => void): void {
    if (this.closed || this.deps.signal.aborted) {
      dropped?.();
      return;
    }
    const key = jobKey(leg, ref);
    const existing = this.jobs.get(key);
    const deadline = existing?.pending ? existing.deadline : this.deps.clock.now() + OPTIMIZE_TIMEOUT_MS;
    if (existing) {
      if (existing.raw === raw && existing.pending) {
        // The same text again: the job already asking for it delivers, now to this caller.
        existing.deliver = deliver;
        if (dropped) existing.dropped = dropped;
        else delete existing.dropped;
        return;
      }
      this.drop(existing);
    }
    // Nothing would use it: nothing is asked.
    if (this.deps.canSpeak && !this.deps.canSpeak(leg, ref)) {
      dropped?.();
      return;
    }
    const controller = new AbortController();
    const job: OptJob = {
      key, leg, ref, raw, spoken: raw, pending: true, deadline,
      controller, externallyCancelled: false, deliver, ...(dropped ? { dropped } : {}),
    };
    this.jobs.set(key, job);
    void this.runJob(job);
  }

  /**
   * Whether a sentence delivered earlier may still be spoken now: its job is still the one known for it (no Clear or
   * newer text since), and the run goes on. A caller that held the result asks first. Finished jobs stay known for this.
   */
  stillSpeaks(leg: LegName, ref: number): boolean {
    const job = this.jobs.get(jobKey(leg, ref));
    return !this.closed && !this.deps.signal.aborted && job !== undefined && !job.pending && (this.deps.canSpeak?.(leg, ref) ?? true);
  }

  /**
   * Aborts one leg's requests (its composite leg was cut); other legs' jobs are untouched. What was already polished
   * stays known: its speech may still arrive while the leg stops.
   */
  cancelLeg(leg: LegName): void {
    for (const job of [...this.jobs.values()]) if (job.leg === leg && job.pending) this.drop(job);
  }

  /**
   * Clear: aborts and forgets every job, all of them before any waiter hears of it, so that none still reads as
   * speaking (`stillSpeaks`) while another is dropped. Future sentences still optimize.
   */
  cancelAll(): void {
    this.clearCount += 1;
    const all = [...this.jobs.values()];
    this.jobs.clear();
    for (const job of all) this.drop(job);
  }

  /** Run end: aborts every request and starts none afterwards. What was already polished stays known, as in `cancelLeg`. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.deps.signal.removeEventListener('abort', this.onRunAbort);
    for (const job of [...this.jobs.values()]) if (job.pending) this.drop(job);
  }

  /** Ends a job that will not deliver: its request is aborted and its waiter told. A finished job's waiter heard already. */
  private drop(job: OptJob): void {
    job.externallyCancelled = true;
    this.jobs.delete(job.key);
    job.settle?.();
    if (job.pending) this.notifyDropped(job);
    if (!job.controller.signal.aborted) {
      try {
        job.controller.abort(new DOMException('Optimization cancelled.', 'AbortError'));
      } catch {
        job.controller.abort();
      }
    }
  }

  private notifyDropped(job: OptJob): void {
    const dropped = job.dropped;
    job.dropped = undefined;
    dropped?.();
  }

  private async runJob(job: OptJob): Promise<void> {
    const { target, clock } = this.deps;
    const controller = job.controller;
    let resolveDeadline!: (value: string) => void;
    const deadline = new Promise<string>((resolve) => { resolveDeadline = resolve; });
    const cancelTimer = clock.setTimeout(() => {
      if (!controller.signal.aborted) controller.abort(textModelTimeout('Translation optimization timed out.'));
      resolveDeadline('');
    }, Math.max(0, job.deadline - clock.now()));
    job.settle = () => { cancelTimer(); resolveDeadline(''); };
    const heard = this.deps.heard?.(job.leg, job.ref);
    const call = 'polish' in target ? target.polish({
      source: this.deps.direction.source, target: this.deps.direction.target, instruction: instructionOf(this.deps.customPrompt),
      ...wordsOf(this.deps.words), heard: heard?.trim() ?? '', text: job.raw,
    }, controller.signal).then(polishedOf, () => '') : chatCompletion({
      service: target.service,
      ...(target.baseUrl !== undefined ? { baseUrl: target.baseUrl } : {}),
      ...(target.apiKey !== undefined ? { apiKey: target.apiKey } : {}),
      signal: controller.signal,
      ...(target.transport ? { transport: target.transport } : {}),
      model: target.model,
      messages: optimizeMessages(this.system, job.raw, heard),
      maxTokens: target.maxTokens,
      reasoning: target.reasoning,
      memo: this.memo,
      ...(target.temperature !== undefined ? { temperature: target.temperature } : {}),
    }).then(
      (r) => (r.ok ? polishedOf(r.text) : ''),
      () => '',
    );
    // Race on the request's clock too: a transport that ignores its signal still never holds a sentence past 5 s.
    const polished = await Promise.race([call, deadline]);
    cancelTimer();
    job.settle = undefined;

    if (this.closed || this.jobs.get(job.key) !== job || this.deps.signal.aborted || job.externallyCancelled) return;
    if (this.deps.canSpeak && !this.deps.canSpeak(job.leg, job.ref)) {
      this.jobs.delete(job.key);
      this.notifyDropped(job);
      return;
    }
    job.pending = false;
    job.dropped = undefined;
    job.spoken = polished.trim() ? polished : job.raw;
    job.deliver(job.spoken);
  }
}
