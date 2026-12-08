// The one proactive prompt per launch: which prompt wants to show, which takes the slot, and the card's items.
import { describe, it, expect } from 'vitest';
import { FEATURE_BATCH } from './batch';
import { DEFAULT_FLAGS, PROACTIVE_ORDER, SEEN_FLAGS, cardItems, showing, takeSlot, upgradedBefore, wants } from './coordinator';
import type { MobilePlatform } from './mobileBeta';
import { testFacts } from './testing';

describe('the slot', () => {
  it('takes the first wanted prompt in order ① → ② → ⑥ → ④-dot', () => {
    const f = testFacts({ betaOffered: true, platforms: ['ios'] });
    expect(takeSlot(null, f)).toBe('try_features');
    expect(takeSlot(null, testFacts({}, { batchSeen: FEATURE_BATCH }))).toBe('live_notes_idle');
    expect(takeSlot(null, testFacts({ betaOffered: true, platforms: ['ios'], liveNotes: { on: false, explained: true, access: 'ready' } }, { batchSeen: FEATURE_BATCH }))).toBe('mobile_beta_hint');
    expect(takeSlot(null, testFacts({ liveNotes: { on: true, explained: true, access: 'ready' } }, { batchSeen: FEATURE_BATCH }))).toBe('history_dot');
  });

  it('keeps the slot once taken, even when its prompt no longer wants to show', () => {
    expect(takeSlot('live_notes_idle', testFacts({}, { liveNotesIdleDismissed: true }))).toBe('live_notes_idle');
  });

  it('① waits for a quiet moment and gives nothing else the slot meanwhile', () => {
    for (const busy of [{ idle: false }, { mainScreen: false }, { covered: true }]) expect(takeSlot(null, testFacts(busy))).toBeNull();
    // A dot needs no quiet.
    expect(takeSlot(null, testFacts({ idle: false }, { batchSeen: FEATURE_BATCH, liveNotesIdleDismissed: true }))).toBe('history_dot');
  });

  it('takes nothing when no prompt wants to show', () => {
    expect(takeSlot(null, testFacts({ liveNotes: { on: true, explained: true, access: 'ready' } }, { batchSeen: FEATURE_BATCH, historyVisited: true }))).toBeNull();
  });
});

describe('the card', () => {
  it('a fresh install’s first launch has no card; a later launch has', () => {
    expect(wants('try_features', testFacts({ cardLaunch: false }))).toBe(false);
    expect(wants('try_features', testFacts())).toBe(true);
    expect(wants('try_features', testFacts({}, { batchSeen: FEATURE_BATCH }))).toBe(false);
  });

  it('lists the card’s items by the can-use rules, adopted ones only when reopened', () => {
    expect(cardItems(testFacts(), false)).toEqual([{ kind: 'live-notes', action: 'set-up' }, { kind: 'import', action: 'import' }]);
    expect(cardItems(testFacts({ liveNotes: { on: false, explained: false, access: 'sign-in' } }), false)[0]).toEqual({ kind: 'live-notes', action: 'sign-in' });
    expect(cardItems(testFacts({ liveNotes: { on: false, explained: false, access: 'none' }, importAccess: { ready: false, missing: 'no-file-service' } }), false)).toEqual([{ kind: 'import', action: 'needs' }]);
    const adopted = testFacts({ liveNotes: { on: true, explained: true, access: 'ready' }, imported: true });
    expect(cardItems(adopted, false)).toEqual([]);
    expect(wants('try_features', adopted)).toBe(false);
    expect(cardItems(adopted, true)).toEqual([{ kind: 'live-notes', action: 'set-up' }, { kind: 'import', action: 'import' }]);
    expect(cardItems(testFacts({ liveNotes: { on: true, explained: true, access: 'none' } }), true)).toEqual([{ kind: 'import', action: 'import' }]);
    expect(cardItems(testFacts({ betaOffered: true, platforms: ['android', 'ios'] }), false).slice(-1)).toEqual([{ kind: 'beta', platforms: ['android', 'ios'] }]);
    expect(cardItems(testFacts({ betaOffered: false, platforms: ['ios'] }), false).some((i) => i.kind === 'beta')).toBe(false);
    expect(cardItems(testFacts({ betaOffered: true, platforms: [] }), false).some((i) => i.kind === 'beta')).toBe(false);
  });
});

