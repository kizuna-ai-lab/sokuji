# API keys, part 1: storage. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** API keys move out of the plain settings into a key vault (encrypted by the system on the desktop, closed to
content scripts in the extension), are migrated without the user doing anything, and the app works as before with one
key per service.

**Architecture:** One vault document of key entries, with a backend per platform, held in memory by a `keyStore`. A
setting per place, `settings.<place>.keyId`, names the entry in use. `providerStore` fills `ProviderEntry.credentials`
from the entry the reference names, so every reader of credentials is unchanged.

**Tech Stack:** Electron 44 `safeStorage` (async API), `chrome.storage`, zustand, TypeScript, Vitest, i18next (30 catalogs).

**Spec:** `docs/superpowers/specs/2026-12-24-api-keys-per-preset-design.md` (§3, §4, §6, §7). Part 2 is
`2026-12-24-api-keys-2-presets.md`.

## Global Constraints

- `place` = `p.credentials.storedAt?.key ?? p.settings.key`. Reference key: `settings.<place>.keyId`, a string, `''` for none.
- Vault document: `{ version: 1, migrated: Record<place, id>, keys: KeyEntry[] }`; entry: `{ id, place, values, with }`.
- Another version, a damaged document or an unreadable file is never written over.
- Desktop: `secrets.bin` in `userData`, mode 0600, temporary file then rename; **async** safeStorage only; channels
  `secrets-read` and `secrets-write`, main window's own page only.
- Extension: `chrome.storage.sync`, one item `secrets.key.<id>` per entry; `migrated` in `chrome.storage.local`; keys go on
  syncing with the Google account; both areas `TRUSTED_CONTEXTS`; Chrome 116 is the oldest supported.
- A reference that names no entry reads as no key. Never fall to another entry.
- No key, and no part of one, in a log line, report, telemetry property, history record or preset.
- `ProviderEntry.credentials` keeps its shape. New UI text goes in all 30 catalogs.
- Web Lock names: `sokuji.secretVault` (vault). Never hold it together with `sokuji.sessionPresets`.

## Review Focus

- A launch cut short, or a failed write, at any step of the migration: the key still works and nothing is duplicated (Task 5).
- The keychain is locked or refused at launch: keys read as missing with a reason and a restart, which asks it again; the file is untouched (Tasks 2, 6).
- A second computer migrates after the first already replaced the key: the newer key stays (Task 5).
- A key that parses as JSON (`123456`, `true`): comes back as the same text (Task 5).
- Typing or pasting quickly, then quitting at once: the last value is the stored one (Task 4).

---

### Task 1: Vault document and backends' contract

**Files:**
- Create: `src/lib/keys/types.ts`, `src/services/vault/backend.ts`, `src/services/vault/plainBackend.ts`
- Modify: `src/lib/provider/types.ts` (credentials), `src/providers/soniox/settings.ts`, `src/providers/volcengine_ast2/settings.ts`, `src/providers/palabraai/settings.ts`, `src/setupTests.ts`
- Test: `src/lib/keys/types.test.ts`, `src/services/vault/plainBackend.test.ts`

**Interfaces — Produces:**

```ts
// src/lib/keys/types.ts
export interface KeyEntry { id: string; place: string; values: Record<string, string>; with: Record<string, unknown> }
export interface VaultDocument { version: 1; migrated: Record<string, string>; keys: KeyEntry[] }
export const EMPTY_VAULT: VaultDocument;
export function placeOf(p: Pick<AnyProvider, 'settings' | 'credentials'>): string;
export function keyRef(place: string): string;                       // `settings.${place}.keyId`
export function parseVault(raw: unknown): VaultDocument | null;      // null: another version or damaged
export function sameValues(a: KeyEntry['values'], b: KeyEntry['values']): boolean; // trimmed; an absent field equals ''
// src/services/vault/backend.ts
export type VaultProtection = 'os' | 'none' | 'account' | 'plain';   // 'account': the extension
export type VaultRead = { state: 'ok'; document: VaultDocument; protection: VaultProtection }
  | { state: 'unreadable'; bySystem?: true };                        // bySystem: what encrypts it refused (a locked keychain)
export interface VaultBackend {
  read(): Promise<VaultRead>;                                        // an empty vault reads as ok with EMPTY_VAULT
  write(next: VaultDocument, before: VaultDocument, options?: { replaceUnreadable?: boolean }): Promise<void>; // rejects on failure
  onChange?(listener: () => void): void;
  /** The old plain values go as soon as they are migrated (desktop); else they stay for this version. */
  readonly removesOld: boolean;
  /** Makes migrated entries' ids: the extension's are `migrated-<place>`. */
  migratedId(place: string): string;
}
export function vaultBackend(): VaultBackend;                        // picked once by environment
export function setVaultBackend(b: VaultBackend | null): void;       // tests
```

