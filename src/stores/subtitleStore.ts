import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import { useShallow } from 'zustand/shallow';
import { ServiceFactory } from '../services/ServiceFactory';
import { viewState, type DisplayView } from '../lib/view/displayView';
import { persistSetting } from '../services/persistSetting';

// Mirror of settingsStore's DisplayMode — change both together.
export type DisplayMode = 'source' | 'translation' | 'both' | 'none';

export interface SubtitleWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SubtitleState {
  // Typography
  fontSize: number;            // clamped [FONT_SIZE_MIN, FONT_SIZE_MAX]
  /** Which of the three views draws this surface. */
  view: DisplayView;
  /** `view === 'compact'`: kept for its readers, and still written so an older version opens in the right view. */
  compactMode: boolean;
  // Background
  bgOpacity: number;           // clamped [BG_OPACITY_MIN, BG_OPACITY_MAX]
  bgColor: string;             // hex
  // Text colours
  sourceTextColor: string;
  translationTextColor: string;
  // Visual cue for newly-arrived items in the compact band (issue #236).
  // When false, the per-item fade-in + overlay animation is suppressed.
  newItemHighlightEnabled: boolean;
  showReadings: boolean;
  // Window/positioning (Electron path; extension surface ignores them)
  alwaysOnTop: boolean;
  positionLocked: boolean;
  windowBounds: SubtitleWindowBounds | null;
  // Subtitle-local display-mode filters — INDEPENDENT of MainPanel's copies.
  speakerDisplayMode: DisplayMode;
  participantDisplayMode: DisplayMode;
  /** The extension's content script was missing on the last attempt to enter subtitle mode (spec 2026-10-05 §3, priority 4). In memory only; cleared by the next successful entry or by the user. */
  entryHint: 'refresh' | null;

  // Actions (all async because persistence is async — matches existing pattern in settingsStore)
  setFontSize: (n: number) => Promise<void>;
  setView: (v: DisplayView) => Promise<void>;
  /** `setView(b ? 'compact' : 'expanded')`. */
  setCompactMode: (b: boolean) => Promise<void>;
  setBgOpacity: (n: number) => Promise<void>;
  setBgColor: (s: string) => Promise<void>;
  setSourceTextColor: (s: string) => Promise<void>;
  setTranslationTextColor: (s: string) => Promise<void>;
  setNewItemHighlightEnabled: (b: boolean) => Promise<void>;
  setShowReadings: (b: boolean) => Promise<void>;
  toggleAlwaysOnTop: () => Promise<void>;
  togglePositionLocked: () => Promise<void>;
  saveWindowBounds: (b: SubtitleWindowBounds) => Promise<void>;
  setSpeakerDisplayMode: (m: DisplayMode) => Promise<void>;
  setParticipantDisplayMode: (m: DisplayMode) => Promise<void>;
  setEntryHint: (hint: 'refresh' | null) => void;

  // Hydration (called once at app boot — see Task 5)
  hydrate: () => Promise<void>;
}

// ──────────── Default colors (exported for popover preset wiring) ────────────
export const SUBTITLE_DEFAULT_BG_COLOR = '#000000';
export const SUBTITLE_DEFAULT_SOURCE_TEXT_COLOR = '#ffffff';
export const SUBTITLE_DEFAULT_TRANSLATION_TEXT_COLOR = '#9ad0ff';

const DEFAULTS = {
  fontSize: 24,
  view: 'expanded' as DisplayView,
  compactMode: false,
  bgOpacity: 80,
  bgColor: SUBTITLE_DEFAULT_BG_COLOR,
  sourceTextColor: SUBTITLE_DEFAULT_SOURCE_TEXT_COLOR,
  translationTextColor: SUBTITLE_DEFAULT_TRANSLATION_TEXT_COLOR,
  newItemHighlightEnabled: true,
  showReadings: false,
  alwaysOnTop: false,
  positionLocked: false,
  windowBounds: null as SubtitleWindowBounds | null,
  speakerDisplayMode: 'both' as DisplayMode,
  participantDisplayMode: 'both' as DisplayMode,
  entryHint: null as 'refresh' | null,
};

export const FONT_SIZE_MIN = 12;
export const FONT_SIZE_MAX = 64;
const BG_OPACITY_MIN = 0;
const BG_OPACITY_MAX = 100;

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

const KEY = (suffix: string) => `settings.common.subtitle.${suffix}`;

// Persistence helper — keeps each setter compact. The former local body caught
// a rejection but never read `result.success`, so the failure the service
// actually reports was dropped; `persistSetting` owns both channels.
async function persist(keySuffix: string, value: unknown): Promise<{ ok: boolean }> {
  return { ok: await persistSetting(KEY(keySuffix), value) };
}

