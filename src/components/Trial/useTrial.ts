/**
 * What the Trial tab reads of the page's trial. The trial changes with every event of a running try, many times a
 * second, so nothing here subscribes to the whole of it: the tab follows its phase and what it keeps, and the running
 * try is looked at twice a second.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { create, useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { occupied } from '../../app/occupied';
import { getAppSession } from '../../app/session';
import { getAppTrial, trialNow, trialRefusal, trialSides, type TrialNow, type TrialRefusal } from '../../app/trial';
import type { LegName } from '../../lib/conversation/types';
import type { LatencyGoverns } from '../../lib/run/types';
import { usePresetStore } from '../../lib/presets/store';
import { settingId, type TunableSetting } from '../../lib/trial/sharedSettings';
import type { Hint } from '../../lib/trial/suggest';
import { buildTimeline, type Timeline } from '../../lib/trial/timeline';
import type { Recording, TrialState, Try } from '../../lib/trial/types';
import useAudioStore from '../../stores/audioStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useProviderStore } from '../../stores/providerStore';
import { useRoutingStore } from '../../stores/routingStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useSmartTurnStore } from '../../stores/smartTurnStore';
import { useTurnDetectionStore } from '../../stores/turnDetectionStore';
import { useTurnModeStore } from '../../stores/turnModeStore';
import type { Zoom } from './useTimelineScale';

/** How often a running try is drawn again. */
const LOOK_EVERY_MS = 500;

// ---- The user's place in the tab ----

interface TrialView {
  /** The side picked, when both can be tried. */
  side: LegName;
  /** The zoom the user chose for one try; any other opens as its length suggests. */
  zoom: { tryId: number; to: Zoom } | null;
  /** Where the timeline of one try was scrolled to, and the silence left out before it then (`lead.ts`). */
  place: { tryId: number | null; fromMs: number; leadMs: number };
  /** The block or cut picked on a try, by its item's key. */
  picked: { tryId: number; key: string } | null;
  /** The try picked in the table, until one newer than `newest` comes. */
  shown: { tryId: number; newest: number } | null;
  /** What was changed after a try, by its hint. */
  applied: { tryId: number; setting: TunableSetting; to: TunableSetting['value']; undo(): void; stands(): boolean } | null;
}

const START: TrialView = { side: 'speaker', zoom: null, place: { tryId: null, fromMs: 0, leadMs: 0 }, picked: null, shown: null, applied: null };

/** Outside the tab, which is unmounted while another is open: the way to a setting and back loses nothing. */
export const useTrialView = create<TrialView>(() => START);

/** The hint shown after each try, by its id: one that did not help is not given again. */
const hints = new Map<number, Hint>();
export const hintAfter = (tryId: number): Hint | null => hints.get(tryId) ?? null;
export const keepHint = (tryId: number, hint: Hint): void => { hints.set(tryId, hint); };

/** The recordings there were, oldest first: one keeps its letter when an older one is let go. */
const lettered: number[] = [];
export function letterOf(recordingId: number): string {
  if (!lettered.includes(recordingId)) lettered.push(recordingId);
  const at = lettered.indexOf(recordingId);
  const letter = String.fromCharCode(65 + (at % 26));
  return at < 26 ? letter : `${letter}${Math.floor(at / 26) + 1}`;
}

/** The tries there were, oldest first. An id is no number to show: ids go on after Delete, and a start that failed uses one up. */
const numbered: number[] = [];
export function numberOf(tryId: number): number {
  for (const { id } of getAppTrial().state.getState().tries) if (!numbered.includes(id)) numbered.push(id);
  if (!numbered.includes(tryId)) numbered.push(tryId);
  return numbered.indexOf(tryId) + 1;
}

/** Once every try was deleted. The side stays as it was chosen. */
export function forgetTries(): void {
  hints.clear();
  lettered.length = 0;
  numbered.length = 0;
  useTrialView.setState(({ side }) => ({ ...START, side }), true);
}

/** Tests: as on a fresh page. */
export function resetTrialView(): void {
  forgetTries();
  useTrialView.setState(START, true);
}

// ---- The trial ----

/** The trial's state without the running try (`useShownTry`). */
export function useTrialState(): Omit<TrialState, 'live'> {
  return useStore(getAppTrial().state, useShallow(({ live: _live, ...rest }: TrialState) => rest));
}

/** What decides whether a side can be tried, which sides there are, and which settings are in effect. */
function subscribeGates(listener: () => void): () => void {
  const session = getAppSession();
  const off = [
    session.occupancy.subscribe(listener),
    session.subtitle.subscribe(listener),
    getAppTrial().state.subscribe((now, before) => { if (now.phase !== before.phase || now.recording !== before.recording || now.problem !== before.problem) listener(); }),
    useAudioStore.subscribe(listener),
    useLineUpStore.subscribe(listener),
    useProviderStore.subscribe(listener),
    useRoutingStore.subscribe(listener),
    useSettingsStore.subscribe(listener),
    useTurnModeStore.subscribe(listener),
    useTurnDetectionStore.subscribe(listener),
    usePresetStore.subscribe(listener),
    useSmartTurnStore.subscribe(listener),
  ];
  return () => { for (const stop of off) stop(); };
}

