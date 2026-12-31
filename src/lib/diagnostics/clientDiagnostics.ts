/**
 * The closed vocabulary of client-side diagnostics.
 *
 * A provider client cannot know which session leg it is running on, so it
 * cannot file its own panel entry, and it must not import the store or
 * `report()` (enforced by consoleLedger.consistency.test.ts). It emits a
 * code instead. The old MainPanel's `participantTelemetry.ts` used to read
 * this table for the channel and severity (deleted in plan 1e-3c); today
 * `Conversation` (one instance per leg, constructed in
 * `src/lib/session/run.ts`) reads it the same way when it turns a code into
 * a notice.
 *
 * A closed table rather than free-form strings, because the alternative is
 * every client deciding severity for itself: that is exactly the per-call-site
 * judgement #441 exists to remove. Adding a row is a deliberate act with one
 * obvious place to do it.
 *
 * This is the ONLY closed vocabulary in the design. Everything outside a client
 * session calls `reportError`/`reportWarning` with a plain sentence; a
 * general-purpose code table would become a merge-conflict file for the repo's
 * busiest modules without buying anything.
 *
 * Leaf module: imports nothing, so `IClient` can take a type-only dependency on
 * it without pulling the renderer graph into every client.
 */
export const CLIENT_DIAGNOSTICS = {
  /** A frame arrived that could not be parsed. The stream continues. */
  parse_error: { severity: 'warning' },
  /** Speech synthesis degraded or dropped; translation text still arrives. */
  tts_degraded: { severity: 'warning' },
  /** An automatic resume attempt failed; further attempts may follow. */
  resume_attempt_failed: { severity: 'warning' },
  /** The requested voice was unavailable and a substitute was used. */
  voice_fallback: { severity: 'warning' },
  /** Local Native: who speaks is not labelled this session, or no longer; recognition and translation go on. */
  speaker_labels_off: { severity: 'warning' },
  /** One utterance could not be transcribed; the session continues. */
  transcription_failed: { severity: 'warning' },
  /** One translation failed; the session continues. */
  translation_failed: { severity: 'warning' },
  /** This direction has no translation model: its speech is transcribed only. */
  translation_unavailable: { severity: 'warning' },
  /** One segment of spoken translation was lost (the provider killed it); the next one speaks. */
  tts_segment_lost: { severity: 'warning' },
  /** Spoken translation has stopped; transcription and text translation go on. */
  tts_stopped: { severity: 'warning' },
  /** The speech service refused the user's key: nothing more is read aloud this session. */
  tts_key_refused: { severity: 'warning' },
  /** The user's account at the speech service has no credit left; sentences go unread until it has. */
  tts_no_credit: { severity: 'warning' },
  /** The speech service is limiting requests: some sentences go unread. */
  tts_rate_limited: { severity: 'warning' },
  /** The speech service did not answer, or broke off: some sentences go unread. */
  tts_unreachable: { severity: 'warning' },
  /** Local inference: Translation the other side hears is text only, no speech model speaking its language (#619). */
  speaker_tts_missing: { severity: 'warning' },
  /** Local inference: Translation I hear is text only, no speech model speaking my language (#619). */
  participant_tts_missing: { severity: 'warning' },
  /** Local inference: Translation I hear is text only, its speech model dropped to fit the memory budget (#619). */
  participant_tts_over_budget: { severity: 'warning' },
  /** Local inference: Translation I hear is text only, its speech model speaks only with a voice clip, never lent to the other side. */
  participant_tts_needs_clip: { severity: 'warning' },
  /** The chosen capture area is gone (window closed, tab gone, capture failed); the session continues on audio. Frames resume if it comes back. */
  screen_context_lost: { severity: 'warning' },
} satisfies Record<string, { severity: 'error' | 'warning' }>;

export type ClientDiagnosticCode = keyof typeof CLIENT_DIAGNOSTICS;

/** What a client hands to `handlers.onDiagnostic`. */
export interface ClientDiagnostic {
  code: ClientDiagnosticCode;
  /**
   * One readable sentence. Build it with `describeCause` when it comes from a
   * caught value — never pass the caught value itself, which would be an object
   * on a path that ends in a user-visible, clipboard-exportable log.
   */
  message: string;
  /** The caught value, for the console line only. */
  cause?: unknown;
}
