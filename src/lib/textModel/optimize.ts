// src/lib/textModel/optimize.ts
//
// Post-translation polish (`optimizeSpeech`): one text-model chat completion per closed speaker translation,
// chained with review before speaking. Runs before the speech unit's `speak`, so speech is synthesized from the
// polished text and review's "will be spoken" is that same text. Every failure of one request (5 s deadline,
// HTTP/API error, refusal, blank answer) falls back to the original translation; an external cancel (Skip, Clear,
// Stop) drops the request without speaking or publishing anything. Session side: no store, no reporter, every timer
// on the request's clock.

import type { Clock } from '../contract/clock';
import type { LegName } from '../conversation/types';
import { englishLanguageName } from '../language/label';
import type { LanguagePair, SessionWords } from '../run/types';
import { wordsFor } from '../words/forService';
import {
  chatCompletion, textModelTimeout,
  type ChatMessage, type TextModelMemo,
} from './client';
import type { TextModelOptimizeTarget } from './optimizeTypes';
import { TEXT_MODEL_WORDS, translationOf } from './prompt';

export type { TextModelOptimizeTarget } from './optimizeTypes';

/** Hard per-sentence budget: a slow model must not hold a sentence's speech or review slot open. */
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

/** The word-list and background lines, as `prompt.ts` formats them for a text model. */
function wordsNote(words: SessionWords | undefined): string {
  const w = wordsFor(TEXT_MODEL_WORDS, words?.entries ?? [], words?.background ?? '');
  const given = new Map(w.translations ?? []);
  const terms = (w.terms ?? []).filter((term) => !given.has(term));
  return [
    w.background ? `About this conversation: ${w.background}` : '',
    terms.length > 0 ? `Keep these names and terms as written: ${terms.join(', ')}.` : '',
    given.size > 0 ? `Translate these as given: ${[...given].map(([from, to]) => `${from} → ${to}`).join('; ')}.` : '',
  ].filter(Boolean).join('\n');
}

