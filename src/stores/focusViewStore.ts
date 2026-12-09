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
  /**
   * Applies the patch to the stored object (clamped), persists it, and shows it. When the stored object cannot be read,
   * nothing is written; then, or when the write fails, it shows what is known to be stored.
   */
  update: (surface: FocusSurface, patch: Partial<FocusViewSettings>) => Promise<void>;
  /** Called once at boot (Home, and the extension's caption overlay). */
  hydrate: () => Promise<void>;
}

/** Each surface's writes run one after another, so each reads what the one before it stored. */
const writes: Record<FocusSurface, Promise<void>> = {
  conversation: Promise.resolve(),
  subtitle: Promise.resolve(),
};
/** Each surface's changes still being written. */
const pending: Record<FocusSurface, number> = { conversation: 0, subtitle: 0 };
/**
 * Each surface's settings as last known to be stored, while its changes are being written: taken when the first of
 * them starts, then what each write reads and stores. Shown when a change cannot be read onto or saved.
 */
const confirmed: Partial<Record<FocusSurface, FocusViewSettings>> = {};
/** Counts each surface's changes, so that a load still on its way does not replace one made meanwhile. */
const changes: Record<FocusSurface, number> = { conversation: 0, subtitle: 0 };

export const useFocusViewStore = create<FocusViewState>()(
  subscribeWithSelector((set, get) => ({
    conversation: { ...FOCUS_DEFAULTS.conversation },
    subtitle: { ...FOCUS_DEFAULTS.subtitle },

    update: (surface, patch) => {
      const setSurface = (value: FocusViewSettings) => set({ [surface]: value } as Pick<FocusViewState, typeof surface>);
      const current = get()[surface];
      if (pending[surface] === 0) confirmed[surface] = current;
      pending[surface] += 1;
      changes[surface] += 1;
      const shown = clampFocusView({ ...current, ...patch }, surface);
      setSurface(shown);
      // Only touch what this change set: a later one may already have replaced it, and will settle it itself.
      const settle = (value: FocusViewSettings) => { if (get()[surface] === shown) setSurface(value); };
      const write = async () => {
        // The patch goes onto what is stored, not onto this window's copy: in the extension the side panel and the
        // caption overlay each hold one, and writing a whole stale copy would put back what the other changed.
        // A strict read: a failed one throws rather than answer with the default, which would reset every field.
        let stored: FocusViewSettings;
        try {
          stored = clampFocusView(await ServiceFactory.getSettingsService()
            .getSetting(FOCUS_STORAGE_KEY[surface], null as unknown, { strict: true }), surface);
        } catch {
          // Unreadable: nothing is written (this window's copy may be stale), and what was last known stands.
          settle(confirmed[surface]!);
          return;
        }
        confirmed[surface] = stored;
        const next = clampFocusView({ ...stored, ...patch }, surface);
        if (await persistSetting(FOCUS_STORAGE_KEY[surface], next)) confirmed[surface] = next;
        // Failed, it shows what is stored: an earlier change that also failed is not kept on screen.
        settle(confirmed[surface]!);
      };
      writes[surface] = writes[surface].then(write).finally(() => { pending[surface] -= 1; });
      return writes[surface];
    },

    hydrate: async () => {
      const svc = ServiceFactory.getSettingsService();
      const before = { ...changes };
      const [main, caption] = await Promise.all([
        svc.getSetting(FOCUS_STORAGE_KEY.conversation, null as unknown),
        svc.getSetting(FOCUS_STORAGE_KEY.subtitle, null as unknown),
      ]);
      // A surface changed while this load was on its way keeps that change: its write already went onto what is stored.
      const loaded: Partial<Pick<FocusViewState, FocusSurface>> = {};
      if (changes.conversation === before.conversation) loaded.conversation = clampFocusView(main, 'conversation');
      if (changes.subtitle === before.subtitle) loaded.subtitle = clampFocusView(caption, 'subtitle');
      set(loaded);
    },
  })),
);

export const useFocusView = (surface: FocusSurface): FocusViewSettings => useFocusViewStore((s) => s[surface]);
export const useUpdateFocusView = () => useFocusViewStore((s) => s.update);
