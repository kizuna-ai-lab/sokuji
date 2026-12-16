# Session presets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Named, user-made presets of everything on "Session and audio" and "Word list and background", recorded as
the user changes settings and switched with one click from both pages' title row and the main screen's footer.

**Architecture:** A key list built from the provider registry plus a fixed list of store keys says what a preset
holds. Every write that reaches storage is announced by the `persistSetting` seam; the preset store records the
announced keys into the current preset (debounced read-modify-write of one local-storage value). Switching first waits
for every write still under way (so nothing of the old preset lands later), writes the preset's differing values in one
batch, and then asks each store to read storage again, the way start-up does; Start waits until the switch is done.

**Tech Stack:** React 18, zustand, TypeScript, Vitest + Testing Library, SCSS (compiled-CSS assertions with `sass`),
`@floating-ui/react`, i18next (30 catalogs in `src/locales/*/translation.json`).

**Spec:** `docs/superpowers/specs/2026-12-15-session-presets-design.md` (owner-approved 2026-12-16: footer button A1
only, no empty-state buttons; settings control in the title row of both pages).

## Global Constraints

- Storage: one value `settings.sessionPresets` = `{ version: 1, current: string | null, presets: [{ id, name, values }] }`,
  kept in `LOCAL_AREA_KEYS` (extension `chrome.storage.local`, never synced).
- A preset holds what the two pages change, minus credentials (spec §4). Never a credential, never a key from
  `credentials.keys` or its `storedAt` place, never the Kizuna sign-in.
- Provider fields shown on other pages are not in presets: `local_native` `asrDevice`, `translationDevice`,
  `ttsDevice`, `ttsVoice`, `liveText`, `removeFillers` (Local models and storage); `volcengine_ast2` and `palabraai`
  `authMode` (Accounts); `soniox` `region` (Accounts: an own Soniox key works in one region, and the region follows the
  key, `SonioxKeyForm.tsx:3-5`). Every other provider field is in, `kizunaai_soniox` `region` included.
- A provider value in a preset is the value the provider uses: its settings after its own `migrate` (legacy global
  instructions, the old notes model), never the raw stored key, so a preset made before a provider stored its own
  value keeps what the user had.
- Names: trimmed, 1 to 40 characters, duplicates allowed. At most 20 presets: 20 presets with long word lists stay
  well inside `localStorage` (about 5 MB) and `chrome.storage.local` (10 MB).
- The batch makes one `set` call per storage area; Chrome counts each `set` as one write operation against
  `MAX_WRITE_OPERATIONS_PER_MINUTE` (120) and `_PER_HOUR` (1800) of `storage.sync` (storage API reference, checked
  2026-12-16). The presets value lives in `storage.local`, which has no write-rate limit.
- Switching is refused while a session is not idle (`useLineUpStore.getState().locked`, the line-up's lock); every
  picker is disabled then. While a switch is under way (`usePresetStore` `busy`), Start is disabled and
  `session.start` does nothing, so a session never starts on half-applied settings.
- Two open copies of the app (side panels in two tabs) share storage: each records into its own current preset; a
  switch made in one shows in the other when it is opened again (known limit, not synced live).
- Apply writes only keys whose value differs from the value in effect, in one batch; a default is written as an explicit
  value; no key is ever removed.
- A failed write is reported once in the panel (`reportWarning`, as `persistSetting` does); the preset is still current.
- The footer button: 28px high, 6px radius, 1px `vars.$border-strong`, transparent, hover
  `color-mix(in srgb, vars.$overlay-fg 10%, transparent)`, text 12px `vars.$text-secondary`, chevron on the right and
  always shown, max-width 180px; no accent colour, no shadow; shown only with two or more presets; its menu opens upward
  in `mode-device-popover` classes.
- Interface text in all 30 catalogs; new keys under `sessionPresets.*`. Chinese (zh_CN) copy as the owner saw it on the
  rules page (Task 5 lists it).
- Analytics carry counts only: never a preset name or a setting value.
- Commits stay local on `feat/session-presets`; no push and no PR without the owner's OK.

## Review Focus

1. **Switching to a preset that recorded a default** (a setting never stored when it was made), after one where the
   user changed it: the app must show the default, not keep the previous preset's in-memory value. `refreshDevices`
   keeps memory when it reads `null` for passthrough and noise suppression, so the key list's fallbacks must be the
   stores' effective defaults, never `null` (Task 2 pins the fallbacks; Task 4's round-trip test pins the behaviour).
