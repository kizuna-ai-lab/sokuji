import { describe, it, expect } from 'vitest';
import type { RunState } from '../session/types';
import { idleOf, sameSession, subtitleSession } from './session';

const idle: RunState = { phase: 'idle' };
const input = { run: idle, readiness: { state: 'ready' as const, models: [] }, pair: { source: 'en', target: 'ja' }, turnMode: 'auto' as const, legs: ['speaker' as const] };

describe('idleOf', () => {
  it('shows a start under way first', () => {
    expect(idleOf({ phase: 'starting', participantSpeech: false, step: 'opening' }, { state: 'not-ready', reason: 'no model' })).toEqual({ kind: 'starting' });
  });

  it("puts a provider that is not ready before an older failure", () => {
    const run: RunState = { phase: 'idle', lastEnd: { reason: 'start-failed', notice: { code: 'start_failed', message: 'boom' } } };
    expect(idleOf(run, { state: 'not-ready', reason: 'Download a model first.' })).toEqual({ kind: 'unready', message: 'Download a model first.' });
  });

  it("carries the provider's readiness code and params into the idle model", () => {
    expect(idleOf({ phase: 'idle' }, { state: 'not-ready', reason: 'r', code: 'no_asr', params: { source: 'en' } }))
      .toEqual({ kind: 'unready', message: 'r', code: 'no_asr', params: { source: 'en' } });
  });

  it('calls a refused or failed start a failure, with its notice', () => {
    const notice = { code: 'build_refused', message: 'no' };
    expect(idleOf({ phase: 'idle', lastEnd: { reason: 'refused', notice } }, undefined)).toEqual({ kind: 'failed', notice });
    expect(idleOf({ phase: 'idle', lastEnd: { reason: 'start-failed', notice } }, undefined)).toMatchObject({ kind: 'failed' });
  });

  it('calls any other end an ending — a run that failed mid-way included — and stopping too', () => {
    expect(idleOf({ phase: 'idle', lastEnd: { reason: 'user' } }, undefined)).toEqual({ kind: 'ended' });
    expect(idleOf({ phase: 'idle', lastEnd: { reason: 'leg-failed', notice: { code: 'leg_failed', message: 'x' } } }, undefined)).toEqual({ kind: 'ended' });
    expect(idleOf({ phase: 'stopping', participantSpeech: false }, undefined)).toEqual({ kind: 'ended' });
  });

  it('is ready before any run', () => {
    expect(idleOf(idle, undefined)).toEqual({ kind: 'ready' });
  });
});

describe('subtitleSession', () => {
  it('carries the phase, the time the run went live, and offers hold-to-talk only while running with manual turns', () => {
    const running: RunState = { phase: 'running', participantSpeech: false, since: 1000, legs: { speaker: 'live' } };
    expect(subtitleSession({ ...input, run: running, turnMode: 'push-to-talk' })).toMatchObject({ phase: 'running', since: 1000, holdToTalk: true });
    expect(subtitleSession({ ...input, run: running }).holdToTalk).toBe(false);
    expect(subtitleSession({ ...input, turnMode: 'push-to-talk' })).toMatchObject({ since: null, holdToTalk: false });
  });

  it('offers hold-to-talk only when the run has a speaker leg (plan 1e-4 ruling 8)', () => {
    const participantOnly: RunState = { phase: 'running', participantSpeech: false, since: 1000, legs: { participant: 'live' } };
    expect(subtitleSession({ ...input, run: participantOnly, turnMode: 'push-to-talk' }).holdToTalk).toBe(false);
    const both: RunState = { phase: 'running', participantSpeech: false, since: 1000, legs: { speaker: 'live', participant: 'live' } };
    expect(subtitleSession({ ...input, run: both, turnMode: 'push-to-translate' }).holdToTalk).toBe(true);
    const reconnecting: RunState = { phase: 'running', participantSpeech: false, since: 1000, legs: { speaker: 'reconnecting' } };
    expect(subtitleSession({ ...input, run: reconnecting, turnMode: 'push-to-talk' }).holdToTalk).toBe(true);
  });

  it('allows a start only while idle and not blocked by the provider', () => {
    expect(subtitleSession(input).canStart).toBe(true);
    expect(subtitleSession({ ...input, readiness: undefined }).canStart).toBe(true);
    expect(subtitleSession({ ...input, readiness: { state: 'not-ready', reason: 'x' } }).canStart).toBe(false);
    expect(subtitleSession({ ...input, readiness: { state: 'checking' } }).canStart).toBe(false);
    expect(subtitleSession({ ...input, run: { phase: 'starting', participantSpeech: false, step: 'checking' } }).canStart).toBe(false);
  });

  it('keeps Start off until the provider has loaded, without touching the idle body (1e-3b-1 ruling 11)', () => {
    expect(subtitleSession({ ...input, providerLoaded: false })).toMatchObject({ canStart: false, idle: { kind: 'ready' } });
    expect(subtitleSession(input).canStart).toBe(true);
  });

  it('keeps Start off while a try runs, and says that before any other reason', () => {
    const session = subtitleSession({ ...input, trial: 'running', microphoneMissing: true });
    expect(session.canStart).toBe(false);
    expect(session.idle).toEqual({ kind: 'unready', code: 'trial_running', message: 'A trial is running. Stop it to start a session.' });
    expect(subtitleSession({ ...input, trial: null })).toMatchObject({ canStart: true, idle: { kind: 'ready' } });
  });

  it('asks nobody to stop a try that is closing already', () => {
    expect(subtitleSession({ ...input, trial: 'closing' })).toMatchObject({
      canStart: false, idle: { kind: 'unready', code: 'still_stopping', message: 'The last session is still stopping.' },
    });
  });

  it('keeps Start off with no microphone chosen, before the provider blocker (1e-3 ruling 5)', () => {
    expect(subtitleSession({ ...input, microphoneMissing: true })).toMatchObject({
      canStart: false,
      idle: { kind: 'unready', message: expect.any(String), code: 'no_microphone' },
    });
    expect(subtitleSession({ ...input, microphoneMissing: true, readiness: { state: 'not-ready', reason: 'x' } })).toMatchObject({
      canStart: false,
      idle: { kind: 'unready', message: expect.any(String), code: 'no_microphone' },
    });
    expect(subtitleSession({ ...input, microphoneMissing: true, run: { phase: 'starting', participantSpeech: false, step: 'checking' } }).idle).toEqual({ kind: 'starting' });
    expect(subtitleSession({ ...input, microphoneMissing: false }).canStart).toBe(true);
  });

  describe("the start gate's refusal (Stage 2 foundation, F7)", () => {
    const refusal = { code: 'participant_unsupported', message: 'fake does not translate ja into auto.', leg: 'participant' as const };
    const refused = { run: idle, readiness: { state: 'ready' as const, models: [] }, pair: null, turnMode: 'auto' as const, legs: ['speaker', 'participant'] as const, refusal };

    it("keeps Start off with the gate's refusal, worded by its code", () => {
      const session = subtitleSession(refused);
      expect(session.canStart).toBe(false);
      expect(session.idle).toEqual({ kind: 'unready', message: refusal.message, code: 'participant_unsupported' });
    });

    it("puts the refusal after the microphone and before the provider's readiness", () => {
      expect(subtitleSession({ ...refused, microphoneMissing: true }).idle).toMatchObject({ code: 'no_microphone' });
      expect(subtitleSession({ ...refused, readiness: { state: 'not-ready', reason: 'no key', code: 'credentials_missing' } }).idle)
        .toMatchObject({ code: 'participant_unsupported' });
    });

    // Characterization: a start under way already wins; this pins that the
    // refusal's branch comes after it.
    it('a start under way outranks it', () => {
      expect(subtitleSession({ ...refused, run: { phase: 'starting', participantSpeech: false, step: 'checking' } }).idle.kind).toBe('starting');
    });
  });
});