export const useSubtitleStore = create<SubtitleState>()(
  subscribeWithSelector((set, get) => ({
    ...DEFAULTS,

    setFontSize: async (n) => {
      const clamped = clamp(Math.round(n), FONT_SIZE_MIN, FONT_SIZE_MAX);
      const previous = get().fontSize;
      set({ fontSize: clamped });
      const { ok } = await persist('fontSize', clamped);
      if (!ok) set({ fontSize: previous });
    },
    setView: async (v) => {
      const previous = { view: get().view, compactMode: get().compactMode };
      const next = { view: v, compactMode: v === 'compact' };
      set(next);
      // The view first: with no view stored, the next start reads the compact switch, so it is written only once the
      // view is. The switch is only for older versions; its own failure is reported by persist and changes nothing here.
      const { ok } = await persist('view', v);
      if (!ok) {
        if (get().view === v) set(previous);
        return;
      }
      await persist('compactMode', next.compactMode);
    },
    setCompactMode: (b) => get().setView(b ? 'compact' : 'expanded'),
    setBgOpacity: async (n) => {
      const clamped = clamp(Math.round(n), BG_OPACITY_MIN, BG_OPACITY_MAX);
      const previous = get().bgOpacity;
      set({ bgOpacity: clamped });
      const { ok } = await persist('bgOpacity', clamped);
      if (!ok) set({ bgOpacity: previous });
    },
    setBgColor: async (s) => {
      const previous = get().bgColor;
      set({ bgColor: s });
      const { ok } = await persist('bgColor', s);
      if (!ok) set({ bgColor: previous });
    },
    setSourceTextColor: async (s) => {
      const previous = get().sourceTextColor;
      set({ sourceTextColor: s });
      const { ok } = await persist('sourceTextColor', s);
      if (!ok) set({ sourceTextColor: previous });
    },
    setTranslationTextColor: async (s) => {
      const previous = get().translationTextColor;
      set({ translationTextColor: s });
      const { ok } = await persist('translationTextColor', s);
      if (!ok) set({ translationTextColor: previous });
    },
    setNewItemHighlightEnabled: async (b) => {
      const previous = get().newItemHighlightEnabled;
      set({ newItemHighlightEnabled: b });
      const { ok } = await persist('newItemHighlightEnabled', b);
      if (!ok) set({ newItemHighlightEnabled: previous });
    },
    setShowReadings: async (b) => {
      const previous = get().showReadings;
      set({ showReadings: b });
      const { ok } = await persist('showReadings', b);
      if (!ok) set({ showReadings: previous });
    },
    toggleAlwaysOnTop: async () => {
      const previous = get().alwaysOnTop;
      const next = !previous;
      set({ alwaysOnTop: next });
      // Apply to the live window (always-on-top is a native window property
      // only the main process can set); persistence keeps it for the next
      // window creation. Dynamic import so this lightweight store doesn't
      // statically pull the Electron/Extension surface graph. Roll back on
      // persistence failure.
      const { getSubtitleSurface } = await import('../components/Subtitle/surfaces/getSubtitleSurface');
      await getSubtitleSurface().setAlwaysOnTop(next);
      const { ok } = await persist('alwaysOnTop', next);
      if (!ok) {
        set({ alwaysOnTop: previous });
        await getSubtitleSurface().setAlwaysOnTop(previous);
      }
    },
    togglePositionLocked: async () => {
      const previous = get().positionLocked;
      const next = !previous;
      set({ positionLocked: next });
      const { ok } = await persist('positionLocked', next);
      if (!ok) set({ positionLocked: previous });
    },
    saveWindowBounds: async (b) => {
      const previous = get().windowBounds;
      set({ windowBounds: b });
      const { ok } = await persist('windowBounds', b);
      if (!ok) set({ windowBounds: previous });
    },
    setSpeakerDisplayMode: async (m) => {
      const previous = get().speakerDisplayMode;
      set({ speakerDisplayMode: m });
      const { ok } = await persist('speakerDisplayMode', m);
      if (!ok) set({ speakerDisplayMode: previous });
    },
    setParticipantDisplayMode: async (m) => {
      const previous = get().participantDisplayMode;
      set({ participantDisplayMode: m });
      const { ok } = await persist('participantDisplayMode', m);
      if (!ok) set({ participantDisplayMode: previous });
    },
    setEntryHint: (hint) => set({ entryHint: hint }),

    hydrate: async () => {
      const svc = ServiceFactory.getSettingsService();
      const [
        fontSize, compactMode, storedView, bgOpacity, bgColor,
        sourceTextColor, translationTextColor, newItemHighlightEnabled,
        alwaysOnTop, positionLocked, windowBounds,
        speakerDisplayMode, participantDisplayMode, showReadings,
      ] = await Promise.all([
        svc.getSetting(KEY('fontSize'), DEFAULTS.fontSize),
        svc.getSetting(KEY('compactMode'), DEFAULTS.compactMode),
        svc.getSetting<unknown>(KEY('view'), null),
        svc.getSetting(KEY('bgOpacity'), DEFAULTS.bgOpacity),
        svc.getSetting(KEY('bgColor'), DEFAULTS.bgColor),
        svc.getSetting(KEY('sourceTextColor'), DEFAULTS.sourceTextColor),
        svc.getSetting(KEY('translationTextColor'), DEFAULTS.translationTextColor),
        svc.getSetting(KEY('newItemHighlightEnabled'), DEFAULTS.newItemHighlightEnabled),
        svc.getSetting(KEY('alwaysOnTop'), DEFAULTS.alwaysOnTop),
        svc.getSetting(KEY('positionLocked'), DEFAULTS.positionLocked),
        svc.getSetting<SubtitleWindowBounds | null>(KEY('windowBounds'), DEFAULTS.windowBounds),
        svc.getSetting<DisplayMode>(KEY('speakerDisplayMode'), DEFAULTS.speakerDisplayMode),
        svc.getSetting<DisplayMode>(KEY('participantDisplayMode'), DEFAULTS.participantDisplayMode),
        svc.getSetting(KEY('showReadings'), DEFAULTS.showReadings),
      ]);
      set({
        fontSize: clamp(Math.round(fontSize), FONT_SIZE_MIN, FONT_SIZE_MAX),
        ...viewState(storedView, compactMode),
        bgOpacity: clamp(Math.round(bgOpacity), BG_OPACITY_MIN, BG_OPACITY_MAX),
        bgColor,
        sourceTextColor,
        translationTextColor,
        newItemHighlightEnabled,
        alwaysOnTop,
        positionLocked,
        windowBounds,
        speakerDisplayMode,
        participantDisplayMode,
        showReadings,
      });
    },
  })),
);