`Provider['credentials']` gains `boundSettings?: readonly string[]`: settings that only work with their key. `soniox` →
`['region']`, `volcengine_ast2` and `palabraai` → `['authMode']`.

`plainBackend` keeps the document in `localStorage` under `sokuji.secretVault` (a page that is neither Electron nor the
extension: development). `setupTests.ts` installs a fresh in-memory backend before each test.

- [ ] **Step 1: Write the failing tests**

```ts
it('puts OpenAI and Gemini services at one place each', () => {
  expect(placeOf(byId('openai_live'))).toBe('openai');
  expect(placeOf(byId('gemini_text'))).toBe('gemini');
  expect(placeOf(byId('soniox'))).toBe('soniox');
});
it('refuses another version and damaged entries', () => {
  expect(parseVault({ version: 2, migrated: {}, keys: [] })).toBeNull();
  expect(parseVault({ version: 1, migrated: {}, keys: [{ id: 'a' }] })).toBeNull();
});
it('compares values by trimmed text', () => {
  expect(sameValues({ apiKey: ' k ' }, { apiKey: 'k', baseUrl: '' })).toBe(true);
});
it('names only real settings in boundSettings', () => { /* each is in p.settings.defaults, for every provider */ });
// plainBackend: read of nothing is ok/EMPTY_VAULT; write then read returns the document; damaged JSON reads 'unreadable'.
```

- [ ] **Step 2:** `npx vitest run src/lib/keys src/services/vault` → FAIL (modules missing)
- [ ] **Step 3:** Implement the two modules and the backend, add `boundSettings` to the three providers.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `feat(keys): key vault document and backend contract`

### Task 2: Desktop vault

**Files:**
- Create: `electron/secret-vault.js`, `electron/secret-vault.test.js`, `src/services/vault/desktopBackend.ts`, `src/services/vault/desktopBackend.test.ts`
- Modify: `electron/ipc-channels.js`, `electron/main.js` (beside `setupTextModelHandlers`)

**Interfaces — Produces:**

```js
// electron/secret-vault.js
setupSecretHandlers({ ipcMain, isTrustedSender, safeStorage, dir, platform = process.platform, fs })
// 'secrets-read'  → { ok: true, state: 'empty'|'ok'|'unreadable', text?: string, cause?: 'file'|'system', protection: 'os'|'none' } | { ok: false, error }
// 'secrets-write' { text: string, replaceUnreadable?: boolean } → { ok: true } | { ok: false, error }
```

Reads and writes run one at a time in the main process. `protection` is `none` only when `platform === 'linux'` and
`getSelectedStorageBackend()` is `basic_text`. A write first reads the file and is refused while that is unreadable, unless
`replaceUnreadable`: then the new file is written, the old one is copied to `secrets.unreadable.bin` (or the next free
name) while it stays in its place, and one rename replaces it. One that may not even be copied (`EACCES`, `EPERM`) is
moved there instead; a read that finds no `secrets.bin` but a `secrets.bin.tmp` puts that one in its place, which
finishes a replacement the app stopped in. `unreadable` carries `cause`: `file` when the file could not be read,
`system` when the system did not decrypt it; the renderer sets `bySystem` only for `system`. The document is not parsed here and no
message repeats its text; `write` refuses text over 1 MB. The renderer backend parses it with `parseVault`; null is
`unreadable`. `migratedId` is `crypto.randomUUID()`; `removesOld` is true.