describe('sameSession', () => {
  it('tells a session that transcribes only from one that does not, so the surfaces redraw (owner, 2026-12-08)', () => {
    expect(subtitleSession(input).transcribesOnly).toBe(false);
    expect(subtitleSession({ ...input, transcribesOnly: true }).transcribesOnly).toBe(true);
    expect(sameSession(subtitleSession(input), subtitleSession({ ...input, transcribesOnly: true }))).toBe(false);
  });

  it('takes a missing transcribesOnly and false for the same, so a source that never sets it does not redraw', () => {
    const shown = subtitleSession(input);
    const missing: typeof shown = { ...shown };
    delete missing.transcribesOnly;
    expect(shown.transcribesOnly).toBe(false);
    expect(sameSession(shown, missing)).toBe(true);
    expect(sameSession(missing, shown)).toBe(true);
    expect(sameSession({ ...shown, transcribesOnly: undefined }, shown)).toBe(true);
    expect(sameSession(missing, { ...shown, transcribesOnly: true })).toBe(false);
  });

  // Per-side Translate (spec 2026-12-12): a mixed run's sides that only transcribed ride along, and redraw when they change.
  it('carries the sides a mixed run only transcribed, and tells them apart', () => {
    expect(subtitleSession(input)).not.toHaveProperty('transcribedOnlySides');
    const mixed = subtitleSession({ ...input, transcribedOnlySides: ['speaker'] });
    expect(mixed.transcribedOnlySides).toEqual(['speaker']);
    expect(subtitleSession({ ...input, transcribedOnlySides: [] })).not.toHaveProperty('transcribedOnlySides');
    expect(sameSession(subtitleSession(input), mixed)).toBe(false);
    expect(sameSession(mixed, subtitleSession({ ...input, transcribedOnlySides: ['participant'] }))).toBe(false);
    expect(sameSession(mixed, subtitleSession({ ...input, transcribedOnlySides: ['speaker'] }))).toBe(true);
  });

  it('compares by value', () => {
    expect(sameSession(subtitleSession(input), subtitleSession({ ...input, legs: ['speaker'], pair: { source: 'en', target: 'ja' } }))).toBe(true);
    expect(sameSession(subtitleSession(input), subtitleSession({ ...input, legs: ['speaker', 'participant'] }))).toBe(false);
    expect(sameSession(subtitleSession(input), subtitleSession({ ...input, readiness: { state: 'not-ready', reason: 'x' } }))).toBe(false);
  });

  it('treats a different code, or different params, as a different idle body', () => {
    const withCode = (code: string, params: Record<string, string>) => subtitleSession({ ...input, readiness: { state: 'not-ready', reason: 'r', code, params } });
    expect(sameSession(withCode('no_asr', { source: 'en' }), withCode('local_models_missing', { source: 'en' }))).toBe(false);
    expect(sameSession(withCode('no_asr', { source: 'en' }), withCode('no_asr', { source: 'ja' }))).toBe(false);
  });

  it('treats the same code, message and params as the same idle body', () => {
    const withCode = (code: string, params: Record<string, string>) => subtitleSession({ ...input, readiness: { state: 'not-ready', reason: 'r', code, params } });
    expect(sameSession(withCode('no_asr', { source: 'en' }), withCode('no_asr', { source: 'en' }))).toBe(true);
  });
});
