import { GetSettingOptions, ISettingsService, SettingsOperationResult } from './interfaces/ISettingsService';
import i18n from '../locales';
import { reportWarning, describeCause } from '../lib/diagnostics/report';

/**
 * Unified Settings Service implementation
 * Uses Chrome Storage API for browser extensions and localStorage for Electron
 */
/**
 * Settings too large for `chrome.storage.sync` (8 KB an item, 120 writes a minute): the extension keeps them in
 * `chrome.storage.local`, which takes megabytes. The word list and the session background (spec §9). And what
 * belongs to this device alone and must not follow the account to another: the voice-only lease it holds
 * (`providers/soniox/voiceLeaseMemory.ts`), and the session presets, which hold word lists and device ids.
 */
const LOCAL_AREA_KEYS: ReadonlySet<string> = new Set(['settings.words', 'settings.sessionBackground', 'soniox.voiceOnlyLease', 'settings.sessionPresets']);

/** Which key a service uses (`lib/keys/types.ts`): a choice of this computer, as the presets that hold it are. */
const KEY_REFERENCE = /^settings\.\w+\.keyId$/;

/** The extension's storage area for `key`. */
// @ts-ignore - Chrome API is defined in global scope for extensions
const chromeArea = (key: string) => (LOCAL_AREA_KEYS.has(key) || KEY_REFERENCE.test(key) ? chrome.storage.local : chrome.storage.sync);

export class SettingsService implements ISettingsService {
  private readonly usesChromeStorage: boolean;
  
  constructor() {
    // Check if Chrome Storage API is available (browser extension environment)
    this.usesChromeStorage = typeof chrome !== 'undefined' && 
                             chrome?.storage?.sync !== undefined;
    
    console.info(`[Sokuji] [SettingsService] Using ${this.usesChromeStorage ? 'Chrome Storage' : 'localStorage'} for settings persistence`);
  }
  
  /**
   * Load a specific setting by key. A read that fails is reported and answers the default; asked `strict`, it rejects
   * instead and reports nothing (the caller does).
   */
  async getSetting<T>(key: string, defaultValue: T, options?: GetSettingOptions): Promise<T> {
    try {
      if (this.usesChromeStorage) {
        // Browser Extension: Use Chrome Storage API.
        //
        // `return await` for the same reason as setSetting below: a bare return
        // adopts the promise's rejection without passing through the catch, so a
        // synchronous throw in the executor would skip both the defaultValue
        // fallback and the report, and surface as an unhandled rejection in a
        // caller that reasonably assumed a getter with a default cannot fail.
        return await new Promise<T>((resolve, reject) => {
          // @ts-ignore - Chrome API is defined in global scope for extensions
          chromeArea(key).get(key, (result: Record<string, any>) => {
            // @ts-ignore - Chrome API is defined in global scope for extensions
            if (chrome.runtime.lastError) {
              // @ts-ignore - Chrome API is defined in global scope for extensions
              const reason: string = chrome.runtime.lastError?.message ?? 'unknown error';
              if (options?.strict) {
                reject(new Error(reason));
                return;
              }
              // One key shares the dedupe key with the rest: a storage backend
              // that is down fails for every key in the boot burst at once.
              reportWarning('SettingsService', `Could not read ${key}: ${reason}`, { dedupeKey: 'settings.get' });
              resolve(defaultValue);
            } else {
              resolve(result[key] !== undefined ? result[key] : defaultValue);
            }
          });
        });
      } else {
        // Electron: Use localStorage
        const value = localStorage.getItem(key);
        if (value !== null) {
          // setSetting stores strings as raw localStorage values. Return them
          // before JSON parsing so opaque values such as API keys "123456",
          // "true", or "null" do not change type across an app restart.
          if (typeof defaultValue === 'string') {
            return value as unknown as T;
          }
          try {
            return JSON.parse(value);
          } catch {
            // If parsing fails, return the raw string value
            return value as unknown as T;
          }
        }
        return defaultValue;
      }
    } catch (error) {
      if (options?.strict) throw error;
      reportWarning('SettingsService', `Could not read ${key}: ${describeCause(error)}`, { cause: error, dedupeKey: 'settings.get' });
      return defaultValue;
    }
  }
  