describe('the other proactive prompts', () => {
  it('② wants live notes off, never turned on, usable or a sign-in away, and not dismissed', () => {
    expect(wants('live_notes_idle', testFacts())).toBe(true);
    expect(wants('live_notes_idle', testFacts({ liveNotes: { on: false, explained: false, access: 'sign-in' } }))).toBe(true);
    expect(wants('live_notes_idle', testFacts({ liveNotes: { on: false, explained: false, access: 'none' } }))).toBe(false);
    expect(wants('live_notes_idle', testFacts({ liveNotes: { on: true, explained: false, access: 'ready' } }))).toBe(false);
    expect(wants('live_notes_idle', testFacts({ liveNotes: { on: false, explained: true, access: 'ready' } }))).toBe(false);
    expect(wants('live_notes_idle', testFacts({}, { liveNotesIdleDismissed: true }))).toBe(false);
  });

  it('⑥ wants a set of platforms other than the one dismissed, after this batch’s card', () => {
    const f = (dismissed: MobilePlatform[] | null, batchSeen: string | null = FEATURE_BATCH) =>
      testFacts({ betaOffered: true, platforms: ['android', 'ios'] }, { batchSeen, betaPlatformsDismissed: dismissed });
    expect(wants('mobile_beta_hint', f(['ios']))).toBe(true);
    expect(wants('mobile_beta_hint', f(null))).toBe(true);
    expect(wants('mobile_beta_hint', f(['android', 'ios']))).toBe(false);
    expect(wants('mobile_beta_hint', f(null, null))).toBe(false);
    expect(wants('mobile_beta_hint', testFacts({ betaOffered: false, platforms: ['ios'] }, { batchSeen: FEATURE_BATCH }))).toBe(false);
    expect(wants('mobile_beta_hint', testFacts({ betaOffered: true, platforms: [] }, { batchSeen: FEATURE_BATCH }))).toBe(false);
  });

  it('⑥ is not wanted when the open platforms are all dismissed already, even if the sets differ (a platform withdrawn)', () => {
    const f = (platforms: MobilePlatform[], dismissed: MobilePlatform[]) =>
      testFacts({ betaOffered: true, platforms }, { batchSeen: FEATURE_BATCH, betaPlatformsDismissed: dismissed });
    expect(wants('mobile_beta_hint', f(['ios'], ['android', 'ios']))).toBe(false);
    expect(wants('mobile_beta_hint', f(['ios'], ['ios']))).toBe(false);
    expect(wants('mobile_beta_hint', f(['android'], ['ios']))).toBe(true);
  });

  it('shows ② and ⑥ only while idle, and the dot until History is visited', () => {
    expect(showing('live_notes_idle', 'live_notes_idle', testFacts())).toBe(true);
    expect(showing('live_notes_idle', 'live_notes_idle', testFacts({ idle: false }))).toBe(false);
    expect(showing('live_notes_idle', 'try_features', testFacts())).toBe(false);
    expect(showing('live_notes_idle', 'live_notes_idle', testFacts({}, { liveNotesIdleDismissed: true }))).toBe(false);
    // A tour, wizard, sign-in, update dialog or intro over the screen hides a hint, and it returns when the cover clears.
    expect(showing('live_notes_idle', 'live_notes_idle', testFacts({ covered: true }))).toBe(false);
    expect(showing('mobile_beta_hint', 'mobile_beta_hint', testFacts({ covered: true, betaOffered: true, platforms: ['ios'] }, { batchSeen: FEATURE_BATCH }))).toBe(false);
    expect(showing('mobile_beta_hint', 'mobile_beta_hint', testFacts({ covered: false, betaOffered: true, platforms: ['ios'] }, { batchSeen: FEATURE_BATCH }))).toBe(true);
    expect(showing('history_dot', 'history_dot', testFacts({ idle: false, covered: true }))).toBe(true);
    expect(showing('history_dot', 'history_dot', testFacts({ idle: false }))).toBe(true);
    expect(showing('history_dot', 'history_dot', testFacts({}, { historyVisited: true }))).toBe(false);
  });
});

// The WASM/WebGPU engine is no longer updated where the native one is offered (owner, 2026-12-09): one reminder at
// launch, while the line-up page's notice would show (the line-up has stages its switch would move).
describe('the reminder that the WASM/WebGPU engine is no longer updated', () => {
  it('wants to show while the switch would move a stage, until it is closed', () => {
    expect(wants('local_engine', testFacts({ localEngine: true }))).toBe(true);
    expect(wants('local_engine', testFacts({ localEngine: false }))).toBe(false);
    expect(wants('local_engine', testFacts({ localEngine: true }, { localEngineDismissed: true }))).toBe(false);
  });

  it('comes first, before the card: it is about what the user runs today', () => {
    expect(PROACTIVE_ORDER[0]).toBe('local_engine');
    expect(takeSlot(null, testFacts({ localEngine: true }))).toBe('local_engine');
    expect(takeSlot(null, testFacts({ localEngine: true }, { localEngineDismissed: true }))).toBe('try_features');
    expect(takeSlot(null, testFacts({ localEngine: false }))).toBe('try_features');
  });

  it('waits for a quiet moment and gives nothing else the slot meanwhile', () => {
    for (const busy of [{ idle: false }, { mainScreen: false }, { covered: true }]) expect(takeSlot(null, testFacts({ localEngine: true, ...busy }))).toBeNull();
  });

  it('shows while idle with nothing over the screen, and no longer once the stages have moved', () => {
    expect(showing('local_engine', 'local_engine', testFacts({ localEngine: true }))).toBe(true);
    expect(showing('local_engine', 'local_engine', testFacts({ localEngine: true, idle: false }))).toBe(false);
    expect(showing('local_engine', 'local_engine', testFacts({ localEngine: true, covered: true }))).toBe(false);
    expect(showing('local_engine', 'local_engine', testFacts({ localEngine: false }))).toBe(false);
    expect(showing('local_engine', 'local_engine', testFacts({ localEngine: true }, { localEngineDismissed: true }))).toBe(false);
    expect(showing('local_engine', 'try_features', testFacts({ localEngine: true }))).toBe(false);
  });

  it('is not seen before it is closed, and counts as ended when the flags cannot be read', () => {
    expect(DEFAULT_FLAGS.localEngineDismissed).toBe(false);
    expect(SEEN_FLAGS.localEngineDismissed).toBe(true);
  });
});

describe('who upgraded', () => {
  it('an upgrader had a setup record, or a migrated tour', () => {
    expect(upgradedBefore(null, null)).toBe(false);
    expect(upgradedBefore(null, { method: 'finished' })).toBe(false);
    expect(upgradedBefore({ version: 1 }, null)).toBe(true);
    expect(upgradedBefore(null, { method: 'migrated' })).toBe(true);
  });
});