- [ ] **Step 1: Write the failing tests** (fake `safeStorage` that reverses bytes, a real temporary directory)

```js
test('a round trip leaves no plain text and mode 0600', async () => {
  await invoke('secrets-write', { text: '{"k":"sk-secret"}' });
  expect(readFileSync(file).includes('sk-secret')).toBe(false);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(await invoke('secrets-read')).toEqual({ ok: true, state: 'ok', text: '{"k":"sk-secret"}', protection: 'os' });
});
test('no file reads empty');                                       // state 'empty'
test('a file that does not decrypt is unreadable and stays');       // bytes unchanged; a plain write → { ok: false }
test('replaceUnreadable keeps the old file aside');                 // secrets.unreadable.bin has the old bytes
test('decryption that works again after a refusal reads ok');       // Try again
test('shouldReEncrypt writes the document again');
test('a write that fails half way leaves the old file');            // rename rejects → old document still reads
test('basic_text on Linux reports none; elsewhere os');
test('another window is refused on both channels');
```

- [ ] **Step 2:** `npx vitest run electron/secret-vault.test.js electron/ipc-channels.test.js src/services/vault/desktopBackend.test.ts` → FAIL
- [ ] **Step 3:** Implement; add both channels to `INVOKE_CHANNELS`; register in `main.js` with `dir: app.getPath('userData')`.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `feat(desktop): keep API keys encrypted by the system`

### Task 3: Extension vault

**Files:**
- Create: `src/services/vault/extensionBackend.ts`, `src/services/vault/extensionBackend.test.ts`
- Modify: `extension/background/background.js` (top level, beside the imports), `src/services/SettingsService.ts` (`chromeArea`)

**Interfaces — Produces:** `extensionBackend(): VaultBackend`; `SettingsService` keeps every key matching
`/^settings\.\w+\.keyId$/` in `chrome.storage.local`.

`write` sets only entries that differ from `before` and removes only those gone from it, so a change made on another
computer meanwhile is not undone. `migrated` is `secrets.migrated` in `local`. A single damaged item reads as
`unreadable` for that item only: it is skipped, never written or removed. `onChange` fires for `secrets.key.*` in the
`sync` area. `closeAreas()` calls `setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })` on both areas where the method
exists; its failure is a warning, not a refusal to store. `protection` is `account`, `removesOld` false,
`migratedId(place)` is `migrated-${place}`.

- [ ] **Step 1: Write the failing tests** (the `chrome.storage` fake of `SettingsService.test.ts`)

```ts
it('stores one sync item per entry and migrated in local');
it('writes only what changed', async () => {
  await b.write(doc([k1, k2changed]), doc([k1, k2]));
  expect(sync.set).toHaveBeenCalledTimes(1);
  expect(Object.keys(sync.set.mock.calls[0][0])).toEqual(['secrets.key.k2']);
});
it('removes an entry that went');                        // sync.remove(['secrets.key.k2'])
it('skips a damaged item and leaves it stored');
it('rejects with the storage error');                    // chrome.runtime.lastError → rejects
it('restricts both areas before the first write');       // call order
it('works where setAccessLevel is missing');
it('keeps keyId on this computer');                      // SettingsService → local, not sync
```

- [ ] **Step 2:** `npx vitest run src/services` → FAIL
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `feat(extension): keep API keys away from content scripts`

### Task 4: The key store, and credentials read from it

**Files:**
- Create: `src/stores/keyStore.ts`, `src/stores/keyStore.test.ts`
- Modify: `src/stores/providerStore.ts` (`readProvider`, `load`, `setCredential`, `write`/`unsaved`, `flush`), `src/lib/presets/classified.test.ts`, tests that assert a credential's old storage key
- Test: `src/stores/providerStore.test.ts`

**Interfaces**
- Consumes: Task 1's types and `vaultBackend()`.
- Produces:

```ts
export interface KeyStoreState {
  state: 'loading' | 'ok' | 'unreadable';
  protection: VaultProtection | null;
  document: VaultDocument;
  /** Unreadable because the system refused. */
  refusedBySystem: boolean;
  /** A change of the user's could not be stored; Try again stores it. */
  unsaved: boolean;
  /** place -> id in use; absent until read, '' for none. */
  refs: Readonly<Record<string, string>>;
}
export const useKeyStore: UseBoundStore<StoreApi<KeyStoreState>>;
export function loadVault(): Promise<void>;                  // once; later calls wait for the first
export function retryVault(): Promise<void>;                 // after 'unreadable'
export function loadRef(place: string): Promise<string>;     // storage, else the place's only entry (then stored), else ''
export function setRef(place: string, id: string): Promise<boolean>;
export function showRef(place: string, id: string): void;    // shown in use, not stored (an entry that did not land)
export function refVersion(place: string): number;           // how often the user chose, entered or edited the place's key in this launch; not a key read, taken or moved
export function noteKeyChange(place: string): void;          // the user changed the place's key, its entry in use the same or not
export function entryOf(place: string): KeyEntry | null;     // what the reference names
export function entriesOf(place: string): readonly KeyEntry[];
/** Read-modify-write under the lock. `after`: what follows once it is stored; `safe`: nothing is lost when it is not. */
export function changeVault(change: (d: VaultDocument) => VaultDocument, options?: { after?(): Promise<boolean>; safe?: boolean }): Promise<boolean>;
export function landVault(): Promise<boolean>;               // writes again what did not land
export function setKeysLocked(now: boolean): void;           // a run is on, or over
```

