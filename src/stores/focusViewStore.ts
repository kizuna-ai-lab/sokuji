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
  /** Applies the patch to the stored object (clamped), persists it, and shows it; shows what is stored when the write fails. */
  update: (surface: FocusSurface, patch: Partial<FocusViewSettings>) => Promise<void>;
  /** Called once at boot (Home, and the extension's caption overlay). */
  hydrate: () => Promise<void>;
}

/** Each surface's writes run one after another, so each reads what the one before it stored. */
const writes: Record<FocusSurface, Promise<void>> = {
  conversation: Promise.resolve(),
  subtitle: Promise.resolve(),
};

export const useFocusViewStore = create<FocusViewState>()(
  subscribeWithSelector((set, get) => ({
    conversation: { ...FOCUS_DEFAULTS.conversation },
    subtitle: { ...FOCUS_DEFAULTS.subtitle },

    update: (surface, patch) => {
      const setSurface = (value: FocusViewSettings) => set({ [surface]: value } as Pick<FocusViewState, typeof surface>);
      const previous = get()[surface];
      const shown = clampFocusView({ ...previous, ...patch }, surface);
      setSurface(shown);
      const write = async () => {
        // The patch goes onto what is stored, not onto this window's copy: in the extension the side panel and the
        // caption overlay each hold one, and writing a whole stale copy would put back what the other changed.
        // A strict read: a failed one throws rather than answer with the default, which would reset every field.
        let stored: FocusViewSettings = previous;
        try {
          stored = clampFocusView(await ServiceFactory.getSettingsService()
            .getSetting(FOCUS_STORAGE_KEY[surface], null as unknown, { strict: true }), surface);
        } catch {
          // Unreadable: write onto this window's copy, as before.
        }
        const next = clampFocusView({ ...stored, ...patch }, surface);
        const ok = await persistSetting(FOCUS_STORAGE_KEY[surface], next);
        // Only touch what this update set: a later one may already have replaced it, and will settle it itself.
        if (get()[surface] !== shown) return;
        // Failed, it shows what is stored: an earlier change that also failed is not kept on screen.
        setSurface(ok ? next : stored);
      };
      writes[surface] = writes[surface].then(write);
      return writes[surface];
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
