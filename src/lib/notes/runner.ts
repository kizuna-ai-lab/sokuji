// src/lib/notes/runner.ts
//
// Writing a record's notes in the background, one version at a time per record. A version is written from the
// record's newest transcript and saved when it ends: complete, failed with what went wrong, or cancelled. Nothing is
// saved for a transcript too short to write notes from. The store names the record after complete notes unless the
// user named it (History store, saveNotes), so the runner leaves the title alone.
import type { WordEntry } from '../words/list';
import type { HistoryPort } from '../history/port';
import type { HistoryNotesInput, HistoryRecord, HistorySentence, HistorySentenceSide } from '../history/types';
import type { ChatPort } from './chat';
import { activePrompts } from './promptSource';
import { NOTES_MIN_MS, writeNotes } from './write';

import type { AnalyticsPort } from '../session/ports';

export interface NotesLanguage { code: string; name: string }

export interface NotesRunnerDeps {
  port: HistoryPort;
  /**
   * The notes service and the model it uses, for the record written (a hosted service bills that meeting); null when
   * none is set up. `service`: the line-up's notes service, kept with the version as who wrote it.
   */
  chatFor(recordId: string): Promise<{ chat: ChatPort; model: string; service?: string } | null>;
  /** The language notes are written in when none is asked for: the record's "my language", or the interface's. */
  language(record: HistoryRecord): NotesLanguage;
  /**
   * With no notes service: whether the step missing is a sign-in (Kizuna AI writes the notes and the user is signed
   * out), so the version says so rather than that nothing is set up; null otherwise. Absent: never a sign-in.
   */
  missingService?(): Promise<'sign-in' | null>;
  /** The word list: spellings the notes are asked to prefer (stage 5); none when absent. */
  names?(): readonly WordEntry[];
  report?(message: string, cause: unknown): void;
  /** Which features are used and how they end (never what was said); absent where no analytics is wired. */
  track?: AnalyticsPort['track'];
  /** The clock for a version's duration; the real one when absent. */
  now?(): number;
}

export interface NotesRunner {
  /** Starts a version for the record, unless one is being written for it already. */
  /** A version from `transcriptId` when the record has it, else from its newest transcript. */
  start(recordId: string, language?: NotesLanguage, transcriptId?: number): void;
  /** Stops the record's version; it is saved as cancelled. */
  cancel(recordId: string): void;
  /** The records whose notes are being written. */
  running(): string[];
  subscribe(listener: () => void): () => void;
}

/** The failure stored when no notes service is set up (worded by the page). */
export const NO_NOTES_SERVICE = 'notes:no-service';
/** The failure stored when Kizuna AI writes the notes and the user is signed out: the relay's own code, worded the same. */
export const NOTES_SIGN_IN = 'notes:sign-in';

/**
 * How the notes model hears the speakers: by the name the user gave, else by side, numbered when a side has several
 * (in the order they first speak). The side words are the prompt's own ("My side", "Other side").
 */