/** A value read from many stores, and the same object as long as it says the same. */
function useGate<T>(read: () => T, key: string): T {
  const snapshot = useMemo(() => {
    let kept: { text: string; value: T } | null = null;
    return () => {
      const value = read();
      const text = JSON.stringify(value);
      if (kept?.text !== text) kept = { text, value };
      return kept.value;
    };
    // `key` says what `read` reads; the function itself is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return useSyncExternalStore(subscribeGates, snapshot);
}

/** Why `side` cannot be tried now, or null; follows every store that decides it. */
export function useTrialRefusal(side: LegName): TrialRefusal | null {
  return useGate(() => trialRefusal(side), side);
}

/** What a try of `side` would run with now; null while that is not known, or without that side. */
export function useTrialNow(side: LegName): TrialNow | null {
  return useGate(() => trialNow(side), side);
}

/** What holds the app. Meanwhile no setting is changed from here, and no try is played: a session's own sound is on the same device, and its microphone could take it in. */
export function useHeld(): 'session' | 'trial' | null {
  return useGate(() => {
    const { occupancy } = getAppSession();
    if (occupancy.sessionHolds()) return 'session';
    return occupancy.get() === 'trial' ? 'trial' : null;
  }, 'held');
}

/** The side to try, and whether the user has a choice. One that runs and does not translate is still named: its refusal says why. */
export function useTrialSide(): { side: LegName; choice: boolean; pick(side: LegName): void } {
  const sides = useGate(trialSides, 'sides');
  const mode = useAudioStore((s) => s.mode);
  const picked = useTrialView((s) => s.side);
  const only = sides[0] ?? (mode === 'participant' ? 'participant' : 'speaker');
  return { side: sides.includes(picked) ? picked : only, choice: sides.length > 1, pick: (side) => useTrialView.setState({ side }) };
}

// ---- The try on screen ----

export interface ShownTry {
  t: Try;
  recording: Recording;
  running: boolean;
}

/** A running try, else the one picked, else the last one; null before the first. */
export function useShownTry(): ShownTry | null {
  const trial = getAppTrial();
  const { tries, recordings } = useTrialState();
  const running = useStore(trial.state, (s) => s.live !== null);
  const [live, setLive] = useState<ShownTry | null>(null);
  useEffect(() => {
    if (!running) {
      setLive(null);
      return;
    }
    const look = () => {
      const t = trial.state.getState().live;
      const recording = trial.recordingSoFar();
      if (t && recording) setLive((was) => (was?.t === t && was.recording === recording ? was : { t, recording, running: true }));
    };
    look();
    const id = setInterval(look, LOOK_EVERY_MS);
    return () => clearInterval(id);
  }, [running, trial]);
  const last = tries[tries.length - 1];
  const picked = useTrialView((s) => s.shown);
  const shown = (picked && picked.newest === last?.id && tries.find((t) => t.id === picked.tryId)) || last;
  return useMemo(() => {
    if (running && live) return live;
    const recording = shown && recordings.find((r) => r.id === shown.recordingId);
    return recording ? { t: shown, recording, running: false } : null;
  }, [running, live, shown, recordings]);
}

const kept = new WeakMap<Try, { recording: Recording; timeline: Timeline }>();

/** `buildTimeline`, once per try and recording: a finished try never changes, and a running one is a new object each time it does. */
export function timelineOf(t: Try, recording: Recording): Timeline {
  const hit = kept.get(t);
  if (hit?.recording === recording) return hit.timeline;
  const timeline = buildTimeline(t, recording);
  kept.set(t, { recording, timeline });
  return timeline;
}

/** The try before `t` over the same recording: what a change is heard against. */
export function tryBefore(t: Try, tries: readonly Try[]): Try | null {
  return tries.filter((other) => other.id < t.id && other.recordingId === t.recordingId).pop() ?? null;
}

// ---- Settings ----

/**
 * The setting behind a wait of `t`, as the settings are now: the first to try of its kind, among those in effect that
 * the try ran with. 'unused': none of them is in effect. 'unknown': what would run now is not known, or leaves this
 * side out. `release`: a wait after the key was let go.
 */
function settingBehind(t: Try, governs: LatencyGoverns, release: boolean): TunableSetting | 'unused' | 'unknown' {
  const now = trialNow(t.side);
  if (!now) return 'unknown';
  const of = now.settings.filter((s) => s.governs === governs && settingId(s) in t.plan.settings && (!release || s.whileHeld === 'release'));
  return of.find((s) => s.suggest) ?? of[0] ?? 'unused';
}

/** `settingBehind`, which follows every store that decides it. */
export function useSettingBehind(t: Try, governs: LatencyGoverns, release: boolean): TunableSetting | 'unused' | 'unknown' {
  return useGate(() => settingBehind(t, governs, release), `${t.id}:${governs}:${release}`);
}

// ---- Leaving ----

let homes = 0;

/**
 * For the category the tab is in: leaving it, or closing the settings, drops a running try and lets go of the
 * microphone. Asked a moment later, since a window that grows or shrinks past a form's width draws the category anew,
 * which is no leaving.
 */
export function useLeaveEndsTrial(): void {
  useEffect(() => {
    homes++;
    return () => {
      homes--;
      queueMicrotask(() => {
        // `occupied` first: it is known without building the trial.
        if (homes === 0 && occupied.get() === 'trial') getAppTrial().abandon();
      });
    };
  }, []);
}
