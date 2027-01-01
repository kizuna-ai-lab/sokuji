/**
 * What the Trial tab reads of the page's trial. The trial changes with every event of a running try, many times a
 * second, so nothing here subscribes to the whole of it: the tab follows its phase and what it keeps, and the running
 * try is looked at twice a second.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { create, useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { currentAuth } from '../../app/currentAuth';
import { occupied } from '../../app/occupied';
import { getAppSession } from '../../app/session';
import { getAppTrial, trialRefusal, trialSides, type TrialRefusal } from '../../app/trial';
import type { LegName } from '../../lib/conversation/types';
import type { LatencyGoverns } from '../../lib/run/types';
import { readShapeFromStores } from '../../lib/session/appShape';
import { usePresetStore } from '../../lib/presets/store';
import { settingId, tunableSettings, type TunableSetting } from '../../lib/trial/sharedSettings';
import { buildTimeline, type Timeline } from '../../lib/trial/timeline';
import type { Recording, TrialState, Try } from '../../lib/trial/types';
import useAudioStore from '../../stores/audioStore';
import { useLineUpStore } from '../../stores/lineUpStore';
import { useProviderStore } from '../../stores/providerStore';
import { useRoutingStore } from '../../stores/routingStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useSmartTurnStore } from '../../stores/smartTurnStore';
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
  /** Where the timeline of one try was scrolled to. */
  place: { tryId: number | null; fromMs: number };
  /** The block or cut picked on a try, by its item's key. */
  picked: { tryId: number; key: string } | null;
}

const START: TrialView = { side: 'speaker', zoom: null, place: { tryId: null, fromMs: 0 }, picked: null };

/** Outside the tab, which is unmounted while another is open: the way to a setting and back loses nothing. */
export const useTrialView = create<TrialView>(() => START);

/** Tests: as on a fresh page. */
export const resetTrialView = (): void => useTrialView.setState(START, true);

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

/** A running try, else the last one; null before the first. */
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
  return useMemo(() => {
    if (running && live) return live;
    const recording = last && recordings.find((r) => r.id === last.recordingId);
    return recording ? { t: last, recording, running: false } : null;
  }, [running, live, last, recordings]);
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
  const shape = readShapeFromStores(currentAuth() ?? { signedIn: false, getToken: async () => null });
  if (!shape?.legs.includes(t.side)) return 'unknown';
  const of = tunableSettings(shape, t.side).filter((s) => s.governs === governs && settingId(s) in t.plan.settings && (!release || s.whileHeld === 'release'));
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
