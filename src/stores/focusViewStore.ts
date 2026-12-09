import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import { ServiceFactory } from '../services/ServiceFactory';
import { persistSetting } from '../services/persistSetting';
import {
  clampFocusView,
  FOCUS_DEFAULTS,
  FOCUS_STORAGE_KEY,
  type FocusSurface,
  type FocusViewSettings,
} from '../lib/view/focusView';

/**
 * The Focus view's settings, one object per surface (the main window and caption mode), each stored whole under its
 * own key. Detailed and Compact keep theirs in `conversationDisplayStore` and `subtitleStore`.
 */
interface FocusViewState {
  conversation: FocusViewSettings;
  subtitle: FocusViewSettings;
  /** Merges, clamps, stores and persists; rolls the surface back when the write fails. */
  update: (surface: FocusSurface, patch: Partial<FocusViewSettings>) => Promise<void>;
  /** Called once at boot (Home, and the extension's caption overlay). */
  hydrate: () => Promise<void>;
}

export const useFocusViewStore = create<FocusViewState>()(
  subscribeWithSelector((set, get) => ({
    conversation: { ...FOCUS_DEFAULTS.conversation },
    subtitle: { ...FOCUS_DEFAULTS.subtitle },

    update: async (surface, patch) => {
      const previous = get()[surface];
      const next = clampFocusView({ ...previous, ...patch }, surface);
      set({ [surface]: next } as Pick<FocusViewState, typeof surface>);
      const ok = await persistSetting(FOCUS_STORAGE_KEY[surface], next);
      // Only roll back what this write set: a later update may already have replaced it.
      if (!ok && get()[surface] === next) set({ [surface]: previous } as Pick<FocusViewState, typeof surface>);
    },

    hydrate: async () => {
      const svc = ServiceFactory.getSettingsService();
      const [main, caption] = await Promise.all([
        svc.getSetting(FOCUS_STORAGE_KEY.conversation, null as unknown),
        svc.getSetting(FOCUS_STORAGE_KEY.subtitle, null as unknown),
      ]);
      set({ conversation: clampFocusView(main, 'conversation'), subtitle: clampFocusView(caption, 'subtitle') });
    },
  })),
);

export const useFocusView = (surface: FocusSurface): FocusViewSettings => useFocusViewStore((s) => s[surface]);
export const useUpdateFocusView = () => useFocusViewStore((s) => s.update);
