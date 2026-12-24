// Settings service interface definition
export interface SettingsOperationResult {
  success: boolean;
  message?: string;
  error?: string;
}

export interface ApiKeyValidationResult {
  valid: boolean | null;
  message: string;
  validating?: boolean;
  hasRealtimeModel?: boolean;
}

export interface GetSettingOptions {
  /**
   * Reject when the storage cannot be read, instead of reporting it and answering the default. For a caller that
   * must tell "nothing stored" from "could not read", and reports the failure itself. A key never stored still
   * answers the default.
   */
  strict?: boolean;
}

export interface ISettingsService {
  /**
   * Load a specific setting by key
   * @param key The setting key to retrieve
   * @param defaultValue Default value if the setting doesn't exist, or (unless strict) can't be read
   */
  getSetting<T>(key: string, defaultValue: T, options?: GetSettingOptions): Promise<T>;
  
  /**
   * Save a specific setting by key
   * @param key The setting key to save
   * @param value The value to save
   */
  /**
   * Resolves a result; does not reject. Callers read `result.success` — or,
   * better, go through `persistSetting`, which owns both that check and the
   * reporting. (`loadAllSettings`/`saveAllSettings` used to sit here too and
   * were removed: no caller ever used either.)
   */
  setSetting<T>(key: string, value: T): Promise<SettingsOperationResult>;

  /**
   * Save several settings in one batch: in the extension one write per storage area, so it counts
   * against the sync write quota once per area. Resolves a result; does not reject. The first failure
   * ends the batch and is the result.
   */
  setSettings(entries: Readonly<Record<string, unknown>>): Promise<SettingsOperationResult>;
  
  /** Remove settings, as if never stored. Resolves a result; does not reject. */
  removeSettings(keys: readonly string[]): Promise<SettingsOperationResult>;

  /**
   * Get the path to the settings file (if applicable to the platform)
   */
  getSettingsPath(): Promise<{ configDir: string; configFile: string }>;
}