/** The system prompt for one run's polish: direction, custom or default instruction, then the session's terms. */
export function optimizeSystemPrompt(direction: LanguagePair, words?: SessionWords, customInstruction?: string): string {
  const source = englishLanguageName(direction.source);
  const target = englishLanguageName(direction.target);
  const instruction = customInstruction?.trim() ? customInstruction.trim() : DEFAULT_OPTIMIZE_INSTRUCTION;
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

/** The slice of a review item an optimization fills. */
export interface OptimizeItemState {
  /** The text that will be spoken (optimized once done, original while pending or on fallback). */
  text: string;
  /** The original translation before optimization. */
  raw: string;
  pending: boolean;
}

interface OptJob {
  key: string;
  leg: LegName;
  ref: number;
  raw: string;
  spoken: string;
  pending: boolean;
  seq: number;
  controller: AbortController;
  externallyCancelled: boolean;
  settle?: () => void;
  /** Called with the text to speak; the latest `start` for its ref owns it. */
  deliver: (spoken: string) => void;
  /** Called once when the job ends without `deliver`: skipped, cleared, cut, closed, or no longer speakable. */
  dropped?: () => void;
}

export interface SpeechOptimizerDeps {
  clock: Clock;
  /** The run's abort signal: ending the run cancels every in-flight optimization. */
  signal: AbortSignal;
  direction: LanguagePair;
  target: TextModelOptimizeTarget;
  words?: SessionWords;
  customPrompt?: string;
  /** What was heard for a sentence, sent along for reference; blank or absent: the translation goes alone. */
  heard?(leg: LegName, ref: number): string;
  /** Whether a leg's voice is gone for good: nothing can speak its sentences, so none is sent to the model. */
  voiceGone?(leg: LegName): boolean;
  /** Whether a finished result may still be spoken (false once skipped or cleared). */
  canSpeak?: (leg: LegName, ref: number) => boolean;
  /** Called with the text that will be spoken, before TTS is asked for it. */
  onSpoken?(leg: LegName, ref: number, text: string): void;
  onChange(): void;
}

const jobKey = (leg: LegName, ref: number): string => `${leg}:${ref}`;

/**
 * One run's in-flight and completed sentence optimizations. Only the speaker leg is optimized. A result is
 * published (and its TTS started) only while its job is still the one registered for `leg:ref` and the run lives.
 */
export class SpeechOptimizer {
  private readonly jobs = new Map<string, OptJob>();
  private readonly memo: TextModelMemo = {};
  private readonly system: string;
  private seq = 0;
  private closed = false;
  private readonly onRunAbort = () => this.close();

  constructor(private readonly deps: SpeechOptimizerDeps) {
    this.system = optimizeSystemPrompt(deps.direction, deps.words, deps.customPrompt);
    deps.signal.addEventListener('abort', this.onRunAbort, { once: true });
  }

  /** Whether this run's optimization applies to a leg's TTS feed (speaker only). */
  affects(leg: LegName): boolean {
    return !this.closed && leg === 'speaker';
  }

  /** The current state for a sentence's review item; absent when optimization never ran for it. */
  itemFor(leg: LegName, ref: number): OptimizeItemState | undefined {
    const job = this.jobs.get(jobKey(leg, ref));
    return job ? { text: job.pending ? job.raw : job.spoken, raw: job.raw, pending: job.pending } : undefined;
  }

  /** Refs with an optimization entry not yet approved or skipped (the caller filters decided ones). */
  reviewRefs(): Array<{ leg: LegName; ref: number }> {
    return [...this.jobs.values()]
      .sort((a, b) => a.seq - b.seq)
      .map(({ leg, ref }) => ({ leg, ref }));
  }

  /**
   * Starts (or, on a newer text for the same ref, replaces) one sentence's optimization. `deliver` runs only for
   * a live, unskipped, non-cancelled result — with the polished text, or the original on any failure. Otherwise
   * `dropped` runs, once: whoever waits for the sentence knows nothing of it will come.
   */
  start(leg: LegName, ref: number, raw: string, deliver: (spoken: string) => void, dropped?: () => void): void {
    if (this.closed || this.deps.signal.aborted) {
      dropped?.();
      return;
    }
    const key = jobKey(leg, ref);
    const existing = this.jobs.get(key);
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
    // Skipped or cleared while it was still being translated: nothing will speak it, so nothing is asked.
    if (this.deps.canSpeak && !this.deps.canSpeak(leg, ref)) {
      if (existing) this.deps.onChange();
      dropped?.();
      return;
    }
    const controller = new AbortController();
    const job: OptJob = {
      key, leg, ref, raw, spoken: raw, pending: true, seq: ++this.seq,
      controller, externallyCancelled: false, deliver, ...(dropped ? { dropped } : {}),
    };
    this.jobs.set(key, job);
    if (this.deps.voiceGone?.(leg)) {
      // No request: the listener retires the sentence as unsent. One it keeps (audio already made) stays as translated.
      job.pending = false;
      this.deps.onChange();
      if (this.jobs.get(key) !== job) {
        this.notifyDropped(job);
        return;
      }
      job.dropped = undefined;
      this.deps.onSpoken?.(leg, ref, raw);
      job.deliver(raw);
      return;
    }
    // Start (and register `job.settle` / the abortable call) before notifying: a listener such as review may
    // immediately skip/cancel this job, and must have a live call to abort.
    void this.runJob(job);
    this.deps.onChange();
  }

  /**
   * Whether a sentence delivered earlier may still be spoken now: its job is still the one known for it (no Skip,
   * Clear or newer text since), the run goes on, and it is still speakable. A caller that held the result asks first.
   */
  stillSpeaks(leg: LegName, ref: number): boolean {
    const job = this.jobs.get(jobKey(leg, ref));
    return !this.closed && !this.deps.signal.aborted && job !== undefined && !job.pending && (this.deps.canSpeak?.(leg, ref) ?? true);
  }

  /** Skips one sentence's optimization: aborts its request and forgets it, never delivering a result. */
  cancel(leg: LegName, ref: number): void {
    const job = this.jobs.get(jobKey(leg, ref));
    if (!job) return;
    this.drop(job);
    this.deps.onChange();
  }

  /**
   * Aborts one leg's requests (its composite leg was cut); other legs' jobs are untouched. What was already polished
   * stays known: its speech may still arrive while the leg stops.
   */
  cancelLeg(leg: LegName): void {
    let changed = false;
    for (const job of [...this.jobs.values()]) {
      if (job.leg === leg && job.pending) { this.drop(job); changed = true; }
    }
    if (changed) this.deps.onChange();
  }

  /** Clear: aborts and forgets every job. Future sentences still optimize. */
  cancelAll(): void {
    for (const job of [...this.jobs.values()]) this.drop(job);
    this.deps.onChange();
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
    }, OPTIMIZE_TIMEOUT_MS);
    job.settle = () => { cancelTimer(); resolveDeadline(''); };
    const call = chatCompletion({
      service: target.service,
      ...(target.baseUrl !== undefined ? { baseUrl: target.baseUrl } : {}),
      ...(target.apiKey !== undefined ? { apiKey: target.apiKey } : {}),
      signal: controller.signal,
      ...(target.transport ? { transport: target.transport } : {}),
      model: target.model,
      messages: optimizeMessages(this.system, job.raw, this.deps.heard?.(job.leg, job.ref)),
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
      this.deps.onChange();
      return;
    }
    job.pending = false;
    job.dropped = undefined;
    job.spoken = polished.trim() ? polished : job.raw;
    this.deps.onChange();
    this.deps.onSpoken?.(job.leg, job.ref, job.spoken);
    job.deliver(job.spoken);
  }
}