export function notesSpeakerLabel(sentences: readonly HistorySentence[]): (s: HistorySentence) => string {
  const who = (s: HistorySentence) => s.speakerByUser ?? s.speaker;
  const order: Record<HistorySentenceSide, string[]> = { mine: [], other: [] };
  const names = new Map<string, string>();
  for (const s of sentences) {
    if (!order[s.side].includes(who(s))) order[s.side].push(who(s));
    if (s.speakerName) names.set(`${s.side}\u0000${who(s)}`, s.speakerName);
  }
  return (s) => {
    const name = names.get(`${s.side}\u0000${who(s)}`);
    if (name) return name;
    const side = s.side === 'mine' ? 'My side' : 'Other side';
    return order[s.side].length >= 2 ? `${side} ${order[s.side].indexOf(who(s)) + 1}` : side;
  };
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

export function createNotesRunner(d: NotesRunnerDeps): NotesRunner {
  const runs = new Map<string, AbortController>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const l of listeners) l(); };
  const report = (message: string, cause: unknown) => d.report?.(message, cause);
  const now = () => (d.now ?? Date.now)();
  // Counting must never keep a version from being saved: a callback that throws is dropped.
  const track: AnalyticsPort['track'] = (event, properties) => { try { d.track?.(event, properties); } catch { /* analytics only */ } };

  async function run(recordId: string, asked: NotesLanguage | undefined, controller: AbortController, transcriptId?: number): Promise<void> {
    const record = await d.port.getRecord(recordId);
    const newest = record?.transcripts.find((t) => t.id === transcriptId)
      ?? [...(record?.transcripts ?? [])].sort((a, b) => a.createdAt - b.createdAt || a.id - b.id).pop();
    if (!record || !newest) return;
    const language = asked ?? d.language(record);
    const sentences = await d.port.getSentences({ transcriptId: newest.id });
    // Too little to write notes from: nothing is called and nothing is saved, set up or not.
    const span = sentences.length > 0
      ? Math.max(...sentences.map((s) => s.endMs)) - Math.min(...sentences.map((s) => s.startMs)) : 0;
    if (span < NOTES_MIN_MS) return;
    const service = await d.chatFor(recordId);
    const requestIds: string[] = [];
    // One set of prompts for the whole version; its number is what the version stores.
    const prompts = activePrompts().notes;
    const base = {
      recordId, transcriptId: newest.id, language: language.code,
      writtenBy: { kind: 'sokuji' as const, promptVersion: prompts.version, model: service?.model ?? '', ...(service?.service ? { service: service.service } : {}) },
    };
    // Counted by service, outcome and time, never by what the notes say or the service answered.
    const serviceName = service?.service ?? (service ? 'own' : 'none');
    const startedAt = now();
    track('notes_started', { service: serviceName });
    // Exactly once, so that started and finished balance whatever happens below.
    let counted = false;
    const finished = (outcome: 'complete' | 'failed' | 'cancelled', failure?: 'no_service' | 'sign_in' | 'service' | 'error') => {
      if (counted) return;
      counted = true;
      track('notes_finished', { outcome, ...(failure ? { failure } : {}), service: serviceName, duration_ms: Math.max(0, now() - startedAt) });
    };
    const save = (rest: Pick<HistoryNotesInput, 'state' | 'failure' | 'body'>) => d.port.saveNotes({ ...base, ...rest, requestIds: [...requestIds] });
    try {
      if (!service) {
        // A lookup that fails says nothing is set up, as before, and is reported: the version is still saved.
        let missing: 'sign-in' | null = null;
        try {
          missing = (await d.missingService?.()) ?? null;
        } catch (error) {
          report('Whether the notes need a sign-in could not be read', error);
        }
        // Cancelled while the lookup was out: the user asked to stop, so the version is cancelled, not failed.
        if (controller.signal.aborted) {
          await save({ state: 'cancelled', failure: null, body: null });
          finished('cancelled');
          return;
        }
        const signIn = missing === 'sign-in';
        await save({ state: 'failed', failure: signIn ? NOTES_SIGN_IN : NO_NOTES_SERVICE, body: null });
        finished('failed', signIn ? 'sign_in' : 'no_service');
        return;
      }
      let result;
      try {
        result = await writeNotes({
          sentences, speakerLabel: notesSpeakerLabel(sentences), language, chat: service.chat, signal: controller.signal, requestIds,
          names: d.names?.() ?? [], prompts,
        });
      } catch (error) {
        if (controller.signal.aborted || isAbort(error)) {
          await save({ state: 'cancelled', failure: null, body: null });
          finished('cancelled');
          return;
        }
        throw error;
      }
      // Cancelled just as the last answer came in: the user asked to stop, so the version is cancelled.
      if (controller.signal.aborted) {
        await save({ state: 'cancelled', failure: null, body: null });
        finished('cancelled');
        return;
      }
      if (result.ok) {
        await save({ state: 'complete', body: result.body });
        finished('complete');
      } else if ('failure' in result) {
        await save({ state: 'failed', failure: result.failure, body: null });
        finished('failed', 'service');
      } else {
        // A result that is neither (nothing is saved): the started event is closed all the same.
        finished('failed', 'error');
      }
  
    } catch (error) {
      // An unexpected throw (a save refused, say): counted as failed, then reported as before by `start`.
      finished('failed', 'error');
      throw error;
    }
  }

  return {
    start(recordId, language, transcriptId) {
      if (runs.has(recordId)) return;
      const controller = new AbortController();
      runs.set(recordId, controller);
      notify();
      void run(recordId, language, controller, transcriptId)
        .catch((error) => report(`The notes of ${recordId} could not be written`, error))
        .finally(() => {
          runs.delete(recordId);
          notify();
        });
    },
    cancel(recordId) {
      runs.get(recordId)?.abort();
    },
    running: () => [...runs.keys()],
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