// ──────────── Selector hooks ────────────
export const useSubtitleFontSize = () => useSubtitleStore((s) => s.fontSize);
export const useSubtitleCompactMode = () => useSubtitleStore((s) => s.compactMode);
export const useSubtitleView = () => useSubtitleStore((s) => s.view);
export const useSubtitleBgOpacity = () => useSubtitleStore((s) => s.bgOpacity);
export const useSubtitleBgColor = () => useSubtitleStore((s) => s.bgColor);
export const useSubtitleSourceTextColor = () => useSubtitleStore((s) => s.sourceTextColor);
export const useSubtitleTranslationTextColor = () => useSubtitleStore((s) => s.translationTextColor);
export const useSubtitleNewItemHighlightEnabled = () =>
  useSubtitleStore((s) => s.newItemHighlightEnabled);
export const useSubtitleShowReadings = () => useSubtitleStore((s) => s.showReadings);
export const useSubtitleAlwaysOnTop = () => useSubtitleStore((s) => s.alwaysOnTop);
export const useSubtitlePositionLocked = () => useSubtitleStore((s) => s.positionLocked);
export const useSubtitleWindowBounds = () => useSubtitleStore((s) => s.windowBounds);
export const useSubtitleSpeakerDisplayMode = () => useSubtitleStore((s) => s.speakerDisplayMode);
export const useSubtitleParticipantDisplayMode = () => useSubtitleStore((s) => s.participantDisplayMode);
export const useSubtitleEntryHint = () => useSubtitleStore((s) => s.entryHint);

// Convenience snapshot reader (mirrors useSubtitleSettings from v1).
// useShallow keeps the returned object reference stable across renders when
// the individual fields haven't changed — avoids re-render loops in consumers.
export const useSubtitleSettings = () =>
  useSubtitleStore(
    useShallow((s) => ({
      fontSize: s.fontSize,
      view: s.view,
      compactMode: s.compactMode,
      bgOpacity: s.bgOpacity,
      bgColor: s.bgColor,
      sourceTextColor: s.sourceTextColor,
      translationTextColor: s.translationTextColor,
      alwaysOnTop: s.alwaysOnTop,
      positionLocked: s.positionLocked,
      windowBounds: s.windowBounds,
    })),
  );

// Action hooks
export const useSetSubtitleFontSize = () => useSubtitleStore((s) => s.setFontSize);
export const useSetSubtitleCompactMode = () => useSubtitleStore((s) => s.setCompactMode);
export const useSetSubtitleView = () => useSubtitleStore((s) => s.setView);
export const useSetSubtitleBgOpacity = () => useSubtitleStore((s) => s.setBgOpacity);
export const useSetSubtitleBgColor = () => useSubtitleStore((s) => s.setBgColor);
export const useSetSubtitleSourceTextColor = () => useSubtitleStore((s) => s.setSourceTextColor);
export const useSetSubtitleTranslationTextColor = () => useSubtitleStore((s) => s.setTranslationTextColor);
export const useSetSubtitleNewItemHighlightEnabled = () =>
  useSubtitleStore((s) => s.setNewItemHighlightEnabled);
export const useSetSubtitleShowReadings = () => useSubtitleStore((s) => s.setShowReadings);
export const useToggleSubtitleAlwaysOnTop = () => useSubtitleStore((s) => s.toggleAlwaysOnTop);
export const useToggleSubtitlePositionLocked = () => useSubtitleStore((s) => s.togglePositionLocked);
export const useSaveSubtitleWindowBounds = () => useSubtitleStore((s) => s.saveWindowBounds);
export const useSetSubtitleSpeakerDisplayMode = () => useSubtitleStore((s) => s.setSpeakerDisplayMode);
export const useSetSubtitleParticipantDisplayMode = () => useSubtitleStore((s) => s.setParticipantDisplayMode);
export const useSetSubtitleEntryHint = () => useSubtitleStore((s) => s.setEntryHint);