  /**
   * Save a specific setting by key
   */
  async setSetting<T>(key: string, value: T): Promise<SettingsOperationResult> {
    try {
      if (this.usesChromeStorage) {
        // Browser Extension: Use Chrome Storage API.
        //
        // `return await`, not a bare `return`: returning the promise from
        // inside `try` adopts its rejection WITHOUT passing through the catch
        // below, so a synchronous throw in the executor — `chrome.storage`
        // gone after "Extension context invalidated" — used to reject past a
        // signature that promises a result. Callers may not read
        // `result.success` AND catch; the contract has to be one of the two.
        return await new Promise<SettingsOperationResult>((resolve) => {
          // @ts-ignore - Chrome API is defined in global scope for extensions
          chromeArea(key).set({ [key]: value }, () => {
            // @ts-ignore - Chrome API is defined in global scope for extensions
            if (chrome.runtime.lastError) {
              resolve({
                success: false,
                // @ts-ignore - Chrome API is defined in global scope for extensions
                error: chrome.runtime.lastError.message || i18n.t('settings.failedToSaveSetting', { key })
              });
            } else {
              resolve({
                success: true,
                message: i18n.t('settings.settingSavedSuccessfully', { key })
              });
            }
          });
        });
      } else {
        // Electron: Use localStorage
        const stringValue = typeof value === 'string' ? value : JSON.stringify(value);
        localStorage.setItem(key, stringValue);
        return {
          success: true,
          message: i18n.t('settings.settingSavedSuccessfully', { key })
        };
      }
    } catch (error: any) {
      return {
        success: false,
        error: error.message || i18n.t('settings.failedToSaveSetting', { key })
      };
    }
  }

  /**
   * Save several settings at once: one `set` per storage area in the extension,
   * so a batch costs the write quota one operation per area, not one per key.
   */
  async setSettings(entries: Readonly<Record<string, unknown>>): Promise<SettingsOperationResult> {
    const keys = Object.keys(entries);
    try {
      if (this.usesChromeStorage) {
        const byArea = new Map<unknown, Record<string, unknown>>();
        for (const key of keys) {
          const area = chromeArea(key);
          byArea.set(area, { ...byArea.get(area), [key]: entries[key] });
        }
        for (const [area, items] of byArea) {
          // `return await` for the reason given in setSetting.
          const failure = await new Promise<string | undefined>((resolve) => {
            // @ts-ignore - Chrome API is defined in global scope for extensions
            (area as typeof chrome.storage.sync).set(items, () => {
              // @ts-ignore - Chrome API is defined in global scope for extensions
              const lastError = chrome.runtime.lastError;
              resolve(lastError ? lastError.message || i18n.t('settings.failedToSaveSetting', { key: Object.keys(items).join(', ') }) : undefined);
            });
          });
          if (failure !== undefined) return { success: false, error: failure };
        }
      } else {
        for (const key of keys) {
          const value = entries[key];
          localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
        }
      }
      return { success: true };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || i18n.t('settings.failedToSaveSetting', { key: keys.join(', ') })
      };
    }
  }

  /** Remove settings, as if never stored: from each key's own area in the extension. */
  async removeSettings(keys: readonly string[]): Promise<SettingsOperationResult> {
    try {
      if (!this.usesChromeStorage) {
        for (const key of keys) localStorage.removeItem(key);
        return { success: true };
      }
      const byArea = new Map<unknown, string[]>();
      for (const key of keys) byArea.set(chromeArea(key), [...(byArea.get(chromeArea(key)) ?? []), key]);
      for (const [area, names] of byArea) {
        const failure = await new Promise<string | undefined>((resolve) => {
          // @ts-ignore - Chrome API is defined in global scope for extensions
          (area as typeof chrome.storage.sync).remove(names, () => resolve(chrome.runtime.lastError ? chrome.runtime.lastError.message || 'unknown error' : undefined));
        });
        if (failure !== undefined) return { success: false, error: failure };
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: describeCause(error) };
    }
  }

  /**
   * Get the path to the settings file (if applicable to the platform)
   */
  async getSettingsPath(): Promise<{ configDir: string; configFile: string }> {
    if (this.usesChromeStorage) {
      // Browser extensions don't have access to the file system
      return { configDir: 'chrome-storage', configFile: 'sync-storage' };
    } else {
      // Electron uses localStorage, which is stored in the app's user data directory
      return { configDir: 'localStorage', configFile: 'Local Storage' };
    }
  }
}