2. **A switch while a provider load is still running** (the Line-up page loads every own-key provider directly,
   `LineUpCategory.tsx:186-187`; so do `useProviderEntry`, the device pages, notes and Soniox voice): a load that began
   reading before the switch must not land the old values afterwards (Task 3, the provider store's reload generation).
3. **A setting written just before a switch** (a slider let go, a speed change still queued, a line-up choice still
   saving): it is recorded into the old preset and lands before the new values, never after them and never in the new
   preset (Task 4, in-flight test).
4. **Devices after a switch**: the preset's saved microphone, output and application are chosen, not the ones the
   previous preset had selected; a saved device that is not plugged in falls to the default and stays saved (Task 3,
   the re-read mode of `refreshDevices`).
5. **Two open copies of the app** (side panels in two tabs) recording at once: neither may drop the other's new preset or
   rename (Task 4, read-modify-write test).

---

## File structure

| File | Responsibility |
|---|---|
| `src/services/interfaces/ISettingsService.ts` | + `setSettings(entries)` |
| `src/services/SettingsService.ts` | batch write; `settings.sessionPresets` in `LOCAL_AREA_KEYS` |
| `src/services/persistSetting.ts` | + `persistSettings(entries)`, `onSettingWritten(listener)`, `settled()` |
| `src/lib/presets/keys.ts` (new) | the key list with fallbacks; `isPresetKey`; exclusions |
| `src/lib/presets/values.ts` (new) | read values, compare, diff, parse the stored list, clean a name |
| `src/lib/presets/store.ts` (new) | `usePresetStore`: list, create, rename, remove, switch; the recorder |
| `src/lib/presets/summary.ts` (new) | mode and language summary of a preset or of the live settings |
| `src/lib/language/pairDirection.ts` (new) | the arrow rule the footer and the summary share |
| `src/stores/providerStore.ts` | + `reload()`, a reload generation for loads under way, `readStoredSettings(p)` |
| `src/stores/lineUpStore.ts` | + `reload()`, `saved()` |
| `src/stores/settingsStore.ts` | + `reloadSessionFields()`, `speedSaved()`; `setProvider` through `persistSetting` |
| `src/stores/audioStore.ts` | export defaults and keys; `refreshDevices({ reread: true })`; participant app key fix |
| `src/app/loadStores.ts` | + `reloadSessionStores()` |
| `src/app/session.ts`, `src/components/MainPanel/MainPanel.tsx` | Start waits while a switch is under way |
| `src/routes/Home.tsx` | load the presets at start-up |
| `src/components/SessionPresets/*` (new) | title-row control, shared menu, name and delete popover, styles |
| `src/components/SettingsPage/SettingsPage.tsx` | title row holds the control on `lineup` and `words` |
| `src/components/SettingsPage/categories.ts` | navigation target `session-presets` |
| `src/components/MainPanel/panel/PresetFooterButton.tsx` (new) | the footer button and its upward menu |
| `src/components/MainPanel/panel/PanelFooter.tsx`, `MainPanel.tsx`, `MainPanel.scss`, `WaveformStrip.tsx` | preset slot, two-row narrow footer |
| `src/lib/analytics.ts`, `docs/ANALYTICS_EVENTS.md` | two count-only events |
| `src/locales/*/translation.json` | `sessionPresets.*` |

---

## Phase 1 (Tasks 1 to 3 are independent and may run in parallel)

### Task 1: Batch write and the written-setting signal

**Files:**
- Modify: `src/services/interfaces/ISettingsService.ts`, `src/services/SettingsService.ts`, `src/services/persistSetting.ts`, `src/stores/settingsStore.ts:495-509`
- Modify (their `vi.mock` of `persistSetting` gains the new exports: `persistSettings: vi.fn(async () => true)`,
  `onSettingWritten: vi.fn(() => () => {})`, `settled: vi.fn(async () => {})`): `src/components/History/HistoryList.test.tsx`,
  `src/components/History/RecordPage.test.tsx`, `src/components/SettingsPage/LineUpCategory.test.tsx`,
  `src/components/Settings/sections/SystemAudioSection.test.tsx`, `src/components/Settings/turnDetection/TurnDetectionControls.test.tsx`,
  `src/providers/localInference/LocalInferenceTurnDetection.test.tsx`, `src/providers/local_native/LocalNativeTurnDetection.test.tsx`,
  `src/stores/turnDetectionStore.test.ts`
- Test: `src/services/SettingsService.test.ts`, `src/services/persistSetting.test.ts`

**Interfaces:**
- Produces:
  - `ISettingsService.setSettings(entries: Readonly<Record<string, unknown>>): Promise<SettingsOperationResult>` — resolves, never rejects.
  - `persistSettings(entries: Readonly<Record<string, unknown>>): Promise<boolean>` in `persistSetting.ts`.
  - `onSettingWritten(listener: (key: string, value: unknown) => void): () => void` in `persistSetting.ts`; the return uninstalls.
  - `settled(): Promise<void>` in `persistSetting.ts` — resolves once no `persistSetting` or `persistSettings` call is
    under way (one started while it waits is waited for too), never rejects.
  - `LOCAL_AREA_KEYS` contains `'settings.sessionPresets'`.

- [ ] **Step 1: Write the failing tests**

In `SettingsService.test.ts` (reuse its chrome and localStorage fakes):

```ts
it('writes a batch with one set per storage area in the extension', async () => {
  await service.setSettings({ 'audio.mode': 'both', 'settings.words': { version: 1, entries: [] }, 'settings.sessionPresets': { version: 1, current: null, presets: [] } });
  expect(chrome.storage.sync.set).toHaveBeenCalledTimes(1);
  expect(chrome.storage.sync.set).toHaveBeenCalledWith({ 'audio.mode': 'both' }, expect.any(Function));
  expect(chrome.storage.local.set).toHaveBeenCalledTimes(1);
  expect(Object.keys(chrome.storage.local.set.mock.calls[0][0]).sort()).toEqual(['settings.sessionPresets', 'settings.words']);
});
it('answers the first lastError of a batch as the failure', async () => { /* sync.set sets lastError 'QUOTA_BYTES quota exceeded' → { success: false, error: 'QUOTA_BYTES quota exceeded' } */ });
it('writes a batch in Electron as setSetting writes each value', async () => {
  await service.setSettings({ 'audio.mode': 'both', 'audio.isMicMuted': true });
  expect(localStorage.getItem('audio.mode')).toBe('both');      // a string stays raw
  expect(localStorage.getItem('audio.isMicMuted')).toBe('true'); // others JSON
});
it('an empty batch writes nothing and succeeds', ...);
```

In `persistSetting.test.ts` (extend the mock with `setSettings`):

```ts
it('tells a listener each key that reached storage', async () => {
  const heard: Array<[string, unknown]> = [];
  const off = onSettingWritten((k, v) => heard.push([k, v]));
  await persistSetting('audio.mode', 'both');
  setSetting.mockResolvedValue({ success: false, error: 'x' });
  await persistSetting('audio.otherSide', 'beside');
  off();
  await persistSetting('audio.isMicMuted', true);
  expect(heard).toEqual([['audio.mode', 'both']]);
});
it('a batch tells the listener every key once it lands', ...);          // persistSettings({a:1,b:2}) → [['a',1],['b',2]]
it('a failed batch files one warning and tells no listener', ...);    // panel() has exactly one 'Could not save 2 settings: …'
it('a listener that throws does not fail the write', ...);            // resolves true
it('settled waits for every write under way, and for one started meanwhile', async () => {
  let release!: () => void;
  setSetting.mockImplementationOnce(() => new Promise((r) => { release = () => r({ success: true }); }));
  void persistSetting('audio.mode', 'both');
  let done = false;
  const waiting = settled().then(() => { done = true; });
  await Promise.resolve();
  expect(done).toBe(false);
  release();
  await waiting;
  expect(done).toBe(true);
});
it('settled resolves at once with nothing under way', ...);
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/services/SettingsService.test.ts src/services/persistSetting.test.ts`
Expected: FAIL (`setSettings is not a function`, `onSettingWritten` not exported).

- [ ] **Step 3: Implement**

- `SettingsService.setSettings`: extension: split by `chromeArea(key)`, one `set` per non-empty area, awaited in turn,
  same `lastError` handling and `return await` shape as `setSetting`; Electron: the same stringify rule as `setSetting`
  per key, inside one try. Add `'settings.sessionPresets'` to `LOCAL_AREA_KEYS` and to its comment (the presets hold
  word lists and device ids: local, never synced).
- `persistSetting.ts`: a module `Set` of listeners; after a write that reached storage, call each listener per key in
  a `try`, a throw reported with `reportWarning('Settings', …, { dedupeKey: 'persist:listener' })`.
  `persistSettings`: empty → `true`; failure → one `reportWarning('Settings', \`Could not save ${n} settings: ${detail}\`, { dedupeKey: 'persist:batch' })`.
  `settled`: a module `Set` of the writes under way (each call adds its promise, removes it when it settles);
  `while (set.size) await Promise.all([...set])`.
- `settingsStore.setProvider`: replace the direct `service.setSetting('settings.common.provider', …)` with
  `await persistSetting('settings.common.provider', provider)` (spec §5.2; `uiLanguage` is not a preset key and stays).

- [ ] **Step 4: Run the tests and the settings store suite**

Run: `npx vitest run src/services src/stores src/components/History src/components/SettingsPage src/components/Settings src/providers/localInference src/providers/local_native`
Expected: PASS (the eight suites that mock `persistSetting` still load).

- [ ] **Step 5: Commit**

```bash
git add src/services src/stores src/components src/providers
git commit -m "feat(settings): batch write and the written-setting signal for session presets"
```

### Task 2: What a preset holds

**Files:**
- Create: `src/lib/presets/keys.ts`, `src/lib/presets/keys.test.ts`, `src/lib/presets/classified.test.ts`
- Modify: `src/stores/audioStore.ts` (export `STORAGE_KEYS`, `outletKey`, new `AUDIO_SETTING_DEFAULTS` used by the initial state), `src/stores/settingsStore.ts` (export `defaultCommonSettings`), `src/stores/lineUpStore.ts` (export `PROVIDER_KEY`), `src/stores/providerStore.ts` (export `PAIR_KEYS`), `src/stores/turnModeStore.ts` (export `KEY` as `TURN_MODE_KEY`), `src/stores/routingStore.ts` (export `PARTICIPANT_SPEECH`, `MEETING`)

**Interfaces:**
- Consumes: `PROVIDERS` (`src/providers/registry.ts`), `OUTLET_NAMES` (`src/lib/audio/outlets.ts`),
  `TURN_DETECTION_DEFAULTS`, `TURN_DETECTION_PREFIX`, `LEGACY_TURN_DETECTION_FIELDS` (`src/lib/turn/turnDetectionSettings.ts`),
  `DEFAULT_PUSH_KEY`, `PUSH_KEY`, `LINEUP_KEY`, `WORDS_KEY`, `BACKGROUND_KEY`.
- Produces (`src/lib/presets/keys.ts`):
  - `interface PresetKey { key: string; fallback: unknown; owner?: { provider: AnyProvider; field: string } }` — `fallback` is the value the app uses when nothing is stored, read with the same default the store reads it with (a string key has a string fallback, so Electron's `getSetting` returns it raw; `audio.outlet.<name>.device` is read with `null`). `owner` is set on provider keys: Task 4 reads those through the provider's `migrate`.
  - `OTHER_PAGE_FIELDS: Readonly<Record<string, readonly string[]>>` — exactly the Global Constraints list, by provider id.
  - `presetKeys(providers?: readonly AnyProvider[]): readonly PresetKey[]` — default `PROVIDERS`, memoized for the default.
  - `isPresetKey(key: string): boolean`
  - `PRESET_EXCLUDED_KEYS: ReadonlySet<string>`, `PRESET_EXCLUDED_PREFIXES: readonly string[]`

The fixed keys and their fallbacks (the stores' effective defaults; import each from its store, never repeat a literal
the store already exports):

| Keys | Fallback |
|---|---|
| `audio.mode`, `audio.otherSide` | `'speaker'`, `'meeting'` |
| `settings.common.sourceLanguage`, `.targetLanguage` | `''` |
| `settings.lineup`, `settings.common.provider` | `null`, `''` (both readers take `''` as nothing stored: the settings store falls to OpenAI, the line-up store works nothing out; `'openai'` would make a switch work out an OpenAI line-up) |
| `settings.common.textOnly`, `settings.routing.participantSpeech` | `defaultCommonSettings.textOnly`, `null` |
| `settings.common.turnMode`, `settings.common.pushKey` | `'auto'`, `DEFAULT_PUSH_KEY` |
| `settings.turnDetection.<field>` for each field of `LEGACY_TURN_DETECTION_FIELDS` | `TURN_DETECTION_DEFAULTS[field]` |
| `settings.notes.live`, `settings.notes.afterSession` | `defaultCommonSettings.liveNotes`, `.notesAfterSession` |
| `audio.selectedInputDeviceId`, `audio.selectedMonitorDeviceId`, `audio.selectedParticipantAppKey` | `''` |
| `audio.outlet.<name>.device`, `.channel` for each `OUTLET_NAMES` | `null` (`setOutletDevice` writes `null` for the default, `audioStore.ts:416`), `'auto'` |
| `audio.isMicMuted`, `audio.isParticipantMuted`, `audio.isMonitorMuted` | `false`, `false`, `true` |
| `audio.noiseSuppressionMode`, `audio.echoCancellationMode` | `'enhanced'`, `'all'` |
| `audio.isRealVoicePassthroughEnabled`, `audio.realVoicePassthroughVolume` | `false`, `0.2` |
| `audio.webgpuHallucinationFilter` (now on the Line-up tab's transcription card, so the §4 rule includes it) | `true` |
| `settings.common.playbackSpeedMode`, `.autoMaxSpeed`, `.fixedSpeed`, `.keepReplayAudio` | `defaultCommonSettings.*` |
| `settings.words`, `settings.sessionBackground` | `null`, `''` |

Audio fallbacks come from `AUDIO_SETTING_DEFAULTS` (exported by `audioStore.ts` and spread into its initial state, so
the two cannot drift). Provider keys: for each provider, `settings.<p.settings.key>.<field>` for each field of
`p.settings.defaults` not in `OTHER_PAGE_FIELDS[p.id]` and not in `p.credentials.keys`, fallback
`p.settings.defaults[field]`, `owner: { provider: p, field }`; a key two providers share is listed once (first provider
wins).

- [ ] **Step 1: Write the failing tests**

`keys.test.ts`:

```ts
it('holds the fixed keys of spec §4 with the stores\' defaults', () => {
  const byKey = new Map(presetKeys().map((k) => [k.key, k.fallback]));
  expect(byKey.get('audio.mode')).toBe('speaker');
  expect(byKey.get('audio.isMonitorMuted')).toBe(true);
  expect(byKey.get('audio.realVoicePassthroughVolume')).toBe(0.2);
  expect(byKey.get('audio.outlet.them.device')).toBeNull();
  expect(byKey.get('settings.common.provider')).toBe('');
  expect(byKey.get('settings.turnDetection.threshold')).toBe(TURN_DETECTION_DEFAULTS.threshold);
  expect(byKey.has('settings.words')).toBe(true);
  expect(byKey.has('audio.webgpuHallucinationFilter')).toBe(true);
});
it('never holds a null fallback where the store keeps its memory on null', () => {
  for (const key of ['audio.isRealVoicePassthroughEnabled', 'audio.realVoicePassthroughVolume', 'audio.noiseSuppressionMode', 'audio.otherSide', 'audio.mode'])
    expect(presetKeys().find((k) => k.key === key)?.fallback).not.toBeNull();
});
it('gives every string-valued key a string fallback', ...); // device ids, app key, pair, push key, mode; not the outlet devices (null)
it('marks every provider key with its provider and field, and no fixed key', ...);
it('holds provider fields from the registry, without credentials or other pages', () => {
  expect(isPresetKey('settings.kizunaSoniox.region')).toBe(true);
  expect(isPresetKey('settings.soniox.region')).toBe(false);          // own key: the region follows the key (Accounts)
  expect(isPresetKey('settings.localInference.selections')).toBe(true);
  expect(isPresetKey('settings.openaiText.notesModel')).toBe(true);
  expect(isPresetKey('settings.soniox.apiKey')).toBe(false);
  expect(isPresetKey('settings.compatibleText.baseUrl')).toBe(false);
  expect(isPresetKey('settings.localNative.asrDevice')).toBe(false);
  expect(isPresetKey('settings.palabraai.authMode')).toBe(false);
});
it('covers a provider added later without touching this module', () => {
  const extra = { ...PROVIDERS[0], id: 'later', settings: { ...PROVIDERS[0].settings, key: 'later', defaults: { speed: 1 } }, credentials: { keys: ['apiKey'] } } as AnyProvider;
  expect(presetKeys([...PROVIDERS, extra]).some((k) => k.key === 'settings.later.speed' && k.fallback === 1)).toBe(true);
});
it('lists a shared provider key once', ...);
it('excludes one-time flags, the dev routing switch and the presets themselves', () => {
  for (const key of ['audio.bothPopoverSeen', 'audio.participantTapAudioSeen', 'settings.notes.explained', 'settings.notes.liveExplained', 'settings.routing.meeting', 'settings.sessionPresets', 'audio.isInputDeviceOn'])
    expect(isPresetKey(key)).toBe(false);
});
```

`classified.test.ts` (spec §4: "a test fails when a key written by a control on the two pages is neither included nor
deliberately excluded"):

```ts
// 1. Every provider field is classified. A field added to a provider fails here until it is put in the provider's
//    INCLUDED list below (it is drawn on the two pages) or in OTHER_PAGE_FIELDS (it is drawn elsewhere).
const INCLUDED: Record<string, readonly string[]> = { /* every RELEASED and DEV_ONLY provider id → its included fields, written out */ };
it.each(PROVIDERS.map((p) => [p.id, p] as const))('classifies every field of %s', (id, p) => {
  const fields = Object.keys(p.settings.defaults as object).sort();
  expect([...(INCLUDED[id] ?? []), ...(OTHER_PAGE_FIELDS[id] ?? [])].sort()).toEqual(fields);
});
it('names only real fields in OTHER_PAGE_FIELDS', ...);
// 2. Every storage key the app's code names is classified: a preset key, an excluded key or prefix, or a credential.
it('classifies every storage key named in src', () => {
  const unclassified = storageKeyLiterals().filter((k) => !isPresetKey(k) && !PRESET_EXCLUDED_KEYS.has(k)
    && !PRESET_EXCLUDED_PREFIXES.some((p) => k.startsWith(p)) && !isCredentialKey(k));
  expect(unclassified).toEqual([]);
});
it('excludes nothing it also includes', ...);
```

`storageKeyLiterals()` (in the test file): walk `src` with `node:fs` (skip `*.test.*`, `src/locales`, `__tests__`),
and in files that mention `getSetting`, `setSetting` or `persistSetting`, collect quoted literals matching
`/(?<!\bt\(\s*)['"]((?:audio|settings|soniox)\.[A-Za-z][\w.]*)['"]/g` (the look-behind drops translation keys such as
`t('settings.failedToSaveSetting')`). `isCredentialKey(k)`: `k` is `settings.<p.settings.key or p.credentials.storedAt.key or a fallback>.<a credentials.keys entry>`
for some provider.

`PRESET_EXCLUDED_KEYS` is built by running the scan: each entry carries a one-line comment group. Known groups:
one-time flags (`audio.bothPopoverSeen`, `audio.participantTapAudioSeen`, `settings.notes.explained`,
`settings.notes.liveExplained`); legacy keys (`audio.isNoiseSuppressEnabled`, `audio.isInputDeviceOn`,
`audio.isMonitorDeviceOn`, `audio.isSystemAudioCaptureEnabled`); development (`settings.routing.meeting`); this
device only (`soniox.voiceOnlyLease`); the presets (`settings.sessionPresets`); General and Display
(`settings.common.uiLanguage`, `uiMode`, `theme`, `diagnosticLogs`, `shareUsageData`, `autoSaveOnStop`, the
`segmentation*` keys, `speakerDisplayMode`, `participantDisplayMode`). Whole stores of other pages go in
`PRESET_EXCLUDED_PREFIXES` by their prefix (subtitle, conversation display, focus view, new-item highlight, setup,
feature prompts, VB-Cable): read each store's key constant to get it.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/lib/presets`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/lib/presets/keys.ts` and the exports listed under Files**

`AUDIO_SETTING_DEFAULTS = { mode, otherSide, isMicMuted, isMonitorMuted, isParticipantMuted, noiseSuppressionMode,
echoCancellationMode, isRealVoicePassthroughEnabled, realVoicePassthroughVolume, webgpuHallucinationFilter }` with
today's initial values (`audioStore.ts:313-326`), spread into the store's initial state.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/lib/presets src/stores/audioStore`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/presets src/stores
git commit -m "feat(presets): the keys a session preset holds, classified against the code"
```

### Task 3: Each store reads its settings again

**Files:**
- Modify: `src/stores/providerStore.ts`, `src/stores/lineUpStore.ts`, `src/stores/settingsStore.ts`, `src/stores/audioStore.ts:527-720`, `src/app/loadStores.ts`
- Test: `src/stores/providerStore.test.ts`, `src/stores/lineUpStore.test.ts`, `src/stores/settingsStore.reload.test.ts` (new), `src/stores/audioStore.test.ts`, `src/app/loadStores.test.ts`

**Interfaces:**
- Produces:
  - `readStoredSettings(p: AnyProvider): Promise<Record<string, unknown>>` exported from `providerStore.ts` — `p`'s
    settings exactly as `load` makes them (each field with its default, legacy keys, then `p.settings.migrate` with the
    stored credentials), nothing set, nothing written. `load` and `reload` use it, so the three cannot read differently.
  - `ProviderStore.reload(): Promise<void>` — first starts a new reload generation, then waits for every `load` still
    under way, then for each loaded provider (the store's own `loadedProviders`) reads `readStoredSettings(p)` and the
    global pair, keeps its credentials, sets `intent` from the stored pair (`null` when both are empty), derives every
    loaded entry's pair again, forgets each provider's readiness, and drops `unsaved` entries for the reloaded keys (an
    old failed write must not be written again over the new values by a later `flush`). Nothing is written.
  - `ProviderStore.load(p)` keeps its guard (an entry already there stays), and in addition: a load whose reads began
    before the latest reload generation reads again before it lands, so a direct `load(p)` from a page
    (`LineUpCategory.tsx:186-187`, `useProviderEntry.ts:50`, `DeviceCategories.tsx:26`, `NativeModelsGroup.tsx:34`,
    `lineUpStore.ts:158`, `appNotes.ts:62`, `sonioxVoiceAccount.ts:33`) never lands values from before a switch.
  - `LineUpStore.reload(): Promise<boolean>` — `false` and nothing changed while `locked` or while a line-up is being
    replaced (`replacing > 0`); otherwise it reads both keys first, then decides as `load` does (factor `load`'s body
    after its reads into one function both call) with `stored`/`unstoredProvider` taken as unset; the line-up shown
    changes once, from the old to the new (no empty state in between); `true`.
  - `LineUpStore.saved(): Promise<void>` — resolves when the queued choices (`pending`) and a migration write under way
    have settled.
  - `SettingsStore.reloadSessionFields(): Promise<void>` — reads again, with `loadSettings`' defaults and normalisation, only `provider`, `textOnly`, `keepReplayAudio`, the three speed keys (`normalizeSpeed`), `notesAfterSession`, `liveNotes`. It does not re-apply the logs or usage switches, the theme or the interface language (answers spec §9: `loadSettings` itself is not called again). The legacy `localNative` slice is not read again: nothing outside the store reads it.
  - `speedSaved(): Promise<void>` exported from `settingsStore.ts` — resolves when every speed field's queued write
    (`speedWrites[field].tail`, `settingsStore.ts:455-469`) has settled.
  - `AudioStore.refreshDevices(options?: { reread?: boolean })` — `reread: true` is a switch's re-read: the devices are
    listed with `{ warmUp: false }` and without `isLoading` (no spinner on the refresh buttons); `chooseInput` and
    `chooseOutput` get `currentId: null`, so the saved device wins over the one the previous preset selected (a saved
    one not plugged in falls to the default and stays saved); `selectedParticipantSource` is set to
    `DEFAULT_PARTICIPANT_SOURCE` before `setParticipantSources`, so the saved application key decides. Without it,
    `refreshDevices` behaves as today.
  - `refreshDevices` sets `persistedParticipantAppKey` to the saved key also when it is `''` (today it keeps the previous one, so a preset with no application chosen would keep the other preset's).
  - `reloadSessionStores(): Promise<boolean>` in `src/app/loadStores.ts` — first awaits every load in `lineUpLoads`;
    then, in this order (spec §5.3.3), each step's failure reported as `loadSessionStores` reports it
    (`reportWarning('AppSession', …, { dedupeKey: 'reload:<what>' })`) and the next step still run:
    `reloadSessionFields()`; `useAudioStore.getState().refreshDevices({ reread: true })`; `loadTurnMode(service)`;
    `loadTurnDetection(service)`; `useRoutingStore.getState().load()`; `useLineUpStore.getState().reload()`;
    `useProviderStore.getState().reload()`; `loadLineUpProvidersReported(presentProviders())` (loads what the new
    line-up names); `useWordList.getState().load()`; then for each loaded Soniox provider (`soniox`,
    `kizunaai_soniox`), `void reconcileSonioxVoiceField(p, asSonioxRegion(entry.settings.region), currentAuth)` (a custom
    voice recorded under another account or key is checked, as after a region change, `regionChange.ts:52`). `true`
    when every step succeeded and the line-up reload answered `true`.

- [ ] **Step 1: Write the failing tests** (Map-backed fake service as in `lineUpStore.test.ts:3-24`)

```ts
// providerStore
it('reload reads settings and the pair again over a loaded entry, keeping credentials', async () => {
  await store.load(p);                       // stored: voice 'a', pair en→ja, apiKey 'k'
  stored.set('settings.x.voice', 'b'); stored.set('settings.common.targetLanguage', 'fr');
  await store.reload();
  expect(store.entries[p.id].settings).toMatchObject({ voice: 'b' });
  expect(store.intent).toEqual({ source: 'en', target: 'fr' });
  expect(store.entries[p.id].credentials).toEqual({ apiKey: 'k' });
  expect(store.readiness[p.id]).toEqual(UNKNOWN);
});
it('reload does not write anything', ...);                  // setSetting not called
it('a flush after reload does not write back an old failed value', ...);
it('a load that began reading before a reload lands the values stored after it', async () => {
  // getSetting for settings.x.voice answers 'a' only after a gate; start store.load(p); store 'b'; store.reload(); open the gate
  // → entries[p.id].settings.voice === 'b'
});
it('readStoredSettings answers the migrated settings and sets nothing', async () => {
  stored.set('settings.common.systemInstructions', 'Be brief');   // the old global value; openai never stored its own
  expect((await readStoredSettings(openai)).systemInstructions).toBe('Be brief');
  expect(store.entries.openai).toBeUndefined();
});

// lineUpStore
it('reload uses the stored line-up as stored', ...);
it('reload works the line-up out again when none is stored', ...); // stored lineup null, provider 'soniox' → line-up for soniox, stored true after migrate
it('reload changes the line-up shown once, with no empty state between', ...); // subscribe: every lineUp seen is the old or the new
it('reload is refused while locked', async () => { store.setLocked(true); expect(await store.reload()).toBe(false); expect(store.lineUp).toBe(before); });
it('saved waits for a choice still being saved', ...);

// settingsStore
it('reloadSessionFields reads the session fields again and leaves the rest', async () => {
  stored.set('settings.common.textOnly', true); stored.set('settings.common.theme', 'light');
  await useSettingsStore.getState().reloadSessionFields();
  expect(useSettingsStore.getState().textOnly).toBe(true);
  expect(useSettingsStore.getState().theme).not.toBe('light');
});

// audioStore (extend the existing refreshDevices tests; listAudioDevices and listSystemAudioSources mocked as they are there)
it('a re-read selects the saved microphone and output over the ones selected before', async () => {
  // mic-a selected; store audio.selectedInputDeviceId = 'mic-b' (listed); refreshDevices({ reread: true }) → selectedInputDevice.deviceId === 'mic-b'
});
it('a re-read with a saved device not plugged in uses the default and keeps the id saved', ...); // savedInputDeviceId === 'gone', selected = default
it('a re-read picks the saved application, or the whole system when none is saved', ...);       // app A selected, key '' stored → DEFAULT_PARTICIPANT_SOURCE
it('a re-read does not spin the refresh buttons or warm up the microphone', ...);                // isLoading never true; listAudioDevices called with { warmUp: false }
it('a plain refresh keeps the current device as today', ...);

// loadStores
it('reloadSessionStores waits for a provider load under way before reading again', async () => {
  // start loadLineUpProviders with a getSetting that resolves late; call reloadSessionStores; resolve; the entry holds the value written after the load began
});
it('reloadSessionStores runs every step even when one fails, and answers false', ...); // routing load rejects → word list still loaded, one warning, false
it('reloadSessionStores answers false when the line-up could not be read again', ...);  // lineUp locked
it('reloadSessionStores checks a loaded Soniox provider\'s custom voice', ...);         // reconcileSonioxVoiceField mocked: called with kizunaai_soniox and its region
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/stores/providerStore.test.ts src/stores/lineUpStore.test.ts src/stores/audioStore.test.ts src/app/loadStores.test.ts src/stores/settingsStore`
Expected: FAIL (`reload is not a function`, …).

- [ ] **Step 3: Implement**

`providerStore`: move `load`'s reads (values, credentials, legacy, then `migrate`) into `readStoredSettings` and the
pair reads beside it. The generation: a module counter `reloads`; `load` notes it before reading and, when it changed
by the time the reads finish, reads again (a loop, since another reload may come meanwhile); the store keeps the set of
loads under way for `reload` to wait on. `reloadSessionStores` lives beside `loadSessionStores`, so `lineUpLoads` and
`loadLineUpProvidersReported` stay unexported.

The other automatic writers (Edge's voice pick in `SettingsInitializer`, the microphone `setMode` picks, the audio
store's start-up migrations) need nothing more after a switch (spec §9): they run on their own triggers, as after
start-up, and what they write is recorded into the current preset like any other write. Soniox's voice check is the
one that would not run on its own (it waits for an account change), hence the last step above.

- [ ] **Step 4: Run the store and app suites**

Run: `npx vitest run src/stores src/app`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/stores src/app
git commit -m "feat(presets): stores read their session settings again after a preset is applied"
```

## Phase 2

### Task 4: The preset store

**Files:**
- Create: `src/lib/presets/values.ts`, `src/lib/presets/values.test.ts`, `src/lib/presets/store.ts`, `src/lib/presets/store.test.ts`
- Modify: `src/routes/Home.tsx`, `src/lib/analytics.ts`, `docs/ANALYTICS_EVENTS.md`, `src/app/session.ts:611-614`, `src/components/MainPanel/MainPanel.tsx:417`
- Test: also `src/app/session.test.ts`

**Interfaces:**
- Consumes: Task 1 `persistSetting`, `persistSettings`, `onSettingWritten`, `settled`; Task 2 `presetKeys`, `isPresetKey`, `PresetKey.owner`; Task 3 `reloadSessionStores` (answers `boolean`), `readStoredSettings`, `speedSaved`, `useLineUpStore.getState().saved()`; `useLineUpStore.getState().locked`.
- Produces (`values.ts`):
  - `readValues(keys: readonly PresetKey[], service: Pick<ISettingsService, 'getSetting'>): Promise<Record<string, unknown>>` — a fixed key's stored value, or its fallback; a provider key (`owner` set) is the field of `readStoredSettings(owner.provider)`, read once per provider (the value the provider uses, migration included).
  - `sameValue(a: unknown, b: unknown): boolean` — structural equality, object key order ignored.
  - `changedValues(values: Readonly<Record<string, unknown>>, inEffect: Readonly<Record<string, unknown>>, keys: readonly PresetKey[]): Record<string, unknown>` — the entries of `values` for keys in `keys` that are not `sameValue` with `inEffect`; keys absent from `values` are left out (a setting added later keeps its current value).
  - `parseStoredPresets(raw: unknown): StoredPresets` — anything that is not version 1 with an array of `{ id: string, name: string, values: object }` answers the empty list; a `current` naming no preset answers `null`.
  - `cleanName(name: string): string | null` — trimmed; `null` when empty or longer than 40.
- Produces (`store.ts`):
  - `PRESETS_KEY = 'settings.sessionPresets'`, `MAX_PRESETS = 20`, `RECORD_DEBOUNCE_MS = 300`
  - `interface SessionPreset { id: string; name: string; values: Record<string, unknown> }`
  - `interface StoredPresets { version: 1; current: string | null; presets: SessionPreset[] }`
  - `type PresetResult = 'done' | 'locked' | 'invalid' | 'full' | 'missing' | 'failed'`
  - `type PresetSurface = 'settings' | 'footer'`
  - `usePresetStore` with state `{ loaded: boolean; current: string | null; presets: readonly SessionPreset[]; busy: boolean }` and
    `load(): Promise<void>`, `create(name: string): Promise<PresetResult>`, `rename(id: string, name: string): Promise<PresetResult>`,
    `remove(id: string): Promise<PresetResult>`, `switchTo(id: string, surface: PresetSurface): Promise<PresetResult>`.
  - `flushRecording(): Promise<void>`

Behaviour (spec §5):
- `load` installs the recorder once (`onSettingWritten`), then reads the list. The recorder keeps a `Map` of pending
  `key → { value, presetId }` for preset keys only, `presetId` being this copy's `current` when the write was heard
  (a write heard with none current, after `load`, is dropped; one heard before `load` finishes is tagged when it
  finishes), and flushes `RECORD_DEBOUNCE_MS` after the last one. A flush: read the list from storage
  (`parseStoredPresets`), put each pending value into the preset it is tagged with (a preset deleted meanwhile takes
  nothing), skip values `sameValue` with what that preset holds, and when anything changed write the list with
  `persistSetting(PRESETS_KEY, …)`, leaving the stored `current` and every other preset as stored; set the state from
  what was read or written.
- Every action first awaits `flushRecording()`, then reads the list from storage, changes it, writes it, sets state
  (read-modify-write, so another open copy's change survives).
- `create`: `cleanName` → `'invalid'`; 20 presets → `'full'`; `values = await readValues(presetKeys(), service)`;
  `id = crypto.randomUUID()`; append; `current = id`. Settings do not change. Event `session_preset_created { preset_count }`.
- `rename`: `cleanName` → `'invalid'`; missing → `'missing'`.
- `remove`: missing → `'missing'`; removing the current one sets `current: null`; settings do not change.
- `switchTo`, in this order: `'locked'` when the line-up store is locked, `'missing'` when the id is not in the list
  (nothing written either way); `busy` true, set before the first `await`, and false in a `finally`; wait for the
  old preset's writes: `await Promise.all([speedSaved(), useLineUpStore.getState().saved()])`, then `await settled()`,
  then `await flushRecording()` (they record into the old preset by their tag, and land before anything below); make
  the preset current and write the list; `inEffect = await readValues(...)`;
  `ok = await persistSettings(changedValues(preset.values, inEffect, presetKeys()))`; `reloaded = await reloadSessionStores()`;
  event `session_preset_switched { preset_count, surface }`; `'done'`, or `'failed'` when the batch did not land or
  `reloaded` is false (the preset stays current; the warning is already filed). The batch's own writes are heard
  tagged with the new preset and equal what it holds, so they record nothing.
- Start waits while `busy`: `session.start` returns at once while `usePresetStore.getState().busy`, and `MainPanel`
  passes `canStart={subtitle.canStart && !presetBusy}`.
- `Home.tsx`: `void usePresetStore.getState().load()` before `refreshDevices` and `loadSettings` start.
- `analytics.ts`: `'session_preset_created': { preset_count: number }` and
  `'session_preset_switched': { preset_count: number; surface: 'settings' | 'footer' }`, documented in
  `docs/ANALYTICS_EVENTS.md` beside `lineup_changed` (counts only; never names or values).

- [ ] **Step 1: Write the failing tests** (`store.test.ts` with the Map-backed fake service; `reloadSessionStores`
  mocked in the first group, real in the round-trip group with the real stores)

```ts
it('create snapshots every preset key, defaults where nothing is stored, and changes no setting', async () => {
  stored.set('audio.mode', 'both');
  expect(await usePresetStore.getState().create('  Meeting ')).toBe('done');
  const [p] = usePresetStore.getState().presets;
  expect(p.name).toBe('Meeting');
  expect(p.values['audio.mode']).toBe('both');
  expect(p.values['audio.isMonitorMuted']).toBe(true);            // never stored: the default
  expect(usePresetStore.getState().current).toBe(p.id);
  expect(setSetting.mock.calls.map(([k]) => k)).toEqual([PRESETS_KEY]);
});
it('refuses an empty name, a 41-character name and a 21st preset', ...);
it('records a preset key written while a preset is current, after the debounce', async () => {
  vi.useFakeTimers(); /* create; persistSetting('audio.otherSide','beside'); advance 300 ms; flushRecording() */
  expect(presetOf('Meeting').values['audio.otherSide']).toBe('beside');
});
it('records nothing for a key that is not a preset key, or with no preset current', ...);
it('switching writes only what differs, then reads the stores again', async () => {
  /* A: mode both; B: mode speaker, all else equal → switchTo(B) writes { 'audio.mode': 'speaker' } in one setSettings call; reloadSessionStores called once */
});
it('switching is refused during a session and writes nothing', ...);   // useLineUpStore.setState({ locked: true })
it('a failed batch answers failed, files one warning, and keeps the preset current', ...);
it('deleting the current preset leaves the settings and makes none current', ...);
it('a write by another open copy survives this copy\'s recording', async () => {
  /* create A here; another copy appends B straight into stored PRESETS_KEY; record a key here; flush → stored list holds A (updated) and B */
});
it('reads a stored list that is not one this version wrote as empty, and does not write over it on load', ...);
it('a value written just before a switch is recorded into the old preset and lands before the new values', async () => {
  // A current; useSettingsStore.getState().setFixedSpeed(1.5) (its write held at a gate); switchTo(B) without awaiting;
  // open the gate → A.values['settings.common.fixedSpeed'] === 1.5; B's value unchanged; the last stored fixedSpeed is B's
});
it('a write heard with no preset current is not recorded later into a new one', ...);
it('the snapshot holds a provider\'s migrated value, not the default', async () => {
  stored.set('settings.common.systemInstructions', 'Be brief');   // openai never stored its own
  await usePresetStore.getState().create('A');
  expect(presetOf('A').values['settings.openai.systemInstructions']).toBe('Be brief');
});
it('answers failed when the stores could not all be read again', ...);  // reloadSessionStores mocked to answer false
it('is busy for the whole switch and not after', ...);
// session.test.ts
it('start does nothing while a preset switch is under way', ...);        // usePresetStore.setState({ busy: true }) → runner.start not called

// Round trip with the real stores (Review Focus 1). Device lists mocked as audioStore.test.ts does (listAudioDevices,
// listSystemAudioSources); passthrough on in A, never stored when B was made.
it('switching back and forth shows each preset\'s values, defaults included', async () => {
  await usePresetStore.getState().create('B');            // nothing stored: B holds passthrough false, noise 'enhanced'
  await usePresetStore.getState().create('A');            // A is current
  useAudioStore.getState().toggleRealVoicePassthrough();  // recorded into A: true
  useAudioStore.getState().setNoiseSuppressionMode('off');
  await flushRecording();
  await usePresetStore.getState().switchTo(idOf('B'), 'settings');
  expect(useAudioStore.getState().isRealVoicePassthroughEnabled).toBe(false);
  expect(useAudioStore.getState().noiseSuppressionMode).toBe('enhanced');
  await usePresetStore.getState().switchTo(idOf('A'), 'settings');
  expect(useAudioStore.getState().isRealVoicePassthroughEnabled).toBe(true);
  expect(useAudioStore.getState().noiseSuppressionMode).toBe('off');
});
```

`values.test.ts`: `sameValue` (object key order, arrays, nested), `changedValues` (absent keys left out, unknown keys
ignored), `parseStoredPresets` (garbage, wrong version, dangling `current`), `cleanName` (trim, 40 / 41).

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/lib/presets`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `values.ts`, `store.ts`, the `Home.tsx` line and the two events**

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/lib/presets src/lib/analytics src/routes src/app/session.test.ts src/components/MainPanel`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/presets src/routes/Home.tsx src/lib/analytics.ts docs/ANALYTICS_EVENTS.md src/app/session.ts src/app/session.test.ts src/components/MainPanel/MainPanel.tsx
git commit -m "feat(presets): the preset store: create, rename, delete, switch, and recording as settings are written"
```

## Phase 3 (Task 5, then Task 6: both add catalog keys)

### Task 5: The control in the settings title row

**Files:**
- Create: `src/lib/presets/summary.ts`, `src/lib/presets/summary.test.ts`, `src/lib/language/pairDirection.ts`, `src/components/SessionPresets/PresetMenu.tsx`, `src/components/SessionPresets/PresetTitleControl.tsx`, `src/components/SessionPresets/PresetNamePopover.tsx`, `src/components/SessionPresets/SessionPresets.scss`, `src/components/SessionPresets/PresetTitleControl.test.tsx`
- Modify: `src/components/MainPanel/panel/PanelFooter.tsx` (use `pairDirection`), `src/components/SettingsPage/SettingsPage.tsx:214-223`, `src/components/SettingsPage/SettingsPage.scss`, `src/components/SettingsPage/categories.ts` (`TARGETS['session-presets'] = { category: 'lineup', anchor: 'session-presets' }`), `src/locales/*/translation.json`, `src/locales/newScreens.translated.test.ts` (`'sessionPresets'` in `AREAS`)

**Interfaces:**
- Consumes: Task 4 `usePresetStore`, `MAX_PRESETS`, `PresetResult`; `useSessionLocked()` (`src/app/useRun.ts`); `useLanguageLabel()`; `modePicker.modeYou/modeParticipants/modeBoth`.
- Produces:
  - `pairDirection(mode: AudioMode, faceToFace: boolean): 'into' | 'from' | 'both'` — today's PanelFooter rule (participant → `from`, both or face-to-face → `both`, else `into`).
  - `interface PresetSummary { mode: AudioMode; source: string; target: string }`
  - `summaryOf(values: Readonly<Record<string, unknown>>): PresetSummary` — mode from `audio.mode` (anything else → `'speaker'`), pair from the two language keys (`''` when not a string).
  - `useLiveSummary(): PresetSummary` — from `useAudioStore` mode and `useProviderStore` intent (spec §6: the current preset's summary is the live one).
  - `useSummaryText(): (s: PresetSummary) => string` — `"<mode> · <source> <arrow> <target>"`, arrow `→` / `←` / `⇄` by `pairDirection(mode, false)`; a bidirectional pair code once as `a ⇄ b`; one language when both ends are the same code; the mode alone when no language is picked.
  - `interface PresetAction { id: string; label: string; disabled?: boolean; note?: string; onSelect(): void }`
  - `<PresetMenu anchor={HTMLElement} placement={'bottom-end' | 'top-end'} surface={PresetSurface} hint={string | undefined} actions={readonly PresetAction[]} onClose={() => void} />` — in `mode-device-popover` classes: the hint line when given, the presets with summaries (`role="menuitemradio"`, `aria-checked` on the current; a click calls `switchTo(id, surface)` and closes), a separator, then `actions` (`role="menuitem"`). Task 6 uses it too.
  - `<PresetTitleControl />`

What the control does (spec §6.1–2):
- No preset: a dashed button "+ Save as preset…" opening the New popover.
- Presets: a button "Preset «name» «summary» ▾" (`aria-haspopup="menu"`, `aria-expanded`); with none current, "Current
  settings (not in a preset)". At narrow page width (`.settings-page--narrow`) the summary is hidden and a long name ends in "…".
- Its menu (floating, `bottom-end`, `@floating-ui/react` as `ModeDevicePopover.tsx` does, `useDismiss` for Esc and
  outside click, focus back to the button on close, arrow keys move through the rows): the hint line, the presets, a
  separator, "New preset…", and with a current preset "Rename “name”…" and "Delete “name”…". At 20 presets "New preset…"
  is disabled with the "up to 20" line.
- `PresetNamePopover` (new and rename): a name field (`maxLength` 40, focused), Save (disabled while `cleanName` is
  null) and Cancel; Enter saves, Esc cancels; for New the line "Copies the current settings…".
- Delete: the popover becomes an `role="alertdialog"` with "Delete “name”? The current settings stay as they are." and
  Delete / Cancel, Cancel focused first (as `HistoryList.tsx:450-460`).
- During a session (`useSessionLocked()`) or while the store is `busy`: the whole control is disabled, its title the
  locked line.
- The element carries `id="session-presets-section"` (the navigation target's highlight).
- `SettingsPage.tsx`: the header's `<h2>` and the control sit in one `.settings-page__title-row` (flex, `align-items:
  center`, gap 12px; the control `margin-left: auto; min-width: 0`) for `lineup` and `words` only; nothing below the
  title row moves (spec §6.1: 0 px).

Catalog keys (en; zh_CN in brackets, as on the rules page; the other 28 translated, `{{name}}`/`{{count}}` kept):

| key | en | zh_CN |
|---|---|---|
| `sessionPresets.label` | Preset | 预设 |
| `sessionPresets.none` | Current settings (not in a preset) | 当前设置（不在预设里） |
| `sessionPresets.saveAs` | + Save as preset… | ＋ 存为预设… |
| `sessionPresets.hint` | This page's and “Word list and background”'s settings, saved as a set and switched with one click. Changes are recorded in the current preset. | 这一页和「词表与背景」的设置，存成一组，一键切换。改动会自动记在当前预设里。 |
| `sessionPresets.new` | New preset… | 新建预设… |
| `sessionPresets.rename` | Rename “{{name}}”… | 重命名「{{name}}」… |
| `sessionPresets.delete` | Delete “{{name}}”… | 删除「{{name}}」… |
| `sessionPresets.name` | Name | 名称 |
| `sessionPresets.save` | Save | 保存 |
| `sessionPresets.cancel` | Cancel | 取消 |
| `sessionPresets.newHint` | Copies the current settings; later changes on these two pages are recorded in the new preset. | 复制现在的设置，之后在这两页的改动会记在新预设里。 |
| `sessionPresets.deleteConfirm` | Delete “{{name}}”? The current settings stay as they are. | 删除「{{name}}」？现在的设置保持不变。 |
| `sessionPresets.deleteAction` | Delete | 删除 |
| `sessionPresets.full` | You can keep up to {{count}} presets. | 最多保存 {{count}} 个预设。 |
| `sessionPresets.locked` | Presets can't be switched during a session. | 会话中无法切换预设 |
| `sessionPresets.manage` | Manage presets… | 管理预设… |
| `sessionPresets.footerNone` | Presets | 预设 |

- [ ] **Step 1: Write the failing tests**

`summary.test.ts`: `summaryOf` (bad mode → speaker; missing pair → `''`); `useSummaryText` via `renderHook`:
`{speaker,'en','ja'}` → `"Me · English → Japanese"`, participant → `←`, both → `⇄`, no pair → `"Me"`.

`PresetTitleControl.test.tsx` (real `usePresetStore` over the fake service; `reloadSessionStores` mocked):

```ts
it('offers "+ Save as preset…" before any preset, and creates one from the popover', async () => { /* type "Meeting", Save → store has one preset, button reads "Preset Meeting …" */ });
it('lists the presets with summaries, the current one checked', ...);       // role menuitemradio, aria-checked
it('switches with one click on a row', ...);                                // switchTo(id, 'settings') resolves → current changes
it('renames the current preset', ...);
it('asks before deleting, Cancel first, and leaves none current after Delete', ...);
it('keeps Save off for a blank name and caps the field at 40', ...);
it('disables New at 20 presets with the "up to 20" line', ...);
it('is disabled during a session, with the locked line', ...);              // runner phase not idle
it('sits in the title row of both pages and nowhere else', ...);            // SettingsPage with lineup and words: present; display: absent
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/lib/presets/summary.test.ts src/components/SessionPresets src/components/SettingsPage/SettingsPage.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement the summary, the menu, the control, the popover, the title row, the target and the catalogs**

- [ ] **Step 4: Run the tests, the locale suites and the settings page suites**

Run: `npx vitest run src/lib/presets src/components/SessionPresets src/components/SettingsPage src/components/MainPanel/panel src/locales`
Expected: PASS (`locales.consistency.test.ts` holds all 30 catalogs to the new keys; `newScreens.translated.test.ts`
holds zh_CN and ja free of English).

- [ ] **Step 5: Commit**

```bash
git add src/lib src/components src/locales
git commit -m "feat(presets): the preset control in the title row of Session and audio and Word list and background"
```

### Task 6: The footer button and the two-row narrow footer

**Files:**
- Create: `src/components/MainPanel/panel/PresetFooterButton.tsx`, `src/components/MainPanel/panel/PresetFooterButton.test.tsx`, `src/components/MainPanel/footerRows.styles.test.ts`
- Modify: `src/components/MainPanel/panel/PanelFooter.tsx`, `src/components/MainPanel/MainPanel.tsx:414-431`, `src/components/MainPanel/MainPanel.scss:535-660`, `src/components/MainPanel/WaveformStrip.tsx:60-70`, `src/components/SessionPresets/SessionPresets.scss`

**Interfaces:**
- Consumes: Task 4 `usePresetStore`; Task 5 `PresetMenu`, `summaryOf`, `useLiveSummary`, `useSummaryText`, catalog keys `sessionPresets.manage`, `.locked`, `.footerNone`; `useNavigateToSettings()`.
- Produces:
  - `PanelFooterProps.preset?: ReactNode` — drawn first in `.footer-metadata`, before the language pair; when present the footer root also carries `control-footer--preset`.
  - `<PresetFooterButton locked={boolean} />`

What it does (spec §6.3):
- `MainPanel` passes `preset={presetCount >= 2 ? <PresetFooterButton locked={run.phase !== 'idle'} /> : null}` through
  `footer()` (`presetCount` from `usePresetStore`). Only the advanced footer is drawn today (`MainPanel.tsx:501`
  renders `footer('advanced')` alone), so the rules below are for it; the basic layout gets no new rule.
- The button: `.preset-footer-button` with the Global Constraints frame; the label the current name, or
  `sessionPresets.footerNone` with none current; the name ends in "…" (`min-width: 0`, ellipsis) and the `ChevronDown`
  (lucide, 12px) is never cut. Locked: disabled, `opacity: .5`, name still shown, `title` = `sessionPresets.locked`.
- Its menu: `PresetMenu` at `top-end` in the `mode-device-popover` classes; a row switches with `surface: 'footer'`;
  then "Manage presets…" → `navigateToSettings('session-presets')`.
- Narrow footer (spec §6.3, the design review's rules): the layout is chosen by the main panel's width alone (container queries
  on `.main-panel-wrapper`, already `container-type: inline-size`), never by its content. In two rows, row one keeps
  the status dot, mode, input meters, the screen chip, Start (and the development debug button) and the output meter;
  `.footer-metadata` becomes row two (`order: 99; flex: 1 0 100%; justify-content: flex-end; min-width: 0`), with the
  preset button and the language pair able to shrink with "…" and the language pair's full text in its `title`.
  Breakpoints:
  - with a preset: two rows below 820px; without one: below 600px (today's overflow at 420 and 360 px, where the
    output meter is cut and the language pair hidden, is fixed with it);
  - meters: `.waveform-input-group` and the output `.waveform-strip--full` 64px below 480px, 44px below 400px (the
    input group's own full strip fills its group).
- `WaveformStrip`: the canvas takes its element's width again when that width changes (`canvas.width !== canvas.offsetWidth`
  in the draw loop), so a narrowed meter is not drawn stretched.

- [ ] **Step 1: Write the failing tests**

`PresetFooterButton.test.tsx`:

```ts
it('shows the current preset\'s name and a chevron', ...);
it('opens the presets upward, the current one checked, and switches from the footer', ...); // switchTo(id, 'footer')
it('leads "Manage presets…" to Session and audio', ...);    // navigateToSettings called with 'session-presets'
it('is disabled during a session, keeps the name, and says why', ...);
```

In `MainPanel.test.tsx` (or a new `MainPanel.presets.test.tsx`): no button with 0 or 1 preset; the button with 2.

`footerRows.styles.test.ts` (compiled CSS, as `basicFooterNarrow.test.ts` does):

```ts
it('puts the metadata on its own right-aligned row below 820px when the advanced footer has a preset', () => {
  const block = containerBlock('max-width: 819px');
  expect(rule(block, '\\.control-footer\\.advanced\\.control-footer--preset')).toMatch(/flex-wrap:\s*wrap/);
  expect(rule(block, '\\.control-footer\\.advanced\\.control-footer--preset \\.footer-metadata')).toMatch(/order:\s*99/);
});
it('does the same below 600px without a preset', ...);
it('narrows the meters to 64px below 480px and 44px below 400px', ...);
it('never lets Start shrink in two rows', ...);                       // .action-cluster flex-shrink: 0 kept
it('frames the preset button like the debug button, capped at 180px', ...); // height 28px, border-radius 6px, max-width 180px, no box-shadow
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/components/MainPanel`
Expected: FAIL.

- [ ] **Step 3: Implement the button, the footer slot, the container rules and the canvas width**

- [ ] **Step 4: Run the main panel suites**

Run: `npx vitest run src/components/MainPanel src/components/SessionPresets`
Expected: PASS (the existing `basicFooterNarrow.test.ts` still passes).

- [ ] **Step 5: Commit**

```bash
git add src/components
git commit -m "feat(presets): the footer preset button, and a two-row footer when the panel is narrow"
```

## Phase 4

### Task 7: Check it in the real app

**Files:** none in the repo (screenshots and notes outside it).

- [ ] **Step 1: Full suite and build**

Run: `npm run test` then `npm run build`
Expected: every test file passes; the build succeeds.

- [ ] **Step 2: Round trip in the desktop app (dev, `SOKUJI_DEV_NO_ELECTRON=1 npx vite` + Electron, a scratch `XDG_CONFIG_HOME`)**

Make "Meeting" (Both, a microphone, Soniox, a word list of three entries) and "News" (Other, a different output,
Translate off, an empty word list). Switch from Settings and from the footer, back and forth three times. Each time
check on both pages that every value is the preset's: mode, other side, languages, each stage's provider and its
options, Translate, turn mode and push key, turn detection, devices and outlets, passthrough and volume, playback
speed, word list and background. Quit and start again: the current preset and its values are as left.

- [ ] **Step 3: The extension** (unpacked build, side panel): the same round trip once; two side panels in two tabs,
  a preset made in one survives a change recorded in the other.

- [ ] **Step 4: Screenshots** (for the design review): the footer at 1200, 800, 640, 420 and 360px wide, light and dark,
  with and without a preset, with a 30-character preset name, a long language pair (Auto Detect → Portuguese (Brazil)) and the
  session timer showing; the settings title row at wide and side-panel width; the menu, the New popover and the delete
  question. Start never moves between rows, nothing makes a third row.

- [ ] **Step 5: Report** — a Chinese page for the owner with the screenshots and what was checked; the design review sees the
  screenshots first.