`changeVault` shows the change in memory at once and queues the write; writes land in order. In `unreadable` it passes
`replaceUnreadable` (only a user's entry reaches it then: Task 5 does not migrate in that state). A failed write is one
report without values, answers false, and stays in memory for this launch.

`providerStore`:
- `load` awaits `loadVault()` and `loadRef(place)` (`readKey`) before it reads the settings, and `credentialsOf` fills each
  `credentials.keys` field from `entryOf`, `''` where absent.
- `setCredential(p, key, value)` keeps its signature. It changes the entry in use in place, or makes one
  (`crypto.randomUUID()`, `with` = the current values of `boundSettings`) and sets the reference. When every value is
  empty the entry is removed and the reference is `''`.
- `unsaved` holds a retry per key (`() => Promise<boolean>`), so `flush` waits for vault writes and answers for them.
- One subscription to `useKeyStore`: when a loaded provider's resolved values changed, its `credentials` are put and its
  readiness forgotten. This replaces the sync between providers of one place, and applies another computer's change. A
  backend change heard while a run is on (`setKeysLocked`) is read when the run ends.

- [ ] **Step 1: Write the failing tests**

```ts
it('takes the only entry when no reference was ever set, and stores it');
it('leaves the choice open with several entries and no reference');           // credentials ''
it('reads a reference to a missing entry as no key, though another exists');  // credentials ''
it('keeps an empty reference empty');                                         // '' stored, one entry → ''
it('shows a key set through one OpenAI service in the others at once');
it('lands the last of several quick edits', async () => {
  for (const v of ['a', 'ab', 'abc']) store.setCredential(openai, 'apiKey', v);
  expect(await store.flush(openai, ['apiKey'])).toBe(true);
  expect((await backend.read()).document.keys).toEqual([expect.objectContaining({ values: { apiKey: 'abc' } })]);
});
it('removes the entry when its last value is cleared');
it('flush answers false when the vault did not take the key, and writes it again');
it('reports a failed write without the key');                                 // no log entry contains the value
it('applies another computer\'s change only once the session ended');
```

- [ ] **Step 2:** `npx vitest run src/stores/keyStore.test.ts src/stores/providerStore.test.ts` → FAIL
- [ ] **Step 3:** Implement. In `classified.test.ts`, assert `isPresetKey(keyRef(place))` is false for every place (part 2 turns it).
- [ ] **Step 4:** Same command, then `npx vitest run src/stores src/app src/components src/providers` → PASS
- [ ] **Step 5:** Commit `feat(keys): read credentials from the key vault`

### Task 5: Migration

**Files:**
- Create: `src/lib/keys/migrate.ts`, `src/lib/keys/migrate.test.ts`
- Modify: `src/services/SettingsService.ts` and `interfaces/ISettingsService.ts` (`removeSettings`), `src/stores/providerStore.ts` (`readProvider`), `src/app/loadStores.ts` (`loadSessionStores`), `e2e/README.md`

**Interfaces**
- Consumes: Task 4.
- Produces:

```ts
// ISettingsService
removeSettings(keys: readonly string[]): Promise<SettingsOperationResult>;   // both areas in the extension
// migrate.ts
/** Moves one place's plain keys into the vault, once per launch. A key that could not be stored is used from memory. */
export function migratePlace(p: AnyProvider): Promise<void>;
export function migrateAll(providers: readonly AnyProvider[]): Promise<void>;
export function retryKeys(providers: readonly AnyProvider[]): Promise<void>;  // Try again: stores what was not stored, else reads the vault; then moves what waited
export function awaitsKeys(p: AnyProvider): boolean;                          // its place is still being moved: a switch does not wait for it
export function removeOldValues(p: AnyProvider): Promise<boolean>;
export function oldCredentialKeys(p: AnyProvider): string[];                 // the place's keys, then the fallbacks'
```

`readKey` awaits `migratePlace(p)` first, so no load order matters. `loadSessionStores` also calls
`migrateAll(PROVIDERS)`, without waiting for it, so a service nobody opens leaves plain storage too. The extension runs steps 1–4 only for a
place not in `migrated`; the desktop, whenever plain values are there (a downgrade can write new ones):

1. Read the old values, strict, with today's `storedAt.fallbacks` rule and text conversion (move that code here).
   All empty: record nothing, touch no reference, stop (the desktop removes plain values that are cleared).
2. An entry of the place with the same values is used; else, in the extension, an existing `migrated-<place>` is used as
   it is; else a new entry (`with` = the stored values of `boundSettings`, those never stored left out).
   Write it with `migrated[place]`. Whether it was stored is its own `after`, not `changeVault`'s answer: that one also
   answers for what follows other changes, and one of those may fail.
3. Read the backend again; the entry must equal the old values (or be the one kept as it is). Then `setRef`, unless the
   user changed the place's key in this launch (`refVersion` is not 0): chosen, entered or edited, before the move or while
   it ran, that key stays.
4. `removesOld`: `removeSettings(oldCredentialKeys(p))`.

Any failure: one report, old values stay stored and are the ones used this launch. `unreadable`: nothing is migrated,
until Try again reads the vault.
In the extension, removing an entry (Task 4) also removes `oldCredentialKeys`.

- [ ] **Step 1: Write the failing tests**

```ts
it.each(['read', 'vault write', 'read back', 'reference', 'removal'])('cut short at %s, the next launch finishes with one entry', …);
//   after each cut: this launch's credentials are the old key; after the next: 1 entry, reference set, plain values gone
it('keeps "123456" and "true" as text');
it('takes a fallback place\'s key when the shared one was never stored, not when it was cleared');
it('never touches a reference when there was nothing to move');
it('extension: keeps plain values, and a second computer reuses migrated-openai');
it('extension: does not undo a key replaced on another computer');     // entry values stay the newer ones
it('extension: removing the key removes the old copies');
it('desktop: a key entered in an older version becomes the one in use');
it('moves Soniox keys of several regions into one entry, with its region');
it('migrates nothing while the vault is unreadable');
```

- [ ] **Step 2:** `npx vitest run src/lib/keys src/app/loadStores.test.ts` → FAIL
- [ ] **Step 3:** Implement. The e2e seeds (`settings.openai.apiKey`) stay: they now exercise the migration; say so in `e2e/README.md`.
- [ ] **Step 4:** Same command, then the whole suite in four shards at once: `npx vitest run --shard=N/4` → PASS
- [ ] **Step 5:** Commit `feat(keys): move stored keys into the vault`

### Task 6: What the user is told

**Files:**
- Create: `src/components/SettingsPage/VaultNotice.tsx`, `src/components/SettingsPage/VaultNotice.test.tsx`
- Modify: `src/components/SettingsPage/AccountsCategory.tsx` (above the rows), `src/components/SetupWizard/steps/StepCredentials.tsx`, `src/locales/*/translation.json` (30), `docs/privacy-policy.html`

**Interfaces — Consumes:** `useKeyStore`, `retryKeys`, `landVault`.

Copy (en):
- `settingsPage.accounts.vaultUnreadable`: "Your saved keys could not be read: the system's keychain is locked or refused. They are still there." (the system refused)
- `settingsPage.accounts.vaultUnreadableOther`: "Your saved keys could not be read. They are still there." (anything else)
- `settingsPage.accounts.vaultUnsaved`: "Your last change to the keys could not be saved. If you close Sokuji now, it is lost."
- `settingsPage.accounts.vaultUnsavedRefused`: "Your last change to the keys could not be saved: the system's keychain is locked or refused. If you close Sokuji now, it is lost." (the system would not encrypt it)
- `settingsPage.accounts.vaultRetry`: "Try again"
- `settingsPage.accounts.vaultRestart`: "Restart Sokuji" and `vaultAskedAtRestart`: "The system is asked again when Sokuji restarts." (in place of Try again when the system refused)
- `settingsPage.accounts.keyUnreadable`: "Saved key can't be read now" (a key row whose place has a key chosen, while the keys cannot be read; a link to the key leaves that row closed, and opened it does not ask for one)
- `settingsPage.accounts.vaultUnprotected`: "This computer has no keyring, so the keys saved here are not protected by the system."
- `setup.credentials.ownKeyDescExtension`: "This key is stored in your browser and, when Chrome sync is on, in your Google account. The app calls the provider straight from here; the key never reaches Kizuna AI. You pay the provider for what you use."

The two sentences of `privacy-policy.html` (lines 114 and 193) say what is true per platform: system encryption on the
desktop; browser storage, synced with the user's Google account when Chrome sync is on, in the extension. The website's
`/privacy` page (kizuna-ai-lab/sokuji-backend) needs no change: it says already that the desktop app keeps the keys on
the computer and that the extension syncs them through the Google account when Chrome sync is on.

- [ ] **Step 1: Write the failing tests:** unreadable shows the sentence, and Try again reads the vault and the notice goes when it reads; `none` shows the keyring line; `os`, `account` and `plain` show nothing; the wizard shows the extension's sentence only when `isExtension()`; every catalog has every key.
- [ ] **Step 2:** `npx vitest run src/components/SettingsPage src/components/SetupWizard src/locales` → FAIL
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command → PASS
- [ ] **Step 5:** Commit `feat(keys): say when keys cannot be read or protected`

### Task 7: Checks in the real app

**Files:** Create `e2e/specs/key-vault.spec.ts`.

- [ ] **Step 1:** e2e: seed `settings.openai.apiKey`, launch, expect the notes request to carry it, `localStorage` without
  it and `secrets.bin` without its text; relaunch, same key. Run once more with `--password-store=basic`: the keyring line shows.
- [ ] **Step 2:** `npm run e2e:build`, then `npm run e2e -- key-vault notes-openai text-model-line-up` → PASS
- [ ] **Step 3:** Built extension in Chrome (scratch script): keys migrate, a content script's `chrome.storage.sync.get` is
  refused, the subtitle overlay still shows captions, two side panels show the same key.
- [ ] **Step 4:** macOS and Windows, from a build of the branch: update from v0.59.1 with saved keys; whether macOS
  asks for the keychain, and what Deny then Try again does. Report what was and was not tested.
- [ ] **Step 5:** `npx tsc --noEmit`, all four test shards, commit `test(e2e): key vault`

---

## As built

The tasks above are kept in step with the code. What changed on the way, and why:

- Tasks 4 and 5 landed as one commit: once credentials come from the vault, the providers' tests need the migration.
- `migrated` holds nothing for a place that had nothing to move: a new user's computer writes no vault file and does not
  touch the keychain. In the extension a plain key that syncs in later is still taken, but not over a key in use.
- `migratePlace` returns nothing. When the vault write fails, the entry waits in memory (`keyStore`'s pending changes) and
  serves this launch; there is one path for reading a key.
- `replaceUnreadable` sets the old file aside also when it decrypted but is of another version: the main process does not
  look inside.
- `forgetSecrets` in the e2e support deletes every `secrets.*` file too (the temporary one, which a later launch would put in place, and those set aside), and e2e runs on Linux use `--password-store=basic` unless
  `SOKUJI_E2E_KEYRING=1`.
- `electron/secret-vault.js` needed its line in `vite.config.ts`'s entry map (`electron/entry-map.consistency.test.js`).
- After the review of the whole branch: a changed key also stores the reference and removes the plain copies once it
  lands (`changeVault`'s `after`), else a migration that had stopped half way put the old key back at the next launch; the
  launch does not wait for the vault, only a provider's own load does; a change that could not be stored is said on the
  Accounts page (`useKeyStore.unsaved`), with Try again; a second unreadable file is set aside beside the first.
- Making, listing and switching session presets does not wait for the vault either: a keychain question left unanswered
  would have held them all. A switch leaves out of its wait the providers whose key is being moved (`awaitsKeys`); they
  read their settings afterwards, so what lands is the new preset's.
- Try again on the Accounts page also moves the plain keys that had to wait for the vault (`retryKeys`).
- After the second automatic review: Try again on a change that could not be stored stores it and then moves what waited
  too (`retryKeys` calls `landVault` when `unsaved`); a key the user enters while Try again moves an old one stays in use
  (`refVersion`); a file that may not even be copied is moved aside, and a read finishes a replacement the app stopped in;
  the keychain is named only when the system would not decrypt the file (`cause`); a switch derives the pair again for a
  provider that landed while it read storage. After the third: editing the key in use counts as a choice too
  (`noteKeyChange`), and Try again moves what waited once the change is stored, even when a step after it failed; the
  page then still says the change is not stored, until a try does that step (from the review of the second part). After the
  fourth: only the user's changes count (`refVersion` counts no key read, taken as the only one, or moved), from the start
  of the launch, so one made while the old values are read stays too; the move tells whether its own change was stored
  apart from the steps that follow other changes; and a place the user chose a key for while another place took its only
  one is not taken over. Left as it is: a file whose bytes are damaged is told apart from one the
  keychain refused only by asking the system again, which on macOS would show its question once more right after the user
  said no; so it is named as the keychain's.
- Part 2 changed two things described above. `setCredential` is gone: a key is stored when it is confirmed, through
  `src/app/apiKeys.ts`, so `flush` covers settings only and the vault's changes answer for themselves (`changeVault`,
  `landVault`). In the extension, only removing the entry the migration made removes the old plain copies (Task 5).
- Left as they are: nothing says that the system is waiting for an answer about the keychain; closing the app while it
  waits loses the change; the plain keys of services removed long ago (OpenAI Compatible, Volcengine ST) stay; when a plain
  key could not be removed at the move nor again when it is replaced, the next launch uses it again, with the new one
  still saved beside it; a choice of key that could not be stored is said like any other setting's failure.
- Checked by hand, CI making no installers for a pull request. Windows: the branch's code in the 0.59.1 package, its two
  integrity fuses off, on a scratch `--user-data-dir` with keys saved by 0.59.1: moved, the file encrypted, kept over a
  restart. macOS: a build of the branch made on the Mac under a test-only name (`name` and `app.setName`, so that it makes
  a keychain item of its own): the move and a restart; Deny on a re-signed copy (the notice, the file untouched, the keys
  there again in the first copy); two presets with keys of their own. Not checked: Allow, which needs the account's
  password. Found there: Chromium asks the keychain once a run, so after a refusal the page offers a restart instead of
  Try again, a write the system would not encrypt included (`cause: 'system'`); and while the keys cannot be read, a row
  whose key was chosen says so instead of "Needs a key", and the link from "Enter your API key" leaves it closed instead
  of opening an empty field. Checked again on the fixes: the restart, which asks the keychain again. The keychain item is
  `sokuji Safe Storage`, the one Chromium makes for the cookies of every install: a signed update uses it without
  asking. That is checked with the signed macOS build, which only `main` makes, before a release.
