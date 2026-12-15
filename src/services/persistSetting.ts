/**
 * The one way a store writes a setting.
 *
 * Before this seam, 31 call sites across `audioStore`, `settingsStore`,
 * `subtitleStore` and `conversationDisplayStore` each did their own version of
 *
 *     service.setSetting(key, value).catch(e => console.error('...', e))
 *
 * which got the responsibility exactly backwards: none of them read
 * `result.success`, so the failure `setSetting` actually reports — a quota
 * error, `chrome.runtime.lastError` — was dropped at every one of them, while
 * the `.catch` they did write guarded a rejection that only the extension build
 * could produce (and only because of the un-awaited promise fixed in
 * `SettingsService.setSetting`).
 *
 * So the seam owns both channels and the call sites own neither. A failed write
 * means the user's change is live in memory but gone on restart, which is worth
 * one line in the panel — and exactly one, per key: a settings backend that is
 * down fails for every key at once, and one line per attempt would bury the
 * session's real events.
 */
import { ServiceFactory } from './ServiceFactory';
import { reportWarning, describeCause } from '../lib/diagnostics/report';

export interface PersistOptions {
  /**
   * Suppress the panel entry.
   *
   * For writes the user did not ask for and cannot retry — the one-off blanking
   * of legacy keys during migration. The console line still fires.
   */
  silent?: boolean;
}

type WrittenListener = (key: string, value: unknown) => void;

const listeners = new Set<WrittenListener>();

/**
 * Hear every setting that reached storage through this seam, one call per key.
 * The session presets use it to learn what the user changed. A write that
 * failed is not announced: the stored value did not change.
 *
 * @returns the function that uninstalls the listener.
 */
export function onSettingWritten(listener: WrittenListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The writes under way, so a caller can wait for storage to catch up. */
const underWay = new Set<Promise<unknown>>();

function track<T>(write: Promise<T>): Promise<T> {
  underWay.add(write);
  // `finally` returns a new promise; the write itself never rejects, so the
  // tracked one is safe to leave unhandled.
  void write.finally(() => underWay.delete(write));
  return write;
}

/**
 * Resolves once no write is under way, including one that starts while it
 * waits. Never rejects.
 */
export async function settled(): Promise<void> {
  while (underWay.size) await Promise.all([...underWay]);
}

function announce(entries: Readonly<Record<string, unknown>>): void {
  for (const [key, value] of Object.entries(entries)) {
    for (const listener of [...listeners]) {
      try {
        listener(key, value);
      } catch (error) {
        // A listener is not the write: the value is stored either way.
        reportWarning('Settings', `A settings listener failed on ${key}: ${describeCause(error)}`, {
          cause: error,
          dedupeKey: 'persist:listener',
        });
      }
    }
  }
}

/**
 * Write one setting. Never rejects, so a fire-and-forget call cannot become an
 * unhandled rejection.
 *
 * @returns whether the value reached storage.
 */
export function persistSetting<T>(
  key: string,
  value: T,
  options?: PersistOptions,
): Promise<boolean> {
  return track(writeOne(key, value, options));
}

async function writeOne<T>(key: string, value: T, options?: PersistOptions): Promise<boolean> {
  let detail: string | undefined;

  try {
    const result = await ServiceFactory.getSettingsService().setSetting(key, value);
    // A stubbed service (`vi.fn()` with no return) resolves undefined. Treating
    // that as a failure would fill unrelated suites with warnings about a
    // service that is not under test.
    if (result === undefined || result.success) {
      announce({ [key]: value });
      return true;
    }
    detail = result.error || 'unknown error';
  } catch (error) {
    detail = describeCause(error);
  }

  if (!options?.silent) {
    reportWarning('Settings', `Could not save ${key}: ${detail}`, { dedupeKey: `persist:${key}` });
  }
  return false;
}

/**
 * Write several settings as one batch: one storage write per area, so applying
 * a preset costs the extension's write quota a call or two rather than one per
 * key. Never rejects. A failure is one warning for the whole batch.
 *
 * @returns whether the batch reached storage.
 */
export function persistSettings(entries: Readonly<Record<string, unknown>>): Promise<boolean> {
  return track(writeMany(entries));
}

async function writeMany(entries: Readonly<Record<string, unknown>>): Promise<boolean> {
  const count = Object.keys(entries).length;
  if (count === 0) return true;

  let detail: string | undefined;
  try {
    const result = await ServiceFactory.getSettingsService().setSettings(entries);
    if (result === undefined || result.success) {
      announce(entries);
      return true;
    }
    detail = result.error || 'unknown error';
  } catch (error) {
    detail = describeCause(error);
  }

  reportWarning('Settings', `Could not save ${count} settings: ${detail}`, { dedupeKey: 'persist:batch' });
  return false;
}
